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
}
