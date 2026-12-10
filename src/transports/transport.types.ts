import type { ResolvedAccount } from '../accounts/account.types.js';

export type ErrorClass =
  | 'TRANSIENT'
  | 'THROTTLED'
  | 'AUTH'
  | 'RECIPIENT_REJECTED'
  | 'CONTENT_REJECTED'
  | 'AMBIGUOUS';

export interface MailAddress {
  address: string;
  name?: string;
}

export interface OutboundAttachment {
  fileName: string;
  contentType: string;
  content: Buffer;
  contentId?: string;
}

export interface OutboundMail {
  publicId: string;
  from: MailAddress;
  replyTo?: string;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  html?: string;
  text?: string;
  attachments: OutboundAttachment[];
}

export type SendOutcome =
  | {
      status: 'ACCEPTED';
      providerMessageId?: string;
      rejectedRecipients: string[];
    }
  | {
      status: 'FAILED';
      errorClass: ErrorClass;
      code?: string;
      message: string;
      retryAfterSeconds?: number;
    };

export interface MailTransport {
  readonly type: 'SMTP' | 'MS_GRAPH';
  send(mail: OutboundMail, account: ResolvedAccount): Promise<SendOutcome>;
  verify(account: ResolvedAccount): Promise<SendOutcome>;
  release(accountId: number): Promise<void>;
}
