import { SecretCipher } from '../secrets/secret-cipher.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import {
  AccountRepository,
  type AccountSecret,
  type InsertProviderAccountRow,
} from '../accounts/account.repository.js';
import { AccountService } from '../accounts/account.service.js';
import type {
  AccountHealthStatus,
  ProviderAccountListRow,
} from '../accounts/account.types.js';
import { ConfigCache } from '../config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import type {
  RoutingPolicyMemberRow,
  RoutingPolicyRow,
} from '../policy/policy.types.js';
import {
  TransportRegistry,
  type RegisterableMailTransport,
} from '../transports/transport.registry.js';
import type {
  OutboundMail,
  SendOutcome,
} from '../transports/transport.types.js';
import { MailAdminService } from './mail-admin.service.js';

class FakeAccountRepository {
  rows: ProviderAccountListRow[] = [];
  secrets = new Map<number, AccountSecret>();
  healthCalls: Array<{
    id: number;
    healthStatus: AccountHealthStatus;
    lastError: string | null;
  }> = [];
  private nextId = 1;

  findAll(): Promise<ProviderAccountListRow[]> {
    return Promise.resolve(this.rows.map((row) => ({ ...row })));
  }

  findById(id: number): Promise<ProviderAccountListRow | null> {
    const row = this.rows.find((candidate) => candidate.Id === id);
    return Promise.resolve(row ? { ...row } : null);
  }

  findByCode(code: string): Promise<ProviderAccountListRow | null> {
    const row = this.rows.find((candidate) => candidate.Code === code);
    return Promise.resolve(row ? { ...row } : null);
  }

  findSecret(id: number): Promise<AccountSecret | null> {
    return Promise.resolve(this.secrets.get(id) ?? null);
  }

  insert(row: InsertProviderAccountRow): Promise<number> {
    const id = this.nextId++;
    this.rows.push({
      Id: id,
      Code: row.Code,
      Name: row.Name,
      ProviderType: row.ProviderType,
      Settings: row.Settings,
      SecretKeyVersion: row.SecretKeyVersion,
      SecretExpiresAt: row.SecretExpiresAt,
      FromAddress: row.FromAddress,
      FromName: row.FromName,
      ReplyToAddress: row.ReplyToAddress,
      MaxMessagesPerMinute: row.MaxMessagesPerMinute,
      MaxRecipientsPerDay: row.MaxRecipientsPerDay,
      MaxMessageSizeKb: row.MaxMessageSizeKb,
      IsEnabled: true,
      HealthStatus: 'UNTESTED',
      LastTestAt: null,
      LastTestBy: null,
      LastError: null,
      LastErrorAt: null,
      CreatedAt: new Date(),
      CreatedBy: row.CreatedBy,
      UpdatedAt: null,
      UpdatedBy: null,
      RowVersion: Buffer.alloc(8),
    });
    if (row.SecretCipher && row.SecretKeyVersion !== null) {
      this.secrets.set(id, {
        SecretCipher: row.SecretCipher,
        SecretKeyVersion: row.SecretKeyVersion,
      });
    }
    return Promise.resolve(id);
  }

  update(): Promise<number> {
    return Promise.resolve(0);
  }

  setEnabled(id: number, isEnabled: boolean): Promise<number> {
    const row = this.rows.find((candidate) => candidate.Id === id);
    if (!row) {
      return Promise.resolve(0);
    }
    row.IsEnabled = isEnabled;
    return Promise.resolve(1);
  }

  setHealth(
    id: number,
    healthStatus: AccountHealthStatus,
    _lastTestAt: Date,
    _lastTestBy: string,
    lastError: string | null,
  ): Promise<number> {
    const row = this.rows.find((candidate) => candidate.Id === id);
    if (!row) {
      return Promise.resolve(0);
    }
    row.HealthStatus = healthStatus;
    row.LastError = lastError;
    this.healthCalls.push({ id, healthStatus, lastError });
    return Promise.resolve(1);
  }

  forceHealthStatus(id: number, healthStatus: AccountHealthStatus): void {
    const row = this.rows.find((candidate) => candidate.Id === id);
    if (row) {
      row.HealthStatus = healthStatus;
    }
  }
}

class FakePolicyRepository {
  policy: RoutingPolicyRow | null = {
    Id: 1,
    Code: 'DEFAULT',
    Name: 'Politique par defaut',
    Strategy: 'ACTIVE_PROVIDER',
    Category: null,
    IsActive: true,
    MaxAttempts: 5,
    RetryDelaysSeconds: '60,300,900,3600',
    RetryOnAmbiguous: true,
    BulkRateSharePercent: 80,
  };
  members = new Map<number, RoutingPolicyMemberRow>();
  replaceCalls: Array<{ policyId: number; accountId: number; actor: string }> =
    [];

