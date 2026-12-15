import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AccountRepository } from '../accounts/account.repository.js';
import { AccountService } from '../accounts/account.service.js';
import type {
  AccountHealthStatus,
  ProviderAccount,
} from '../accounts/account.types.js';
import { ConfigCache } from '../dispatch/config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import { MailDispatcher } from '../dispatch/mail-dispatcher.js';
import { MAIL_OPTIONS } from '../mail.constants.js';
import { EMAIL_PATTERN } from '../mail-options.js';
import { MailError } from '../mail.errors.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import {
  BatchRepository,
  type MailBatchRow,
  type MessageStatusCounts,
} from '../messages/batch.repository.js';
import { MessageRepository } from '../messages/message.repository.js';
import type {
  MailBatchStatus,
  MessageCategory,
  MessageDetail,
  MessageListFilter,
  MessageListRow,
} from '../messages/message.types.js';
import type { Page, PageResult } from '../pagination.js';
import { toRoutingPolicy } from '../policy/policy.parser.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import type { RoutingPolicy } from '../policy/policy.types.js';
import {
  validatePolicyInput,
  type UpdatePolicyInput,
} from '../policy/policy.validation.js';
import { normalizeAddress } from '../messages/recipient-rules.js';
import {
  SuppressionRepository,
  type SuppressionListFilter,
  type SuppressionRow,
} from '../messages/suppression.repository.js';
import { TransportRegistry } from '../transports/transport.registry.js';
import type {
  MailAddress,
  OutboundMail,
  SendOutcome,
} from '../transports/transport.types.js';

export interface ActivateAccountOptions {
  acknowledgeUntested: boolean;
}

export type AdminProviderAccount = ProviderAccount & { isActive: boolean };

export interface AddSuppressionInput {
  email: string;
  comment?: string | null;
}

export interface BatchSummary {
  publicId: string;
  label: string;
  category: MessageCategory;
  sourceModule: string;
  sourceReference: string | null;
  totalCount: number;
  status: MailBatchStatus;
  createdAt: Date;
  createdBy: string;
  completedAt: Date | null;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  counts: MessageStatusCounts;
  estimatedCompletionAt: Date | null;
}

function invalidEmail(): never {
  throw new MailError('mail.INVALID_REQUEST', 'Adresse email invalide.', {
    fields: ['email'],
  });
}

@Injectable()
export class MailAdminService {
  private readonly logger = new Logger('MailAdminService');

