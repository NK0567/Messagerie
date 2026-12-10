import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import * as sql from 'mssql';
import { MAIL_MIGRATIONS_LOCK } from '../mail.constants.js';
import { MailError } from '../mail.errors.js';
import type { MailMigration } from './migration.types.js';
import { MAIL_MIGRATIONS } from './migrations.js';

const logger = new Logger('MailMigrations');
const MIGRATION_LOCK_TIMEOUT_MS = 60_000;

function checksumOf(migration: MailMigration): string {
  return createHash('sha256')
    .update(migration.statements.join('\n'))
    .digest('hex');
}

async function ensureMigrationTable(pool: sql.ConnectionPool): Promise<void> {
  await pool
    .request()
    .query(`IF SCHEMA_ID('mail') IS NULL EXEC('CREATE SCHEMA mail');`);
  await pool.request().query(`
    IF OBJECT_ID('mail.SchemaMigration') IS NULL
    CREATE TABLE mail.SchemaMigration (
      Version int NOT NULL CONSTRAINT PK_SchemaMigration PRIMARY KEY CHECK (Version >= 1),
      Name nvarchar(200) NOT NULL,
      Checksum char(64) NOT NULL,
      AppliedAt datetime2(3) NOT NULL CONSTRAINT DF_SchemaMigration_AppliedAt DEFAULT (SYSUTCDATETIME()),
      DurationMs int NOT NULL CHECK (DurationMs >= 0)
    );
  `);
}

interface AppliedMigrationRow {
  Version: number;
  Checksum: string;
}

async function acquireMigrationLock(tx: sql.Transaction): Promise<void> {
  const request = new sql.Request(tx);
  request.input('resource', sql.NVarChar(255), MAIL_MIGRATIONS_LOCK);
  request.input('timeout', sql.Int, MIGRATION_LOCK_TIMEOUT_MS);
  const result = await request.query<{ LockResult: number }>(`
    DECLARE @r int;
    EXEC @r = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
      @LockOwner = 'Transaction', @LockTimeout = @timeout;
    SELECT @r AS LockResult;`);
  if (result.recordset[0].LockResult < 0) {
    throw new Error(
      'Impossible d’obtenir le verrou de migration (delai ecoule).',
    );
  }
}

async function readAppliedMigrations(
  tx: sql.Transaction,
): Promise<Map<number, string>> {
  const request = new sql.Request(tx);
  const result = await request.query<AppliedMigrationRow>(
    'SELECT Version, Checksum FROM mail.SchemaMigration',
  );
  return new Map(result.recordset.map((row) => [row.Version, row.Checksum]));
}

function checkAppliedMigrationsAreKnown(
  applied: Map<number, string>,
  known: Map<number, MailMigration>,
): void {
  for (const [version] of applied) {
    if (!known.has(version)) {
      throw new MailError(
        'mail.DATABASE_NEWER_THAN_PACKAGE',
        `La base a ete migree par une version plus recente du package (version ${version} inconnue).`,
        { version },
      );
    }
  }
}

function checkAppliedChecksumsMatch(
  applied: Map<number, string>,
  known: Map<number, MailMigration>,
): void {
  for (const [version, appliedChecksum] of applied) {
    const migration = known.get(version);
    if (migration && checksumOf(migration) !== appliedChecksum) {
      throw new MailError(
        'mail.MIGRATION_CHECKSUM_MISMATCH',
        `L'empreinte de la migration ${version} (${migration.name}) ne correspond plus au code.`,
        { version },
      );
    }
  }
}

async function applyMigration(
  tx: sql.Transaction,
  migration: MailMigration,
): Promise<void> {
  const startedAt = Date.now();
  for (const statement of migration.statements) {
    await new sql.Request(tx).query(statement);
  }
  const durationMs = Date.now() - startedAt;

  const insert = new sql.Request(tx);
  insert.input('version', sql.Int, migration.version);
  insert.input('name', sql.NVarChar(200), migration.name);
  insert.input('checksum', sql.Char(64), checksumOf(migration));
  insert.input('durationMs', sql.Int, durationMs);
  await insert.query(`
    INSERT INTO mail.SchemaMigration (Version, Name, Checksum, DurationMs)
    VALUES (@version, @name, @checksum, @durationMs);
  `);

  logger.log(
    `Migration ${migration.version} (${migration.name}) appliquee en ${durationMs} ms.`,
  );
}

export async function runMigrations(
  pool: sql.ConnectionPool,
  migrations: MailMigration[],
): Promise<void> {
  await ensureMigrationTable(pool);

  const known = new Map(
    migrations.map((migration) => [migration.version, migration]),
  );

  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await acquireMigrationLock(tx);

    const applied = await readAppliedMigrations(tx);
    checkAppliedMigrationsAreKnown(applied, known);
    checkAppliedChecksumsMatch(applied, known);

    for (const migration of migrations) {
      if (!applied.has(migration.version)) {
        await applyMigration(tx, migration);
      }
    }

    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}

export async function runMailMigrations(
  pool: sql.ConnectionPool,
): Promise<void> {
  await runMigrations(pool, MAIL_MIGRATIONS);
}
