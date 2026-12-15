import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AccountRepository } from '../accounts/account.repository.js';
import type { ResolvedAccount } from '../accounts/account.types.js';
import { AlertNotifier } from '../alerts/alert-notifier.js';
import { ConfigCache } from './config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import { decide, type Decision } from './failure-policy.js';
import { MAIL_OPTIONS } from '../mail.constants.js';
import type { MailAlertType, ResolvedMailOptions } from '../mail-options.js';
import { MessageRepository } from '../messages/message.repository.js';
import type { MessageDecisionUpdate } from '../messages/message.repository.js';
import type { RoutingPolicy } from '../policy/policy.types.js';
import {
  bulkCapacity,
  nonBulkCapacity,
  type AccountLimits,
  type AccountUsage,
} from './rate-limiter.js';
import { applyRedirect } from '../messages/recipient-rules.js';
import { RoutingService } from './routing.service.js';
import { SuppressionRepository } from '../messages/suppression.repository.js';
import { TransportRegistry } from '../transports/transport.registry.js';
import type {
  MailAddress,
  OutboundAttachment,
  OutboundMail,
  SendOutcome,
} from '../transports/transport.types.js';
import {
  AttemptRepository,
  type ClaimedAttempt,
} from './attempt.repository.js';
import { runWithConcurrency } from './run-with-concurrency.js';

const LOCK_RESOURCE = 'productive-mail-dispatch';
const LOCK_TIMEOUT_MS = 5_000;
const RECOVERY_INTERVAL_MS = 30_000;
const STOP_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decisionSuppress(decision: Decision): string[] {
  return decision.kind === 'SENT' || decision.kind === 'FAIL'
    ? decision.suppress
    : [];
}

function decisionToMessageUpdate(
  decision: Decision,
  outcome: SendOutcome,
  accountId: number,
): MessageDecisionUpdate {
  const lastErrorClass =
    outcome.status === 'FAILED' ? outcome.errorClass : null;
  const lastError = outcome.status === 'FAILED' ? outcome.message : null;

  switch (decision.kind) {
    case 'SENT':
      return {
        status: 'SENT',
        nextAttemptAt: null,
        sentAt: new Date(),
        sentViaAccountId: accountId,
        providerMessageId:
          outcome.status === 'ACCEPTED'
            ? (outcome.providerMessageId ?? null)
            : null,
        attemptIncrement: 0,
        lastErrorClass: null,
        lastError: null,
      };
    case 'RETRY':
      return {
        status: 'PENDING',
        nextAttemptAt: decision.nextAttemptAt,
        sentAt: null,
        sentViaAccountId: null,
        providerMessageId: null,
        attemptIncrement: decision.consumesAttempt ? 1 : 0,
        lastErrorClass,
        lastError,
      };
    case 'WAIT_FOR_ACCOUNT':
      return {
        status: 'PENDING',
        nextAttemptAt: decision.nextAttemptAt,
        sentAt: null,
        sentViaAccountId: null,
        providerMessageId: null,
        attemptIncrement: 0,
        lastErrorClass,
        lastError,
      };
    case 'FAIL':
      return {
        status: 'FAILED',
        nextAttemptAt: null,
        sentAt: null,
        sentViaAccountId: null,
        providerMessageId: null,
        attemptIncrement: decision.consumesAttempt ? 1 : 0,
        lastErrorClass,
        lastError,
      };
  }
}

@Injectable()
export class MailDispatcher {
  private readonly logger = new Logger('MailDispatcher');
  private readonly workerId = randomUUID();
  private running = false;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private lastRecoveryAt = 0;

