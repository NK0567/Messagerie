import * as sql from 'mssql';
import { connectItDatabase } from '../../test/it-database.js';
import { AccountRepository } from '../accounts/account.repository.js';
import type { InsertProviderAccountRow } from '../accounts/account.repository.js';
import { AccountService } from '../accounts/account.service.js';
import { ConfigCache } from '../dispatch/config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import type { MailDispatcher } from '../dispatch/mail-dispatcher.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { runMailMigrations } from '../migrations/migration-runner.js';
import { BatchRepository } from '../messages/batch.repository.js';
import { MessageRepository } from '../messages/message.repository.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import { SecretCipher } from '../secrets/secret-cipher.js';
import { SuppressionRepository } from '../messages/suppression.repository.js';
import { SmtpTransport } from '../transports/smtp.transport.js';
import { TransportRegistry } from '../transports/transport.registry.js';
import { MailAdminService } from './mail-admin.service.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} manquant dans .env.it`);
  }
  return value;
}

process.loadEnvFile('.env.it');

const SMTP_HOST = requireEnv('MAIL_IT_SMTP_HOST');
const SMTP_PORT = Number(requireEnv('MAIL_IT_SMTP_PORT'));
const SMTP_USER = requireEnv('MAIL_IT_SMTP_USER');
const SMTP_PASSWORD = requireEnv('MAIL_IT_SMTP_PASSWORD');
const MAILPIT_API_BASE = `http://localhost:${requireEnv('MAIL_IT_MAILPIT_API_PORT')}/api/v1`;

const secretCipher = new SecretCipher({
  secretKeys: new Map([[1, Buffer.alloc(32, 7)]]),
  activeSecretKeyVersion: 1,
} as ResolvedMailOptions);

function settingsJson(): string {
  return JSON.stringify({
    host: SMTP_HOST,
    port: SMTP_PORT,
    security: 'NONE',
    authType: 'LOGIN',
    username: SMTP_USER,
    rejectUnauthorized: false,
    pool: { maxConnections: 2, maxMessages: 10 },
    connectionTimeoutMs: 5000,
  });
}

async function clearMailpitInbox(): Promise<void> {
  await fetch(`${MAILPIT_API_BASE}/messages`, { method: 'DELETE' });
}

async function findMailpitMessageBySubject(
  subject: string,
): Promise<{ ID: string } | undefined> {
  const response = await fetch(`${MAILPIT_API_BASE}/messages`);
  const body = (await response.json()) as {
    messages: Array<{ ID: string; Subject: string }>;
  };
  return body.messages.find((candidate) => candidate.Subject === subject);
}

