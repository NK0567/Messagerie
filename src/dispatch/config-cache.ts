import { Injectable } from '@nestjs/common';
import { AccountService } from '../accounts/account.service.js';
import type {
  AccountHealthStatus,
  ResolvedAccount,
} from '../accounts/account.types.js';
import { toRoutingPolicy } from '../policy/policy.parser.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import type { RoutingPolicy } from '../policy/policy.types.js';

const CACHE_TTL_MS = 30_000;

export interface ActiveAccountState {
  account: ResolvedAccount;
  isEnabled: boolean;
  healthStatus: AccountHealthStatus;
  maxMessagesPerMinute: number | null;
  maxRecipientsPerDay: number | null;
}

export interface ConfigCacheValue {
  policy: RoutingPolicy | null;
  account: ActiveAccountState | null;
}

@Injectable()
export class ConfigCache {
  private cached: { value: ConfigCacheValue; expiresAt: number } | null = null;

  constructor(
    private readonly policyRepository: PolicyRepository,
    private readonly accountService: AccountService,
  ) {}

  async get(): Promise<ConfigCacheValue> {
    if (this.cached && this.cached.expiresAt > Date.now()) {
      return this.cached.value;
    }
    const value = await this.load();
    this.cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  }

  invalidate(): void {
    this.cached = null;
  }

  private async load(): Promise<ConfigCacheValue> {
    const policyRow = await this.policyRepository.getActivePolicy();
    if (!policyRow) {
      return { policy: null, account: null };
    }
    const policy = toRoutingPolicy(policyRow);

    const member = await this.policyRepository.getActiveMember(policyRow.Id);
    if (!member) {
      return { policy, account: null };
    }

    const providerAccount = await this.accountService.get(
      member.ProviderAccountId,
    );
    const resolvedAccount = await this.accountService.resolve(
      member.ProviderAccountId,
    );

    return {
      policy,
      account: {
        account: resolvedAccount,
        isEnabled: providerAccount.isEnabled,
        healthStatus: providerAccount.healthStatus,
        maxMessagesPerMinute: providerAccount.maxMessagesPerMinute,
        maxRecipientsPerDay: providerAccount.maxRecipientsPerDay,
      },
    };
  }
}
