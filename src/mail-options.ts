import type { ConnectionPool } from 'mssql';
import { MailError } from './mail.errors';

export interface MailAttachmentStorage {
  save(content: Buffer, fileName: string): Promise<string>;
  read(storageKey: string): Promise<Buffer>;
  delete(storageKey: string): Promise<void>;
}

export type MailAlertType =
  | 'ACCOUNT_AUTH_ERROR'
  | 'SECRET_EXPIRING'
  | 'NO_ACTIVE_ACCOUNT'
  | 'DAILY_LIMIT_REACHED'
  | 'HIGH_FAILURE_RATE';

export interface MailAlert {
  type: MailAlertType;
  accountCode?: string;
  message: string;
  occurredAt: Date;
}

export interface MailWorkerOptions {
  enabled: boolean;
  pollIntervalMs: number;
  maxClaim: number;
  concurrency: number;
  lockSeconds: number;
}

export interface MailRetentionOptions {
  contentDays: number;
  historyMonths: number;
}

export interface MailModuleOptions {
  getPool: () => Promise<ConnectionPool>;
  storage: MailAttachmentStorage;
  onAlert?: (alert: MailAlert) => void | Promise<void>;
  secretKeys: Record<number, string>;
  activeSecretKeyVersion: number;
  environment: 'production' | 'non-production';
  redirectAllTo?: string[];
  runMigrationsOnStartup?: boolean;
  worker?: Partial<MailWorkerOptions>;
  retention?: Partial<MailRetentionOptions>;
}

export interface ResolvedMailOptions {
  getPool: () => Promise<ConnectionPool>;
  storage: MailAttachmentStorage;
  onAlert?: (alert: MailAlert) => void | Promise<void>;
  secretKeys: Map<number, Buffer>;
  activeSecretKeyVersion: number;
  environment: 'production' | 'non-production';
  redirectAllTo?: string[];
  runMigrationsOnStartup: boolean;
  worker: MailWorkerOptions;
  retention: MailRetentionOptions;
}

const DEFAULT_WORKER_OPTIONS: MailWorkerOptions = {
  enabled: true,
  pollIntervalMs: 2000,
  maxClaim: 50,
  concurrency: 4,
  lockSeconds: 120,
};

const DEFAULT_RETENTION_OPTIONS: MailRetentionOptions = {
  contentDays: 90,
  historyMonths: 13,
};

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function invalidOption(option: string): never {
  throw new MailError('mail.INVALID_OPTIONS', `Option invalide: ${option}`, {
    option,
  });
}

function requireRange(
  option: string,
  value: number,
  min: number,
  max: number,
): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    invalidOption(option);
  }
}

function requireMinimum(option: string, value: number, min: number): void {
  if (!Number.isFinite(value) || value < min) {
    invalidOption(option);
  }
}

function resolveSecretKeys(
  secretKeys: Record<number, string>,
): Map<number, Buffer> {
  const resolved = new Map<number, Buffer>();
  for (const [versionText, encoded] of Object.entries(secretKeys)) {
    const version = Number(versionText);
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== 32) {
      invalidOption('secretKeys');
    }
    resolved.set(version, key);
  }
  if (resolved.size === 0) {
    invalidOption('secretKeys');
  }
  return resolved;
}

function resolveWorkerOptions(
  partial: Partial<MailWorkerOptions> | undefined,
): MailWorkerOptions {
  const worker: MailWorkerOptions = { ...DEFAULT_WORKER_OPTIONS, ...partial };
  requireRange('worker.pollIntervalMs', worker.pollIntervalMs, 500, 60_000);
  requireRange('worker.maxClaim', worker.maxClaim, 1, 500);
  requireRange('worker.concurrency', worker.concurrency, 1, 16);
  requireRange('worker.lockSeconds', worker.lockSeconds, 30, 900);
  return worker;
}

function resolveRetentionOptions(
  partial: Partial<MailRetentionOptions> | undefined,
): MailRetentionOptions {
  const retention: MailRetentionOptions = {
    ...DEFAULT_RETENTION_OPTIONS,
    ...partial,
  };
  requireMinimum('retention.contentDays', retention.contentDays, 1);
  requireMinimum('retention.historyMonths', retention.historyMonths, 1);
  return retention;
}

function resolveRedirectAllTo(
  redirectAllTo: string[] | undefined,
  environment: 'production' | 'non-production',
): string[] | undefined {
  if (
    environment === 'non-production' &&
    (!redirectAllTo || redirectAllTo.length === 0)
  ) {
    invalidOption('redirectAllTo');
  }
  if (redirectAllTo) {
    for (const address of redirectAllTo) {
      if (!EMAIL_PATTERN.test(address)) {
        invalidOption('redirectAllTo');
      }
    }
  }
  return redirectAllTo;
}

export function resolveMailOptions(
  options: MailModuleOptions,
): ResolvedMailOptions {
  if (!options.getPool) {
    invalidOption('getPool');
  }
  if (!options.storage) {
    invalidOption('storage');
  }
  if (!options.environment) {
    invalidOption('environment');
  }
  if (
    options.activeSecretKeyVersion === undefined ||
    options.activeSecretKeyVersion === null
  ) {
    invalidOption('activeSecretKeyVersion');
  }

  const secretKeys = resolveSecretKeys(options.secretKeys ?? {});
  if (!secretKeys.has(options.activeSecretKeyVersion)) {
    invalidOption('activeSecretKeyVersion');
  }

  return {
    getPool: options.getPool,
    storage: options.storage,
    onAlert: options.onAlert,
    secretKeys,
    activeSecretKeyVersion: options.activeSecretKeyVersion,
    environment: options.environment,
    redirectAllTo: resolveRedirectAllTo(
      options.redirectAllTo,
      options.environment,
    ),
    runMigrationsOnStartup: options.runMigrationsOnStartup ?? true,
    worker: resolveWorkerOptions(options.worker),
    retention: resolveRetentionOptions(options.retention),
  };
}
