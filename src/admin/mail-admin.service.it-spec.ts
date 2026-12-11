import * as sql from 'mssql';
import { connectItDatabase } from '../../test/it-database.js';
import { AccountRepository } from '../accounts/account.repository.js';
import type { InsertProviderAccountRow } from '../accounts/account.repository.js';
import { AccountService } from '../accounts/account.service.js';
import { ConfigCache } from '../config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { runMailMigrations } from '../migrations/migration-runner.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import { SecretCipher } from '../secrets/secret-cipher.js';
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

    admin = new MailAdminService(
      accountService,
      accountRepository,
      policyRepository,
      database,
      transportRegistry,
      new ConfigCache(policyRepository, accountService),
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
});
