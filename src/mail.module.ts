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
import { SmtpTransport } from './transports/smtp.transport.js';
import { GraphTransport } from './transports/graph.transport.js';
import { GraphTokenCache } from './transports/graph-token.cache.js';
import { TransportRegistry } from './transports/transport.registry.js';
import { PolicyRepository } from './policy/policy.repository.js';
import { ConfigCache } from './config-cache.js';
import { MailAdminService } from './admin/mail-admin.service.js';
import { Dispatcher } from './dispatcher.js';
import { MessageRepository } from './messages/message.repository.js';
import { SuppressionRepository } from './suppression/suppression.repository.js';
import { MailService } from './mail.service.js';
import { RoutingService } from './routing.service.js';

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
        SmtpTransport,
        GraphTokenCache,
        GraphTransport,
        PolicyRepository,
        ConfigCache,
        MailAdminService,
        Dispatcher,
        MessageRepository,
        SuppressionRepository,
        MailService,
        RoutingService,
        {
          provide: TransportRegistry,
          inject: [SmtpTransport, GraphTransport],
          useFactory: (
            smtpTransport: SmtpTransport,
            graphTransport: GraphTransport,
          ) => {
            const registry = new TransportRegistry();
            registry.register(smtpTransport);
            registry.register(graphTransport);
            return registry;
          },
        },
      ],
      exports: [],
    };
  }
}
