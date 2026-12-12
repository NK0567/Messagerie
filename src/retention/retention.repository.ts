import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';

export interface ContentPurgeBatchResult {
  purgedCount: number;
  storageKeys: string[];
}

const FINAL_STATUSES = ['SENT', 'FAILED', 'SUPPRESSED', 'CANCELLED'];

@Injectable()
export class RetentionRepository {
  constructor(private readonly database: MailDatabase) {}

  async purgeContentBatch(
    tx: sql.Transaction,
    contentDays: number,
    batchSize: number,
  ): Promise<ContentPurgeBatchResult> {
    const request = await this.database.request(tx);
    request.input('contentDays', sql.Int, contentDays);
    request.input('batchSize', sql.Int, batchSize);
    request.input(
      'statuses',
      sql.NVarChar(sql.MAX),
      JSON.stringify(FINAL_STATUSES),
    );
    const result = await request.query<
      { StorageKey: string } | { Total: number }
    >(`
      DECLARE @ids TABLE (Id bigint PRIMARY KEY);

      INSERT INTO @ids (Id)
      SELECT TOP (@batchSize) m.Id
      FROM mail.Message m
      WHERE m.CreatedAt < DATEADD(DAY, -@contentDays, SYSUTCDATETIME())
        AND m.ContentPurgedAt IS NULL
        AND m.Status IN (SELECT Value FROM OPENJSON(@statuses))
      ORDER BY m.Id;

      SELECT StorageKey FROM mail.MessageAttachment WHERE MessageId IN (SELECT Id FROM @ids);

      DELETE FROM mail.MessageAttachment WHERE MessageId IN (SELECT Id FROM @ids);

      UPDATE mail.Message SET
        BodyHtml = NULL,
        BodyText = NULL,
        ContentPurgedAt = SYSUTCDATETIME()
      WHERE Id IN (SELECT Id FROM @ids);

      SELECT COUNT(*) AS Total FROM @ids;
    `);
    const storageKeys = (result.recordsets[0] as { StorageKey: string }[]).map(
      (row) => row.StorageKey,
    );
    const purgedCount = (result.recordsets[1][0] as { Total: number }).Total;
    return { purgedCount, storageKeys };
  }

  async findOrphanedStorageKeys(storageKeys: string[]): Promise<string[]> {
    if (storageKeys.length === 0) {
      return [];
    }
    const request = await this.database.request();
    request.input('keys', sql.NVarChar(sql.MAX), JSON.stringify(storageKeys));
    const result = await request.query<{ StorageKey: string }>(`
      SELECT DISTINCT k.StorageKey
      FROM OPENJSON(@keys) WITH (StorageKey nvarchar(400) '$') AS k
      WHERE NOT EXISTS (
        SELECT 1 FROM mail.MessageAttachment a WHERE a.StorageKey = k.StorageKey
      );
    `);
    return result.recordset.map((row) => row.StorageKey);
  }

  async purgeOldMessagesBatch(
    tx: sql.Transaction,
    historyMonths: number,
    batchSize: number,
  ): Promise<number> {
    const request = await this.database.request(tx);
    request.input('historyMonths', sql.Int, historyMonths);
    request.input('batchSize', sql.Int, batchSize);
    const result = await request.query(`
      DELETE FROM mail.Message
      WHERE Id IN (
        SELECT TOP (@batchSize) Id FROM mail.Message
        WHERE CreatedAt < DATEADD(MONTH, -@historyMonths, SYSUTCDATETIME())
        ORDER BY Id
      );
    `);
    return result.rowsAffected[0];
  }

  async purgeEmptyBatchesBatch(
    tx: sql.Transaction,
    historyMonths: number,
    batchSize: number,
  ): Promise<number> {
    const request = await this.database.request(tx);
    request.input('historyMonths', sql.Int, historyMonths);
    request.input('batchSize', sql.Int, batchSize);
    const result = await request.query(`
      DELETE FROM mail.MailBatch
      WHERE Id IN (
        SELECT TOP (@batchSize) b.Id FROM mail.MailBatch b
        WHERE b.CreatedAt < DATEADD(MONTH, -@historyMonths, SYSUTCDATETIME())
          AND NOT EXISTS (SELECT 1 FROM mail.Message m WHERE m.BatchId = b.Id)
        ORDER BY b.Id
      );
    `);
    return result.rowsAffected[0];
  }
}
