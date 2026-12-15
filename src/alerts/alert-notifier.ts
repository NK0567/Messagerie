import { Inject, Injectable, Logger } from '@nestjs/common';
import { MAIL_OPTIONS } from '../mail.constants.js';
import type {
  MailAlert,
  MailAlertType,
  ResolvedMailOptions,
} from '../mail-options.js';

const THROTTLE_MS = 60 * 60 * 1000;

@Injectable()
export class AlertNotifier {
  private readonly logger = new Logger('MailAlertNotifier');
  private readonly lastRaisedAt = new Map<string, number>();

  constructor(
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  raise(
    type: MailAlertType,
    accountCode: string | undefined,
    message: string,
  ): void {
    const key = `${type}:${accountCode ?? ''}`;
    const now = Date.now();
    const lastRaisedAt = this.lastRaisedAt.get(key);
    if (lastRaisedAt !== undefined && now - lastRaisedAt < THROTTLE_MS) {
      return;
    }
    this.lastRaisedAt.set(key, now);

    const alert: MailAlert = {
      type,
      ...(accountCode ? { accountCode } : {}),
      message,
      occurredAt: new Date(),
    };

    if (!this.options.onAlert) {
      this.logger.warn(`${type}: ${message}`);
      return;
    }

    try {
      const result = this.options.onAlert(alert);
      if (result instanceof Promise) {
        result.catch((error: unknown) => {
          this.logger.error('onAlert a leve une exception', error);
        });
      }
    } catch (error) {
      this.logger.error('onAlert a leve une exception', error);
    }
  }
}
