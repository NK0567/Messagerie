import { Inject, Injectable, Logger } from '@nestjs/common';
import { MailDatabase } from '../database/mail-database.js';
import { MAIL_OPTIONS } from '../mail.constants.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { RetentionRepository } from './retention.repository.js';

const LOCK_RESOURCE = 'productive-mail-retention';
const LOCK_TIMEOUT_MS = 5_000;
const BATCH_SIZE = 500;
const RUN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STOP_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class RetentionJob {
  private readonly logger = new Logger('MailRetentionJob');
  private running = false;
  private stopped = true;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly database: MailDatabase,
    private readonly retentionRepository: RetentionRepository,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  start(): void {
    this.stopped = false;
    this.schedule(0);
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
  }

  private schedule(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.run().finally(() => this.schedule(RUN_INTERVAL_MS));
    }, delayMs);
  }

  private async run(): Promise<void> {
    if (this.running || this.stopped) {
      return;
    }
    this.running = true;
    try {
      await this.purgeContent();
      await this.purgeHistory();
    } catch (error) {
      this.logger.error('Purge de retention en echec', error);
    } finally {
      this.running = false;
    }
  }

  private async purgeContent(): Promise<void> {
    const { contentDays } = this.options.retention;
    for (;;) {
      if (this.stopped) {
        return;
      }
      const batch = await this.database.transaction(async (tx) => {
        const locked = await this.database.lock(
          tx,
          LOCK_RESOURCE,
          LOCK_TIMEOUT_MS,
        );
        if (!locked) {
          return null;
        }
        return this.retentionRepository.purgeContentBatch(
          tx,
          contentDays,
          BATCH_SIZE,
        );
      });
      if (batch === null) {
        return;
      }
      if (batch.storageKeys.length > 0) {
        const orphaned = await this.retentionRepository.findOrphanedStorageKeys(
          batch.storageKeys,
        );
        for (const storageKey of orphaned) {
          await this.options.storage.delete(storageKey);
        }
      }
      if (batch.purgedCount < BATCH_SIZE) {
        return;
      }
    }
  }

  private async purgeHistory(): Promise<void> {
    const { historyMonths } = this.options.retention;
    for (;;) {
      if (this.stopped) {
        return;
      }
      const deleted = await this.database.transaction(async (tx) => {
        const locked = await this.database.lock(
          tx,
          LOCK_RESOURCE,
          LOCK_TIMEOUT_MS,
        );
        if (!locked) {
          return null;
        }
        return this.retentionRepository.purgeOldMessagesBatch(
          tx,
          historyMonths,
          BATCH_SIZE,
        );
      });
      if (deleted === null) {
        return;
      }
      if (deleted < BATCH_SIZE) {
        break;
      }
    }

    for (;;) {
      if (this.stopped) {
        return;
      }
      const deletedBatches = await this.database.transaction(async (tx) => {
        const locked = await this.database.lock(
          tx,
          LOCK_RESOURCE,
          LOCK_TIMEOUT_MS,
        );
        if (!locked) {
          return null;
        }
        return this.retentionRepository.purgeEmptyBatchesBatch(
          tx,
          historyMonths,
          BATCH_SIZE,
        );
      });
      if (deletedBatches === null || deletedBatches < BATCH_SIZE) {
        return;
      }
    }
  }
}
