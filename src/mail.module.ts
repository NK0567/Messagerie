import {
  DynamicModule,
  Global,
  InjectionToken,
  Module,
  ModuleMetadata,
  OptionalFactoryDependency,
} from '@nestjs/common';
import { MAIL_OPTIONS } from './mail.constants.js';
import { MailModuleOptions, resolveMailOptions } from './mail-options.js';
import { MailDatabase } from './database/mail-database.js';
import { MailLifecycle } from './mail-lifecycle.js';
import { SecretCipher } from './secrets/secret-cipher.js';
import { AccountRepository } from './accounts/account.repository.js';
import { AccountService } from './accounts/account.service.js';

export interface MailModuleAsyncOptions extends Pick<
  ModuleMetadata,
  'imports'
> {
  inject?: Array<InjectionToken | OptionalFactoryDependency>;
  useFactory: (
    ...args: never[]
  ) => MailModuleOptions | Promise<MailModuleOptions>;
}

@Global()
@Module({})
export class MailModule {
  static forRootAsync(config: MailModuleAsyncOptions): DynamicModule {
    return {
      module: MailModule,
      imports: config.imports ?? [],
      providers: [
        {
          provide: MAIL_OPTIONS,
          inject: config.inject ?? [],
          useFactory: async (...args: never[]) =>
            resolveMailOptions(await config.useFactory(...args)),
        },
        MailDatabase,
        MailLifecycle,
        SecretCipher,
        AccountRepository,
        AccountService,
      ],
      exports: [],
    };
  }
}
