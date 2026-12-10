import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { MAIL_OPTIONS } from './mail.constants.js';
import type { ResolvedMailOptions } from './mail-options.js';
import { runMailMigrations } from './migrations/migration-runner.js';

@Injectable()
export class MailLifecycle
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  constructor(
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.options.runMigrationsOnStartup) {
      await runMailMigrations(await this.options.getPool());
    }
  }

  onApplicationBootstrap(): void {}

  onApplicationShutdown(): void {}
}
