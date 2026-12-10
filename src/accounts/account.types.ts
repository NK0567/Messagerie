export type ProviderType = 'SMTP' | 'MS_GRAPH';
export type AccountHealthStatus = 'UNTESTED' | 'OK' | 'ERROR';

export interface ProviderAccountRow {
  Id: number;
  Code: string;
  Name: string;
  ProviderType: ProviderType;
  Settings: string;
  SecretCipher: Buffer | null;
  SecretKeyVersion: number | null;
  SecretExpiresAt: Date | null;
  FromAddress: string;
  FromName: string | null;
  ReplyToAddress: string | null;
  MaxMessagesPerMinute: number | null;
  MaxRecipientsPerDay: number | null;
  MaxMessageSizeKb: number | null;
  IsEnabled: boolean;
  HealthStatus: AccountHealthStatus;
  LastTestAt: Date | null;
  LastTestBy: string | null;
  LastError: string | null;
  LastErrorAt: Date | null;
  CreatedAt: Date;
  CreatedBy: string;
  UpdatedAt: Date | null;
  UpdatedBy: string | null;
  RowVersion: Buffer;
}

export type ProviderAccountListRow = Omit<ProviderAccountRow, 'SecretCipher'>;

export interface SmtpSettings {
  host: string;
  port: number;
  security: 'TLS' | 'STARTTLS' | 'NONE';
  authType: 'LOGIN' | 'NONE';
  username?: string;
  rejectUnauthorized: boolean;
  pool: {
    maxConnections: number;
    maxMessages: number;
  };
  connectionTimeoutMs: number;
}

export interface GraphSettings {
  tenantId: string;
  clientId: string;
  mailbox: string;
  saveToSentItems: boolean;
  largeAttachmentThresholdKb: number;
}

export interface ProviderAccount {
  id: number;
  code: string;
  name: string;
  providerType: ProviderType;
  settings: SmtpSettings | GraphSettings;
  hasSecret: boolean;
  secretExpiresAt: Date | null;
  fromAddress: string;
  fromName: string | null;
  replyToAddress: string | null;
  maxMessagesPerMinute: number | null;
  maxRecipientsPerDay: number | null;
  maxMessageSizeKb: number | null;
  isEnabled: boolean;
  healthStatus: AccountHealthStatus;
  lastTestAt: Date | null;
  lastTestBy: string | null;
  lastError: string | null;
  lastErrorAt: Date | null;
  createdAt: Date;
  createdBy: string;
  updatedAt: Date | null;
  updatedBy: string | null;
  rowVersion: string;
}

export interface ResolvedAccount {
  id: number;
  code: string;
  providerType: ProviderType;
  settings: SmtpSettings | GraphSettings;
  fromAddress: string;
  fromName: string | null;
  replyToAddress: string | null;
  secret?: string;
}
