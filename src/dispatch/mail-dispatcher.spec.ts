import { AccountRepository } from '../accounts/account.repository.js';
import { AlertNotifier } from '../alerts/alert-notifier.js';
import type {
  AccountHealthStatus,
  ResolvedAccount,
} from '../accounts/account.types.js';
import {
  ConfigCache,
  type ActiveAccountState,
  type ConfigCacheValue,
} from './config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { MessageRepository } from '../messages/message.repository.js';
import type { MessageDecisionUpdate } from '../messages/message.repository.js';
import type {
  MessageForSend,
  MessageForSendRow,
} from '../messages/message.types.js';
import type { RoutingPolicy } from '../policy/policy.types.js';
import { RoutingService } from './routing.service.js';
import { SuppressionRepository } from '../messages/suppression.repository.js';
import { TransportRegistry } from '../transports/transport.registry.js';
import type {
  OutboundMail,
  SendOutcome,
} from '../transports/transport.types.js';
import {
  AttemptRepository,
  type AccountUsageRow,
  type ClaimedAttempt,
  type ClaimParams,
  type CompleteAttemptUpdate,
} from './attempt.repository.js';
import { MailDispatcher } from './mail-dispatcher.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_POLICY: RoutingPolicy = {
  id: 1,
  code: 'DEFAULT',
  name: 'Politique par defaut',
  strategy: 'ACTIVE_PROVIDER',
  category: null,
  isActive: true,
  maxAttempts: 5,
  retryDelaysSeconds: [60, 300, 900, 3600],
  retryOnAmbiguous: true,
  bulkRateSharePercent: 80,
};

const RESOLVED_ACCOUNT: ResolvedAccount = {
  id: 1,
  code: 'SMTP1',
  providerType: 'SMTP',
  settings: {} as never,
  fromAddress: 'noreply@example.com',
  fromName: null,
  replyToAddress: null,
  secret: 'secret',
};

const ACTIVE_ACCOUNT_STATE: ActiveAccountState = {
  account: RESOLVED_ACCOUNT,
  isEnabled: true,
  healthStatus: 'OK',
  maxMessagesPerMinute: null,
  maxRecipientsPerDay: null,
};

function buildMessageForSend(
  overrides: Partial<MessageForSendRow> = {},
): MessageForSend {
  return {
    message: {
      Id: 10,
      PublicId: 'msg-1',
      Subject: 'Sujet',
      BodyHtml: null,
      BodyText: 'Corps',
      ReplyToAddress: null,
      AttemptCount: 0,
      ...overrides,
    },
    recipients: [
      { Kind: 'TO', Email: 'client@example.com', DisplayName: null },
    ],
    attachments: [],
  };
}

class FakeMailDatabase {
  lockResult = true;

  transaction<T>(work: (tx: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }

  lock(): Promise<boolean> {
    return Promise.resolve(this.lockResult);
  }
}

class FakeConfigCache {
  value: ConfigCacheValue = { policy: null, account: null };
  invalidateCalls = 0;

  get(): Promise<ConfigCacheValue> {
    return Promise.resolve(this.value);
  }

  invalidate(): void {
    this.invalidateCalls += 1;
  }
}

class FakeMessageRepository {
  dueCount = 0;
  recoverStuckCalls: Array<{ retryOnAmbiguous: boolean; maxAttempts: number }> =
    [];
  messages = new Map<number, MessageForSend>();
  decisions: Array<{ messageId: number; update: MessageDecisionUpdate }> = [];
  findForSend = (id: number): Promise<MessageForSend | null> => {
    return Promise.resolve(this.messages.get(id) ?? null);
  };

  countDuePending(): Promise<number> {
    return Promise.resolve(this.dueCount);
  }

  recoverStuck(
    _tx: unknown,
    policy: { retryOnAmbiguous: boolean; maxAttempts: number },
  ): Promise<number[]> {
    this.recoverStuckCalls.push(policy);
    return Promise.resolve([]);
  }

  applyDecision(
    _tx: unknown,
    messageId: number,
    update: MessageDecisionUpdate,
  ): Promise<void> {
    this.decisions.push({ messageId, update });
    return Promise.resolve();
  }
}

class FakeAttemptRepository {
  usage: AccountUsageRow = {
    LastMinuteTotal: 0,
    LastMinuteBulk: 0,
    Last24hRecipients: 0,
  };
  claimResults: ClaimedAttempt[][] = [];
  claimCalls: ClaimParams[] = [];
  completedAttempts: Array<{
    attemptId: number;
    update: CompleteAttemptUpdate;
  }> = [];

  getUsage(): Promise<AccountUsageRow> {
    return Promise.resolve(this.usage);
  }

  claim(_tx: unknown, params: ClaimParams): Promise<ClaimedAttempt[]> {
    this.claimCalls.push(params);
    return Promise.resolve(this.claimResults.shift() ?? []);
  }

