import type {
  MailAddress,
  OutboundAttachment,
  OutboundMail,
} from './transport.types.js';

export interface GraphRecipient {
  emailAddress: { address: string; name?: string };
}

export interface GraphFileAttachment {
  '@odata.type': '#microsoft.graph.fileAttachment';
  name: string;
  contentType: string;
  contentBytes: string;
  isInline?: boolean;
  contentId?: string;
}

export interface GraphMessagePayload {
  subject: string;
  body: { contentType: 'HTML' | 'Text'; content: string };
  toRecipients: GraphRecipient[];
  ccRecipients: GraphRecipient[];
  bccRecipients: GraphRecipient[];
  replyTo?: GraphRecipient[];
  attachments?: GraphFileAttachment[];
}

export interface SendMailBody {
  message: GraphMessagePayload;
  saveToSentItems: boolean;
}

export function buildMessagePayload(
  mail: OutboundMail,
  options: { includeAttachments: boolean },
): GraphMessagePayload {
  return {
    subject: mail.subject,
    body: mail.html
      ? { contentType: 'HTML', content: mail.html }
      : { contentType: 'Text', content: mail.text ?? '' },
    toRecipients: mail.to.map(toGraphRecipient),
    ccRecipients: mail.cc.map(toGraphRecipient),
    bccRecipients: mail.bcc.map(toGraphRecipient),
    ...(mail.replyTo
      ? { replyTo: [{ emailAddress: { address: mail.replyTo } }] }
      : {}),
    ...(options.includeAttachments && mail.attachments.length > 0
      ? { attachments: mail.attachments.map(buildFileAttachment) }
      : {}),
  };
}

export function buildSendMailBody(
  mail: OutboundMail,
  saveToSentItems: boolean,
): SendMailBody {
  return {
    message: buildMessagePayload(mail, { includeAttachments: true }),
    saveToSentItems,
  };
}

export function buildFileAttachment(
  attachment: OutboundAttachment,
): GraphFileAttachment {
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: attachment.fileName,
    contentType: attachment.contentType,
    contentBytes: attachment.content.toString('base64'),
    ...(attachment.contentId
      ? { isInline: true, contentId: attachment.contentId }
      : {}),
  };
}

function toGraphRecipient(address: MailAddress): GraphRecipient {
  return {
    emailAddress: {
      address: address.address,
      ...(address.name ? { name: address.name } : {}),
    },
  };
}
