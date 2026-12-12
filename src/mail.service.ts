import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { MailAdminService } from './admin/mail-admin.service.js';
import { MailDatabase } from './database/mail-database.js';
import { isUniqueViolation } from './database/sql-errors.js';
import { MailDispatcher } from './dispatch/mail-dispatcher.js';
import { MAIL_OPTIONS } from './mail.constants.js';
import type { ResolvedMailOptions } from './mail-options.js';
import {
  validateSendBatchRequest,
  validateSendMailRequest,
} from './messages/message-validation.js';
import { MessageRepository } from './messages/message.repository.js';
import type {
  InsertAttachmentRow,
  InsertMessageRow,
  InsertRecipientRow,
  MessageRecipientKind,
  MessageStatus,
  SendBatchRequest,
  SendBatchResult,
  SendMailRequest,
  SendMailResult,
} from './messages/message.types.js';
import { normalizeAddress, normalizeRecipients } from './recipient-rules.js';
import { SuppressionRepository } from './suppression/suppression.repository.js';
import type { MailAddress } from './transports/transport.types.js';

interface StoredAttachment {
  fileName: string;
  contentType: string;
  contentId?: string;
  sizeBytes: number;
  storageKey: string;
}

function toRecipientRow(
  messageId: number,
  kind: MessageRecipientKind,
  recipient: MailAddress,
): InsertRecipientRow {
  return {
    MessageId: messageId,
    Kind: kind,
    Email: recipient.address,
    DisplayName: recipient.name ?? null,
  };
}

