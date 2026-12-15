export interface AccountLimits {
  maxMessagesPerMinute: number | null;
  maxRecipientsPerDay: number | null;
}

export interface AccountUsage {
  lastMinuteTotal: number;
  lastMinuteBulk: number;
  last24hRecipients: number;
}

function remaining(limit: number | null, used: number): number {
  return limit === null ? Infinity : limit - used;
}

export function nonBulkCapacity(
  limits: AccountLimits,
  usage: AccountUsage,
  maxClaim: number,
): number {
  const perMinuteRemaining = remaining(
    limits.maxMessagesPerMinute,
    usage.lastMinuteTotal,
  );
  const perDayRemaining = remaining(
    limits.maxRecipientsPerDay,
    usage.last24hRecipients,
  );
  return Math.max(0, Math.min(maxClaim, perMinuteRemaining, perDayRemaining));
}

export function bulkCapacity(
  limits: AccountLimits,
  usage: AccountUsage,
  bulkSharePercent: number,
  maxClaim: number,
  claimedNonBulk: number,
): number {
  const perMinuteRemaining = remaining(
    limits.maxMessagesPerMinute,
    usage.lastMinuteTotal,
  );
  const perDayRemaining = remaining(
    limits.maxRecipientsPerDay,
    usage.last24hRecipients,
  );
  const bulkShare =
    limits.maxMessagesPerMinute === null
      ? Infinity
      : Math.floor((limits.maxMessagesPerMinute * bulkSharePercent) / 100) -
        usage.lastMinuteBulk;

  return Math.max(
    0,
    Math.min(
      maxClaim - claimedNonBulk,
      perMinuteRemaining - claimedNonBulk,
      bulkShare,
      perDayRemaining - claimedNonBulk,
    ),
  );
}
