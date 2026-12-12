import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type {
  RoutingPolicyMemberRow,
  RoutingPolicyRow,
} from './policy.types.js';

@Injectable()
export class PolicyRepository {
  constructor(private readonly database: MailDatabase) {}

  async getActivePolicy(): Promise<RoutingPolicyRow | null> {
    const request = await this.database.request();
    const result = await request.query<RoutingPolicyRow>(`
      SELECT Id, Code, Name, Strategy, Category, IsActive, MaxAttempts,
        RetryDelaysSeconds, RetryOnAmbiguous, BulkRateSharePercent
      FROM mail.RoutingPolicy
      WHERE IsActive = 1 AND Category IS NULL;
    `);
    return result.recordset[0] ?? null;
  }

  async getActiveMember(
    policyId: number,
  ): Promise<RoutingPolicyMemberRow | null> {
    const request = await this.database.request();
    request.input('policyId', sql.Int, policyId);
    const result = await request.query<RoutingPolicyMemberRow>(`
      SELECT TOP (1) PolicyId, ProviderAccountId, Priority, Weight, IsEnabled
      FROM mail.RoutingPolicyMember
      WHERE PolicyId = @policyId AND IsEnabled = 1
      ORDER BY Priority;
    `);
    return result.recordset[0] ?? null;
  }

  async replaceMember(
    tx: sql.Transaction,
    policyId: number,
    accountId: number,
    actor: string,
  ): Promise<void> {
    const request = await this.database.request(tx);
    request.input('policyId', sql.Int, policyId);
    request.input('accountId', sql.Int, accountId);
    request.input('createdBy', sql.NVarChar(100), actor);
    await request.query(`
      DELETE FROM mail.RoutingPolicyMember WHERE PolicyId = @policyId;
      INSERT INTO mail.RoutingPolicyMember (PolicyId, ProviderAccountId, CreatedBy)
      VALUES (@policyId, @accountId, @createdBy);
    `);
  }

  async update(
    policyId: number,
    input: {
      maxAttempts: number;
      retryDelaysSeconds: string;
      retryOnAmbiguous: boolean;
      bulkRateSharePercent: number;
    },
    actor: string,
  ): Promise<void> {
    const request = await this.database.request();
    request.input('policyId', sql.Int, policyId);
    request.input('maxAttempts', sql.TinyInt, input.maxAttempts);
    request.input(
      'retryDelaysSeconds',
      sql.VarChar(100),
      input.retryDelaysSeconds,
    );
    request.input('retryOnAmbiguous', sql.Bit, input.retryOnAmbiguous);
    request.input(
      'bulkRateSharePercent',
      sql.TinyInt,
      input.bulkRateSharePercent,
    );
    request.input('updatedBy', sql.NVarChar(100), actor);
    await request.query(`
      UPDATE mail.RoutingPolicy SET
        MaxAttempts = @maxAttempts,
        RetryDelaysSeconds = @retryDelaysSeconds,
        RetryOnAmbiguous = @retryOnAmbiguous,
        BulkRateSharePercent = @bulkRateSharePercent,
        UpdatedAt = SYSUTCDATETIME(),
        UpdatedBy = @updatedBy
      WHERE Id = @policyId;
    `);
  }
}
