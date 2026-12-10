import { parseSettings } from './account-settings.js';
import type {
  ProviderAccount,
  ProviderAccountListRow,
} from './account.types.js';

export function toProviderAccount(
  row: ProviderAccountListRow,
  environment: 'production' | 'non-production',
): ProviderAccount {
  return {
    id: row.Id,
    code: row.Code,
    name: row.Name,
    providerType: row.ProviderType,
    settings: parseSettings(
      row.ProviderType,
      JSON.parse(row.Settings),
      environment,
      row.FromAddress,
    ),
    hasSecret: row.SecretKeyVersion !== null,
    secretExpiresAt: row.SecretExpiresAt,
    fromAddress: row.FromAddress,
    fromName: row.FromName,
    replyToAddress: row.ReplyToAddress,
    maxMessagesPerMinute: row.MaxMessagesPerMinute,
    maxRecipientsPerDay: row.MaxRecipientsPerDay,
    maxMessageSizeKb: row.MaxMessageSizeKb,
    isEnabled: row.IsEnabled,
    healthStatus: row.HealthStatus,
    lastTestAt: row.LastTestAt,
    lastTestBy: row.LastTestBy,
    lastError: row.LastError,
    lastErrorAt: row.LastErrorAt,
    createdAt: row.CreatedAt,
    createdBy: row.CreatedBy,
    updatedAt: row.UpdatedAt,
    updatedBy: row.UpdatedBy,
    rowVersion: rowVersionToBase64(row.RowVersion),
  };
}

export function rowVersionToBase64(rowVersion: Buffer): string {
  return rowVersion.toString('base64');
}

export function rowVersionFromBase64(rowVersion: string): Buffer {
  return Buffer.from(rowVersion, 'base64');
}
