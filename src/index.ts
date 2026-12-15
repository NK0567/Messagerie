export { MailAdminService } from './admin/mail-admin.service.js';
export type {
  ActivateAccountOptions,
  AddSuppressionInput,
  AdminProviderAccount,
  BatchSummary,
} from './admin/mail-admin.service.js';
export { MailError } from './mail.errors.js';
export type { MailErrorCode } from './mail.errors.js';
export { MailModule } from './mail.module.js';
export type {
  MailAlert,
  MailAlertType,
  MailAttachmentStorage,
  MailModuleOptions,
} from './mail-options.js';
export { MailService } from './messages/mail.service.js';
export type {
  BatchRecipient,
  MailAttachmentInput,
  SendBatchRequest,
  SendBatchResult,
  SendMailRequest,
  SendMailResult,
} from './messages/message.types.js';
export { runMailMigrations } from './migrations/migration-runner.js';
export { DiskAttachmentStorage } from './storage/disk-attachment-storage.js';
export type { MailAddress } from './transports/transport.types.js';