  constructor(
    private readonly database: MailDatabase,
    private readonly configCache: ConfigCache,
    private readonly routingService: RoutingService,
    private readonly messageRepository: MessageRepository,
    private readonly attemptRepository: AttemptRepository,
    private readonly suppressionRepository: SuppressionRepository,
    private readonly accountRepository: AccountRepository,
    private readonly transportRegistry: TransportRegistry,
    private readonly alertNotifier: AlertNotifier,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  start(): void {
    if (!this.options.worker.enabled || this.stopped) {
      return;
    }
    this.scheduleNow();
  }

  wake(): void {
    if (!this.running && !this.stopped) {
      this.scheduleNow();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (this.running && Date.now() < deadline) {
      await sleep(50);
    }
    await this.transportRegistry.releaseAll();
  }

  private scheduleNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      void this.runPass();
    }, 0);
  }

  private scheduleAfterPoll(): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.runPass();
    }, this.options.worker.pollIntervalMs);
  }

  private async runPass(): Promise<void> {
    if (this.running || this.stopped) {
      return;
    }
    this.running = true;
    try {
      const claimedCount = await this.executePass();
      if (!this.stopped) {
        if (claimedCount >= this.options.worker.maxClaim) {
          this.scheduleNow();
        } else {
          this.scheduleAfterPoll();
        }
      }
    } catch (error) {
      this.logger.error('Passage du traitement de fond en echec', error);
      if (!this.stopped) {
        this.scheduleAfterPoll();
      }
    } finally {
      this.running = false;
    }
  }

  private async executePass(): Promise<number> {
    if (Date.now() - this.lastRecoveryAt > RECOVERY_INTERVAL_MS) {
      this.lastRecoveryAt = Date.now();
      await this.recoverStuckMessages();
    }

    const config = await this.configCache.get();
    const account = this.routingService.pick({ account: config.account });
    if (!account || !config.policy) {
      const pendingCount = await this.messageRepository.countDuePending();
      if (pendingCount > 0) {
        this.emitAlert(
          'NO_ACTIVE_ACCOUNT',
          undefined,
          "Aucun compte d'envoi actif pour traiter les messages en attente.",
        );
      }
      return 0;
    }

    const claimed = await this.claimMessages(account, config.policy);
    if (claimed.length === 0) {
      return 0;
    }

    await runWithConcurrency(claimed, this.options.worker.concurrency, (item) =>
      this.processClaimed(item, account, config.policy as RoutingPolicy),
    );

    return claimed.length;
  }

  private async recoverStuckMessages(): Promise<void> {
    const config = await this.configCache.get();
    if (!config.policy) {
      return;
    }
    await this.database.transaction((tx) =>
      this.messageRepository.recoverStuck(tx, {
        retryOnAmbiguous: (config.policy as RoutingPolicy).retryOnAmbiguous,
        maxAttempts: (config.policy as RoutingPolicy).maxAttempts,
      }),
    );
  }

  private async claimMessages(
    account: ResolvedAccount,
    policy: RoutingPolicy,
  ): Promise<ClaimedAttempt[]> {
    return this.database.transaction(async (tx) => {
      const locked = await this.database.lock(
        tx,
        LOCK_RESOURCE,
        LOCK_TIMEOUT_MS,
      );
      if (!locked) {
        return [];
      }

      const configAccount = (await this.configCache.get()).account;
      const limits: AccountLimits = {
        maxMessagesPerMinute: configAccount?.maxMessagesPerMinute ?? null,
        maxRecipientsPerDay: configAccount?.maxRecipientsPerDay ?? null,
      };
      const usageRow = await this.attemptRepository.getUsage(tx, account.id);
      const usage: AccountUsage = {
        lastMinuteTotal: usageRow.LastMinuteTotal,
        lastMinuteBulk: usageRow.LastMinuteBulk,
        last24hRecipients: usageRow.Last24hRecipients,
      };

      if (
        limits.maxRecipientsPerDay !== null &&
        usage.last24hRecipients >= limits.maxRecipientsPerDay
      ) {
        this.emitAlert(
          'DAILY_LIMIT_REACHED',
          account.code,
          `Le compte ${account.code} a atteint sa limite de destinataires sur 24 heures.`,
        );
      }

      let claimed: ClaimedAttempt[] = [];
      const nonBulkCap = nonBulkCapacity(
        limits,
        usage,
        this.options.worker.maxClaim,
      );
      if (nonBulkCap > 0) {
        claimed = await this.attemptRepository.claim(tx, {
          take: nonBulkCap,
          workerId: this.workerId,
          lockSeconds: this.options.worker.lockSeconds,
          accountId: account.id,
          bulk: false,
        });
      }

      const bulkCap = bulkCapacity(
        limits,
        usage,
        policy.bulkRateSharePercent,
        this.options.worker.maxClaim,
        claimed.length,
      );
      if (bulkCap > 0) {
        const bulkClaimed = await this.attemptRepository.claim(tx, {
          take: bulkCap,
          workerId: this.workerId,
          lockSeconds: this.options.worker.lockSeconds,
          accountId: account.id,
          bulk: true,
        });
        claimed = claimed.concat(bulkClaimed);
      }

      return claimed;
    });
  }

  private async processClaimed(
    claimed: ClaimedAttempt,
    account: ResolvedAccount,
    policy: RoutingPolicy,
  ): Promise<void> {
    const loaded = await this.messageRepository.findForSend(claimed.MessageId);
    if (!loaded) {
      return;
    }

    const toRecipient = (row: {
      Email: string;
      DisplayName: string | null;
    }): MailAddress =>
      row.DisplayName
        ? { address: row.Email, name: row.DisplayName }
        : { address: row.Email };

    const to = loaded.recipients
      .filter((r) => r.Kind === 'TO')
      .map(toRecipient);
    const cc = loaded.recipients
      .filter((r) => r.Kind === 'CC')
      .map(toRecipient);
    const bcc = loaded.recipients
      .filter((r) => r.Kind === 'BCC')
      .map(toRecipient);

    const attachments: OutboundAttachment[] = await Promise.all(
      loaded.attachments.map(async (attachment) => ({
        fileName: attachment.FileName,
        contentType: attachment.ContentType,
        content: await this.options.storage.read(attachment.StorageKey),
        ...(attachment.ContentId ? { contentId: attachment.ContentId } : {}),
      })),
    );

    const replyTo =
      loaded.message.ReplyToAddress ?? account.replyToAddress ?? undefined;
    let outboundMail: OutboundMail = {
      publicId: loaded.message.PublicId,
      from: {
        address: account.fromAddress,
        ...(account.fromName ? { name: account.fromName } : {}),
      },
      ...(replyTo ? { replyTo } : {}),
      to,
      cc,
      bcc,
      subject: loaded.message.Subject,
      ...(loaded.message.BodyHtml ? { html: loaded.message.BodyHtml } : {}),
      ...(loaded.message.BodyText ? { text: loaded.message.BodyText } : {}),
      attachments,
    };

    if (this.options.environment === 'non-production') {
      outboundMail = applyRedirect(
        outboundMail,
        this.options.redirectAllTo ?? [],
      );
    }

    const transport = this.transportRegistry.get(account.providerType);
    const startedAt = Date.now();
    let outcome: SendOutcome;
    try {
      outcome = await transport.send(outboundMail, account);
    } catch (error) {
      this.logger.error(
        `L'adaptateur ${account.providerType} a leve une exception pour le message ${loaded.message.PublicId}`,
        error,
      );
      outcome = {
        status: 'FAILED',
        errorClass: 'AMBIGUOUS',
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const durationMs = Date.now() - startedAt;

    const allRecipients = [...to, ...cc, ...bcc].map(
      (recipient) => recipient.address,
    );
    const decision = decide(
      outcome,
      loaded.message.AttemptCount,
      allRecipients,
      policy,
      this.options.environment,
      new Date(),
    );

    await this.database.transaction(async (tx) => {
      await this.attemptRepository.completeAttempt(tx, claimed.AttemptId, {
        outcome:
          outcome.status === 'ACCEPTED'
            ? 'ACCEPTED'
            : outcome.errorClass === 'AMBIGUOUS'
              ? 'AMBIGUOUS'
              : 'FAILED',
        errorClass: outcome.status === 'FAILED' ? outcome.errorClass : null,
        errorCode: outcome.status === 'FAILED' ? (outcome.code ?? null) : null,
        errorMessage: outcome.status === 'FAILED' ? outcome.message : null,
        durationMs,
        retryAfterSeconds:
          outcome.status === 'FAILED'
            ? (outcome.retryAfterSeconds ?? null)
            : null,
        providerMessageId:
          outcome.status === 'ACCEPTED'
            ? (outcome.providerMessageId ?? null)
            : null,
      });

      await this.messageRepository.applyDecision(
        tx,
        claimed.MessageId,
        decisionToMessageUpdate(decision, outcome, account.id),
      );

      for (const email of decisionSuppress(decision)) {
        await this.suppressionRepository.addIfMissing(
          tx,
          email,
          'HARD_BOUNCE',
          claimed.MessageId,
          this.workerId,
        );
      }
    });

    if (decision.kind === 'WAIT_FOR_ACCOUNT') {
      const now = new Date();
      const errorMessage =
        outcome.status === 'FAILED'
          ? outcome.message
          : 'Authentification refusee.';
      await this.accountRepository.setHealth(
        account.id,
        'ERROR',
        now,
        this.workerId,
        errorMessage,
        now,
      );
      this.configCache.invalidate();
      this.emitAlert('ACCOUNT_AUTH_ERROR', account.code, errorMessage);
    }
  }

  private emitAlert(
    type: MailAlertType,
    accountCode: string | undefined,
    message: string,
  ): void {
    this.alertNotifier.raise(type, accountCode, message);
  }
}
