import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import {
  PAGE_SIZE,
  pageOffset,
  type Page,
  type PageResult,
} from '../pagination.js';
import type { ErrorClass } from '../transports/transport.types.js';
import type {
  InsertAttachmentRow,
  InsertBatchRow,
  InsertMessageRow,
  InsertRecipientRow,
  MessageAttachmentForSendRow,
  MessageAttachmentRow,
  MessageAttemptRow,
  MessageDetail,
  MessageDetailRow,
  MessageForSend,
  MessageForSendRow,
  MessageListFilter,
  MessageListRow,
  MessageRecipientRow,
  MessageSummaryRow,
} from './message.types.js';

const LIST_WHERE = `
  (@status IS NULL OR m.Status = @status)
  AND (@category IS NULL OR m.Category = @category)
  AND (@sourceModule IS NULL OR m.SourceModule = @sourceModule)
  AND (@sourceReference IS NULL OR m.SourceReference = @sourceReference)
  AND (@createdFrom IS NULL OR m.CreatedAt >= @createdFrom)
  AND (@createdTo IS NULL OR m.CreatedAt <= @createdTo)
  AND (@recipientEmail IS NULL OR EXISTS (
    SELECT 1 FROM mail.MessageRecipient r WHERE r.MessageId = m.Id AND r.Email = @recipientEmail
  ))
`;

export interface MessageDecisionUpdate {
  status: 'SENT' | 'PENDING' | 'FAILED';
  nextAttemptAt: Date | null;
  sentAt: Date | null;
  sentViaAccountId: number | null;
  providerMessageId: string | null;
  attemptIncrement: 0 | 1;
  lastErrorClass: ErrorClass | null;
  lastError: string | null;
}

@Injectable()
export class MessageRepository {
  constructor(private readonly database: MailDatabase) {}

  async findByIdempotencyKey(key: string): Promise<MessageSummaryRow | null> {
    const request = await this.database.request();
    request.input('key', sql.NVarChar(100), key);
    const result = await request.query<MessageSummaryRow>(`
      SELECT Id, PublicId, Status FROM mail.Message WHERE IdempotencyKey = @key;
    `);
    return result.recordset[0] ?? null;
  }

  async insertMessage(
    tx: sql.Transaction,
    row: InsertMessageRow,
  ): Promise<number> {
    const request = await this.database.request(tx);
    request.input('publicId', sql.UniqueIdentifier, row.PublicId);
    request.input('batchId', sql.BigInt, row.BatchId);
    request.input('idempotencyKey', sql.NVarChar(100), row.IdempotencyKey);
    request.input('category', sql.VarChar(30), row.Category);
    request.input('sourceModule', sql.VarChar(50), row.SourceModule);
    request.input('sourceReference', sql.NVarChar(100), row.SourceReference);
    request.input('priority', sql.TinyInt, row.Priority);
    request.input('replyToAddress', sql.NVarChar(320), row.ReplyToAddress);
    request.input('subject', sql.NVarChar(500), row.Subject);
    request.input('bodyHtml', sql.NVarChar(sql.MAX), row.BodyHtml);
    request.input('bodyText', sql.NVarChar(sql.MAX), row.BodyText);
    request.input('status', sql.VarChar(20), row.Status);
    request.input('createdBy', sql.NVarChar(100), row.CreatedBy);

    const result = await request.query<{ Id: number }>(`
      INSERT INTO mail.Message (
        PublicId, BatchId, IdempotencyKey, Category, SourceModule, SourceReference,
        Priority, ReplyToAddress, Subject, BodyHtml, BodyText, Status, CreatedBy
      )
      OUTPUT INSERTED.Id
      VALUES (
        @publicId, @batchId, @idempotencyKey, @category, @sourceModule, @sourceReference,
        @priority, @replyToAddress, @subject, @bodyHtml, @bodyText, @status, @createdBy
      );
    `);
    return result.recordset[0].Id;
  }

