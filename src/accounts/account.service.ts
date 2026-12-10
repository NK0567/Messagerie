import { Inject, Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../database/sql-errors.js';
import { MAIL_OPTIONS } from '../mail.constants.js';
import { MailError } from '../mail.errors.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { SecretCipher } from '../secrets/secret-cipher.js';
import { parseSettings } from './account-settings.js';
import {
  AccountRepository,
  type InsertProviderAccountRow,
  type UpdateProviderAccountRow,
} from './account.repository.js';
import { rowVersionFromBase64, toProviderAccount } from './account.parser.js';
import type {
  AccountHealthStatus,
  GraphSettings,
  ProviderAccount,
  ProviderType,
  ResolvedAccount,
  SmtpSettings,
} from './account.types.js';

export interface CreateProviderAccountInput {
  code: string;
  name: string;
  providerType: ProviderType;
  settings: unknown;
  fromAddress: string;
  fromName?: string | null;
  replyToAddress?: string | null;
  maxMessagesPerMinute?: number | null;
  maxRecipientsPerDay?: number | null;
  maxMessageSizeKb?: number | null;
  secret?: string;
  secretExpiresAt?: Date | null;
}

export interface UpdateProviderAccountInput {
  rowVersion: string;
  name: string;
  settings: unknown;
  fromAddress: string;
  fromName?: string | null;
  replyToAddress?: string | null;
  maxMessagesPerMinute?: number | null;
  maxRecipientsPerDay?: number | null;
  maxMessageSizeKb?: number | null;
  secret?: string;
  secretExpiresAt?: Date | null;
}

function accountNotFound(id: number): never {
  throw new MailError(
    'mail.ACCOUNT_NOT_FOUND',
    `Compte d'envoi ${id} introuvable.`,
    { id },
  );
}

@Injectable()
export class AccountService {
  constructor(
    private readonly repository: AccountRepository,
    private readonly secretCipher: SecretCipher,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async list(): Promise<ProviderAccount[]> {
    const rows = await this.repository.findAll();
    return rows.map((row) => toProviderAccount(row, this.options.environment));
  }

  async get(id: number): Promise<ProviderAccount> {
    const row = await this.repository.findById(id);
    if (!row) {
      accountNotFound(id);
    }
    return toProviderAccount(row, this.options.environment);
  }

  async create(
    input: CreateProviderAccountInput,
    actor: string,
  ): Promise<ProviderAccount> {
    const settings = parseSettings(
      input.providerType,
      input.settings,
      this.options.environment,
      input.fromAddress,
    );
    this.requireSecretWhenNeeded(input.providerType, settings, input.secret);

    const existing = await this.repository.findByCode(input.code);
    if (existing) {
      throw new MailError(
        'mail.INVALID_SETTINGS',
        `Code ${input.code} deja utilise.`,
        {
          fields: ['code'],
        },
      );
    }

    const encrypted = input.secret
      ? this.secretCipher.encrypt(input.secret)
      : undefined;
    const row: InsertProviderAccountRow = {
      Code: input.code,
      Name: input.name,
      ProviderType: input.providerType,
      Settings: JSON.stringify(settings),
      SecretCipher: encrypted?.cipher ?? null,
      SecretKeyVersion: encrypted?.keyVersion ?? null,
      SecretExpiresAt: input.secretExpiresAt ?? null,
      FromAddress: input.fromAddress,
      FromName: input.fromName ?? null,
      ReplyToAddress: input.replyToAddress ?? null,
      MaxMessagesPerMinute: input.maxMessagesPerMinute ?? null,
      MaxRecipientsPerDay: input.maxRecipientsPerDay ?? null,
      MaxMessageSizeKb: input.maxMessageSizeKb ?? null,
      CreatedBy: actor,
    };

    let id: number;
    try {
      id = await this.repository.insert(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new MailError(
          'mail.INVALID_SETTINGS',
          `Code ${input.code} deja utilise.`,
          {
            fields: ['code'],
          },
        );
      }
      throw error;
    }

    return this.get(id);
  }

  async update(
    id: number,
    input: UpdateProviderAccountInput,
    actor: string,
  ): Promise<ProviderAccount> {
    const existing = await this.repository.findById(id);
    if (!existing) {
      accountNotFound(id);
    }

    const settings = parseSettings(
      existing.ProviderType,
      input.settings,
      this.options.environment,
      input.fromAddress,
    );
    const existingSettings = parseSettings(
      existing.ProviderType,
      JSON.parse(existing.Settings),
      this.options.environment,
      existing.FromAddress,
    );
    const settingsChanged =
      JSON.stringify(existingSettings) !== JSON.stringify(settings);
    const fromAddressChanged = input.fromAddress !== existing.FromAddress;

    let secretCipher: Buffer | null;
    let secretKeyVersion: number | null;
    let secretChanged = false;
    if (input.secret) {
      const encrypted = this.secretCipher.encrypt(input.secret);
      secretCipher = encrypted.cipher;
      secretKeyVersion = encrypted.keyVersion;
      secretChanged = true;
    } else {
      const existingSecret = await this.repository.findSecret(id);
      secretCipher = existingSecret?.SecretCipher ?? null;
      secretKeyVersion = existingSecret?.SecretKeyVersion ?? null;
    }

    const healthStatus: AccountHealthStatus =
      settingsChanged || fromAddressChanged || secretChanged
        ? 'UNTESTED'
        : existing.HealthStatus;

    const row: UpdateProviderAccountRow = {
      Id: id,
      RowVersion: rowVersionFromBase64(input.rowVersion),
      Name: input.name,
      Settings: JSON.stringify(settings),
      SecretCipher: secretCipher,
      SecretKeyVersion: secretKeyVersion,
      SecretExpiresAt: input.secretExpiresAt ?? existing.SecretExpiresAt,
      FromAddress: input.fromAddress,
      FromName: input.fromName ?? null,
      ReplyToAddress: input.replyToAddress ?? null,
      MaxMessagesPerMinute: input.maxMessagesPerMinute ?? null,
      MaxRecipientsPerDay: input.maxRecipientsPerDay ?? null,
      MaxMessageSizeKb: input.maxMessageSizeKb ?? null,
      HealthStatus: healthStatus,
      UpdatedBy: actor,
    };

    const rowsAffected = await this.repository.update(row);
    if (rowsAffected === 0) {
      throw new MailError(
        'mail.CONCURRENT_UPDATE',
        `Le compte ${id} a ete modifie entre temps.`,
        { id },
      );
    }

    return this.get(id);
  }

  async setEnabled(
    id: number,
    isEnabled: boolean,
    actor: string,
  ): Promise<ProviderAccount> {
    const rowsAffected = await this.repository.setEnabled(id, isEnabled, actor);
    if (rowsAffected === 0) {
      accountNotFound(id);
    }
    return this.get(id);
  }

  async resolve(id: number): Promise<ResolvedAccount> {
    const row = await this.repository.findById(id);
    if (!row) {
      accountNotFound(id);
    }

    const settings = parseSettings(
      row.ProviderType,
      JSON.parse(row.Settings),
      this.options.environment,
      row.FromAddress,
    );

    let secret: string | undefined;
    if (row.SecretKeyVersion !== null) {
      const encrypted = await this.repository.findSecret(id);
      if (encrypted) {
        secret = this.secretCipher.decrypt({
          cipher: encrypted.SecretCipher,
          keyVersion: encrypted.SecretKeyVersion,
        });
      }
    }

    return {
      id: row.Id,
      code: row.Code,
      providerType: row.ProviderType,
      settings,
      fromAddress: row.FromAddress,
      fromName: row.FromName,
      replyToAddress: row.ReplyToAddress,
      secret,
    };
  }

  private requireSecretWhenNeeded(
    providerType: ProviderType,
    settings: SmtpSettings | GraphSettings,
    secret: string | undefined,
  ): void {
    const secretRequired =
      providerType === 'MS_GRAPH' ||
      (settings as SmtpSettings).authType === 'LOGIN';
    if (secretRequired && !secret) {
      throw new MailError(
        'mail.INVALID_SETTINGS',
        'Un secret est obligatoire pour ce compte.',
        {
          fields: ['secret'],
        },
      );
    }
  }
}
