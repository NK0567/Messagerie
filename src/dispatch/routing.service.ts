import { Injectable } from '@nestjs/common';
import type { ResolvedAccount } from '../accounts/account.types.js';
import type { ActiveAccountState } from './config-cache.js';

export interface RoutingContext {
  account: ActiveAccountState | null;
}

export interface RoutingStrategy {
  pick(context: RoutingContext): ResolvedAccount | null;
}

export class ActiveProviderStrategy implements RoutingStrategy {
  pick(context: RoutingContext): ResolvedAccount | null {
    const { account } = context;
    if (!account || !account.isEnabled || account.healthStatus === 'ERROR') {
      return null;
    }
    return account.account;
  }
}

@Injectable()
export class RoutingService {
  private readonly strategy: RoutingStrategy = new ActiveProviderStrategy();

  pick(context: RoutingContext): ResolvedAccount | null {
    return this.strategy.pick(context);
  }
}