  async insertRecipients(
    tx: sql.Transaction,
    rows: InsertRecipientRow[],
  ): Promise<void> {
    for (const row of rows) {
      const request = await this.database.request(tx);
      request.input('messageId', sql.BigInt, row.MessageId);
      request.input('kind', sql.VarChar(3), row.Kind);
      request.input('email', sql.NVarChar(320), row.Email);
      request.input('displayName', sql.NVarChar(150), row.DisplayName);
      await request.query(`
        INSERT INTO mail.MessageRecipient (MessageId, Kind, Email, DisplayName)
        VALUES (@messageId, @kind, @email, @displayName);
      `);
    }
  }

  async insertAttachments(
    tx: sql.Transaction,
    rows: InsertAttachmentRow[],
  ): Promise<void> {
    for (const row of rows) {
      const request = await this.database.request(tx);
      request.input('messageId', sql.BigInt, row.MessageId);
      request.input('fileName', sql.NVarChar(255), row.FileName);
      request.input('contentType', sql.VarChar(100), row.ContentType);
      request.input('sizeBytes', sql.Int, row.SizeBytes);
      request.input('storageKey', sql.NVarChar(400), row.StorageKey);
      request.input('contentId', sql.NVarChar(100), row.ContentId);
      await request.query(`
        INSERT INTO mail.MessageAttachment (
          MessageId, FileName, ContentType, SizeBytes, StorageKey, ContentId
        )
        VALUES (@messageId, @fileName, @contentType, @sizeBytes, @storageKey, @contentId);
      `);
    }
  }

  async insertBatch(tx: sql.Transaction, row: InsertBatchRow): Promise<number> {
    const request = await this.database.request(tx);
    request.input('publicId', sql.UniqueIdentifier, row.PublicId);
    request.input('label', sql.NVarChar(200), row.Label);
    request.input('sourceModule', sql.VarChar(50), row.SourceModule);
    request.input('sourceReference', sql.NVarChar(100), row.SourceReference);
    request.input('totalCount', sql.Int, row.TotalCount);
    request.input('createdBy', sql.NVarChar(100), row.CreatedBy);

    const result = await request.query<{ Id: number }>(`
      INSERT INTO mail.MailBatch (
        PublicId, Label, Category, SourceModule, SourceReference, TotalCount, CreatedBy
      )
      OUTPUT INSERTED.Id
      VALUES (@publicId, @label, 'BULK', @sourceModule, @sourceReference, @totalCount, @createdBy);
    `);
    return result.recordset[0].Id;
  }

  async bulkInsertMessages(
    tx: sql.Transaction,
    rows: InsertMessageRow[],
  ): Promise<void> {
    const table = new sql.Table('mail.Message');
    table.columns.add('PublicId', sql.UniqueIdentifier, { nullable: false });
    table.columns.add('BatchId', sql.BigInt, { nullable: true });
    table.columns.add('IdempotencyKey', sql.NVarChar(100), { nullable: true });
    table.columns.add('Category', sql.VarChar(30), { nullable: false });
    table.columns.add('SourceModule', sql.VarChar(50), { nullable: false });
    table.columns.add('SourceReference', sql.NVarChar(100), { nullable: true });
    table.columns.add('Priority', sql.TinyInt, { nullable: false });
    table.columns.add('ReplyToAddress', sql.NVarChar(320), { nullable: true });
    table.columns.add('Subject', sql.NVarChar(500), { nullable: false });
    table.columns.add('BodyHtml', sql.NVarChar(sql.MAX), { nullable: true });
    table.columns.add('BodyText', sql.NVarChar(sql.MAX), { nullable: true });
    table.columns.add('Status', sql.VarChar(20), { nullable: false });
    table.columns.add('CreatedBy', sql.NVarChar(100), { nullable: false });

    for (const row of rows) {
      table.rows.add(
        row.PublicId,
        row.BatchId,
        row.IdempotencyKey,
        row.Category,
        row.SourceModule,
        row.SourceReference,
        row.Priority,
        row.ReplyToAddress,
        row.Subject,
        row.BodyHtml,
        row.BodyText,
        row.Status,
        row.CreatedBy,
      );
    }

    const request = await this.database.request(tx);
    await request.bulk(table);
  }