  getActivePolicy(): Promise<RoutingPolicyRow | null> {
    return Promise.resolve(this.policy);
  }

  getActiveMember(policyId: number): Promise<RoutingPolicyMemberRow | null> {
    return Promise.resolve(this.members.get(policyId) ?? null);
  }

  replaceMember(
    _tx: unknown,
    policyId: number,
    accountId: number,
    actor: string,
  ): Promise<void> {
    this.replaceCalls.push({ policyId, accountId, actor });
    this.members.set(policyId, {
      PolicyId: policyId,
      ProviderAccountId: accountId,
      Priority: 1,
      Weight: 100,
      IsEnabled: true,
    });
    return Promise.resolve();
  }
}

class FakeTransport implements RegisterableMailTransport {
  readonly type = 'SMTP';
  verifyOutcome: SendOutcome = { status: 'ACCEPTED', rejectedRecipients: [] };
  sendOutcome: SendOutcome = { status: 'ACCEPTED', rejectedRecipients: [] };
  releasedAccountIds: number[] = [];
  sentMail: OutboundMail | undefined;

  verify(): Promise<SendOutcome> {
    return Promise.resolve(this.verifyOutcome);
  }

  send(mail: OutboundMail): Promise<SendOutcome> {
    this.sentMail = mail;
    return Promise.resolve(this.sendOutcome);
  }

  release(accountId: number): Promise<void> {
    this.releasedAccountIds.push(accountId);
    return Promise.resolve();
  }

