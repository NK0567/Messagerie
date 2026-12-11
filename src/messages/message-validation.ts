import { EMAIL_PATTERN } from '../mail-options.js';
import { MailError } from '../mail.errors.js';
import { toMailAddress } from '../recipient-rules.js';
import type {
  MailAttachmentInput,
  SendBatchRequest,
  SendMailRequest,
} from './message.types.js';

export const MAX_BATCH_RECIPIENTS = 10_000;

function invalidRequest(fields: string[], message: string): never {
  throw new MailError('mail.INVALID_REQUEST', message, { fields });
}

export function validateAttachmentSize(
  attachments: MailAttachmentInput[],
  maxMessageSizeKb: number | null,
): void {
  if (maxMessageSizeKb === null) {
    return;
  }
  const totalKb =
    attachments.reduce(
      (sum, attachment) => sum + attachment.content.length,
      0,
    ) / 1024;
  if (totalKb > maxMessageSizeKb) {
    throw new MailError(
      'mail.ATTACHMENT_TOO_LARGE',
      `Les pieces jointes depassent la limite de ${maxMessageSizeKb} Ko du compte actif.`,
      { fields: ['attachments'] },
    );
  }
}

export function validateSendMailRequest(
  request: SendMailRequest,
  maxMessageSizeKb: number | null,
): void {
  if (request.to.length === 0) {
    invalidRequest(['to'], 'Au moins un destinataire est requis.');
  }
  if (!request.subject || request.subject.trim().length === 0) {
    invalidRequest(['subject'], "L'objet du message est obligatoire.");
  }
  if (!request.html && !request.text) {
    invalidRequest(
      ['html', 'text'],
      'Le corps du message (html ou text) est obligatoire.',
    );
  }

  const allAddresses = [
    ...request.to,
    ...(request.cc ?? []),
    ...(request.bcc ?? []),
  ].map((input) => toMailAddress(input).address);
  const invalidAddresses = allAddresses.filter(
    (address) => !EMAIL_PATTERN.test(address.trim()),
  );
  if (invalidAddresses.length > 0) {
    invalidRequest(
      ['to', 'cc', 'bcc'],
      `Adresse(s) invalide(s) : ${invalidAddresses.join(', ')}.`,
    );
  }

  validateAttachmentSize(request.attachments ?? [], maxMessageSizeKb);
}

export function validateSendBatchRequest(
  request: SendBatchRequest,
  maxMessageSizeKb: number | null,
): void {
  if (request.recipients.length === 0) {
    invalidRequest(['recipients'], 'Au moins un destinataire est requis.');
  }
  if (request.recipients.length > MAX_BATCH_RECIPIENTS) {
    invalidRequest(
      ['recipients'],
      `Un envoi groupe ne peut pas depasser ${MAX_BATCH_RECIPIENTS} destinataires.`,
    );
  }

  for (const recipient of request.recipients) {
    const effectiveSubject = recipient.subject ?? request.subject;
    const effectiveHtml = recipient.html ?? request.html;
    const effectiveText = recipient.text ?? request.text;

    if (!effectiveSubject || effectiveSubject.trim().length === 0) {
      invalidRequest(['subject'], "L'objet du message est obligatoire.");
    }
    if (!effectiveHtml && !effectiveText) {
      invalidRequest(
        ['html', 'text'],
        'Le corps du message (html ou text) est obligatoire.',
      );
    }
    if (!EMAIL_PATTERN.test(recipient.address.trim())) {
      invalidRequest(
        ['recipients'],
        `Adresse invalide : ${recipient.address}.`,
      );
    }
  }

  validateAttachmentSize(request.attachments ?? [], maxMessageSizeKb);
}