describe('MailAdminService (integration)', () => {
  let pool: sql.ConnectionPool;
  let admin: MailAdminService;
  let accountRepository: AccountRepository;
  let configCache: ConfigCache;
  let accountOneId: number;
  let accountTwoId: number;

  beforeAll(async () => {
    pool = await connectItDatabase();
    await runMailMigrations(pool);

    const options = {
      getPool: () => Promise.resolve(pool),
      environment: 'non-production',
      redirectAllTo: ['test-hors-production@example.com'],
    } as ResolvedMailOptions;

    const database = new MailDatabase(options);
    accountRepository = new AccountRepository(database);
    const accountService = new AccountService(
      accountRepository,
      secretCipher,
      options,
    );
    const policyRepository = new PolicyRepository(database);
    const transportRegistry = new TransportRegistry();
    transportRegistry.register(new SmtpTransport());
    const fakeDispatcher = {
      wake: () => undefined,
    } as unknown as MailDispatcher;

    configCache = new ConfigCache(policyRepository, accountService);
    admin = new MailAdminService(
      accountService,
      accountRepository,
      policyRepository,
      database,
      transportRegistry,
      configCache,
      new MessageRepository(database),
      new BatchRepository(database),
      new SuppressionRepository(database),
      fakeDispatcher,
      options,
    );

    const encrypted = secretCipher.encrypt(SMTP_PASSWORD);
    const baseRow: Omit<InsertProviderAccountRow, 'Code' | 'CreatedBy'> = {
      Name: 'Compte de test',
      ProviderType: 'SMTP',
      Settings: settingsJson(),
      SecretCipher: encrypted.cipher,
      SecretKeyVersion: encrypted.keyVersion,
      SecretExpiresAt: null,
      FromAddress: 'noreply@example.com',
      FromName: null,
      ReplyToAddress: null,
      MaxMessagesPerMinute: null,
      MaxRecipientsPerDay: null,
      MaxMessageSizeKb: null,
    };
    accountOneId = await accountRepository.insert({
      ...baseRow,
      Code: 'IT_ADMIN_COMPTE_1',
      CreatedBy: 'test',
    });
    accountTwoId = await accountRepository.insert({
      ...baseRow,
      Code: 'IT_ADMIN_COMPTE_2',
      CreatedBy: 'test',
    });
  });

  afterAll(async () => {
    await pool.close();
  });

  it('teste le premier compte, l-active, puis bascule vers le second', async () => {
    await clearMailpitInbox();

    const outcome = await admin.testAccount(
      accountOneId,
      'destinataire@example.com',
      'test',
    );
    expect(outcome.status).toBe('ACCEPTED');

    const testMessage = await findMailpitMessageBySubject(
      "Test du compte d'envoi IT_ADMIN_COMPTE_1",
    );
    expect(testMessage).toBeDefined();

    await admin.activateAccount(
      accountOneId,
      { acknowledgeUntested: false },
      'test',
    );

    let activeAccount = await admin.getActiveAccount();
    expect(activeAccount?.id).toBe(accountOneId);

    let currentMembers = await pool
      .request()
      .query<{ ProviderAccountId: number }>(
        'SELECT ProviderAccountId FROM mail.RoutingPolicyMember;',
      );
    expect(currentMembers.recordset).toHaveLength(1);
    expect(currentMembers.recordset[0].ProviderAccountId).toBe(accountOneId);

    await admin.activateAccount(
      accountTwoId,
      { acknowledgeUntested: true },
      'test',
    );

    activeAccount = await admin.getActiveAccount();
    expect(activeAccount?.id).toBe(accountTwoId);

    currentMembers = await pool
      .request()
      .query<{ ProviderAccountId: number }>(
        'SELECT ProviderAccountId FROM mail.RoutingPolicyMember;',
      );
    expect(currentMembers.recordset).toHaveLength(1);
    expect(currentMembers.recordset[0].ProviderAccountId).toBe(accountTwoId);

    const history = await pool
      .request()
      .query<{ ProviderAccountId: number }>(
        'SELECT ProviderAccountId FROM mail.RoutingPolicyMemberHistory;',
      );
    expect(
      history.recordset.some((row) => row.ProviderAccountId === accountOneId),
    ).toBe(true);
  });

  it('liste les messages avec filtre de statut et pagination', async () => {
    const pendingResult = await pool.request().query<{ Id: number }>(`
      INSERT INTO mail.Message (Category, SourceModule, Subject, BodyText, Status, CreatedBy)
      OUTPUT INSERTED.Id
      VALUES ('TRANSACTIONAL', 'it-admin-test', 'Message en attente', 'Texte', 'PENDING', 'test');
    `);
    const failedResult = await pool.request().query<{ Id: number }>(`
      INSERT INTO mail.Message (Category, SourceModule, Subject, BodyText, Status, CreatedBy)
      OUTPUT INSERTED.Id
      VALUES ('TRANSACTIONAL', 'it-admin-test', 'Message en echec', 'Texte', 'FAILED', 'test');
    `);

    const pendingPage = await admin.listMessages(
      { status: 'PENDING', sourceModule: 'it-admin-test' },
      { page: 1 },
    );
    expect(pendingPage.total).toBe(1);
    expect(pendingPage.items[0].Subject).toBe('Message en attente');

    const failedPage = await admin.listMessages(
      { status: 'FAILED', sourceModule: 'it-admin-test' },
      { page: 1 },
    );
    expect(failedPage.total).toBe(1);
    expect(failedPage.items[0].Subject).toBe('Message en echec');

    await pool
      .request()
      .query(
        `DELETE FROM mail.Message WHERE Id IN (${pendingResult.recordset[0].Id}, ${failedResult.recordset[0].Id});`,
      );
  });

  it('relance un message en echec puis annule un message en attente', async () => {
    const failedResult = await pool.request().query<{
      Id: number;
      PublicId: string;
    }>(`
      INSERT INTO mail.Message (Category, SourceModule, Subject, BodyText, Status, CreatedBy)
      OUTPUT INSERTED.Id, INSERTED.PublicId
      VALUES ('TRANSACTIONAL', 'it-admin-retry', 'A relancer', 'Texte', 'FAILED', 'test');
    `);
    const failedPublicId = failedResult.recordset[0].PublicId;

    await admin.retryMessage(failedPublicId, 'test');
    const afterRetry = await admin.getMessage(failedPublicId);
    expect(afterRetry.message.Status).toBe('PENDING');
    expect(afterRetry.message.AttemptCount).toBe(0);

    await admin.cancelMessage(failedPublicId, 'test-annulation');
    const afterCancel = await admin.getMessage(failedPublicId);
    expect(afterCancel.message.Status).toBe('CANCELLED');
    expect(afterCancel.message.CancelledBy).toBe('test-annulation');

    await expect(
      admin.cancelMessage(failedPublicId, 'test'),
    ).rejects.toMatchObject({ code: 'mail.MESSAGE_NOT_FOUND' });

    await pool
      .request()
      .query(
        `DELETE FROM mail.Message WHERE Id = ${failedResult.recordset[0].Id};`,
      );
  });

  it('calcule les compteurs par statut et l-heure de fin estimee d-un envoi groupe', async () => {
    await pool
      .request()
      .query(
        `UPDATE mail.ProviderAccount SET MaxMessagesPerMinute = 60 WHERE Id = ${accountTwoId};`,
      );
    configCache.invalidate();
    const policy = await admin.getPolicy();

    const batchResult = await pool.request().query<{
      Id: number;
      PublicId: string;
    }>(`
      INSERT INTO mail.MailBatch (Label, SourceModule, TotalCount, CreatedBy)
      OUTPUT INSERTED.Id, INSERTED.PublicId
      VALUES ('Campagne IT', 'it-admin-batch', 3, 'test');
    `);
    const batchId = batchResult.recordset[0].Id;
    const batchPublicId = batchResult.recordset[0].PublicId;

    await pool.request().query(`
      INSERT INTO mail.Message (BatchId, Category, SourceModule, Subject, BodyText, Status, CreatedBy)
      VALUES
        (${batchId}, 'BULK', 'it-admin-batch', 'Envoi 1', 'Texte', 'SENT', 'test'),
        (${batchId}, 'BULK', 'it-admin-batch', 'Envoi 2', 'Texte', 'PENDING', 'test'),
        (${batchId}, 'BULK', 'it-admin-batch', 'Envoi 3', 'Texte', 'PENDING', 'test');
    `);

    const batch = await admin.getBatch(batchPublicId);
    expect(batch.counts).toEqual({ SENT: 1, PENDING: 2 });
    expect(batch.estimatedCompletionAt).not.toBeNull();

    const bulkRatePerMinute = 60 * (policy.bulkRateSharePercent / 100);
    const expectedMinutes = 2 / bulkRatePerMinute;
    const actualMinutes =
      ((batch.estimatedCompletionAt as Date).getTime() - Date.now()) / 60_000;
    expect(actualMinutes).toBeGreaterThan(expectedMinutes - 0.2);
    expect(actualMinutes).toBeLessThan(expectedMinutes + 0.2);

    const page = await admin.listBatches({ page: 1 });
    expect(page.items.some((item) => item.publicId === batchPublicId)).toBe(
      true,
    );

    await admin.cancelBatch(batchPublicId, 'test');
    const cancelled = await admin.getBatch(batchPublicId);
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.counts.CANCELLED).toBe(2);
    expect(cancelled.counts.SENT).toBe(1);

    await pool
      .request()
      .query(`DELETE FROM mail.Message WHERE BatchId = ${batchId};`);
    await pool
      .request()
      .query(`DELETE FROM mail.MailBatch WHERE Id = ${batchId};`);
  });

  it('ajoute, liste et retire une suppression', async () => {
    const created = await admin.addSuppression(
      { email: '  IT-Suppression@Example.COM ', comment: 'test it' },
      'test',
    );
    expect(created.Email).toBe('it-suppression@example.com');

    const page = await admin.listSuppressions(
      { email: 'it-suppression@example.com' },
      { page: 1 },
    );
    expect(page.total).toBe(1);

    await admin.removeSuppression(created.Id, 'test');
    await expect(
      admin.removeSuppression(created.Id, 'test'),
    ).rejects.toMatchObject({ code: 'mail.SUPPRESSION_NOT_FOUND' });
  });
});
