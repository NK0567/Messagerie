import type { SendOutcome } from '../transports/transport.types.js';

export type Decision =
  | { kind: 'SENT'; suppress: string[] }
  | { kind: 'RETRY'; nextAttemptAt: Date; consumesAttempt: boolean }
  | { kind: 'FAIL'; consumesAttempt: boolean; suppress: string[] }
  | { kind: 'WAIT_FOR_ACCOUNT'; nextAttemptAt: Date };

export interface FailurePolicyConfig {
  maxAttempts: number;
  retryDelaysSeconds: number[];
  retryOnAmbiguous: boolean;
}

const AUTH_WAIT_SECONDS = 5 * 60;
const DEFAULT_THROTTLE_SECONDS = 60;

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

function retryDelayFor(delays: number[], attemptCount: number): number {
  if (delays.length === 0) {
    return 0;
  }
  return attemptCount < delays.length
    ? delays[attemptCount]
    : delays[delays.length - 1];
}

export function decide(
  outcome: SendOutcome,
  attemptCount: number,
  recipients: string[],
  policy: FailurePolicyConfig,
  environment: 'production' | 'non-production',
  now: Date,
): Decision {
  if (outcome.status === 'ACCEPTED') {
    return {
      kind: 'SENT',
      suppress: environment === 'production' ? outcome.rejectedRecipients : [],
    };
  }

  switch (outcome.errorClass) {
    case 'TRANSIENT': {
      if (attemptCount + 1 < policy.maxAttempts) {
        return {
          kind: 'RETRY',
          nextAttemptAt: addSeconds(
            now,
            retryDelayFor(policy.retryDelaysSeconds, attemptCount),
          ),
          consumesAttempt: true,
        };
      }
      return { kind: 'FAIL', consumesAttempt: true, suppress: [] };
    }
    case 'THROTTLED': {
      return {
        kind: 'RETRY',
        nextAttemptAt: addSeconds(
          now,
          outcome.retryAfterSeconds ?? DEFAULT_THROTTLE_SECONDS,
        ),
        consumesAttempt: false,
      };
    }
    case 'AUTH': {
      return {
        kind: 'WAIT_FOR_ACCOUNT',
        nextAttemptAt: addSeconds(now, AUTH_WAIT_SECONDS),
      };
    }
    case 'RECIPIENT_REJECTED': {
      return {
        kind: 'FAIL',
        consumesAttempt: true,
        suppress: environment === 'production' ? recipients : [],
      };
    }
    case 'CONTENT_REJECTED': {
      return { kind: 'FAIL', consumesAttempt: true, suppress: [] };
    }
    case 'AMBIGUOUS': {
      if (policy.retryOnAmbiguous && attemptCount + 1 < policy.maxAttempts) {
        return { kind: 'RETRY', nextAttemptAt: now, consumesAttempt: true };
      }
      return { kind: 'FAIL', consumesAttempt: true, suppress: [] };
    }
  }
}