@Injectable()
export class MailService {
  constructor(
    private readonly messageRepository: MessageRepository,
    private readonly suppressionRepository: SuppressionRepository,
    private readonly mailAdminService: MailAdminService,
    private readonly database: MailDatabase,
    private readonly dispatcher: MailDispatcher,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async send(request: SendMailRequest): Promise<SendMailResult> {
    const activeAccount = await this.mailAdminService.getActiveAccount();
    validateSendMailRequest(request, activeAccount?.maxMessageSizeKb ?? null);

    if (request.idempotencyKey) {
      const existing = await this.messageRepository.findByIdempotencyKey(
        request.idempotencyKey,
      );
      if (existing) {
        return toSendMailResult(existing.PublicId, existing.Status);
      }
    }

    const to = normalizeRecipients(request.to);
    const cc = normalizeRecipients(request.cc ?? []);
    const bcc = normalizeRecipients(request.bcc ?? []);

    const suppressed = await this.suppressionRepository.findActiveAmong(
      [...to, ...cc, ...bcc].map((recipient) => recipient.address),
    );

    const remainingTo = to.filter(
      (recipient) => !suppressed.has(recipient.address),
    );
    const remainingCc = cc.filter(
      (recipient) => !suppressed.has(recipient.address),
    );
    const remainingBcc = bcc.filter(
      (recipient) => !suppressed.has(recipient.address),
    );
    const status: MessageStatus =
      remainingTo.length === 0 ? 'SUPPRESSED' : 'PENDING';

    const storedAttachments = await this.storeAttachments(
      request.attachments ?? [],
    );

    const publicId = randomUUID();
    const messageRow: InsertMessageRow = {
      PublicId: publicId,
      BatchId: null,
      IdempotencyKey: request.idempotencyKey ?? null,
      Category: request.category,
      SourceModule: request.sourceModule,
      SourceReference: request.sourceReference ?? null,
      Priority: request.category === 'TRANSACTIONAL' ? 1 : 5,
      ReplyToAddress: request.replyTo ?? null,
      Subject: request.subject,
      BodyHtml: request.html ?? null,
      BodyText: request.text ?? null,
      Status: status,
      CreatedBy: request.createdBy ?? 'system',
    };

    try {
      await this.database.transaction(async (tx) => {
        const messageId = await this.messageRepository.insertMessage(
          tx,
          messageRow,
        );

        const recipientRows: InsertRecipientRow[] = [
          ...remainingTo.map((recipient) =>
            toRecipientRow(messageId, 'TO', recipient),
          ),
          ...remainingCc.map((recipient) =>
            toRecipientRow(messageId, 'CC', recipient),
          ),
          ...remainingBcc.map((recipient) =>
            toRecipientRow(messageId, 'BCC', recipient),
          ),
        ];
        if (recipientRows.length > 0) {
          await this.messageRepository.insertRecipients(tx, recipientRows);
        }

        const attachmentRows: InsertAttachmentRow[] = storedAttachments.map(
          (attachment) => ({
            MessageId: messageId,
            FileName: attachment.fileName,
            ContentType: attachment.contentType,
            SizeBytes: attachment.sizeBytes,
            StorageKey: attachment.storageKey,
            ContentId: attachment.contentId ?? null,
          }),
        );
        if (attachmentRows.length > 0) {
          await this.messageRepository.insertAttachments(tx, attachmentRows);
        }
      });
    } catch (error) {
      await this.deleteStoredFiles(storedAttachments);
      if (isUniqueViolation(error) && request.idempotencyKey) {
        const existing = await this.messageRepository.findByIdempotencyKey(
          request.idempotencyKey,
        );
        if (existing) {
          return toSendMailResult(existing.PublicId, existing.Status);
        }
      }
      throw error;
    }

    this.dispatcher.wake();
    return { publicId, status };
  }

  async sendBatch(request: SendBatchRequest): Promise<SendBatchResult> {
    const activeAccount = await this.mailAdminService.getActiveAccount();
    validateSendBatchRequest(request, activeAccount?.maxMessageSizeKb ?? null);

    const recipients = request.recipients.map((recipient) => ({
      ...recipient,
      address: normalizeAddress(recipient.address),
    }));
    const suppressed = await this.suppressionRepository.findActiveAmong(
      recipients.map((recipient) => recipient.address),
    );

    const storedAttachments = await this.storeAttachments(
      request.attachments ?? [],
    );

    const batchPublicId = randomUUID();
    let suppressedCount = 0;

    try {
      await this.database.transaction(async (tx) => {
        const batchId = await this.messageRepository.insertBatch(tx, {
          PublicId: batchPublicId,
          Label: request.label,
          SourceModule: request.sourceModule,
          SourceReference: request.sourceReference ?? null,
          TotalCount: recipients.length,
          CreatedBy: request.createdBy,
        });

        const messageRows: InsertMessageRow[] = recipients.map((recipient) => {
          const isSuppressed = suppressed.has(recipient.address);
          if (isSuppressed) {
            suppressedCount += 1;
          }
          return {
            PublicId: randomUUID(),
            BatchId: batchId,
            IdempotencyKey: null,
            Category: 'BULK',
            SourceModule: request.sourceModule,
            SourceReference: request.sourceReference ?? null,
            Priority: 9,
            ReplyToAddress: null,
            Subject: recipient.subject ?? request.subject,
            BodyHtml: recipient.html ?? request.html ?? null,
            BodyText: recipient.text ?? request.text ?? null,
            Status: isSuppressed ? 'SUPPRESSED' : 'PENDING',
            CreatedBy: request.createdBy,
          };
        });

        await this.messageRepository.bulkInsertMessages(tx, messageRows);
        const insertedMessages = await this.messageRepository.findIdsByBatchId(
          tx,
          batchId,
        );

        const recipientRows: InsertRecipientRow[] = insertedMessages.map(
          (message, index) => ({
            MessageId: message.Id,
            Kind: 'TO',
            Email: recipients[index].address,
            DisplayName: recipients[index].name ?? null,
          }),
        );
        await this.messageRepository.bulkInsertRecipients(tx, recipientRows);

        if (storedAttachments.length > 0) {
          const attachmentRows: InsertAttachmentRow[] =
            insertedMessages.flatMap((message) =>
              storedAttachments.map((attachment) => ({
                MessageId: message.Id,
                FileName: attachment.fileName,
                ContentType: attachment.contentType,
                SizeBytes: attachment.sizeBytes,
                StorageKey: attachment.storageKey,
                ContentId: attachment.contentId ?? null,
              })),
            );
          await this.messageRepository.bulkInsertAttachments(
            tx,
            attachmentRows,
          );
        }
      });
    } catch (error) {
      await this.deleteStoredFiles(storedAttachments);
      throw error;
    }

    this.dispatcher.wake();
    return {
      publicId: batchPublicId,
      total: recipients.length,
      suppressed: suppressedCount,
    };
  }

  private async storeAttachments(
    attachments: Array<{
      fileName: string;
      contentType: string;
      content: Buffer;
      contentId?: string;
    }>,
  ): Promise<StoredAttachment[]> {
    const stored: StoredAttachment[] = [];
    for (const attachment of attachments) {
      const storageKey = await this.options.storage.save(
        attachment.content,
        attachment.fileName,
      );
      stored.push({
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        contentId: attachment.contentId,
        sizeBytes: attachment.content.length,
        storageKey,
      });
    }
    return stored;
  }

  private async deleteStoredFiles(
    attachments: StoredAttachment[],
  ): Promise<void> {
    await Promise.all(
      attachments.map((attachment) =>
        this.options.storage.delete(attachment.storageKey),
      ),
    );
  }
}

function toSendMailResult(
  publicId: string,
  status: MessageStatus,
): SendMailResult {
  return {
    publicId,
    status: status === 'SUPPRESSED' ? 'SUPPRESSED' : 'PENDING',
  };
}