  constructor(
    private readonly accountService: AccountService,
    private readonly accountRepository: AccountRepository,
    private readonly policyRepository: PolicyRepository,
    private readonly database: MailDatabase,
    private readonly transportRegistry: TransportRegistry,
    private readonly configCache: ConfigCache,
    private readonly messageRepository: MessageRepository,
    private readonly batchRepository: BatchRepository,
    private readonly suppressionRepository: SuppressionRepository,
    private readonly dispatcher: MailDispatcher,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async testAccount(
    accountId: number,
    to: string,
    actor: string,
  ): Promise<SendOutcome> {
    const account = await this.accountService.get(accountId);
    const resolvedAccount = await this.accountService.resolve(accountId);
    const transport = this.transportRegistry.get(account.providerType);

    const verifyOutcome = await transport.verify(resolvedAccount);
    const outcome: SendOutcome =
      verifyOutcome.status === 'FAILED'
        ? verifyOutcome
        : await transport.send(
            this.buildTestMail(
              account.code,
              account.fromAddress,
              account.fromName,
              to,
            ),
            resolvedAccount,
          );

    const healthStatus: AccountHealthStatus =
      outcome.status === 'ACCEPTED'
        ? 'OK'
        : outcome.errorClass === 'AUTH'
          ? 'ERROR'
          : account.healthStatus;

    const now = new Date();
    await this.accountRepository.setHealth(
      accountId,
      healthStatus,
      now,
      actor,
      outcome.status === 'FAILED' ? outcome.message : null,
      outcome.status === 'FAILED' ? now : null,
    );

    await transport.release(accountId);
    this.configCache.invalidate();

    return outcome;
  }

  async activateAccount(
    accountId: number,
    { acknowledgeUntested }: ActivateAccountOptions,
    actor: string,
  ): Promise<void> {
    const account = await this.accountService.get(accountId);

    if (!account.isEnabled) {
      throw new MailError(
        'mail.ACCOUNT_DISABLED',
        `Le compte ${accountId} est desactive.`,
        { id: accountId },
      );
    }
    if (account.healthStatus !== 'OK' && !acknowledgeUntested) {
      throw new MailError(
        'mail.ACCOUNT_UNTESTED',
        `Le compte ${accountId} n'a pas ete teste avec succes.`,
        { id: accountId },
      );
    }

    const policy = await this.requireActivePolicy();

    await this.database.transaction((tx) =>
      this.policyRepository.replaceMember(tx, policy.Id, accountId, actor),
    );

    await this.transportRegistry.get(account.providerType).release(accountId);
    this.configCache.invalidate();
  }

  async getActiveAccount(): Promise<ProviderAccount | null> {
    const activeId = await this.activeAccountId();
    return activeId === null ? null : this.accountService.get(activeId);
  }

  async listAccounts(): Promise<AdminProviderAccount[]> {
    const [accounts, activeId] = await Promise.all([
      this.accountService.list(),
      this.activeAccountId(),
    ]);
    return accounts.map((account) => ({
      ...account,
      isActive: account.id === activeId,
    }));
  }

  async getAccount(id: number): Promise<AdminProviderAccount> {
    const [account, activeId] = await Promise.all([
      this.accountService.get(id),
      this.activeAccountId(),
    ]);
    return { ...account, isActive: account.id === activeId };
  }

  async createAccount(
    input: Parameters<AccountService['create']>[0],
    actor: string,
  ): Promise<ProviderAccount> {
    return this.accountService.create(input, actor);
  }

  async updateAccount(
    id: number,
    input: Parameters<AccountService['update']>[1],
    actor: string,
  ): Promise<ProviderAccount> {
    return this.accountService.update(id, input, actor);
  }

  async setAccountEnabled(
    id: number,
    enabled: boolean,
    actor: string,
  ): Promise<ProviderAccount> {
    if (!enabled) {
      const activeId = await this.activeAccountId();
      if (activeId === id) {
        throw new MailError(
          'mail.ACCOUNT_DISABLED',
          `Le compte ${id} est le compte actif : activez un autre compte avant de le desactiver.`,
          { id },
        );
      }
    }
    return this.accountService.setEnabled(id, enabled, actor);
  }

  async getPolicy(): Promise<RoutingPolicy> {
    return toRoutingPolicy(await this.requireActivePolicy());
  }

  async updatePolicy(
    input: UpdatePolicyInput,
    actor: string,
  ): Promise<RoutingPolicy> {
    validatePolicyInput(input);
    const policy = await this.requireActivePolicy();
    await this.policyRepository.update(
      policy.Id,
      {
        maxAttempts: input.maxAttempts,
        retryDelaysSeconds: input.retryDelaysSeconds.join(','),
        retryOnAmbiguous: input.retryOnAmbiguous,
        bulkRateSharePercent: input.bulkRateSharePercent,
      },
      actor,
    );
    this.configCache.invalidate();
    return this.getPolicy();
  }

  async listMessages(
    filter: MessageListFilter,
    page: Page,
  ): Promise<PageResult<MessageListRow>> {
    const normalizedFilter: MessageListFilter = filter.recipientEmail
      ? { ...filter, recipientEmail: normalizeAddress(filter.recipientEmail) }
      : filter;
    return this.messageRepository.list(normalizedFilter, page);
  }

  async getMessage(publicId: string): Promise<MessageDetail> {
    const detail = await this.messageRepository.findDetailByPublicId(publicId);
    if (!detail) {
      throw new MailError(
        'mail.MESSAGE_NOT_FOUND',
        `Message ${publicId} introuvable.`,
        { publicId },
      );
    }
    return detail;
  }

  async retryMessage(publicId: string, actor: string): Promise<void> {
    const rowsAffected = await this.database.transaction((tx) =>
      this.messageRepository.retry(tx, publicId),
    );
    if (rowsAffected === 0) {
      throw new MailError(
        'mail.MESSAGE_NOT_RETRYABLE',
        `Le message ${publicId} ne peut pas etre relance (introuvable, pas en echec, ou contenu purge).`,
        { publicId },
      );
    }
    this.logger.log(`Message ${publicId} relance par ${actor}.`);
    this.dispatcher.wake();
  }

  async cancelMessage(publicId: string, actor: string): Promise<void> {
    const rowsAffected = await this.database.transaction((tx) =>
      this.messageRepository.cancel(tx, publicId, actor),
    );
    if (rowsAffected === 0) {
      throw new MailError(
        'mail.MESSAGE_NOT_FOUND',
        `Aucun message en attente ${publicId} a annuler.`,
        { publicId },
      );
    }
  }

  async listBatches(page: Page): Promise<PageResult<BatchSummary>> {
    const result = await this.batchRepository.list(page);
    const items = await Promise.all(
      result.items.map((batch) => this.toBatchSummary(batch)),
    );
    return { ...result, items };
  }

  async getBatch(publicId: string): Promise<BatchSummary> {
    const batch = await this.requireBatch(publicId);
    return this.toBatchSummary(batch);
  }

  async cancelBatch(publicId: string, actor: string): Promise<void> {
    const batch = await this.requireBatch(publicId);
    await this.database.transaction((tx) =>
      this.batchRepository.cancel(tx, batch.Id, actor),
    );
  }

  async listSuppressions(
    filter: SuppressionListFilter,
    page: Page,
  ): Promise<PageResult<SuppressionRow>> {
    const normalizedFilter: SuppressionListFilter = filter.email
      ? { ...filter, email: normalizeAddress(filter.email) }
      : filter;
    return this.suppressionRepository.list(normalizedFilter, page);
  }

  async addSuppression(
    input: AddSuppressionInput,
    actor: string,
  ): Promise<SuppressionRow> {
    const email = normalizeAddress(input.email);
    if (!EMAIL_PATTERN.test(email)) {
      invalidEmail();
    }
    const existing = await this.suppressionRepository.findByEmail(email);
    if (existing) {
      throw new MailError(
        'mail.SUPPRESSION_EXISTS',
        `L'adresse ${email} est deja en liste de suppression.`,
        { email },
      );
    }
    const id = await this.suppressionRepository.insertManual(
      email,
      input.comment ?? null,
      actor,
    );
    const inserted = await this.suppressionRepository.findByEmail(email);
    if (!inserted) {
      throw new MailError(
        'mail.SUPPRESSION_NOT_FOUND',
        `Suppression ${id} introuvable apres sa creation.`,
        { id },
      );
    }
    return inserted;
  }

  async removeSuppression(id: number, actor: string): Promise<void> {
    const rowsAffected = await this.suppressionRepository.remove(id, actor);
    if (rowsAffected === 0) {
      throw new MailError(
        'mail.SUPPRESSION_NOT_FOUND',
        `Suppression ${id} introuvable.`,
        { id },
      );
    }
  }

  private async activeAccountId(): Promise<number | null> {
    const policy = await this.policyRepository.getActivePolicy();
    if (!policy) {
      return null;
    }
    const member = await this.policyRepository.getActiveMember(policy.Id);
    return member?.ProviderAccountId ?? null;
  }

  private async requireActivePolicy() {
    const policy = await this.policyRepository.getActivePolicy();
    if (!policy) {
      throw new MailError(
        'mail.INVALID_SETTINGS',
        'Aucune politique de routage par defaut active.',
      );
    }
    return policy;
  }

  private async requireBatch(publicId: string): Promise<MailBatchRow> {
    const batch = await this.batchRepository.findByPublicId(publicId);
    if (!batch) {
      throw new MailError(
        'mail.BATCH_NOT_FOUND',
        `Envoi groupe ${publicId} introuvable.`,
        { publicId },
      );
    }
    return batch;
  }

  private async toBatchSummary(batch: MailBatchRow): Promise<BatchSummary> {
    const counts = await this.batchRepository.countsByStatus(batch.Id);
    const estimatedCompletionAt = await this.estimateBatchCompletion(
      counts.PENDING ?? 0,
    );
    return {
      publicId: batch.PublicId,
      label: batch.Label,
      category: batch.Category,
      sourceModule: batch.SourceModule,
      sourceReference: batch.SourceReference,
      totalCount: batch.TotalCount,
      status: batch.Status,
      createdAt: batch.CreatedAt,
      createdBy: batch.CreatedBy,
      completedAt: batch.CompletedAt,
      cancelledAt: batch.CancelledAt,
      cancelledBy: batch.CancelledBy,
      counts,
      estimatedCompletionAt,
    };
  }

  private async estimateBatchCompletion(
    pendingCount: number,
  ): Promise<Date | null> {
    if (pendingCount === 0) {
      return null;
    }
    const config = await this.configCache.get();
    const maxMessagesPerMinute = config.account?.maxMessagesPerMinute ?? null;
    if (maxMessagesPerMinute === null || !config.policy) {
      return null;
    }
    const bulkRatePerMinute =
      maxMessagesPerMinute * (config.policy.bulkRateSharePercent / 100);
    if (bulkRatePerMinute <= 0) {
      return null;
    }
    const minutesRemaining = pendingCount / bulkRatePerMinute;
    return new Date(Date.now() + minutesRemaining * 60_000);
  }

  private buildTestMail(
    accountCode: string,
    fromAddress: string,
    fromName: string | null,
    to: string,
  ): OutboundMail {
    const recipients: MailAddress[] =
      this.options.environment === 'non-production'
        ? (this.options.redirectAllTo ?? []).map((address) => ({ address }))
        : [{ address: to }];

    return {
      publicId: randomUUID(),
      from: { address: fromAddress, ...(fromName ? { name: fromName } : {}) },
      to: recipients,
      cc: [],
      bcc: [],
      subject: `Test du compte d'envoi ${accountCode}`,
      text: `Ceci est un mail de test du compte d'envoi ${accountCode}.`,
      attachments: [],
    };
  }
}
