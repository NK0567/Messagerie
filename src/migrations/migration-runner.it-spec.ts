import * as sql from 'mssql';
import { connectItDatabase } from '../../test/it-database.js';
import {
  EXPECTED_INDEXES,
  EXPECTED_TABLES,
} from '../../test/expected-schema.js';
import { migration0001 } from './0001-initial-schema.js';
import { runMailMigrations, runMigrations } from './migration-runner.js';

describe('migration-runner (integration)', () => {
  let pool: sql.ConnectionPool;

  beforeAll(async () => {
    pool = await connectItDatabase();
  });

  afterAll(async () => {
    await pool.close();
  });

  it('applique la migration 1 au premier lancement', async () => {
    await runMailMigrations(pool);

    const result = await pool
      .request()
      .query<{ Version: number }>('SELECT Version FROM mail.SchemaMigration');

    expect(result.recordset.map((row) => row.Version)).toEqual([1]);
  });

  it("n'applique rien au deuxieme lancement", async () => {
    const before = await pool
      .request()
      .query<{ AppliedAt: Date }>(
        'SELECT AppliedAt FROM mail.SchemaMigration WHERE Version = 1',
      );

    await runMailMigrations(pool);

    const after = await pool
      .request()
      .query<{ AppliedAt: Date }>(
        'SELECT AppliedAt FROM mail.SchemaMigration WHERE Version = 1',
      );

    expect(after.recordset[0].AppliedAt).toEqual(before.recordset[0].AppliedAt);
  });

  it('refuse une migration appliquee dont une instruction a change', async () => {
    const tampered = {
      ...migration0001,
      statements: [
        `${migration0001.statements[0]} -- modifiee`,
        ...migration0001.statements.slice(1),
      ],
    };

    await expect(runMigrations(pool, [tampered])).rejects.toMatchObject({
      code: 'mail.MIGRATION_CHECKSUM_MISMATCH',
    });
  });

  it('refuse de demarrer si la base porte une version inconnue du package', async () => {
    await pool.request().query(`
      INSERT INTO mail.SchemaMigration (Version, Name, Checksum, DurationMs)
      VALUES (999, 'future-migration', REPLICATE('0', 64), 0);
    `);

    try {
      await expect(runMailMigrations(pool)).rejects.toMatchObject({
        code: 'mail.DATABASE_NEWER_THAN_PACKAGE',
      });
    } finally {
      await pool
        .request()
        .query('DELETE FROM mail.SchemaMigration WHERE Version = 999;');
    }
  });

  it("deux lancements en parallele n'appliquent la migration qu'une fois", async () => {
    await expect(
      Promise.all([runMailMigrations(pool), runMailMigrations(pool)]),
    ).resolves.toBeDefined();

    const result = await pool
      .request()
      .query<{ Version: number }>('SELECT Version FROM mail.SchemaMigration');

    expect(result.recordset.map((row) => row.Version)).toEqual([1]);
  });

  it("le schema cree correspond a l'annexe Modele de donnees", async () => {
    for (const table of EXPECTED_TABLES) {
      const columnsResult = await pool.request().query<{
        COLUMN_NAME: string;
        DATA_TYPE: string;
        IS_NULLABLE: string;
        CHARACTER_MAXIMUM_LENGTH: number | null;
      }>(`
        SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, CHARACTER_MAXIMUM_LENGTH
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = 'mail' AND TABLE_NAME = '${table.name}';
      `);

      const actualByName = new Map(
        columnsResult.recordset.map((row) => [row.COLUMN_NAME, row]),
      );

      for (const expectedColumn of table.columns) {
        const actual = actualByName.get(expectedColumn.name);
        expect(actual).toBeDefined();
        expect(actual?.DATA_TYPE).toBe(expectedColumn.dataType);
        expect(actual?.IS_NULLABLE === 'YES').toBe(expectedColumn.nullable);
        if (expectedColumn.maxLength !== undefined) {
          expect(actual?.CHARACTER_MAXIMUM_LENGTH).toBe(
            expectedColumn.maxLength,
          );
        }
      }
      expect(actualByName.size).toBe(table.columns.length);

      const indexesResult = await pool.request().query<{ name: string }>(`
        SELECT i.name
        FROM sys.indexes i
        JOIN sys.tables t ON t.object_id = i.object_id
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE s.name = 'mail' AND t.name = '${table.name}' AND i.name IS NOT NULL;
      `);

      expect(new Set(indexesResult.recordset.map((row) => row.name))).toEqual(
        new Set(EXPECTED_INDEXES[table.name]),
      );
    }
  });
});
