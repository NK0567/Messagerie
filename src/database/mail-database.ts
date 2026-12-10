import { Inject, Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MAIL_OPTIONS } from '../mail.constants.js';
import type { ResolvedMailOptions } from '../mail-options.js';

@Injectable()
export class MailDatabase {
  constructor(
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async request(transaction?: sql.Transaction): Promise<sql.Request> {
    if (transaction) {
      return new sql.Request(transaction);
    }
    return new sql.Request(await this.options.getPool());
  }

  async transaction<T>(work: (tx: sql.Transaction) => Promise<T>): Promise<T> {
    const tx = new sql.Transaction(await this.options.getPool());
    await tx.begin();
    try {
      const result = await work(tx);
      await tx.commit();
      return result;
    } catch (error) {
      await tx.rollback().catch(() => undefined);
      throw error;
    }
  }

  async lock(
    tx: sql.Transaction,
    resource: string,
    timeoutMs: number,
  ): Promise<boolean> {
    const request = new sql.Request(tx);
    request.input('resource', sql.NVarChar(255), resource);
    request.input('timeout', sql.Int, timeoutMs);
    const result = await request.query<{ LockResult: number }>(`
      DECLARE @r int;
      EXEC @r = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
        @LockOwner = 'Transaction', @LockTimeout = @timeout;
      SELECT @r AS LockResult;`);
    return result.recordset[0].LockResult >= 0;
  }
}
