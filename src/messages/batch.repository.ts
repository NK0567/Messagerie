import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import {
  PAGE_SIZE,
  pageOffset,
  type Page,
  type PageResult,
} from '../pagination.js';
import type {
  MailBatchStatus,
  MessageCategory,
  MessageStatus,
} from './message.types.js';

export interface MailBatchRow {
  Id: number;
  PublicId: string;
  Label: string;
  Category: MessageCategory;
  SourceModule: string;
  SourceReference: string | null;
  TotalCount: number;
  Status: MailBatchStatus;
  CreatedAt: Date;
  CreatedBy: string;
  CompletedAt: Date | null;
  CancelledAt: Date | null;
  CancelledBy: string | null;
}

export type MessageStatusCounts = Partial<Record<MessageStatus, number>>;

const BATCH_COLUMNS = `
  Id, PublicId, Label, Category, SourceModule, SourceReference, TotalCount, Status,
  CreatedAt, CreatedBy, CompletedAt, CancelledAt, CancelledBy
`;

@Injectable()
export class BatchRepository {
  constructor(private readonly database: MailDatabase) {}

  async list(page: Page): Promise<PageResult<MailBatchRow>> {
    const request = await this.database.request();
    request.input('offset', sql.Int, pageOffset(page));
    request.input('pageSize', sql.Int, PAGE_SIZE);
    const result = await request.query<{ Total: number } | MailBatchRow>(`
      SELECT COUNT(*) AS Total FROM mail.MailBatch;

      SELECT ${BATCH_COLUMNS} FROM mail.MailBatch
      ORDER BY CreatedAt DESC
      OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
    `);
    const total = (result.recordsets[0][0] as { Total: number }).Total;
    const items = result.recordsets[1] as MailBatchRow[];
    return {
      items,
      total,
      page: Math.max(1, Math.floor(page.page)),
      pageSize: PAGE_SIZE,
    };
  }

  async findByPublicId(publicId: string): Promise<MailBatchRow | null> {
    const request = await this.database.request();
    request.input('publicId', sql.UniqueIdentifier, publicId);
    const result = await request.query<MailBatchRow>(`
      SELECT ${BATCH_COLUMNS} FROM mail.MailBatch WHERE PublicId = @publicId;
    `);
    return result.recordset[0] ?? null;
  }

  async countsByStatus(batchId: number): Promise<MessageStatusCounts> {
    const request = await this.database.request();
    request.input('batchId', sql.BigInt, batchId);
    const result = await request.query<{
      Status: MessageStatus;
      Count: number;
    }>(`
      SELECT Status, COUNT(*) AS Count FROM mail.Message
      WHERE BatchId = @batchId GROUP BY Status;
    `);
    const counts: MessageStatusCounts = {};
    for (const row of result.recordset) {
      counts[row.Status] = row.Count;
    }
    return counts;
  }

  async cancel(
    tx: sql.Transaction,
    batchId: number,
    actor: string,
  ): Promise<void> {
    const request = await this.database.request(tx);
    request.input('batchId', sql.BigInt, batchId);
    request.input('cancelledBy', sql.NVarChar(100), actor);
    await request.query(`
      UPDATE mail.Message SET Status = 'CANCELLED', CancelledBy = @cancelledBy
      WHERE BatchId = @batchId AND Status = 'PENDING';

      UPDATE mail.MailBatch SET
        Status = 'CANCELLED',
        CancelledAt = SYSUTCDATETIME(),
        CancelledBy = @cancelledBy
      WHERE Id = @batchId;
    `);
  }
}
