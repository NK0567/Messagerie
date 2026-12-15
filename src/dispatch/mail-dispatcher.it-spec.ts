import { execSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sql from 'mssql';
import { connectItDatabase } from '../../test/it-database.js';
import { AccountRepository } from '../accounts/account.repository.js';
import type { InsertProviderAccountRow } from '../accounts/account.repository.js';
import { AccountService } from '../accounts/account.service.js';
import { MailAdminService } from '../admin/mail-admin.service.js';
import { AlertNotifier } from '../alerts/alert-notifier.js';
import { ConfigCache } from './config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import type {
  MailAlert,
  MailWorkerOptions,
  ResolvedMailOptions,
} from '../mail-options.js';
import { MailService } from '../messages/mail.service.js';
import { BatchRepository } from '../messages/batch.repository.js';
import { MessageRepository } from '../messages/message.repository.js';
import { runMailMigrations } from '../migrations/migration-runner.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import { RoutingService } from './routing.service.js';
import { SecretCipher } from '../secrets/secret-cipher.js';
import { DiskAttachmentStorage } from '../storage/disk-attachment-storage.js';
import { SuppressionRepository } from '../messages/suppression.repository.js';
import { SmtpTransport } from '../transports/smtp.transport.js';
import { TransportRegistry } from '../transports/transport.registry.js';
import { AttemptRepository } from './attempt.repository.js';
import { MailDispatcher } from './mail-dispatcher.js';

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
  secretKeys: new Map([[1, Buffer.alloc(32, 9)]]),
  activeSecretKeyVersion: 1,
} as ResolvedMailOptions);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function settingsJson(): string {
  return JSON.stringify({
    host: SMTP_HOST,
    port: SMTP_PORT,
    security: 'NONE',
    authType: 'LOGIN',
    username: SMTP_USER,
    rejectUnauthorized: false,
    pool: { maxConnections: 10, maxMessages: 1000 },
    connectionTimeoutMs: 5000,
  });
}

async function clearMailpitInbox(): Promise<void> {
  await fetch(`${MAILPIT_API_BASE}/messages`, { method: 'DELETE' });
}

async function countMailpitMessages(): Promise<number> {
  const response = await fetch(`${MAILPIT_API_BASE}/messages?limit=500`);
  const body = (await response.json()) as { messages: unknown[] };
  return body.messages.length;
}

async function waitForMailpitReady(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(`${MAILPIT_API_BASE}/messages`);
      if (response.ok) {
        return;
      }
    } catch {
      // Mailpit n'est pas encore pret, on reessaie.
    }
    await sleep(500);
  }
  throw new Error('Mailpit ne repond pas apres redemarrage');
}

interface DispatchSystem {
  database: MailDatabase;
  accountRepository: AccountRepository;
  policyRepository: PolicyRepository;
  mailService: MailService;
  dispatcher: MailDispatcher;
}

function buildSystem(
  pool: sql.ConnectionPool,
  storageDir: string,
  workerOverrides: Partial<MailWorkerOptions>,
  onAlert?: (alert: MailAlert) => void,
): DispatchSystem {
  const options = {
    getPool: () => Promise.resolve(pool),
    storage: new DiskAttachmentStorage(storageDir),
    environment: 'non-production',
    redirectAllTo: ['test-hors-production@example.com'],
    onAlert,
    worker: {
      enabled: true,
      pollIntervalMs: 500,
      maxClaim: 500,
      concurrency: 4,
      lockSeconds: 120,
      ...workerOverrides,
    },
  } as unknown as ResolvedMailOptions;

  const database = new MailDatabase(options);
  const accountRepository = new AccountRepository(database);
  const accountService = new AccountService(
    accountRepository,
    secretCipher,
    options,
  );
  const policyRepository = new PolicyRepository(database);
  const configCache = new ConfigCache(policyRepository, accountService);
  const messageRepository = new MessageRepository(database);
  const batchRepository = new BatchRepository(database);
  const attemptRepository = new AttemptRepository(database);
  const suppressionRepository = new SuppressionRepository(database);
  const transportRegistry = new TransportRegistry();
  transportRegistry.register(new SmtpTransport());
  const routingService = new RoutingService();
  const alertNotifier = new AlertNotifier(options);

  const dispatcher = new MailDispatcher(
    database,
    configCache,
    routingService,
    messageRepository,
    attemptRepository,
    suppressionRepository,
    accountRepository,
    transportRegistry,
    alertNotifier,
    options,
  );

  const mailAdminService = new MailAdminService(
    accountService,
    accountRepository,
    policyRepository,
    database,
    transportRegistry,
    configCache,
    messageRepository,
    batchRepository,
    suppressionRepository,
    dispatcher,
    options,
  );

  const mailService = new MailService(
    messageRepository,
    suppressionRepository,
    mailAdminService,
    database,
    dispatcher,
    options,
  );

  return {
    database,
    accountRepository,
    policyRepository,
    mailService,
    dispatcher,
  };
}

