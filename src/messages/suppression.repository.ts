import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import {
  PAGE_SIZE,
  pageOffset,
  type Page,
  type PageResult,
} from '../pagination.js';

export type SuppressionReason =
  'HARD_BOUNCE' | 'COMPLAINT' | 'UNSUBSCRIBE' | 'MANUAL';

export interface SuppressionRow {
  Id: number;
  Email: string;
  Reason: SuppressionReason;
  Comment: string | null;
  SourceMessageId: number | null;
  ExpiresAt: Date | null;
  CreatedAt: Date;
  CreatedBy: string;
}

export interface SuppressionListFilter {
  email?: string;
  reason?: SuppressionReason;
}

const LIST_COLUMNS = `
  Id, Email, Reason, Comment, SourceMessageId, ExpiresAt, CreatedAt, CreatedBy
`;

@Injectable()
export class SuppressionRepository {
  constructor(private readonly database: MailDatabase) {}

  async findActiveAmong(emails: string[]): Promise<Set<string>> {
    if (emails.length === 0) {
      return new Set();
    }
    const request = await this.database.request();
    request.input('emails', sql.NVarChar(sql.MAX), JSON.stringify(emails));
    const result = await request.query<{ Email: string }>(`
      SELECT s.Email
      FROM mail.Suppression s
      INNER JOIN OPENJSON(@emails) WITH (Email nvarchar(320) '$') AS j
        ON j.Email = s.Email
      WHERE s.ExpiresAt IS NULL OR s.ExpiresAt > SYSUTCDATETIME();
    `);
    return new Set(result.recordset.map((row) => row.Email));
  }

  async addIfMissing(
    tx: sql.Transaction,
    email: string,
    reason: 'HARD_BOUNCE' | 'COMPLAINT' | 'UNSUBSCRIBE' | 'MANUAL',
    sourceMessageId: number,
    createdBy: string,
  ): Promise<void> {
    const request = await this.database.request(tx);
    request.input('email', sql.NVarChar(320), email);
    request.input('reason', sql.VarChar(20), reason);
    request.input('sourceMessageId', sql.BigInt, sourceMessageId);
    request.input('createdBy', sql.NVarChar(100), createdBy);
    await request.query(`
      IF NOT EXISTS (SELECT 1 FROM mail.Suppression WHERE Email = @email)
      INSERT INTO mail.Suppression (Email, Reason, SourceMessageId, CreatedBy)
      VALUES (@email, @reason, @sourceMessageId, @createdBy);
    `);
  }

  async findByEmail(email: string): Promise<SuppressionRow | null> {
    const request = await this.database.request();
    request.input('email', sql.NVarChar(320), email);
    const result = await request.query<SuppressionRow>(`
      SELECT ${LIST_COLUMNS} FROM mail.Suppression WHERE Email = @email;
    `);
    return result.recordset[0] ?? null;
  }

  async list(
    filter: SuppressionListFilter,
    page: Page,
  ): Promise<PageResult<SuppressionRow>> {
    const request = await this.database.request();
    request.input('email', sql.NVarChar(320), filter.email ?? null);
    request.input('reason', sql.VarChar(20), filter.reason ?? null);
    request.input('offset', sql.Int, pageOffset(page));
    request.input('pageSize', sql.Int, PAGE_SIZE);
    const result = await request.query<{ Total: number } | SuppressionRow>(`
      SELECT COUNT(*) AS Total FROM mail.Suppression
      WHERE (@email IS NULL OR Email = @email) AND (@reason IS NULL OR Reason = @reason);

      SELECT ${LIST_COLUMNS} FROM mail.Suppression
      WHERE (@email IS NULL OR Email = @email) AND (@reason IS NULL OR Reason = @reason)
      ORDER BY CreatedAt DESC
      OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
    `);
    const total = (result.recordsets[0][0] as { Total: number }).Total;
    const items = result.recordsets[1] as SuppressionRow[];
    return {
      items,
      total,
      page: Math.max(1, Math.floor(page.page)),
      pageSize: PAGE_SIZE,
    };
  }

  async insertManual(
    email: string,
    comment: string | null,
    actor: string,
  ): Promise<number> {
    const request = await this.database.request();
    request.input('email', sql.NVarChar(320), email);
    request.input('comment', sql.NVarChar(500), comment);
    request.input('createdBy', sql.NVarChar(100), actor);
    const result = await request.query<{ Id: number }>(`
      INSERT INTO mail.Suppression (Email, Reason, Comment, CreatedBy)
      OUTPUT INSERTED.Id
      VALUES (@email, 'MANUAL', @comment, @createdBy);
    `);
    return result.recordset[0].Id;
  }

  async remove(id: number, actor: string): Promise<number> {
    const request = await this.database.request();
    request.input('id', sql.Int, id);
    request.input('updatedBy', sql.NVarChar(100), actor);
    const result = await request.query(`
      UPDATE mail.Suppression SET UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @updatedBy
      WHERE Id = @id;

      DELETE FROM mail.Suppression WHERE Id = @id;
    `);
    return result.rowsAffected[1];
  }
}