  async findIdsByBatchId(
    tx: sql.Transaction,
    batchId: number,
  ): Promise<MessageSummaryRow[]> {
    const request = await this.database.request(tx);
    request.input('batchId', sql.BigInt, batchId);
    const result = await request.query<MessageSummaryRow>(`
      SELECT Id, PublicId, Status FROM mail.Message WHERE BatchId = @batchId ORDER BY Id;
    `);
    return result.recordset;
  }

  async bulkInsertRecipients(
    tx: sql.Transaction,
    rows: InsertRecipientRow[],
  ): Promise<void> {
    const table = new sql.Table('mail.MessageRecipient');
    table.columns.add('MessageId', sql.BigInt, { nullable: false });
    table.columns.add('Kind', sql.VarChar(3), { nullable: false });
    table.columns.add('Email', sql.NVarChar(320), { nullable: false });
    table.columns.add('DisplayName', sql.NVarChar(150), { nullable: true });

    for (const row of rows) {
      table.rows.add(row.MessageId, row.Kind, row.Email, row.DisplayName);
    }

    const request = await this.database.request(tx);
    await request.bulk(table);
  }

  async bulkInsertAttachments(
    tx: sql.Transaction,
    rows: InsertAttachmentRow[],
  ): Promise<void> {
    const table = new sql.Table('mail.MessageAttachment');
    table.columns.add('MessageId', sql.BigInt, { nullable: false });
    table.columns.add('FileName', sql.NVarChar(255), { nullable: false });
    table.columns.add('ContentType', sql.VarChar(100), { nullable: false });
    table.columns.add('SizeBytes', sql.Int, { nullable: false });
    table.columns.add('StorageKey', sql.NVarChar(400), { nullable: false });
    table.columns.add('ContentId', sql.NVarChar(100), { nullable: true });

    for (const row of rows) {
      table.rows.add(
        row.MessageId,
        row.FileName,
        row.ContentType,
        row.SizeBytes,
        row.StorageKey,
        row.ContentId,
      );
    }

    const request = await this.database.request(tx);
    await request.bulk(table);
  }

  async countDuePending(): Promise<number> {
    const request = await this.database.request();
    const result = await request.query<{ Total: number }>(`
      SELECT COUNT(*) AS Total FROM mail.Message
      WHERE Status = 'PENDING' AND NextAttemptAt <= SYSUTCDATETIME();
    `);
    return result.recordset[0].Total;
  }

  async findForSend(id: number): Promise<MessageForSend | null> {
    const messageRequest = await this.database.request();
    messageRequest.input('id', sql.BigInt, id);
    const messageResult = await messageRequest.query<MessageForSendRow>(`
      SELECT Id, PublicId, Subject, BodyHtml, BodyText, ReplyToAddress, AttemptCount
      FROM mail.Message WHERE Id = @id;
    `);
    const message = messageResult.recordset[0];
    if (!message) {
      return null;
    }

    const recipientsRequest = await this.database.request();
    recipientsRequest.input('id', sql.BigInt, id);
    const recipients = await recipientsRequest.query<MessageRecipientRow>(`
      SELECT Kind, Email, DisplayName FROM mail.MessageRecipient WHERE MessageId = @id;
    `);

    const attachmentsRequest = await this.database.request();
    attachmentsRequest.input('id', sql.BigInt, id);
    const attachments =
      await attachmentsRequest.query<MessageAttachmentForSendRow>(`
      SELECT FileName, ContentType, StorageKey, ContentId FROM mail.MessageAttachment WHERE MessageId = @id;
    `);

    return {
      message,
      recipients: recipients.recordset,
      attachments: attachments.recordset,
    };
  }

