import { Injectable } from '@nestjs/common';
import * as sql from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type {
  AccountHealthStatus,
  ProviderAccountListRow,
  ProviderAccountRow,
  ProviderType,
} from './account.types.js';

const LIST_COLUMNS = `
  Id, Code, Name, ProviderType, Settings, SecretKeyVersion, SecretExpiresAt,
  FromAddress, FromName, ReplyToAddress, MaxMessagesPerMinute, MaxRecipientsPerDay,
  MaxMessageSizeKb, IsEnabled, HealthStatus, LastTestAt, LastTestBy, LastError,
  LastErrorAt, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy, RowVersion
`;

export interface InsertProviderAccountRow {
  Code: string;
  Name: string;
  ProviderType: ProviderType;
  Settings: string;
  SecretCipher: Buffer | null;
  SecretKeyVersion: number | null;
  SecretExpiresAt: Date | null;
  FromAddress: string;
  FromName: string | null;
  ReplyToAddress: string | null;
  MaxMessagesPerMinute: number | null;
  MaxRecipientsPerDay: number | null;
  MaxMessageSizeKb: number | null;
  CreatedBy: string;
}

export interface UpdateProviderAccountRow {
  Id: number;
  RowVersion: Buffer;
  Name: string;
  Settings: string;
  SecretCipher: Buffer | null;
  SecretKeyVersion: number | null;
  SecretExpiresAt: Date | null;
  FromAddress: string;
  FromName: string | null;
  ReplyToAddress: string | null;
  MaxMessagesPerMinute: number | null;
  MaxRecipientsPerDay: number | null;
  MaxMessageSizeKb: number | null;
  HealthStatus: AccountHealthStatus;
  UpdatedBy: string;
}

export interface AccountSecret {
  SecretCipher: Buffer;
  SecretKeyVersion: number;
}

@Injectable()
export class AccountRepository {
  constructor(private readonly database: MailDatabase) {}

  async findAll(): Promise<ProviderAccountListRow[]> {
    const request = await this.database.request();
    const result = await request.query<ProviderAccountListRow>(`
      SELECT ${LIST_COLUMNS} FROM mail.ProviderAccount ORDER BY Code;
    `);
    return result.recordset;
  }

  async findById(id: number): Promise<ProviderAccountListRow | null> {
    const request = await this.database.request();
    request.input('id', sql.Int, id);
    const result = await request.query<ProviderAccountListRow>(`
      SELECT ${LIST_COLUMNS} FROM mail.ProviderAccount WHERE Id = @id;
    `);
    return result.recordset[0] ?? null;
  }

  async findByCode(code: string): Promise<ProviderAccountListRow | null> {
    const request = await this.database.request();
    request.input('code', sql.NVarChar(50), code);
    const result = await request.query<ProviderAccountListRow>(`
      SELECT ${LIST_COLUMNS} FROM mail.ProviderAccount WHERE Code = @code;
    `);
    return result.recordset[0] ?? null;
  }

  async findSecret(id: number): Promise<AccountSecret | null> {
    const request = await this.database.request();
    request.input('id', sql.Int, id);
    const result = await request.query<ProviderAccountRow>(`
      SELECT SecretCipher, SecretKeyVersion FROM mail.ProviderAccount WHERE Id = @id;
    `);
    const row = result.recordset[0];
    if (!row || row.SecretCipher === null || row.SecretKeyVersion === null) {
      return null;
    }
    return {
      SecretCipher: row.SecretCipher,
      SecretKeyVersion: row.SecretKeyVersion,
    };
  }

  async insert(row: InsertProviderAccountRow): Promise<number> {
    const request = await this.database.request();
    request.input('code', sql.NVarChar(50), row.Code);
    request.input('name', sql.NVarChar(100), row.Name);
    request.input('providerType', sql.VarChar(20), row.ProviderType);
    request.input('settings', sql.NVarChar(sql.MAX), row.Settings);
    request.input('secretCipher', sql.VarBinary(sql.MAX), row.SecretCipher);
    request.input('secretKeyVersion', sql.TinyInt, row.SecretKeyVersion);
    request.input('secretExpiresAt', sql.Date, row.SecretExpiresAt);
    request.input('fromAddress', sql.NVarChar(320), row.FromAddress);
    request.input('fromName', sql.NVarChar(150), row.FromName);
    request.input('replyToAddress', sql.NVarChar(320), row.ReplyToAddress);
    request.input('maxMessagesPerMinute', sql.Int, row.MaxMessagesPerMinute);
    request.input('maxRecipientsPerDay', sql.Int, row.MaxRecipientsPerDay);
    request.input('maxMessageSizeKb', sql.Int, row.MaxMessageSizeKb);
    request.input('createdBy', sql.NVarChar(100), row.CreatedBy);

    const result = await request.query<{ Id: number }>(`
      INSERT INTO mail.ProviderAccount (
        Code, Name, ProviderType, Settings, SecretCipher, SecretKeyVersion, SecretExpiresAt,
        FromAddress, FromName, ReplyToAddress, MaxMessagesPerMinute, MaxRecipientsPerDay,
        MaxMessageSizeKb, CreatedBy
      )
      OUTPUT INSERTED.Id
      VALUES (
        @code, @name, @providerType, @settings, @secretCipher, @secretKeyVersion, @secretExpiresAt,
        @fromAddress, @fromName, @replyToAddress, @maxMessagesPerMinute, @maxRecipientsPerDay,
        @maxMessageSizeKb, @createdBy
      );
    `);
    return result.recordset[0].Id;
  }

