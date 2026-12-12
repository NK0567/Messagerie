import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sql from 'mssql';
import { connectItDatabase } from '../../test/it-database.js';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { runMailMigrations } from '../migrations/migration-runner.js';
import { DiskAttachmentStorage } from '../storage/disk-attachment-storage.js';
import { RetentionJob } from './retention.job.js';
import { RetentionRepository } from './retention.repository.js';

async function waitUntil(
  predicate: () => Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Delai depasse en attendant la condition.');
}

async function insertMessage(
  pool: sql.ConnectionPool,
  options: { createdAt: Date; batchId?: number },
): Promise<{ id: number; publicId: string }> {
  const result = await pool.request().query<{ Id: number; PublicId: string }>(`
    INSERT INTO mail.Message (BatchId, Category, SourceModule, Subject, BodyText, Status, CreatedAt, CreatedBy)
    OUTPUT INSERTED.Id, INSERTED.PublicId
    VALUES (
      ${options.batchId ?? 'NULL'}, 'TRANSACTIONAL', 'it-retention-test', 'Sujet de test', 'Contenu',
      'SENT', '${options.createdAt.toISOString()}', 'test'
    );
  `);
  return {
    id: result.recordset[0].Id,
    publicId: result.recordset[0].PublicId,
  };
}

