export type RoutingStrategy =
  'ACTIVE_PROVIDER' | 'PRIORITY_FALLBACK' | 'WEIGHTED';
export type MessageCategory = 'TRANSACTIONAL' | 'NOTIFICATION' | 'BULK';

export interface RoutingPolicyRow {
  Id: number;
  Code: string;
  Name: string;
  Strategy: RoutingStrategy;
  Category: MessageCategory | null;
  IsActive: boolean;
  MaxAttempts: number;
  RetryDelaysSeconds: string;
  RetryOnAmbiguous: boolean;
  BulkRateSharePercent: number;
}

export interface RoutingPolicy {
  id: number;
  code: string;
  name: string;
  strategy: RoutingStrategy;
  category: MessageCategory | null;
  isActive: boolean;
  maxAttempts: number;
  retryDelaysSeconds: number[];
  retryOnAmbiguous: boolean;
  bulkRateSharePercent: number;
}

export interface RoutingPolicyMemberRow {
  PolicyId: number;
  ProviderAccountId: number;
  Priority: number;
  Weight: number;
  IsEnabled: boolean;
}