  releaseAll(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeMailDatabase {
  transaction<T>(work: (tx: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
}

const SECRET_KEY = Buffer.alloc(32, 1);

function buildAdmin(
  environment: 'production' | 'non-production' = 'non-production',
): {
  admin: MailAdminService;
  accountRepository: FakeAccountRepository;
  policyRepository: FakePolicyRepository;
  transport: FakeTransport;
  configCache: ConfigCache;
  accountService: AccountService;
} {
  const accountRepository = new FakeAccountRepository();
  const secretCipher = new SecretCipher({
    secretKeys: new Map([[1, SECRET_KEY]]),
    activeSecretKeyVersion: 1,
  } as ResolvedMailOptions);
  const options = {
    environment,
    redirectAllTo: ['test-hors-production@example.com'],
  } as ResolvedMailOptions;
  const accountService = new AccountService(
    accountRepository as unknown as AccountRepository,
    secretCipher,
    options,
  );
  const policyRepository = new FakePolicyRepository();
  const transport = new FakeTransport();
  const transportRegistry = new TransportRegistry();
  transportRegistry.register(transport);
  const configCache = new ConfigCache(
    policyRepository as unknown as PolicyRepository,
    accountService,
  );

  const admin = new MailAdminService(
    accountService,
    accountRepository as unknown as AccountRepository,
    policyRepository as unknown as PolicyRepository,
    new FakeMailDatabase() as unknown as MailDatabase,
    transportRegistry,
    configCache,
    options,
  );

  return {
    admin,
    accountRepository,
    policyRepository,
    transport,
    configCache,
    accountService,
  };
}

function smtpSettings(): Record<string, unknown> {
  return {
    host: 'smtp.hebergeur.com',
    port: 587,
    security: 'STARTTLS',
    authType: 'NONE',
  };
}

describe('MailAdminService.testAccount', () => {
  it('enregistre OK et redirige les destinataires hors production', async () => {
    const { admin, accountService, transport, accountRepository } =
      buildAdmin('non-production');
    const account = await accountService.create(
      {
        code: 'SMTP1',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    const outcome = await admin.testAccount(
      account.id,
      'destinataire-reel@client.com',
      'admin',
    );

    expect(outcome.status).toBe('ACCEPTED');
    expect(transport.sentMail?.to).toEqual([
      { address: 'test-hors-production@example.com' },
    ]);
    expect(transport.sentMail?.subject).toBe("Test du compte d'envoi SMTP1");
    expect(accountRepository.healthCalls).toEqual([
      { id: account.id, healthStatus: 'OK', lastError: null },
    ]);
    expect(transport.releasedAccountIds).toEqual([account.id]);
  });

  it('envoie au destinataire demande en production', async () => {
    const { admin, accountService, transport } = buildAdmin('production');
    const account = await accountService.create(
      {
        code: 'SMTP2',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    await admin.testAccount(
      account.id,
      'destinataire-reel@client.com',
      'admin',
    );

    expect(transport.sentMail?.to).toEqual([
      { address: 'destinataire-reel@client.com' },
    ]);
  });

  it('enregistre ERROR quand le resultat est en classe AUTH', async () => {
    const { admin, accountService, transport, accountRepository } =
      buildAdmin();
    const account = await accountService.create(
      {
        code: 'SMTP3',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    transport.sendOutcome = {
      status: 'FAILED',
      errorClass: 'AUTH',
      message: 'Authentification refusee.',
    };

    const outcome = await admin.testAccount(
      account.id,
      'to@client.com',
      'admin',
    );

    expect(outcome.status).toBe('FAILED');
    expect(accountRepository.healthCalls).toEqual([
      {
        id: account.id,
        healthStatus: 'ERROR',
        lastError: 'Authentification refusee.',
      },
    ]);
  });

  it('enregistre ERROR directement si verify echoue en AUTH, sans appeler send', async () => {
    const { admin, accountService, transport, accountRepository } =
      buildAdmin();
    const account = await accountService.create(
      {
        code: 'SMTP4',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    transport.verifyOutcome = {
      status: 'FAILED',
      errorClass: 'AUTH',
      message: 'Jeton invalide.',
    };

    const outcome = await admin.testAccount(
      account.id,
      'to@client.com',
      'admin',
    );

    expect(outcome.status).toBe('FAILED');
    expect(transport.sentMail).toBeUndefined();
    expect(accountRepository.healthCalls).toEqual([
      { id: account.id, healthStatus: 'ERROR', lastError: 'Jeton invalide.' },
    ]);
  });

  it("laisse HealthStatus inchange pour une classe d'erreur autre que AUTH", async () => {
    const { admin, accountService, transport, accountRepository } =
      buildAdmin();
    const account = await accountService.create(
      {
        code: 'SMTP5',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    accountRepository.forceHealthStatus(account.id, 'OK');
    transport.sendOutcome = {
      status: 'FAILED',
      errorClass: 'TRANSIENT',
      message: 'Serveur momentanement indisponible.',
    };

    await admin.testAccount(account.id, 'to@client.com', 'admin');

    expect(accountRepository.healthCalls).toEqual([
      {
        id: account.id,
        healthStatus: 'OK',
        lastError: 'Serveur momentanement indisponible.',
      },
    ]);
  });
});

describe('MailAdminService.activateAccount', () => {
  it('leve mail.ACCOUNT_NOT_FOUND pour un identifiant inconnu', async () => {
    const { admin } = buildAdmin();

    await expect(
      admin.activateAccount(404, { acknowledgeUntested: false }, 'admin'),
    ).rejects.toMatchObject({ code: 'mail.ACCOUNT_NOT_FOUND' });
  });

  it('leve mail.ACCOUNT_DISABLED pour un compte desactive', async () => {
    const { admin, accountService } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'DESACTIVE',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    await accountService.setEnabled(account.id, false, 'admin');

    await expect(
      admin.activateAccount(account.id, { acknowledgeUntested: true }, 'admin'),
    ).rejects.toMatchObject({ code: 'mail.ACCOUNT_DISABLED' });
  });

  it('leve mail.ACCOUNT_UNTESTED sans acquittement', async () => {
    const { admin, accountService } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'NON_TESTE',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    await expect(
      admin.activateAccount(
        account.id,
        { acknowledgeUntested: false },
        'admin',
      ),
    ).rejects.toMatchObject({ code: 'mail.ACCOUNT_UNTESTED' });
  });

  it('active un compte non teste avec acknowledgeUntested', async () => {
    const { admin, accountService, policyRepository, transport } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'ACQUITTE',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    await admin.activateAccount(
      account.id,
      { acknowledgeUntested: true },
      'admin',
    );

    expect(policyRepository.replaceCalls).toEqual([
      { policyId: 1, accountId: account.id, actor: 'admin' },
    ]);
    expect(transport.releasedAccountIds).toEqual([account.id]);
  });

  it('active un compte OK et remplace le membre de la politique DEFAULT', async () => {
    const { admin, accountService, accountRepository, policyRepository } =
      buildAdmin();
    const account = await accountService.create(
      {
        code: 'OK_COMPTE',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    accountRepository.forceHealthStatus(account.id, 'OK');

    await admin.activateAccount(
      account.id,
      { acknowledgeUntested: false },
      'admin',
    );

    expect(policyRepository.members.get(1)?.ProviderAccountId).toBe(account.id);
  });
});

describe('MailAdminService.getActiveAccount', () => {
  it("renvoie null quand aucun membre n'est actif", async () => {
    const { admin } = buildAdmin();

    await expect(admin.getActiveAccount()).resolves.toBeNull();
  });

  it('renvoie le compte actif de la politique DEFAULT', async () => {
    const { admin, accountService } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'ACTIF',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    await admin.activateAccount(
      account.id,
      { acknowledgeUntested: true },
      'admin',
    );

    const active = await admin.getActiveAccount();

    expect(active?.id).toBe(account.id);
  });
});
