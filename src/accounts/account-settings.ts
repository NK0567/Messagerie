import { MailError } from '../mail.errors.js';
import type {
  GraphSettings,
  ProviderType,
  SmtpSettings,
} from './account.types.js';

const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SMTP_KEYS = new Set([
  'host',
  'port',
  'security',
  'authType',
  'username',
  'rejectUnauthorized',
  'pool',
  'connectionTimeoutMs',
]);
const SMTP_POOL_KEYS = new Set(['maxConnections', 'maxMessages']);
const GRAPH_KEYS = new Set([
  'tenantId',
  'clientId',
  'mailbox',
  'saveToSentItems',
  'largeAttachmentThresholdKb',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidSettings(fields: string[]): never {
  throw new MailError(
    'mail.INVALID_SETTINGS',
    `Parametres invalides : ${fields.join(', ')}`,
    {
      fields,
    },
  );
}

function parseSmtpSettings(
  value: Record<string, unknown>,
  environment: 'production' | 'non-production',
  fields: string[],
): SmtpSettings {
  for (const key of Object.keys(value)) {
    if (!SMTP_KEYS.has(key)) {
      fields.push(key);
    }
  }

  const host = value.host;
  if (typeof host !== 'string' || host.length === 0) {
    fields.push('host');
  }

  const port = value.port;
  if (typeof port !== 'number' || !Number.isFinite(port)) {
    fields.push('port');
  }

  const security = value.security;
  if (security !== 'TLS' && security !== 'STARTTLS' && security !== 'NONE') {
    fields.push('security');
  } else if (security === 'NONE' && environment === 'production') {
    fields.push('security');
  }

  const authType = value.authType;
  if (authType !== 'LOGIN' && authType !== 'NONE') {
    fields.push('authType');
  }

  let username: string | undefined;
  if (authType === 'LOGIN') {
    if (typeof value.username !== 'string' || value.username.length === 0) {
      fields.push('username');
    } else {
      username = value.username;
    }
  } else if (value.username !== undefined) {
    fields.push('username');
  }

  const rejectUnauthorized = value.rejectUnauthorized;
  if (
    rejectUnauthorized !== undefined &&
    typeof rejectUnauthorized !== 'boolean'
  ) {
    fields.push('rejectUnauthorized');
  }

  let maxConnections = 5;
  let maxMessages = 100;
  const pool = value.pool;
  if (pool !== undefined) {
    if (!isPlainObject(pool)) {
      fields.push('pool');
    } else {
      for (const key of Object.keys(pool)) {
        if (!SMTP_POOL_KEYS.has(key)) {
          fields.push(`pool.${key}`);
        }
      }
      if (pool.maxConnections !== undefined) {
        if (
          typeof pool.maxConnections !== 'number' ||
          pool.maxConnections <= 0
        ) {
          fields.push('pool.maxConnections');
        } else {
          maxConnections = pool.maxConnections;
        }
      }
      if (pool.maxMessages !== undefined) {
        if (typeof pool.maxMessages !== 'number' || pool.maxMessages <= 0) {
          fields.push('pool.maxMessages');
        } else {
          maxMessages = pool.maxMessages;
        }
      }
    }
  }

  let connectionTimeoutMs = 30_000;
  if (value.connectionTimeoutMs !== undefined) {
    if (
      typeof value.connectionTimeoutMs !== 'number' ||
      value.connectionTimeoutMs <= 0
    ) {
      fields.push('connectionTimeoutMs');
    } else {
      connectionTimeoutMs = value.connectionTimeoutMs;
    }
  }

  return {
    host: typeof host === 'string' ? host : '',
    port: typeof port === 'number' ? port : 0,
    security:
      security === 'TLS' || security === 'STARTTLS' || security === 'NONE'
        ? security
        : 'NONE',
    authType: authType === 'LOGIN' || authType === 'NONE' ? authType : 'NONE',
    username,
    rejectUnauthorized:
      typeof rejectUnauthorized === 'boolean' ? rejectUnauthorized : true,
    pool: { maxConnections, maxMessages },
    connectionTimeoutMs,
  };
}

function parseGraphSettings(
  value: Record<string, unknown>,
  fromAddress: string,
  fields: string[],
): GraphSettings {
  for (const key of Object.keys(value)) {
    if (!GRAPH_KEYS.has(key)) {
      fields.push(key);
    }
  }

  const tenantId = value.tenantId;
  if (typeof tenantId !== 'string' || !GUID_PATTERN.test(tenantId)) {
    fields.push('tenantId');
  }

  const clientId = value.clientId;
  if (typeof clientId !== 'string' || !GUID_PATTERN.test(clientId)) {
    fields.push('clientId');
  }

  const mailbox = value.mailbox;
  if (typeof mailbox !== 'string' || mailbox.length === 0) {
    fields.push('mailbox');
  } else if (mailbox.toLowerCase() !== fromAddress.toLowerCase()) {
    fields.push('mailbox');
  }

  const saveToSentItems = value.saveToSentItems;
  if (saveToSentItems !== undefined && typeof saveToSentItems !== 'boolean') {
    fields.push('saveToSentItems');
  }

  let largeAttachmentThresholdKb = 3072;
  if (value.largeAttachmentThresholdKb !== undefined) {
    if (
      typeof value.largeAttachmentThresholdKb !== 'number' ||
      value.largeAttachmentThresholdKb <= 0
    ) {
      fields.push('largeAttachmentThresholdKb');
    } else {
      largeAttachmentThresholdKb = value.largeAttachmentThresholdKb;
    }
  }

  return {
    tenantId: typeof tenantId === 'string' ? tenantId : '',
    clientId: typeof clientId === 'string' ? clientId : '',
    mailbox: typeof mailbox === 'string' ? mailbox : '',
    saveToSentItems:
      typeof saveToSentItems === 'boolean' ? saveToSentItems : false,
    largeAttachmentThresholdKb,
  };
}

export function parseSettings(
  type: ProviderType,
  value: unknown,
  environment: 'production' | 'non-production',
  fromAddress: string,
): SmtpSettings | GraphSettings {
  if (!isPlainObject(value)) {
    invalidSettings(['settings']);
  }

  const fields: string[] = [];
  const settings =
    type === 'SMTP'
      ? parseSmtpSettings(value, environment, fields)
      : parseGraphSettings(value, fromAddress, fields);

  if (fields.length > 0) {
    invalidSettings(fields);
  }

  return settings;
}