describe('RetentionJob (integration)', () => {
  let pool: sql.ConnectionPool;
  let database: MailDatabase;
  let job: RetentionJob;
  let storageDir: string;
  let options: ResolvedMailOptions;

  beforeAll(async () => {
    pool = await connectItDatabase();
    await runMailMigrations(pool);
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-retention-it-'));
    options = {
      getPool: () => Promise.resolve(pool),
      retention: { contentDays: 90, historyMonths: 13 },
      storage: new DiskAttachmentStorage(storageDir),
    } as unknown as ResolvedMailOptions;
    database = new MailDatabase(options);
    const retentionRepository = new RetentionRepository(database);
    job = new RetentionJob(database, retentionRepository, options);
  });

  afterAll(async () => {
    await pool.close();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('vide le contenu a 90 jours et ne supprime le fichier que lorsque plus aucun message ne l-utilise', async () => {
    const oldCreatedAt = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    const recentCreatedAt = new Date();

    const storageKey = await (options.storage as DiskAttachmentStorage).save(
      Buffer.from('piece jointe partagee'),
      'piece.txt',
    );

    const oldMessage = await insertMessage(pool, { createdAt: oldCreatedAt });
    const recentMessage = await insertMessage(pool, {
      createdAt: recentCreatedAt,
    });

    await pool.request().query(`
      INSERT INTO mail.MessageAttachment (MessageId, FileName, ContentType, SizeBytes, StorageKey)
      VALUES
        (${oldMessage.id}, 'piece.txt', 'text/plain', 10, '${storageKey}'),
        (${recentMessage.id}, 'piece.txt', 'text/plain', 10, '${storageKey}');
    `);

    job.start();
    try {
      await waitUntil(async () => {
        const result = await pool.request().query<{
          ContentPurgedAt: Date | null;
        }>(`SELECT ContentPurgedAt FROM mail.Message WHERE Id = ${oldMessage.id};`);
        return result.recordset[0].ContentPurgedAt !== null;
      });
    } finally {
      await job.stop();
    }

    const oldAfterFirstPass = await pool.request().query<{
      BodyText: string | null;
      ContentPurgedAt: Date | null;
    }>(`SELECT BodyText, ContentPurgedAt FROM mail.Message WHERE Id = ${oldMessage.id};`);
    expect(oldAfterFirstPass.recordset[0].BodyText).toBeNull();
    expect(oldAfterFirstPass.recordset[0].ContentPurgedAt).not.toBeNull();

    const oldAttachments = await pool
      .request()
      .query<{ Total: number }>(
        `SELECT COUNT(*) AS Total FROM mail.MessageAttachment WHERE MessageId = ${oldMessage.id};`,
      );
    expect(oldAttachments.recordset[0].Total).toBe(0);

    const recentAfterFirstPass = await pool.request().query<{
      BodyText: string | null;
      ContentPurgedAt: Date | null;
    }>(`SELECT BodyText, ContentPurgedAt FROM mail.Message WHERE Id = ${recentMessage.id};`);
    expect(recentAfterFirstPass.recordset[0].BodyText).toBe('Contenu');
    expect(recentAfterFirstPass.recordset[0].ContentPurgedAt).toBeNull();

    await expect(
      fs.access(path.join(storageDir, storageKey)),
    ).resolves.toBeUndefined();

    await pool
      .request()
      .query(
        `UPDATE mail.Message SET CreatedAt = '${oldCreatedAt.toISOString()}' WHERE Id = ${recentMessage.id};`,
      );

    job.start();
    try {
      await waitUntil(async () => {
        const result = await pool.request().query<{
          ContentPurgedAt: Date | null;
        }>(`SELECT ContentPurgedAt FROM mail.Message WHERE Id = ${recentMessage.id};`);
        return result.recordset[0].ContentPurgedAt !== null;
      });
    } finally {
      await job.stop();
    }

    await expect(
      fs.access(path.join(storageDir, storageKey)),
    ).rejects.toThrow();

    await pool
      .request()
      .query(
        `DELETE FROM mail.Message WHERE Id IN (${oldMessage.id}, ${recentMessage.id});`,
      );
  });

  it('supprime les messages de plus de 13 mois et les envois groupes qui n-ont plus de message', async () => {
    const oldCreatedAt = new Date(Date.now() - 14 * 30 * 24 * 60 * 60 * 1000);
    const recentCreatedAt = new Date();

    const batchResult = await pool.request().query<{ Id: number }>(`
      INSERT INTO mail.MailBatch (Label, SourceModule, TotalCount, CreatedAt, CreatedBy)
      OUTPUT INSERTED.Id
      VALUES ('Envoi ancien', 'it-retention-test', 1, '${oldCreatedAt.toISOString()}', 'test');
    `);
    const oldBatchId = batchResult.recordset[0].Id;

    const oldMessage = await insertMessage(pool, {
      createdAt: oldCreatedAt,
      batchId: oldBatchId,
    });
    await pool.request().query(`
      INSERT INTO mail.MessageRecipient (MessageId, Kind, Email)
      VALUES (${oldMessage.id}, 'TO', 'ancien@example.com');
    `);

    const recentMessage = await insertMessage(pool, {
      createdAt: recentCreatedAt,
    });

    job.start();
    try {
      await waitUntil(async () => {
        const result = await pool
          .request()
          .query<{ Total: number }>(
            `SELECT COUNT(*) AS Total FROM mail.Message WHERE Id = ${oldMessage.id};`,
          );
        return result.recordset[0].Total === 0;
      });
    } finally {
      await job.stop();
    }

    const recipients = await pool
      .request()
      .query<{ Total: number }>(
        `SELECT COUNT(*) AS Total FROM mail.MessageRecipient WHERE MessageId = ${oldMessage.id};`,
      );
    expect(recipients.recordset[0].Total).toBe(0);

    const batches = await pool
      .request()
      .query<{ Total: number }>(
        `SELECT COUNT(*) AS Total FROM mail.MailBatch WHERE Id = ${oldBatchId};`,
      );
    expect(batches.recordset[0].Total).toBe(0);

    const recentStillThere = await pool
      .request()
      .query<{ Total: number }>(
        `SELECT COUNT(*) AS Total FROM mail.Message WHERE Id = ${recentMessage.id};`,
      );
    expect(recentStillThere.recordset[0].Total).toBe(1);

    await pool
      .request()
      .query(`DELETE FROM mail.Message WHERE Id = ${recentMessage.id};`);
  });
});
