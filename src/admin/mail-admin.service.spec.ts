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
import { ConfigCache } from '../dispatch/config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import type { MailDispatcher } from '../dispatch/mail-dispatcher.js';
import type {
  BatchRepository,
  MailBatchRow,
  MessageStatusCounts,
} from '../messages/batch.repository.js';
import type {
  MessageDetail,
  MessageListFilter,
  MessageListRow,
} from '../messages/message.types.js';
import type { MessageRepository } from '../messages/message.repository.js';
import type { Page, PageResult } from '../pagination.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import type {
  RoutingPolicyMemberRow,
  RoutingPolicyRow,
} from '../policy/policy.types.js';
import type {
  SuppressionListFilter,
  SuppressionRepository,
  SuppressionRow,
} from '../messages/suppression.repository.js';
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

  update(
    policyId: number,
    input: {
      maxAttempts: number;
      retryDelaysSeconds: string;
      retryOnAmbiguous: boolean;
      bulkRateSharePercent: number;
    },
  ): Promise<void> {
    if (this.policy && this.policy.Id === policyId) {
      this.policy = {
        ...this.policy,
        MaxAttempts: input.maxAttempts,
        RetryDelaysSeconds: input.retryDelaysSeconds,
        RetryOnAmbiguous: input.retryOnAmbiguous,
        BulkRateSharePercent: input.bulkRateSharePercent,
      };
    }
    return Promise.resolve();
  }
}

class FakeMessageRepository {
  retryCalls: string[] = [];
  cancelCalls: Array<{ publicId: string; actor: string }> = [];
  retryableIds = new Set<string>();
  cancellableIds = new Set<string>();
  details = new Map<string, MessageDetail>();
  listResult: PageResult<MessageListRow> = {
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
  };
  lastListFilter: MessageListFilter | undefined;

  list(filter: MessageListFilter): Promise<PageResult<MessageListRow>> {
    this.lastListFilter = filter;
    return Promise.resolve(this.listResult);
  }

  findDetailByPublicId(publicId: string): Promise<MessageDetail | null> {
    return Promise.resolve(this.details.get(publicId) ?? null);
  }

  retry(_tx: unknown, publicId: string): Promise<number> {
    this.retryCalls.push(publicId);
    return Promise.resolve(this.retryableIds.has(publicId) ? 1 : 0);
  }

  cancel(_tx: unknown, publicId: string, actor: string): Promise<number> {
    this.cancelCalls.push({ publicId, actor });
    return Promise.resolve(this.cancellableIds.has(publicId) ? 1 : 0);
  }
}

class FakeBatchRepository {
  batches = new Map<string, MailBatchRow>();
  counts = new Map<number, MessageStatusCounts>();
  cancelCalls: Array<{ batchId: number; actor: string }> = [];

  list(page: Page): Promise<PageResult<MailBatchRow>> {
    return Promise.resolve({
      items: [...this.batches.values()],
      total: this.batches.size,
      page: page.page,
      pageSize: 50,
    });
  }

  findByPublicId(publicId: string): Promise<MailBatchRow | null> {
    return Promise.resolve(this.batches.get(publicId) ?? null);
  }

  countsByStatus(batchId: number): Promise<MessageStatusCounts> {
    return Promise.resolve(this.counts.get(batchId) ?? {});
  }

  cancel(_tx: unknown, batchId: number, actor: string): Promise<void> {
    this.cancelCalls.push({ batchId, actor });
    return Promise.resolve();
  }
}

class FakeSuppressionRepository {
  rows = new Map<number, SuppressionRow>();
  private nextId = 1;
  removeCalls: Array<{ id: number; actor: string }> = [];

  findByEmail(email: string): Promise<SuppressionRow | null> {
    for (const row of this.rows.values()) {
      if (row.Email === email) {
        return Promise.resolve(row);
      }
    }
    return Promise.resolve(null);
  }

  list(
    _filter: SuppressionListFilter,
    page: Page,
  ): Promise<PageResult<SuppressionRow>> {
    return Promise.resolve({
      items: [...this.rows.values()],
      total: this.rows.size,
      page: page.page,
      pageSize: 50,
    });
  }

