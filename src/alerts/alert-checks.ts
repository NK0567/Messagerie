import { Injectable, Logger } from '@nestjs/common';
import { AccountRepository } from '../accounts/account.repository.js';
import { AlertNotifier } from './alert-notifier.js';
import { AttemptRepository } from '../dispatch/attempt.repository.js';

const SECRET_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FAILURE_RATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const SECRET_EXPIRY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const HIGH_FAILURE_MIN_ATTEMPTS = 20;
const HIGH_FAILURE_MIN_RATE = 0.2;

@Injectable()
export class AlertChecks {
  private readonly logger = new Logger('MailAlertChecks');
  private secretTimer: NodeJS.Timeout | null = null;
  private failureRateTimer: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(
    private readonly accountRepository: AccountRepository,
    private readonly attemptRepository: AttemptRepository,
    private readonly alertNotifier: AlertNotifier,
  ) {}

  start(): void {
    this.stopped = false;
    this.scheduleSecretCheck(0);
    this.scheduleFailureRateCheck(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.secretTimer) {
      clearTimeout(this.secretTimer);
      this.secretTimer = null;
    }
    if (this.failureRateTimer) {
      clearTimeout(this.failureRateTimer);
      this.failureRateTimer = null;
    }
  }

  private scheduleSecretCheck(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    this.secretTimer = setTimeout(() => {
      void this.checkSecretExpiring().finally(() => {
        this.scheduleSecretCheck(SECRET_CHECK_INTERVAL_MS);
      });
    }, delayMs);
  }

  private scheduleFailureRateCheck(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    this.failureRateTimer = setTimeout(() => {
      void this.checkHighFailureRate().finally(() => {
        this.scheduleFailureRateCheck(FAILURE_RATE_CHECK_INTERVAL_MS);
      });
    }, delayMs);
  }

  private async checkSecretExpiring(): Promise<void> {
    try {
      const accounts = await this.accountRepository.findAll();
      const threshold = new Date(Date.now() + SECRET_EXPIRY_WINDOW_MS);
      for (const account of accounts) {
        if (account.SecretExpiresAt && account.SecretExpiresAt <= threshold) {
          this.alertNotifier.raise(
            'SECRET_EXPIRING',
            account.Code,
            `Le secret du compte ${account.Code} expire le ${account.SecretExpiresAt.toISOString()}.`,
          );
        }
      }
    } catch (error) {
      this.logger.error('Verification SECRET_EXPIRING en echec', error);
    }
  }

  private async checkHighFailureRate(): Promise<void> {
    try {
      const accounts = await this.attemptRepository.findHighFailureRateAccounts(
        HIGH_FAILURE_MIN_ATTEMPTS,
        HIGH_FAILURE_MIN_RATE,
      );
      for (const account of accounts) {
        const ratePercent = Math.round((account.Failed / account.Total) * 100);
        this.alertNotifier.raise(
          'HIGH_FAILURE_RATE',
          account.Code,
          `Le compte ${account.Code} a un taux d'echec de ${ratePercent}% sur la derniere heure (${account.Failed}/${account.Total}).`,
        );
      }
    } catch (error) {
      this.logger.error('Verification HIGH_FAILURE_RATE en echec', error);
    }
  }
}