  async applyDecision(
    tx: sql.Transaction,
    messageId: number,
    update: MessageDecisionUpdate,
  ): Promise<void> {
    const request = await this.database.request(tx);
    request.input('id', sql.BigInt, messageId);
    request.input('status', sql.VarChar(20), update.status);
    request.input('nextAttemptAt', sql.DateTime2(3), update.nextAttemptAt);
    request.input('sentAt', sql.DateTime2(3), update.sentAt);
    request.input('sentViaAccountId', sql.Int, update.sentViaAccountId);
    request.input(
      'providerMessageId',
      sql.NVarChar(200),
      update.providerMessageId,
    );
    request.input('attemptIncrement', sql.TinyInt, update.attemptIncrement);
    request.input('lastErrorClass', sql.VarChar(30), update.lastErrorClass);
    request.input('lastError', sql.NVarChar(2000), update.lastError);
    await request.query(`
      UPDATE mail.Message SET
        Status = @status,
        NextAttemptAt = ISNULL(@nextAttemptAt, NextAttemptAt),
        SentAt = @sentAt,
        SentViaAccountId = @sentViaAccountId,
        ProviderMessageId = ISNULL(@providerMessageId, ProviderMessageId),
        AttemptCount = AttemptCount + @attemptIncrement,
        LastErrorClass = @lastErrorClass,
        LastError = @lastError,
        LockedBy = NULL,
        LockedUntil = NULL
      WHERE Id = @id;
    `);
  }

  async recoverStuck(
    tx: sql.Transaction,
    policy: { retryOnAmbiguous: boolean; maxAttempts: number },
  ): Promise<number[]> {
    const request = await this.database.request(tx);
    request.input('retryOnAmbiguous', sql.Bit, policy.retryOnAmbiguous);
    request.input('maxAttempts', sql.TinyInt, policy.maxAttempts);
    const result = await request.query<{ Id: number }>(`
      DECLARE @expired TABLE (Id bigint PRIMARY KEY);

      UPDATE mail.Message
      SET Status = CASE WHEN @retryOnAmbiguous = 1 AND AttemptCount + 1 < @maxAttempts
                        THEN 'PENDING' ELSE 'FAILED' END,
          AttemptCount = AttemptCount + 1,
          NextAttemptAt = SYSUTCDATETIME(),
          LockedBy = NULL,
          LockedUntil = NULL,
          LastErrorClass = 'AMBIGUOUS',
          LastError = N'Lock expired: sending interrupted, outcome unknown'
      OUTPUT inserted.Id INTO @expired
      WHERE Status = 'PROCESSING' AND LockedUntil < SYSUTCDATETIME();

      UPDATE a
      SET Outcome = 'AMBIGUOUS', ErrorClass = 'AMBIGUOUS'
      FROM mail.DeliveryAttempt a
      JOIN @expired e ON e.Id = a.MessageId
      WHERE a.Outcome = 'IN_PROGRESS';

      SELECT Id FROM @expired;
    `);
    return result.recordset.map((row) => row.Id);
  }

  async list(
    filter: MessageListFilter,
    page: Page,
  ): Promise<PageResult<MessageListRow>> {
    const request = await this.database.request();
    this.bindListFilter(request, filter);
    request.input('offset', sql.Int, pageOffset(page));
    request.input('pageSize', sql.Int, PAGE_SIZE);
    const result = await request.query<{ Total: number } | MessageListRow>(`
      SELECT COUNT(*) AS Total FROM mail.Message m WHERE ${LIST_WHERE};

      SELECT m.PublicId, m.Status, m.Category, m.SourceModule, m.SourceReference,
        m.Subject, m.AttemptCount, m.CreatedAt, m.SentAt
      FROM mail.Message m WHERE ${LIST_WHERE}
      ORDER BY m.CreatedAt DESC
      OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
    `);
    const total = (result.recordsets[0][0] as { Total: number }).Total;
    const items = result.recordsets[1] as MessageListRow[];
    return {
      items,
      total,
      page: Math.max(1, Math.floor(page.page)),
      pageSize: PAGE_SIZE,
    };
  }

