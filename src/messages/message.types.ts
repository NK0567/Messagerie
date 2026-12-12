import type { MessageCategory } from '../policy/policy.types.js';
import type { MailAddress } from '../transports/transport.types.js';

export type { MessageCategory };
export type MessageStatus =
  'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED' | 'SUPPRESSED' | 'CANCELLED';
export type MessageRecipientKind = 'TO' | 'CC' | 'BCC';
export type MailBatchStatus = 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export interface MailAttachmentInput {
  fileName: string;
  contentType: string;
  content: Buffer;
  contentId?: string;
}

export interface SendMailRequest {
  category: 'TRANSACTIONAL' | 'NOTIFICATION';
  sourceModule: string;
  sourceReference?: string;
  idempotencyKey?: string;
  to: Array<string | MailAddress>;
  cc?: Array<string | MailAddress>;
  bcc?: Array<string | MailAddress>;
  replyTo?: string;
  subject: string;
  html?: string;
  text?: string;
  attachments?: MailAttachmentInput[];
  createdBy?: string;
}

export interface SendMailResult {
  publicId: string;
  status: 'PENDING' | 'SUPPRESSED';
}

export type BatchRecipient = MailAddress & {
  subject?: string;
  html?: string;
  text?: string;
};

export interface SendBatchRequest {
  label: string;
  sourceModule: string;
  sourceReference?: string;
  subject: string;
  html?: string;
  text?: string;
  attachments?: MailAttachmentInput[];
  recipients: BatchRecipient[];
  createdBy: string;
}

export interface SendBatchResult {
  publicId: string;
  total: number;
  suppressed: number;
}

export interface MessageSummaryRow {
  Id: number;
  PublicId: string;
  Status: MessageStatus;
}

export interface InsertMessageRow {
  PublicId: string;
  BatchId: number | null;
  IdempotencyKey: string | null;
  Category: MessageCategory;
  SourceModule: string;
  SourceReference: string | null;
  Priority: number;
  ReplyToAddress: string | null;
  Subject: string;
  BodyHtml: string | null;
  BodyText: string | null;
  Status: MessageStatus;
  CreatedBy: string;
}

export interface InsertRecipientRow {
  MessageId: number;
  Kind: MessageRecipientKind;
  Email: string;
  DisplayName: string | null;
}

export interface InsertAttachmentRow {
  MessageId: number;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  StorageKey: string;
  ContentId: string | null;
}

export interface InsertBatchRow {
  PublicId: string;
  Label: string;
  SourceModule: string;
  SourceReference: string | null;
  TotalCount: number;
  CreatedBy: string;
}

export interface MessageForSendRow {
  Id: number;
  PublicId: string;
  Subject: string;
  BodyHtml: string | null;
  BodyText: string | null;
  ReplyToAddress: string | null;
  AttemptCount: number;
}

export interface MessageRecipientRow {
  Kind: MessageRecipientKind;
  Email: string;
  DisplayName: string | null;
}

export interface MessageAttachmentForSendRow {
  FileName: string;
  ContentType: string;
  StorageKey: string;
  ContentId: string | null;
}

export interface MessageForSend {
  message: MessageForSendRow;
  recipients: MessageRecipientRow[];
  attachments: MessageAttachmentForSendRow[];
}
