import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';

@Injectable()
export class MailLifecycle
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  onModuleInit(): void {}

  onApplicationBootstrap(): void {}

  onApplicationShutdown(): void {}
}
