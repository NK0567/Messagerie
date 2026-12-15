import {
  DynamicModule,
  Global,
  InjectionToken,
  Module,
  ModuleMetadata,
  OptionalFactoryDependency,
} from '@nestjs/common';
import { AlertChecks } from './alerts/alert-checks.js';
import { AlertNotifier } from './alerts/alert-notifier.js';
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
import { ConfigCache } from './dispatch/config-cache.js';
import { MailAdminService } from './admin/mail-admin.service.js';
import { BatchRepository } from './messages/batch.repository.js';
import { MessageRepository } from './messages/message.repository.js';
import { SuppressionRepository } from './messages/suppression.repository.js';
import { MailService } from './messages/mail.service.js';
import { RoutingService } from './dispatch/routing.service.js';
import { AttemptRepository } from './dispatch/attempt.repository.js';
import { MailDispatcher } from './dispatch/mail-dispatcher.js';
import { RetentionJob } from './retention/retention.job.js';
import { RetentionRepository } from './retention/retention.repository.js';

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
        MessageRepository,
        SuppressionRepository,
        MailService,
        RoutingService,
        AttemptRepository,
        MailDispatcher,
        AlertNotifier,
        AlertChecks,
        BatchRepository,
        RetentionRepository,
        RetentionJob,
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
      exports: [MailService, MailAdminService],
    };
  }
}
