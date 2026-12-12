import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sql from 'mssql';
import { connectItDatabase } from '../test/it-database.js';
import type { ProviderAccount } from './accounts/account.types.js';
import { MailAdminService } from './admin/mail-admin.service.js';
import { MailDatabase } from './database/mail-database.js';
import type { MailDispatcher } from './dispatch/mail-dispatcher.js';
import type { ResolvedMailOptions } from './mail-options.js';
import { MailService } from './mail.service.js';
import { MessageRepository } from './messages/message.repository.js';
import { runMailMigrations } from './migrations/migration-runner.js';
import { DiskAttachmentStorage } from './storage/disk-attachment-storage.js';
import { SuppressionRepository } from './suppression/suppression.repository.js';

class StubMailAdminService {
  getActiveAccount(): Promise<ProviderAccount | null> {
    return Promise.resolve(null);
  }
}

class StubMailDispatcher {
  wake(): void {}
}

describe('MailService (integration)', () => {
  let pool: sql.ConnectionPool;
  let service: MailService;
  let storageDir: string;

  beforeAll(async () => {
    pool = await connectItDatabase();
    await runMailMigrations(pool);

    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-it-storage-'));
    const options = {
      getPool: () => Promise.resolve(pool),
      storage: new DiskAttachmentStorage(storageDir),
    } as unknown as ResolvedMailOptions;

    const database = new MailDatabase(options);
    const messageRepository = new MessageRepository(database);
    const suppressionRepository = new SuppressionRepository(database);

    service = new MailService(
      messageRepository,
      suppressionRepository,
      new StubMailAdminService() as unknown as MailAdminService,
      database,
      new StubMailDispatcher() as unknown as MailDispatcher,
      options,
    );
  });

  afterAll(async () => {
    await pool.close();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('send cree un message, ses destinataires et ses pieces jointes', async () => {
    const result = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'it-test',
      to: [{ address: 'client@example.com' }],
      cc: [{ address: 'copie@example.com' }],
      subject: 'Sujet integration',
      text: 'Corps integration',
      attachments: [
        {
          fileName: 'piece.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('contenu-pdf'),
        },
      ],
      createdBy: 'it-test',
    });

    expect(result.status).toBe('PENDING');

    const messageRequest = pool.request();
    messageRequest.input('publicId', sql.UniqueIdentifier, result.publicId);
    const message = await messageRequest.query<{
      Id: number;
      Status: string;
    }>('SELECT Id, Status FROM mail.Message WHERE PublicId = @publicId;');
    expect(message.recordset).toHaveLength(1);
    expect(message.recordset[0].Status).toBe('PENDING');
    const messageId = message.recordset[0].Id;

    const recipientRequest = pool.request();
    recipientRequest.input('messageId', sql.BigInt, messageId);
    const recipients = await recipientRequest.query<{
      Kind: string;
      Email: string;
    }>(
      'SELECT Kind, Email FROM mail.MessageRecipient WHERE MessageId = @messageId;',
    );
    expect(recipients.recordset).toEqual(
      expect.arrayContaining([
        { Kind: 'TO', Email: 'client@example.com' },
        { Kind: 'CC', Email: 'copie@example.com' },
      ]),
    );

    const attachmentRequest = pool.request();
    attachmentRequest.input('messageId', sql.BigInt, messageId);
    const attachments = await attachmentRequest.query<{ FileName: string }>(
      'SELECT FileName FROM mail.MessageAttachment WHERE MessageId = @messageId;',
    );
    expect(attachments.recordset).toEqual([{ FileName: 'piece.pdf' }]);
  });

  it("deux send paralleles avec la meme cle d'idempotence ne creent qu'un seul message", async () => {
    const key = `cle-parallele-${randomUUID()}`;
    const request = {
      category: 'TRANSACTIONAL' as const,
      sourceModule: 'it-test',
      idempotencyKey: key,
      to: [{ address: 'parallele@example.com' }],
      subject: 'Sujet parallele',
      text: 'Corps parallele',
      createdBy: 'it-test',
    };

    const [first, second] = await Promise.all([
      service.send(request),
      service.send(request),
    ]);

    expect(first.publicId.toLowerCase()).toBe(second.publicId.toLowerCase());

    const countRequest = pool.request();
    countRequest.input('key', sql.NVarChar(100), key);
    const count = await countRequest.query<{ Total: number }>(
      'SELECT COUNT(*) AS Total FROM mail.Message WHERE IdempotencyKey = @key;',
    );
    expect(count.recordset[0].Total).toBe(1);
  });

  it('sendBatch de 3000 destinataires s-enregistre en moins de 10 secondes', async () => {
    const recipients = Array.from({ length: 3000 }, (_, index) => ({
      address: `destinataire${index}@example.com`,
    }));

    const start = Date.now();
    const result = await service.sendBatch({
      label: 'Campagne de test',
      sourceModule: 'it-test',
      subject: 'Sujet de campagne',
      text: 'Corps de campagne',
      attachments: [
        {
          fileName: 'brochure.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('contenu-brochure'),
        },
      ],
      recipients,
      createdBy: 'it-test',
    });
    const durationMs = Date.now() - start;

    // Preuve demandee par le guide : duree mesuree du sendBatch de 3000 destinataires.
    console.log(`sendBatch de 3000 destinataires : ${durationMs} ms`);
    expect(durationMs).toBeLessThan(10_000);
    expect(result.total).toBe(3000);
    expect(result.suppressed).toBe(0);

    const attachmentCountRequest = pool.request();
    attachmentCountRequest.input(
      'publicId',
      sql.UniqueIdentifier,
      result.publicId,
    );
    const attachmentCount = await attachmentCountRequest.query<{
      Total: number;
    }>(`
        SELECT COUNT(*) AS Total
        FROM mail.MessageAttachment ma
        INNER JOIN mail.Message m ON m.Id = ma.MessageId
        INNER JOIN mail.MailBatch b ON b.Id = m.BatchId
        WHERE b.PublicId = @publicId;
      `);
    expect(attachmentCount.recordset[0].Total).toBe(3000);
  }, 30_000);
});
