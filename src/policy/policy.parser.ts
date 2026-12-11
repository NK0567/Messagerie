import type { RoutingPolicy, RoutingPolicyRow } from './policy.types.js';

export function parseRetryDelaysSeconds(csv: string): number[] {
  return csv
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .map((value) => Number(value));
}

export function toRoutingPolicy(row: RoutingPolicyRow): RoutingPolicy {
  return {
    id: row.Id,
    code: row.Code,
    name: row.Name,
    strategy: row.Strategy,
    category: row.Category,
    isActive: row.IsActive,
    maxAttempts: row.MaxAttempts,
    retryDelaysSeconds: parseRetryDelaysSeconds(row.RetryDelaysSeconds),
    retryOnAmbiguous: row.RetryOnAmbiguous,
    bulkRateSharePercent: row.BulkRateSharePercent,
  };
}