  insertManual(
    email: string,
    comment: string | null,
    actor: string,
  ): Promise<number> {
    const id = this.nextId++;
    this.rows.set(id, {
      Id: id,
      Email: email,
      Reason: 'MANUAL',
      Comment: comment,
      SourceMessageId: null,
      ExpiresAt: null,
      CreatedAt: new Date(),
      CreatedBy: actor,
    });
    return Promise.resolve(id);
  }

  remove(id: number, actor: string): Promise<number> {
    this.removeCalls.push({ id, actor });
    if (!this.rows.has(id)) {
      return Promise.resolve(0);
    }
    this.rows.delete(id);
    return Promise.resolve(1);
  }
}

class FakeMailDispatcher {
  wakeCalls = 0;

  wake(): void {
    this.wakeCalls += 1;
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
  messageRepository: FakeMessageRepository;
  batchRepository: FakeBatchRepository;
  suppressionRepository: FakeSuppressionRepository;
  dispatcher: FakeMailDispatcher;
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
  const messageRepository = new FakeMessageRepository();
  const batchRepository = new FakeBatchRepository();
  const suppressionRepository = new FakeSuppressionRepository();
  const dispatcher = new FakeMailDispatcher();

  const admin = new MailAdminService(
    accountService,
    accountRepository as unknown as AccountRepository,
    policyRepository as unknown as PolicyRepository,
    new FakeMailDatabase() as unknown as MailDatabase,
    transportRegistry,
    configCache,
    messageRepository as unknown as MessageRepository,
    batchRepository as unknown as BatchRepository,
    suppressionRepository as unknown as SuppressionRepository,
    dispatcher as unknown as MailDispatcher,
    options,
  );

  return {
    admin,
    accountRepository,
    policyRepository,
    transport,
    configCache,
    accountService,
    messageRepository,
    batchRepository,
    suppressionRepository,
    dispatcher,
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

describe('MailAdminService.listAccounts / getAccount', () => {
  it('marque isActive uniquement sur le compte actif', async () => {
    const { admin, accountService } = buildAdmin();
    const accountA = await accountService.create(
      {
        code: 'COMPTE_A',
        name: 'A',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'a@client.com',
      },
      'admin',
    );
    const accountB = await accountService.create(
      {
        code: 'COMPTE_B',
        name: 'B',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'b@client.com',
      },
      'admin',
    );
    await admin.activateAccount(
      accountA.id,
      { acknowledgeUntested: true },
      'admin',
    );

    const accounts = await admin.listAccounts();

    expect(accounts.find((a) => a.id === accountA.id)?.isActive).toBe(true);
    expect(accounts.find((a) => a.id === accountB.id)?.isActive).toBe(false);

    const fetchedB = await admin.getAccount(accountB.id);
    expect(fetchedB.isActive).toBe(false);
  });
});

describe('MailAdminService.setAccountEnabled', () => {
  it('refuse de desactiver le compte actif', async () => {
    const { admin, accountService } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'ACTIF_2',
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

    await expect(
      admin.setAccountEnabled(account.id, false, 'admin'),
    ).rejects.toMatchObject({ code: 'mail.ACCOUNT_DISABLED' });
  });

  it('autorise de desactiver un compte non actif', async () => {
    const { admin, accountService } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'INACTIF',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    const updated = await admin.setAccountEnabled(account.id, false, 'admin');

    expect(updated.isEnabled).toBe(false);
  });
});

describe('MailAdminService.getPolicy / updatePolicy', () => {
  it('renvoie la politique active', async () => {
    const { admin } = buildAdmin();

    const policy = await admin.getPolicy();

    expect(policy.maxAttempts).toBe(5);
    expect(policy.bulkRateSharePercent).toBe(80);
  });

  it('met a jour la politique et invalide le cache de configuration', async () => {
    const { admin, policyRepository } = buildAdmin();

    const updated = await admin.updatePolicy(
      {
        maxAttempts: 3,
        retryDelaysSeconds: [30, 60],
        retryOnAmbiguous: false,
        bulkRateSharePercent: 50,
      },
      'admin',
    );

    expect(updated.maxAttempts).toBe(3);
    expect(updated.bulkRateSharePercent).toBe(50);
    expect(policyRepository.policy?.MaxAttempts).toBe(3);
  });

  it('refuse une valeur hors bornes sans toucher au depot', async () => {
    const { admin, policyRepository } = buildAdmin();

    await expect(
      admin.updatePolicy(
        {
          maxAttempts: 25,
          retryDelaysSeconds: [30],
          retryOnAmbiguous: false,
          bulkRateSharePercent: 50,
        },
        'admin',
      ),
    ).rejects.toMatchObject({ code: 'mail.INVALID_REQUEST' });
    expect(policyRepository.policy?.MaxAttempts).toBe(5);
  });
});

describe('MailAdminService.listMessages / getMessage', () => {
  it('normalise l-adresse destinataire du filtre', async () => {
    const { admin, messageRepository } = buildAdmin();

    await admin.listMessages(
      { recipientEmail: '  Destinataire@Client.COM ' },
      { page: 1 },
    );

    expect(messageRepository.lastListFilter?.recipientEmail).toBe(
      'destinataire@client.com',
    );
  });

  it('leve mail.MESSAGE_NOT_FOUND quand le message est introuvable', async () => {
    const { admin } = buildAdmin();

    await expect(admin.getMessage('inconnu')).rejects.toMatchObject({
      code: 'mail.MESSAGE_NOT_FOUND',
    });
  });
});

describe('MailAdminService.retryMessage', () => {
  it('relance le message et reveille le dispatcher', async () => {
    const { admin, messageRepository, dispatcher } = buildAdmin();
    messageRepository.retryableIds.add('msg-1');

    await admin.retryMessage('msg-1', 'admin');

    expect(dispatcher.wakeCalls).toBe(1);
  });

  it('leve mail.MESSAGE_NOT_RETRYABLE sinon', async () => {
    const { admin, dispatcher } = buildAdmin();

    await expect(
      admin.retryMessage('msg-inconnu', 'admin'),
    ).rejects.toMatchObject({ code: 'mail.MESSAGE_NOT_RETRYABLE' });
    expect(dispatcher.wakeCalls).toBe(0);
  });
});

describe('MailAdminService.cancelMessage', () => {
  it('annule un message en attente', async () => {
    const { admin, messageRepository } = buildAdmin();
    messageRepository.cancellableIds.add('msg-2');

    await admin.cancelMessage('msg-2', 'admin');

    expect(messageRepository.cancelCalls).toEqual([
      { publicId: 'msg-2', actor: 'admin' },
    ]);
  });

  it('leve mail.MESSAGE_NOT_FOUND sinon', async () => {
    const { admin } = buildAdmin();

    await expect(
      admin.cancelMessage('msg-inconnu', 'admin'),
    ).rejects.toMatchObject({ code: 'mail.MESSAGE_NOT_FOUND' });
  });
});

describe('MailAdminService.listBatches / getBatch', () => {
  function buildBatch(overrides: Partial<MailBatchRow> = {}): MailBatchRow {
    return {
      Id: 1,
      PublicId: 'batch-1',
      Label: 'Campagne',
      Category: 'BULK',
      SourceModule: 'test',
      SourceReference: null,
      TotalCount: 100,
      Status: 'IN_PROGRESS',
      CreatedAt: new Date(),
      CreatedBy: 'admin',
      CompletedAt: null,
      CancelledAt: null,
      CancelledBy: null,
      ...overrides,
    };
  }

  it('calcule le nombre par statut et l-heure de fin estimee', async () => {
    const {
      admin,
      batchRepository,
      accountService,
      accountRepository,
      policyRepository,
    } = buildAdmin();
    const account = await accountService.create(
      {
        code: 'BULK_ACCOUNT',
        name: 'Bulk',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    const accountRow = accountRepository.rows.find(
      (row) => row.Id === account.id,
    );
    if (accountRow) {
      accountRow.MaxMessagesPerMinute = 60;
    }
    policyRepository.members.set(1, {
      PolicyId: 1,
      ProviderAccountId: account.id,
      Priority: 1,
      Weight: 100,
      IsEnabled: true,
    });
    batchRepository.batches.set('batch-1', buildBatch());
    batchRepository.counts.set(1, { PENDING: 24, SENT: 76 });

    const batch = await admin.getBatch('batch-1');

    expect(batch.counts).toEqual({ PENDING: 24, SENT: 76 });
    expect(batch.estimatedCompletionAt).not.toBeNull();
    const minutesAhead =
      ((batch.estimatedCompletionAt as Date).getTime() - Date.now()) / 60_000;
    expect(minutesAhead).toBeGreaterThan(0.3);
    expect(minutesAhead).toBeLessThan(1);
  });

  it('renvoie une heure de fin nulle sans limite de debit sur le compte actif', async () => {
    const { admin, batchRepository } = buildAdmin();
    batchRepository.batches.set('batch-2', buildBatch({ PublicId: 'batch-2' }));
    batchRepository.counts.set(1, { PENDING: 10 });

    const batch = await admin.getBatch('batch-2');

    expect(batch.estimatedCompletionAt).toBeNull();
  });

  it('leve mail.BATCH_NOT_FOUND pour un identifiant inconnu', async () => {
    const { admin } = buildAdmin();

    await expect(admin.getBatch('inconnu')).rejects.toMatchObject({
      code: 'mail.BATCH_NOT_FOUND',
    });
  });

  it('annule l-envoi groupe', async () => {
    const { admin, batchRepository } = buildAdmin();
    batchRepository.batches.set('batch-3', buildBatch({ PublicId: 'batch-3' }));

    await admin.cancelBatch('batch-3', 'admin');

    expect(batchRepository.cancelCalls).toEqual([
      { batchId: 1, actor: 'admin' },
    ]);
  });
});

describe('MailAdminService.listSuppressions / addSuppression / removeSuppression', () => {
  it('normalise l-adresse du filtre de liste', async () => {
    const { admin, suppressionRepository } = buildAdmin();
    const listSpy = jest.spyOn(suppressionRepository, 'list');

    await admin.listSuppressions(
      { email: '  Bounce@Client.COM ' },
      { page: 1 },
    );

    expect(listSpy).toHaveBeenCalledWith(
      { email: 'bounce@client.com' },
      { page: 1 },
    );
  });

  it('ajoute une suppression normalisee', async () => {
    const { admin } = buildAdmin();

    const created = await admin.addSuppression(
      { email: '  Bounce@Client.COM ', comment: 'rejet manuel' },
      'admin',
    );

    expect(created.Email).toBe('bounce@client.com');
    expect(created.Reason).toBe('MANUAL');
  });

  it('leve mail.SUPPRESSION_EXISTS pour un doublon', async () => {
    const { admin } = buildAdmin();
    await admin.addSuppression({ email: 'bounce@client.com' }, 'admin');

    await expect(
      admin.addSuppression({ email: 'bounce@client.com' }, 'admin'),
    ).rejects.toMatchObject({ code: 'mail.SUPPRESSION_EXISTS' });
  });

  it('leve mail.INVALID_REQUEST pour une adresse invalide', async () => {
    const { admin } = buildAdmin();

    await expect(
      admin.addSuppression({ email: 'pas-une-adresse' }, 'admin'),
    ).rejects.toMatchObject({ code: 'mail.INVALID_REQUEST' });
  });

  it('supprime une suppression existante', async () => {
    const { admin } = buildAdmin();
    const created = await admin.addSuppression(
      { email: 'bounce2@client.com' },
      'admin',
    );

    await admin.removeSuppression(created.Id, 'admin');

    await expect(
      admin.removeSuppression(created.Id, 'admin'),
    ).rejects.toMatchObject({ code: 'mail.SUPPRESSION_NOT_FOUND' });
  });
});
