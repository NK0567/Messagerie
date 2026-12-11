import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type {
  InsertAttachmentRow,
  InsertBatchRow,
  InsertMessageRow,
  InsertRecipientRow,
  MessageSummaryRow,
} from './message.types.js';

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
}