async function createActiveAccount(
  system: DispatchSystem,
  code: string,
  limits: {
    maxMessagesPerMinute: number | null;
    maxRecipientsPerDay: number | null;
  },
): Promise<number> {
  const encrypted = secretCipher.encrypt(SMTP_PASSWORD);
  const row: InsertProviderAccountRow = {
    Code: code,
    Name: code,
    ProviderType: 'SMTP',
    Settings: settingsJson(),
    SecretCipher: encrypted.cipher,
    SecretKeyVersion: encrypted.keyVersion,
    SecretExpiresAt: null,
    FromAddress: 'noreply@example.com',
    FromName: null,
    ReplyToAddress: null,
    MaxMessagesPerMinute: limits.maxMessagesPerMinute,
    MaxRecipientsPerDay: limits.maxRecipientsPerDay,
    MaxMessageSizeKb: null,
    CreatedBy: 'test',
  };
  const accountId = await system.accountRepository.insert(row);

  const policy = await system.policyRepository.getActivePolicy();
  if (!policy) {
    throw new Error('Aucune politique active trouvee');
  }
  await system.database.transaction((tx) =>
    system.policyRepository.replaceMember(tx, policy.Id, accountId, 'test'),
  );

  return accountId;
}

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await sleep(intervalMs);
  }
  throw new Error('Condition non remplie avant expiration du delai');
}

async function messageStatus(
  pool: sql.ConnectionPool,
  publicId: string,
): Promise<string | undefined> {
  const request = pool.request();
  request.input('publicId', sql.UniqueIdentifier, publicId);
  const result = await request.query<{ Status: string }>(
    'SELECT Status FROM mail.Message WHERE PublicId = @publicId;',
  );
  return result.recordset[0]?.Status;
}

async function batchSentCount(
  pool: sql.ConnectionPool,
  batchPublicId: string,
): Promise<number> {
  const request = pool.request();
  request.input('publicId', sql.UniqueIdentifier, batchPublicId);
  const result = await request.query<{ Total: number }>(`
    SELECT COUNT(*) AS Total FROM mail.Message m
    JOIN mail.MailBatch b ON b.Id = m.BatchId
    WHERE b.PublicId = @publicId AND m.Status = 'SENT';
  `);
  return result.recordset[0].Total;
}