  completeAttempt(
    _tx: unknown,
    attemptId: number,
    update: CompleteAttemptUpdate,
  ): Promise<void> {
    this.completedAttempts.push({ attemptId, update });
    return Promise.resolve();
  }
}

class FakeSuppressionRepository {
  added: Array<{ email: string; reason: string; sourceMessageId: number }> = [];

  addIfMissing(
    _tx: unknown,
    email: string,
    reason: string,
    sourceMessageId: number,
  ): Promise<void> {
    this.added.push({ email, reason, sourceMessageId });
    return Promise.resolve();
  }
}

class FakeAccountRepository {
  healthCalls: Array<{
    id: number;
    healthStatus: AccountHealthStatus;
    lastError: string | null;
  }> = [];

  setHealth(
    id: number,
    healthStatus: AccountHealthStatus,
    _lastTestAt: Date,
    _lastTestBy: string,
    lastError: string | null,
  ): Promise<number> {
    this.healthCalls.push({ id, healthStatus, lastError });
    return Promise.resolve(1);
  }
}

class FakeTransport {
  readonly type = 'SMTP';
  outcome: SendOutcome = { status: 'ACCEPTED', rejectedRecipients: [] };
  throwError: Error | null = null;
  sentMails: OutboundMail[] = [];
  releaseAllCalls = 0;
  send = (mail: OutboundMail): Promise<SendOutcome> => {
    this.sentMails.push(mail);
    if (this.throwError) {
      return Promise.reject(this.throwError);
    }
    return Promise.resolve(this.outcome);
  };

  verify(): Promise<SendOutcome> {
    return Promise.resolve(this.outcome);
  }

  release(): Promise<void> {
    return Promise.resolve();
  }

  releaseAll(): Promise<void> {
    this.releaseAllCalls += 1;
    return Promise.resolve();
  }
}

class FakeTransportRegistry {
  transport = new FakeTransport();

  get() {
    return this.transport;
  }