  async update(row: UpdateProviderAccountRow): Promise<number> {
    const request = await this.database.request();
    request.input('id', sql.Int, row.Id);
    request.input('rowVersion', sql.Binary(), row.RowVersion);
    request.input('name', sql.NVarChar(100), row.Name);
    request.input('settings', sql.NVarChar(sql.MAX), row.Settings);
    request.input('secretCipher', sql.VarBinary(sql.MAX), row.SecretCipher);
    request.input('secretKeyVersion', sql.TinyInt, row.SecretKeyVersion);
    request.input('secretExpiresAt', sql.Date, row.SecretExpiresAt);
    request.input('fromAddress', sql.NVarChar(320), row.FromAddress);
    request.input('fromName', sql.NVarChar(150), row.FromName);
    request.input('replyToAddress', sql.NVarChar(320), row.ReplyToAddress);
    request.input('maxMessagesPerMinute', sql.Int, row.MaxMessagesPerMinute);
    request.input('maxRecipientsPerDay', sql.Int, row.MaxRecipientsPerDay);
    request.input('maxMessageSizeKb', sql.Int, row.MaxMessageSizeKb);
    request.input('healthStatus', sql.VarChar(20), row.HealthStatus);
    request.input('updatedBy', sql.NVarChar(100), row.UpdatedBy);

    const result = await request.query(`
      UPDATE mail.ProviderAccount SET
        Name = @name,
        Settings = @settings,
        SecretCipher = @secretCipher,
        SecretKeyVersion = @secretKeyVersion,
        SecretExpiresAt = @secretExpiresAt,
        FromAddress = @fromAddress,
        FromName = @fromName,
        ReplyToAddress = @replyToAddress,
        MaxMessagesPerMinute = @maxMessagesPerMinute,
        MaxRecipientsPerDay = @maxRecipientsPerDay,
        MaxMessageSizeKb = @maxMessageSizeKb,
        HealthStatus = @healthStatus,
        UpdatedAt = SYSUTCDATETIME(),
        UpdatedBy = @updatedBy
      WHERE Id = @id AND RowVersion = @rowVersion;
    `);
    return result.rowsAffected[0];
  }

  async setEnabled(
    id: number,
    isEnabled: boolean,
    updatedBy: string,
  ): Promise<number> {
    const request = await this.database.request();
    request.input('id', sql.Int, id);
    request.input('isEnabled', sql.Bit, isEnabled);
    request.input('updatedBy', sql.NVarChar(100), updatedBy);
    const result = await request.query(`
      UPDATE mail.ProviderAccount SET
        IsEnabled = @isEnabled,
        UpdatedAt = SYSUTCDATETIME(),
        UpdatedBy = @updatedBy
      WHERE Id = @id;
    `);
    return result.rowsAffected[0];
  }

  async setHealth(
    id: number,
    healthStatus: AccountHealthStatus,
    lastTestAt: Date,
    lastTestBy: string,
    lastError: string | null,
    lastErrorAt: Date | null,
  ): Promise<number> {
    const request = await this.database.request();
    request.input('id', sql.Int, id);
    request.input('healthStatus', sql.VarChar(20), healthStatus);
    request.input('lastTestAt', sql.DateTime2(3), lastTestAt);
    request.input('lastTestBy', sql.NVarChar(100), lastTestBy);
    request.input('lastError', sql.NVarChar(2000), lastError);
    request.input('lastErrorAt', sql.DateTime2(3), lastErrorAt);
    const result = await request.query(`
      UPDATE mail.ProviderAccount SET
        HealthStatus = @healthStatus,
        LastTestAt = @lastTestAt,
        LastTestBy = @lastTestBy,
        LastError = @lastError,
        LastErrorAt = @lastErrorAt
      WHERE Id = @id;
    `);
    return result.rowsAffected[0];
  }
}
