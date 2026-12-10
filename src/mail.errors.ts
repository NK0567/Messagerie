export type MailErrorCode =
  | 'mail.INVALID_OPTIONS'
  | 'mail.INVALID_REQUEST'
  | 'mail.INVALID_SETTINGS'
  | 'mail.ATTACHMENT_TOO_LARGE'
  | 'mail.ACCOUNT_NOT_FOUND'
  | 'mail.ACCOUNT_DISABLED'
  | 'mail.ACCOUNT_UNTESTED'
  | 'mail.CONCURRENT_UPDATE'
  | 'mail.MESSAGE_NOT_FOUND'
  | 'mail.MESSAGE_NOT_RETRYABLE'
  | 'mail.BATCH_NOT_FOUND'
  | 'mail.SUPPRESSION_EXISTS'
  | 'mail.SUPPRESSION_NOT_FOUND'
  | 'mail.SECRET_KEY_UNKNOWN'
  | 'mail.MIGRATION_CHECKSUM_MISMATCH'
  | 'mail.DATABASE_NEWER_THAN_PACKAGE';

export class MailError extends Error {
  constructor(
    readonly code: MailErrorCode,
    message?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = 'MailError';
  }
}
