import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { AlertChecks } from './alert-checks.js';
import { MailDispatcher } from './dispatch/mail-dispatcher.js';
import { MAIL_OPTIONS } from './mail.constants.js';
import type { ResolvedMailOptions } from './mail-options.js';
import { runMailMigrations } from './migrations/migration-runner.js';

@Injectable()
export class MailLifecycle
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  constructor(
    private readonly dispatcher: MailDispatcher,
    private readonly alertChecks: AlertChecks,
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
  }

  async onApplicationShutdown(): Promise<void> {
    this.alertChecks.stop();
    await this.dispatcher.stop();
  }
}
