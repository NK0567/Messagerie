import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AccountRepository } from '../accounts/account.repository.js';
import { AccountService } from '../accounts/account.service.js';
import type {
  AccountHealthStatus,
  ProviderAccount,
} from '../accounts/account.types.js';
import { ConfigCache } from '../config-cache.js';
import { MailDatabase } from '../database/mail-database.js';
import { MAIL_OPTIONS } from '../mail.constants.js';
import { MailError } from '../mail.errors.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { PolicyRepository } from '../policy/policy.repository.js';
import { TransportRegistry } from '../transports/transport.registry.js';
import type {
  MailAddress,
  OutboundMail,
  SendOutcome,
} from '../transports/transport.types.js';

export interface ActivateAccountOptions {
  acknowledgeUntested: boolean;
}

@Injectable()
export class MailAdminService {
  constructor(
    private readonly accountService: AccountService,
    private readonly accountRepository: AccountRepository,
    private readonly policyRepository: PolicyRepository,
    private readonly database: MailDatabase,
    private readonly transportRegistry: TransportRegistry,
    private readonly configCache: ConfigCache,
    @Inject(MAIL_OPTIONS) private readonly options: ResolvedMailOptions,
  ) {}

  async testAccount(
    accountId: number,
    to: string,
    actor: string,
  ): Promise<SendOutcome> {
    const account = await this.accountService.get(accountId);
    const resolvedAccount = await this.accountService.resolve(accountId);
    const transport = this.transportRegistry.get(account.providerType);

    const verifyOutcome = await transport.verify(resolvedAccount);
    const outcome: SendOutcome =
      verifyOutcome.status === 'FAILED'
        ? verifyOutcome
        : await transport.send(
            this.buildTestMail(
              account.code,
              account.fromAddress,
              account.fromName,
              to,
            ),
            resolvedAccount,
          );

    const healthStatus: AccountHealthStatus =
      outcome.status === 'ACCEPTED'
        ? 'OK'
        : outcome.errorClass === 'AUTH'
          ? 'ERROR'
          : account.healthStatus;

    const now = new Date();
    await this.accountRepository.setHealth(
      accountId,
      healthStatus,
      now,
      actor,
      outcome.status === 'FAILED' ? outcome.message : null,
      outcome.status === 'FAILED' ? now : null,
    );

    await transport.release(accountId);
    this.configCache.invalidate();

    return outcome;
  }

  async activateAccount(
    accountId: number,
    { acknowledgeUntested }: ActivateAccountOptions,
    actor: string,
  ): Promise<void> {
    const account = await this.accountService.get(accountId);

    if (!account.isEnabled) {
      throw new MailError(
        'mail.ACCOUNT_DISABLED',
        `Le compte ${accountId} est desactive.`,
        { id: accountId },
      );
    }
    if (account.healthStatus !== 'OK' && !acknowledgeUntested) {
      throw new MailError(
        'mail.ACCOUNT_UNTESTED',
        `Le compte ${accountId} n'a pas ete teste avec succes.`,
        { id: accountId },
      );
    }

    const policy = await this.policyRepository.getActivePolicy();
    if (!policy) {
      throw new MailError(
        'mail.INVALID_SETTINGS',
        'Aucune politique de routage par defaut active.',
      );
    }

    await this.database.transaction((tx) =>
      this.policyRepository.replaceMember(tx, policy.Id, accountId, actor),
    );

    await this.transportRegistry.get(account.providerType).release(accountId);
    this.configCache.invalidate();
  }

  async getActiveAccount(): Promise<ProviderAccount | null> {
    const policy = await this.policyRepository.getActivePolicy();
    if (!policy) {
      return null;
    }
    const member = await this.policyRepository.getActiveMember(policy.Id);
    if (!member) {
      return null;
    }
    return this.accountService.get(member.ProviderAccountId);
  }

  private buildTestMail(
    accountCode: string,
    fromAddress: string,
    fromName: string | null,
    to: string,
  ): OutboundMail {
    const recipients: MailAddress[] =
      this.options.environment === 'non-production'
        ? (this.options.redirectAllTo ?? []).map((address) => ({ address }))
        : [{ address: to }];

    return {
      publicId: randomUUID(),
      from: { address: fromAddress, ...(fromName ? { name: fromName } : {}) },
      to: recipients,
      cc: [],
      bcc: [],
      subject: `Test du compte d'envoi ${accountCode}`,
      text: `Ceci est un mail de test du compte d'envoi ${accountCode}.`,
      attachments: [],
    };
  }
}