  releaseAll(): Promise<void> {
    return this.transport.releaseAll();
  }
}

class FakeStorage {
  read(): Promise<Buffer> {
    return Promise.resolve(Buffer.alloc(0));
  }
}

function buildDispatcher(
  environment: 'production' | 'non-production' = 'non-production',
) {
  const configCache = new FakeConfigCache();
  const messageRepository = new FakeMessageRepository();
  const attemptRepository = new FakeAttemptRepository();
  const suppressionRepository = new FakeSuppressionRepository();
  const accountRepository = new FakeAccountRepository();
  const transportRegistry = new FakeTransportRegistry();
  const onAlert = jest.fn();
  const options = {
    worker: {
      enabled: true,
      pollIntervalMs: 2_000,
      maxClaim: 50,
      concurrency: 4,
      lockSeconds: 120,
    },
    environment,
    redirectAllTo: ['test-hors-production@example.com'],
    storage: new FakeStorage(),
    onAlert,
  } as unknown as ResolvedMailOptions;
  const alertNotifier = new AlertNotifier(options);

  const dispatcher = new MailDispatcher(
    new FakeMailDatabase() as unknown as MailDatabase,
    configCache as unknown as ConfigCache,
    new RoutingService(),
    messageRepository as unknown as MessageRepository,
    attemptRepository as unknown as AttemptRepository,
    suppressionRepository as unknown as SuppressionRepository,
    accountRepository as unknown as AccountRepository,
    transportRegistry as unknown as TransportRegistry,
    alertNotifier,
    options,
  );

  return {
    dispatcher,
    configCache,
    messageRepository,
    attemptRepository,
    suppressionRepository,
    accountRepository,
    transport: transportRegistry.transport,
    onAlert,
  };
}

describe('MailDispatcher', () => {
  it("leve l'alerte NO_ACTIVE_ACCOUNT quand aucun compte actif n'existe et des messages attendent", async () => {
    const { dispatcher, messageRepository, onAlert } = buildDispatcher();
    messageRepository.dueCount = 3;

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(onAlert).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'NO_ACTIVE_ACCOUNT' }),
    );
  });

  it("ne leve pas d'alerte quand aucun message n'est en attente", async () => {
    const { dispatcher, messageRepository, onAlert } = buildDispatcher();
    messageRepository.dueCount = 0;

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(onAlert).not.toHaveBeenCalled();
  });

  it('reserve les messages selon la capacite calculee pour le compte actif', async () => {
    const { dispatcher, configCache, attemptRepository } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: {
        ...ACTIVE_ACCOUNT_STATE,
        maxMessagesPerMinute: 25,
        maxRecipientsPerDay: 9500,
      },
    };
    attemptRepository.claimResults = [[], []];

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(attemptRepository.claimCalls[0]).toMatchObject({
      take: 25,
      bulk: false,
    });
    expect(attemptRepository.claimCalls[1]).toMatchObject({
      take: 20,
      bulk: true,
    });
  });

  it('SENT : marque le message envoye avec le compte et le libere', async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
    } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());
    transport.outcome = {
      status: 'ACCEPTED',
      rejectedRecipients: [],
      providerMessageId: 'provider-1',
    };

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(messageRepository.decisions[0].update).toMatchObject({
      status: 'SENT',
      sentViaAccountId: 1,
      providerMessageId: 'provider-1',
      attemptIncrement: 0,
    });
    expect(attemptRepository.completedAttempts[0].update.outcome).toBe(
      'ACCEPTED',
    );
  });

  it('RETRY : remet le message en attente avec un nouveau NextAttemptAt', async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
    } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());
    transport.outcome = {
      status: 'FAILED',
      errorClass: 'TRANSIENT',
      message: 'Erreur temporaire',
    };

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(messageRepository.decisions[0].update).toMatchObject({
      status: 'PENDING',
      attemptIncrement: 1,
      lastErrorClass: 'TRANSIENT',
      lastError: 'Erreur temporaire',
    });
    expect(messageRepository.decisions[0].update.nextAttemptAt).toBeInstanceOf(
      Date,
    );
  });

  it('FAIL : marque le message comme echoue definitivement', async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
    } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());
    transport.outcome = {
      status: 'FAILED',
      errorClass: 'CONTENT_REJECTED',
      message: 'Contenu refuse',
    };

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(messageRepository.decisions[0].update).toMatchObject({
      status: 'FAILED',
      attemptIncrement: 1,
      lastErrorClass: 'CONTENT_REJECTED',
    });
  });

  it("WAIT_FOR_ACCOUNT : passe le compte en ERROR, invalide le cache et leve l'alerte", async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
      accountRepository,
      onAlert,
    } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());
    transport.outcome = {
      status: 'FAILED',
      errorClass: 'AUTH',
      message: 'Authentification refusee',
    };

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(messageRepository.decisions[0].update).toMatchObject({
      status: 'PENDING',
      attemptIncrement: 0,
      lastErrorClass: 'AUTH',
    });
    expect(accountRepository.healthCalls[0]).toMatchObject({
      id: 1,
      healthStatus: 'ERROR',
      lastError: 'Authentification refusee',
    });
    expect(configCache.invalidateCalls).toBeGreaterThan(0);
    expect(onAlert).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ACCOUNT_AUTH_ERROR' }),
    );
  });

  it('RECIPIENT_REJECTED : ajoute les destinataires a la liste de suppression en production', async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
      suppressionRepository,
    } = buildDispatcher('production');
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());
    transport.outcome = {
      status: 'FAILED',
      errorClass: 'RECIPIENT_REJECTED',
      message: 'Destinataire refuse',
    };

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(suppressionRepository.added[0]).toMatchObject({
      email: 'client@example.com',
      reason: 'HARD_BOUNCE',
      sourceMessageId: 10,
    });
  });

  it('traite une exception du transport comme une erreur AMBIGUOUS', async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
    } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());
    transport.throwError = new Error('Panne reseau');

    dispatcher.start();
    await sleep(50);
    await dispatcher.stop();

    expect(attemptRepository.completedAttempts[0].update.outcome).toBe(
      'AMBIGUOUS',
    );
    expect(attemptRepository.completedAttempts[0].update.errorClass).toBe(
      'AMBIGUOUS',
    );
  });

  it('wake() pendant un passage ne demarre pas de second passage', async () => {
    const { dispatcher, configCache, attemptRepository, messageRepository } =
      buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];

    let resolveFind: (() => void) | undefined;
    const findGate = new Promise<void>((resolve) => {
      resolveFind = resolve;
    });
    messageRepository.findForSend =
      async (): Promise<MessageForSend | null> => {
        await findGate;
        return buildMessageForSend();
      };

    dispatcher.start();
    await sleep(20);
    dispatcher.wake();
    await sleep(20);

    expect(attemptRepository.claimCalls).toHaveLength(2);

    resolveFind?.();
    await sleep(20);
    await dispatcher.stop();
  });

  it('stop() attend la fin du passage en cours avant de liberer les transports', async () => {
    const {
      dispatcher,
      configCache,
      attemptRepository,
      messageRepository,
      transport,
    } = buildDispatcher();
    configCache.value = {
      policy: DEFAULT_POLICY,
      account: ACTIVE_ACCOUNT_STATE,
    };
    attemptRepository.claimResults = [[{ AttemptId: 1, MessageId: 10 }], []];
    messageRepository.messages.set(10, buildMessageForSend());

    let resolveSend: (() => void) | undefined;
    const sendGate = new Promise<void>((resolve) => {
      resolveSend = resolve;
    });
    transport.send = async (mail: OutboundMail): Promise<SendOutcome> => {
      transport.sentMails.push(mail);
      await sendGate;
      return transport.outcome;
    };

    dispatcher.start();
    await sleep(20);

    let stopped = false;
    const stopPromise = dispatcher.stop().then(() => {
      stopped = true;
    });
    await sleep(20);
    expect(stopped).toBe(false);

    resolveSend?.();
    await stopPromise;

    expect(stopped).toBe(true);
    expect(transport.releaseAllCalls).toBe(1);
  });
});
