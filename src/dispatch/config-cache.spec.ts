import type { AccountService } from '../accounts/account.service.js';
import type {
  ProviderAccount,
  ResolvedAccount,
} from '../accounts/account.types.js';
import { ConfigCache } from './config-cache.js';
import type { PolicyRepository } from '../policy/policy.repository.js';
import type {
  RoutingPolicyMemberRow,
  RoutingPolicyRow,
} from '../policy/policy.types.js';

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
  member: RoutingPolicyMemberRow | null = {
    PolicyId: 1,
    ProviderAccountId: 10,
    Priority: 1,
    Weight: 100,
    IsEnabled: true,
  };

  getActivePolicy(): Promise<RoutingPolicyRow | null> {
    return Promise.resolve(this.policy);
  }

  getActiveMember(): Promise<RoutingPolicyMemberRow | null> {
    return Promise.resolve(this.member);
  }
}

class FakeAccountService {
  providerAccount = {
    id: 10,
    isEnabled: true,
    healthStatus: 'OK',
  } as ProviderAccount;
  resolvedAccount = {
    id: 10,
    code: 'SMTP1',
    providerType: 'SMTP',
    settings: {} as never,
    fromAddress: 'noreply@example.com',
    fromName: null,
    replyToAddress: null,
  } as ResolvedAccount;
  getCalls = 0;
  resolveCalls = 0;

  get(): Promise<ProviderAccount> {
    this.getCalls += 1;
    return Promise.resolve(this.providerAccount);
  }

  resolve(): Promise<ResolvedAccount> {
    this.resolveCalls += 1;
    return Promise.resolve(this.resolvedAccount);
  }
}

function buildCache(): {
  cache: ConfigCache;
  policyRepository: FakePolicyRepository;
  accountService: FakeAccountService;
} {
  const policyRepository = new FakePolicyRepository();
  const accountService = new FakeAccountService();
  const cache = new ConfigCache(
    policyRepository as unknown as PolicyRepository,
    accountService as unknown as AccountService,
  );
  return { cache, policyRepository, accountService };
}

describe('ConfigCache', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('renvoie la politique et le compte actif resolu', async () => {
    const { cache } = buildCache();

    const value = await cache.get();

    expect(value.policy?.code).toBe('DEFAULT');
    expect(value.account?.account.id).toBe(10);
    expect(value.account?.isEnabled).toBe(true);
    expect(value.account?.healthStatus).toBe('OK');
  });

  it("renvoie account a null quand aucun membre n'est actif", async () => {
    const { cache, policyRepository } = buildCache();
    policyRepository.member = null;

    const value = await cache.get();

    expect(value.account).toBeNull();
    expect(value.policy?.code).toBe('DEFAULT');
  });

  it("renvoie policy et account a null quand aucune politique active n'existe", async () => {
    const { cache, policyRepository } = buildCache();
    policyRepository.policy = null;

    const value = await cache.get();

    expect(value).toEqual({ policy: null, account: null });
  });

  it('garde le resultat en cache pendant 30 secondes', async () => {
    const { cache, accountService } = buildCache();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    await cache.get();
    jest.setSystemTime(new Date('2026-01-01T00:00:29.000Z'));
    await cache.get();

    expect(accountService.resolveCalls).toBe(1);
  });

  it('recharge apres 30 secondes', async () => {
    const { cache, accountService } = buildCache();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    await cache.get();
    jest.setSystemTime(new Date('2026-01-01T00:00:31.000Z'));
    await cache.get();

    expect(accountService.resolveCalls).toBe(2);
  });

  it('invalidate() force un rechargement immediat', async () => {
    const { cache, accountService } = buildCache();

    await cache.get();
    cache.invalidate();
    await cache.get();

    expect(accountService.resolveCalls).toBe(2);
  });
});
