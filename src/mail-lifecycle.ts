import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { AlertChecks } from './alerts/alert-checks.js';
import { MailDispatcher } from './dispatch/mail-dispatcher.js';
import { MAIL_OPTIONS } from './mail.constants.js';
import type { ResolvedMailOptions } from './mail-options.js';
import { runMailMigrations } from './migrations/migration-runner.js';
import { RetentionJob } from './retention/retention.job.js';

@Injectable()
export class MailLifecycle
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  constructor(
    private readonly dispatcher: MailDispatcher,
    private readonly alertChecks: AlertChecks,
    private readonly retentionJob: RetentionJob,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.options.runMigrationsOnStartup) {
      await runMailMigrations(await this.options.getPool());
    }
  }

  onApplicationBootstrap(): void {
    this.dispatcher.start();
    this.alertChecks.start();
    this.retentionJob.start();
  }

  async onApplicationShutdown(): Promise<void> {
    this.alertChecks.stop();
    await this.retentionJob.stop();
    await this.dispatcher.stop();
  }
}
