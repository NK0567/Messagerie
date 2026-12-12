import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ErrorClass } from '../transports/transport.types.js';

export interface ClaimedAttempt {
  AttemptId: number;
  MessageId: number;
}

export interface ClaimParams {
  take: number;
  workerId: string;
  lockSeconds: number;
  accountId: number;
  bulk: boolean;
}

export interface AccountUsageRow {
  LastMinuteTotal: number;
  LastMinuteBulk: number;
  Last24hRecipients: number;
}

export interface HighFailureRateAccount {
  ProviderAccountId: number;
  Code: string;
  Total: number;
  Failed: number;
}

export interface CompleteAttemptUpdate {
  outcome: 'ACCEPTED' | 'FAILED' | 'AMBIGUOUS';
  errorClass: ErrorClass | null;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
  retryAfterSeconds: number | null;
  providerMessageId: string | null;
}

@Injectable()
export class AttemptRepository {
  constructor(private readonly database: MailDatabase) {}

  async claim(
    tx: sql.Transaction,
    params: ClaimParams,
  ): Promise<ClaimedAttempt[]> {
    const request = await this.database.request(tx);
    request.input('take', sql.Int, params.take);
    request.input('workerId', sql.NVarChar(100), params.workerId);
    request.input('lockSeconds', sql.Int, params.lockSeconds);
    request.input('accountId', sql.Int, params.accountId);

    const priorityFilter = params.bulk ? 'Priority = 9' : 'Priority < 9';

    const result = await request.query<ClaimedAttempt>(`
      DECLARE @claimed TABLE (Id bigint PRIMARY KEY);

      WITH next AS (
        SELECT TOP (@take) Id, Status, LockedBy, LockedUntil
        FROM mail.Message WITH (ROWLOCK, UPDLOCK, READPAST)
        WHERE Status = 'PENDING' AND NextAttemptAt <= SYSUTCDATETIME() AND ${priorityFilter}
        ORDER BY Priority, NextAttemptAt
      )
      UPDATE next
      SET Status = 'PROCESSING',
          LockedBy = @workerId,
          LockedUntil = DATEADD(SECOND, @lockSeconds, SYSUTCDATETIME())
      OUTPUT inserted.Id INTO @claimed;

      INSERT INTO mail.DeliveryAttempt
        (MessageId, AttemptNo, ProviderAccountId, WorkerId, StartedAt, RecipientCount, Outcome)
      OUTPUT inserted.Id AS AttemptId, inserted.MessageId
      SELECT c.Id,
             ISNULL((SELECT MAX(a.AttemptNo) FROM mail.DeliveryAttempt a
                     WHERE a.MessageId = c.Id), 0) + 1,
             @accountId, @workerId, SYSUTCDATETIME(),
             (SELECT COUNT(*) FROM mail.MessageRecipient r WHERE r.MessageId = c.Id),
             'IN_PROGRESS'
      FROM @claimed c;
    `);
    return result.recordset;
  }

  async getUsage(
    tx: sql.Transaction,
    accountId: number,
  ): Promise<AccountUsageRow> {
    const request = await this.database.request(tx);
    request.input('accountId', sql.Int, accountId);
    const result = await request.query<AccountUsageRow>(`
      SELECT
        ISNULL(SUM(CASE WHEN a.StartedAt > DATEADD(MINUTE, -1, SYSUTCDATETIME()) THEN 1 ELSE 0 END), 0)
          AS LastMinuteTotal,
        ISNULL(SUM(CASE WHEN a.StartedAt > DATEADD(MINUTE, -1, SYSUTCDATETIME())
                         AND m.Category = 'BULK' THEN 1 ELSE 0 END), 0) AS LastMinuteBulk,
        ISNULL(SUM(a.RecipientCount), 0) AS Last24hRecipients
      FROM mail.DeliveryAttempt a
      JOIN mail.Message m ON m.Id = a.MessageId
      WHERE a.ProviderAccountId = @accountId
        AND a.StartedAt > DATEADD(HOUR, -24, SYSUTCDATETIME());
    `);
    return result.recordset[0];
  }

  async findHighFailureRateAccounts(
    minAttempts: number,
    minFailureRate: number,
  ): Promise<HighFailureRateAccount[]> {
    const request = await this.database.request();
    request.input('minAttempts', sql.Int, minAttempts);
    request.input('minFailureRate', sql.Float, minFailureRate);
    const result = await request.query<HighFailureRateAccount>(`
      SELECT a.ProviderAccountId, p.Code,
        COUNT(*) AS Total,
        SUM(CASE WHEN a.Outcome = 'FAILED' THEN 1 ELSE 0 END) AS Failed
      FROM mail.DeliveryAttempt a
      JOIN mail.ProviderAccount p ON p.Id = a.ProviderAccountId
      WHERE a.StartedAt > DATEADD(HOUR, -1, SYSUTCDATETIME())
      GROUP BY a.ProviderAccountId, p.Code
      HAVING COUNT(*) >= @minAttempts
        AND (SUM(CASE WHEN a.Outcome = 'FAILED' THEN 1.0 ELSE 0 END) / COUNT(*)) >= @minFailureRate;
    `);
    return result.recordset;
  }

  async completeAttempt(
    tx: sql.Transaction,
    attemptId: number,
    update: CompleteAttemptUpdate,
  ): Promise<void> {
    const request = await this.database.request(tx);
    request.input('attemptId', sql.BigInt, attemptId);
    request.input('outcome', sql.VarChar(12), update.outcome);
    request.input('errorClass', sql.VarChar(30), update.errorClass);
    request.input('errorCode', sql.NVarChar(50), update.errorCode);
    request.input('errorMessage', sql.NVarChar(2000), update.errorMessage);
    request.input('durationMs', sql.Int, update.durationMs);
    request.input('retryAfterSeconds', sql.Int, update.retryAfterSeconds);
    request.input(
      'providerMessageId',
      sql.NVarChar(200),
      update.providerMessageId,
    );
    await request.query(`
      UPDATE mail.DeliveryAttempt SET
        Outcome = @outcome,
        ErrorClass = @errorClass,
        ErrorCode = @errorCode,
        ErrorMessage = @errorMessage,
        DurationMs = @durationMs,
        RetryAfterSeconds = @retryAfterSeconds,
        ProviderMessageId = @providerMessageId
      WHERE Id = @attemptId;
    `);
  }
}
