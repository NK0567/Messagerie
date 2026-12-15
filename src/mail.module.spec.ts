import { Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { ConnectionPool } from 'mssql';
import { MailAdminService } from './admin/mail-admin.service.js';
import { MailModule } from './mail.module.js';
import { MailAttachmentStorage, MailModuleOptions } from './mail-options.js';
import { MailService } from './messages/mail.service.js';

const fakeStorage: MailAttachmentStorage = {
  save: () => Promise.resolve('storage-key'),
  read: () => Promise.resolve(Buffer.alloc(0)),
  delete: () => Promise.resolve(undefined),
};

function validOptions(): MailModuleOptions {
  return {
    getPool: (): Promise<ConnectionPool> =>
      Promise.resolve({} as ConnectionPool),
    storage: fakeStorage,
    secretKeys: { 1: Buffer.alloc(32, 1).toString('base64') },
    activeSecretKeyVersion: 1,
    environment: 'production',
  };
}

@Injectable()
class HostProvider {
  constructor(
    readonly mailService: MailService,
    readonly mailAdminService: MailAdminService,
  ) {}
}

@Module({
  imports: [MailModule.forRootAsync({ useFactory: () => validOptions() })],
  providers: [HostProvider],
})
class HostModule {}

describe('MailModule', () => {
  it('se compile avec des options valides', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [MailModule.forRootAsync({ useFactory: () => validOptions() })],
    }).compile();

    expect(moduleRef).toBeDefined();
    await moduleRef.close();
  });

  it('echoue a la compilation avec une option invalide', async () => {
    await expect(
      Test.createTestingModule({
        imports: [
          MailModule.forRootAsync({
            useFactory: () => ({
              ...validOptions(),
              activeSecretKeyVersion: 99,
            }),
          }),
        ],
      }).compile(),
    ).rejects.toMatchObject({ code: 'mail.INVALID_OPTIONS' });
  });

  it('exporte MailService et MailAdminService pour un module du projet hote', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [HostModule],
    }).compile();

    const hostProvider = moduleRef.get(HostProvider);

    expect(hostProvider.mailService).toBeInstanceOf(MailService);
    expect(hostProvider.mailAdminService).toBeInstanceOf(MailAdminService);

    await moduleRef.close();
  });
});