  async findDetailByPublicId(publicId: string): Promise<MessageDetail | null> {
    const messageRequest = await this.database.request();
    messageRequest.input('publicId', sql.UniqueIdentifier, publicId);
    const messageResult = await messageRequest.query<MessageDetailRow>(`
      SELECT Id, PublicId, BatchId, IdempotencyKey, Category, SourceModule, SourceReference,
        Priority, ReplyToAddress, Subject, BodyHtml, BodyText, Status, AttemptCount,
        NextAttemptAt, SentViaAccountId, ProviderMessageId, SentAt, LastErrorClass, LastError,
        CancelledBy, CreatedAt, CreatedBy, ContentPurgedAt
      FROM mail.Message WHERE PublicId = @publicId;
    `);
    const message = messageResult.recordset[0];
    if (!message) {
      return null;
    }

    const recipientsRequest = await this.database.request();
    recipientsRequest.input('id', sql.BigInt, message.Id);
    const recipients = await recipientsRequest.query<MessageRecipientRow>(`
      SELECT Kind, Email, DisplayName FROM mail.MessageRecipient WHERE MessageId = @id;
    `);

    const attachmentsRequest = await this.database.request();
    attachmentsRequest.input('id', sql.BigInt, message.Id);
    const attachments = await attachmentsRequest.query<MessageAttachmentRow>(`
      SELECT FileName, ContentType, SizeBytes, StorageKey, ContentId
      FROM mail.MessageAttachment WHERE MessageId = @id;
    `);

    const attemptsRequest = await this.database.request();
    attemptsRequest.input('id', sql.BigInt, message.Id);
    const attempts = await attemptsRequest.query<MessageAttemptRow>(`
      SELECT AttemptNo, ProviderAccountId, WorkerId, StartedAt, DurationMs, RecipientCount,
        Outcome, ErrorClass, ErrorCode, ErrorMessage, RetryAfterSeconds, ProviderMessageId
      FROM mail.DeliveryAttempt WHERE MessageId = @id ORDER BY AttemptNo;
    `);

    return {
      message,
      recipients: recipients.recordset,
      attachments: attachments.recordset,
      attempts: attempts.recordset,
    };
  }

  async retry(tx: sql.Transaction, publicId: string): Promise<number> {
    const request = await this.database.request(tx);
    request.input('publicId', sql.UniqueIdentifier, publicId);
    const result = await request.query(`
      UPDATE mail.Message SET
        Status = 'PENDING',
        AttemptCount = 0,
        NextAttemptAt = SYSUTCDATETIME(),
        LastErrorClass = NULL,
        LastError = NULL
      WHERE PublicId = @publicId AND Status = 'FAILED' AND ContentPurgedAt IS NULL;
    `);
    return result.rowsAffected[0];
  }

  async cancel(
    tx: sql.Transaction,
    publicId: string,
    actor: string,
  ): Promise<number> {
    const request = await this.database.request(tx);
    request.input('publicId', sql.UniqueIdentifier, publicId);
    request.input('cancelledBy', sql.NVarChar(100), actor);
    const result = await request.query(`
      UPDATE mail.Message SET
        Status = 'CANCELLED',
        CancelledBy = @cancelledBy
      WHERE PublicId = @publicId AND Status = 'PENDING';
    `);
    return result.rowsAffected[0];
  }

  private bindListFilter(
    request: sql.Request,
    filter: MessageListFilter,
  ): void {
    request.input('status', sql.VarChar(20), filter.status ?? null);
    request.input('category', sql.VarChar(30), filter.category ?? null);
    request.input('sourceModule', sql.VarChar(50), filter.sourceModule ?? null);
    request.input(
      'sourceReference',
      sql.NVarChar(100),
      filter.sourceReference ?? null,
    );
    request.input(
      'recipientEmail',
      sql.NVarChar(320),
      filter.recipientEmail ?? null,
    );
    request.input('createdFrom', sql.DateTime2(3), filter.createdFrom ?? null);
    request.input('createdTo', sql.DateTime2(3), filter.createdTo ?? null);
  }
}