describe('MailDispatcher (integration)', () => {
  let pool: sql.ConnectionPool;
  let storageDir: string;

  beforeAll(async () => {
    pool = await connectItDatabase();
    await runMailMigrations(pool);
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mail-dispatch-it-'));
  });

  afterAll(async () => {
    await pool.close();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it("respecte la limite par minute et laisse passer un mail transactionnel pendant l'envoi groupe", async () => {
    await clearMailpitInbox();
    const system = buildSystem(pool, storageDir, {
      pollIntervalMs: 1000,
      maxClaim: 100,
    });
    await createActiveAccount(system, 'IT_DISPATCH_RATE', {
      maxMessagesPerMinute: 60,
      maxRecipientsPerDay: null,
    });

    const recipients = Array.from({ length: 120 }, (_, index) => ({
      address: `destinataire${index}@example.com`,
    }));
    const batch = await system.mailService.sendBatch({
      label: 'Campagne de test',
      sourceModule: 'it-test',
      subject: 'Sujet de campagne',
      text: 'Corps de campagne',
      recipients,
      createdBy: 'test',
    });

    system.dispatcher.start();

    await sleep(20_000);
    const transactionalStart = Date.now();
    const transactional = await system.mailService.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'it-test',
      to: [{ address: 'prioritaire@example.com' }],
      subject: 'Mail transactionnel',
      text: 'Urgent',
      createdBy: 'test',
    });

    await waitForCondition(
      async () =>
        (await messageStatus(pool, transactional.publicId)) === 'SENT',
      10_000,
      300,
    );
    const transactionalDurationMs = Date.now() - transactionalStart;

    await waitForCondition(
      async () => (await batchSentCount(pool, batch.publicId)) >= 120,
      180_000,
      2_000,
    );

    await system.dispatcher.stop();

    expect(transactionalDurationMs).toBeLessThan(10_000);
  }, 240_000);

  it('deux dispatchers sur la meme base envoient chaque message une seule fois', async () => {
    await clearMailpitInbox();
    const onAlert1 = jest.fn();
    const onAlert2 = jest.fn();
    const systemA = buildSystem(
      pool,
      storageDir,
      { pollIntervalMs: 300, maxClaim: 200 },
      onAlert1,
    );
    const systemB = buildSystem(
      pool,
      storageDir,
      { pollIntervalMs: 300, maxClaim: 200 },
      onAlert2,
    );
    await createActiveAccount(systemA, 'IT_DISPATCH_DUAL', {
      maxMessagesPerMinute: null,
      maxRecipientsPerDay: null,
    });

    const recipients = Array.from({ length: 200 }, (_, index) => ({
      address: `dual${index}@example.com`,
    }));
    const batch = await systemA.mailService.sendBatch({
      label: 'Campagne double dispatcher',
      sourceModule: 'it-test',
      subject: 'Sujet double dispatcher',
      text: 'Corps double dispatcher',
      recipients,
      createdBy: 'test',
    });

    systemA.dispatcher.start();
    systemB.dispatcher.start();

    await waitForCondition(
      async () => (await batchSentCount(pool, batch.publicId)) >= 200,
      120_000,
      1_000,
    );

    await Promise.all([systemA.dispatcher.stop(), systemB.dispatcher.stop()]);

    const total = await countMailpitMessages();
    expect(total).toBe(200);
  }, 180_000);

  it('recupere un message bloque apres expiration du verrou puis le renvoie', async () => {
    await clearMailpitInbox();
    // Verrou regle a 30s (guide) : la reprise des bloques ne tourne qu'une fois toutes les 30s au plus,
    // un verrou plus court expirerait avant que la reprise suivante ne soit due.
    const system = buildSystem(pool, storageDir, {
      pollIntervalMs: 500,
      maxClaim: 50,
      lockSeconds: 30,
    });
    const accountId = await createActiveAccount(system, 'IT_DISPATCH_STUCK', {
      maxMessagesPerMinute: null,
      maxRecipientsPerDay: null,
    });

    const sent = await system.mailService.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'it-test',
      to: [{ address: 'bloque@example.com' }],
      subject: 'Message qui va rester bloque',
      text: 'Corps',
      createdBy: 'test',
    });

    const attemptRepository = new AttemptRepository(system.database);
    const messageRow = await system.database.transaction(async (tx) => {
      const request = await system.database.request(tx);
      request.input('publicId', sql.UniqueIdentifier, sent.publicId);
      return request.query<{ Id: number }>(
        'SELECT Id FROM mail.Message WHERE PublicId = @publicId;',
      );
    });
    const messageId = messageRow.recordset[0].Id;

    await system.database.transaction(async (tx) => {
      const locked = await system.database.lock(
        tx,
        'productive-mail-dispatch',
        5000,
      );
      if (!locked) {
        throw new Error('verrou non obtenu');
      }
      await attemptRepository.claim(tx, {
        take: 1,
        workerId: 'worker-mort',
        lockSeconds: 30,
        accountId,
        bulk: false,
      });
    });

    expect(await messageStatus(pool, sent.publicId)).toBe('PROCESSING');

    await sleep(31_000);

    system.dispatcher.start();

    await waitForCondition(
      async () => {
        const request = pool.request();
        request.input('id', sql.BigInt, messageId);
        const result = await request.query<{
          Outcome: string;
          ErrorClass: string;
        }>(
          'SELECT TOP (1) Outcome, ErrorClass FROM mail.DeliveryAttempt WHERE MessageId = @id ORDER BY AttemptNo;',
        );
        return result.recordset[0]?.Outcome === 'AMBIGUOUS';
      },
      10_000,
      300,
    );

    await waitForCondition(
      async () => (await messageStatus(pool, sent.publicId)) === 'SENT',
      15_000,
      300,
    );

    await system.dispatcher.stop();
  }, 120_000);

  it('relance un message pendant que Mailpit est arrete puis le renvoie une fois redemarre', async () => {
    await clearMailpitInbox();
    const system = buildSystem(pool, storageDir, {
      pollIntervalMs: 500,
      maxClaim: 50,
    });
    await createActiveAccount(system, 'IT_DISPATCH_RETRY', {
      maxMessagesPerMinute: null,
      maxRecipientsPerDay: null,
    });

    const policy = await system.policyRepository.getActivePolicy();
    if (!policy) {
      throw new Error('Aucune politique active trouvee');
    }
    const originalDelays = policy.RetryDelaysSeconds;
    const testDelays = '5,10,15';
    const updateDelays = async (delays: string): Promise<void> => {
      const request = pool.request();
      request.input('delays', sql.VarChar(100), delays);
      request.input('id', sql.Int, policy.Id);
      await request.query(
        'UPDATE mail.RoutingPolicy SET RetryDelaysSeconds = @delays WHERE Id = @id;',
      );
    };
    await updateDelays(testDelays);

    try {
      execSync('docker compose stop mailpit', { cwd: process.cwd() });

      const sent = await system.mailService.send({
        category: 'TRANSACTIONAL',
        sourceModule: 'it-test',
        to: [{ address: 'relance@example.com' }],
        subject: 'Message a relancer',
        text: 'Corps',
        createdBy: 'test',
      });

      system.dispatcher.start();

      await waitForCondition(
        async () => (await messageStatus(pool, sent.publicId)) === 'PENDING',
        15_000,
        500,
      );

      execSync('docker compose start mailpit', { cwd: process.cwd() });
      await waitForMailpitReady();

      await waitForCondition(
        async () => (await messageStatus(pool, sent.publicId)) === 'SENT',
        30_000,
        500,
      );

      await system.dispatcher.stop();
    } finally {
      await updateDelays(originalDelays);
    }
  }, 90_000);
});
