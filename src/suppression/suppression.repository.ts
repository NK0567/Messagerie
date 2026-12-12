import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';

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
}
