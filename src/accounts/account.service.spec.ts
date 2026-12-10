import type { ResolvedMailOptions } from '../mail-options.js';
import { SecretCipher } from '../secrets/secret-cipher.js';
import type {
  AccountSecret,
  InsertProviderAccountRow,
  UpdateProviderAccountRow,
} from './account.repository.js';
import { AccountRepository } from './account.repository.js';
import { AccountService } from './account.service.js';
import type {
  AccountHealthStatus,
  ProviderAccountListRow,
} from './account.types.js';

class FakeAccountRepository {
  rows: ProviderAccountListRow[] = [];
  secrets = new Map<number, AccountSecret>();
  private nextId = 1;
  private nextRowVersion = 1;

  private freshRowVersion(): Buffer {
    const buffer = Buffer.alloc(8);
    buffer.writeUInt32BE(this.nextRowVersion++, 4);
    return buffer;
  }

  findAll(): Promise<ProviderAccountListRow[]> {
    return Promise.resolve(this.rows.map((row) => ({ ...row })));
  }

  findById(id: number): Promise<ProviderAccountListRow | null> {
    const row = this.rows.find((candidate) => candidate.Id === id);
    return Promise.resolve(row ? { ...row } : null);
  }

  findByCode(code: string): Promise<ProviderAccountListRow | null> {
    const row = this.rows.find((candidate) => candidate.Code === code);
    return Promise.resolve(row ? { ...row } : null);
  }

  findSecret(id: number): Promise<AccountSecret | null> {
    return Promise.resolve(this.secrets.get(id) ?? null);
  }

  insert(row: InsertProviderAccountRow): Promise<number> {
    const id = this.nextId++;
    const now = new Date();
    this.rows.push({
      Id: id,
      Code: row.Code,
      Name: row.Name,
      ProviderType: row.ProviderType,
      Settings: row.Settings,
      SecretKeyVersion: row.SecretKeyVersion,
      SecretExpiresAt: row.SecretExpiresAt,
      FromAddress: row.FromAddress,
      FromName: row.FromName,
      ReplyToAddress: row.ReplyToAddress,
      MaxMessagesPerMinute: row.MaxMessagesPerMinute,
      MaxRecipientsPerDay: row.MaxRecipientsPerDay,
      MaxMessageSizeKb: row.MaxMessageSizeKb,
      IsEnabled: true,
      HealthStatus: 'UNTESTED',
      LastTestAt: null,
      LastTestBy: null,
      LastError: null,
      LastErrorAt: null,
      CreatedAt: now,
      CreatedBy: row.CreatedBy,
      UpdatedAt: null,
      UpdatedBy: null,
      RowVersion: this.freshRowVersion(),
    });
    if (row.SecretCipher && row.SecretKeyVersion !== null) {
      this.secrets.set(id, {
        SecretCipher: row.SecretCipher,
        SecretKeyVersion: row.SecretKeyVersion,
      });
    }
    return Promise.resolve(id);
  }

  update(row: UpdateProviderAccountRow): Promise<number> {
    const index = this.rows.findIndex(
      (candidate) =>
        candidate.Id === row.Id && candidate.RowVersion.equals(row.RowVersion),
    );
    if (index === -1) {
      return Promise.resolve(0);
    }
    this.rows[index] = {
      ...this.rows[index],
      Name: row.Name,
      Settings: row.Settings,
      SecretKeyVersion: row.SecretKeyVersion,
      SecretExpiresAt: row.SecretExpiresAt,
      FromAddress: row.FromAddress,
      FromName: row.FromName,
      ReplyToAddress: row.ReplyToAddress,
      MaxMessagesPerMinute: row.MaxMessagesPerMinute,
      MaxRecipientsPerDay: row.MaxRecipientsPerDay,
      MaxMessageSizeKb: row.MaxMessageSizeKb,
      HealthStatus: row.HealthStatus,
      UpdatedAt: new Date(),
      UpdatedBy: row.UpdatedBy,
      RowVersion: this.freshRowVersion(),
    };
    if (row.SecretCipher && row.SecretKeyVersion !== null) {
      this.secrets.set(row.Id, {
        SecretCipher: row.SecretCipher,
        SecretKeyVersion: row.SecretKeyVersion,
      });
    } else {
      this.secrets.delete(row.Id);
    }
    return Promise.resolve(1);
  }

  setEnabled(
    id: number,
    isEnabled: boolean,
    updatedBy: string,
  ): Promise<number> {
    const row = this.rows.find((candidate) => candidate.Id === id);
    if (!row) {
      return Promise.resolve(0);
    }
    row.IsEnabled = isEnabled;
    row.UpdatedBy = updatedBy;
    row.UpdatedAt = new Date();
    return Promise.resolve(1);
  }

  setHealth(id: number, healthStatus: AccountHealthStatus): Promise<number> {
    const row = this.rows.find((candidate) => candidate.Id === id);
    if (!row) {
      return Promise.resolve(0);
    }
    row.HealthStatus = healthStatus;
    return Promise.resolve(1);
  }

  forceHealthStatus(id: number, healthStatus: AccountHealthStatus): void {
    const row = this.rows.find((candidate) => candidate.Id === id);
    if (row) {
      row.HealthStatus = healthStatus;
    }
  }
}

const SECRET_KEY = Buffer.alloc(32, 1);

function buildService(
  environment: 'production' | 'non-production' = 'non-production',
): {
  service: AccountService;
  repository: FakeAccountRepository;
} {
  const repository = new FakeAccountRepository();
  const secretCipher = new SecretCipher({
    secretKeys: new Map([[1, SECRET_KEY]]),
    activeSecretKeyVersion: 1,
  } as ResolvedMailOptions);
  const service = new AccountService(
    repository as unknown as AccountRepository,
    secretCipher,
    {
      environment,
    } as ResolvedMailOptions,
  );
  return { service, repository };
}

function smtpSettings(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    host: 'smtp.hebergeur.com',
    port: 587,
    security: 'STARTTLS',
    authType: 'LOGIN',
    username: 'noreply@client.com',
    ...overrides,
  };
}

describe('AccountService', () => {
  it('cree un compte SMTP sans authentification sans exiger de secret', async () => {
    const { service } = buildService();

    const account = await service.create(
      {
        code: 'SMTP_NOAUTH',
        name: 'Relais interne',
        providerType: 'SMTP',
        settings: smtpSettings({ authType: 'NONE', username: undefined }),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    expect(account.hasSecret).toBe(false);
  });

  it('refuse la creation SMTP avec authType LOGIN sans secret', async () => {
    const { service } = buildService();

    await expect(
      service.create(
        {
          code: 'SMTP_LOGIN',
          name: 'Compte SMTP',
          providerType: 'SMTP',
          settings: smtpSettings(),
          fromAddress: 'noreply@client.com',
        },
        'admin',
      ),
    ).rejects.toMatchObject({ code: 'mail.INVALID_SETTINGS' });
  });

  it('refuse la creation MS_GRAPH sans secret', async () => {
    const { service } = buildService();

    await expect(
      service.create(
        {
          code: 'GRAPH',
          name: 'Compte Graph',
          providerType: 'MS_GRAPH',
          settings: {
            tenantId: '11111111-1111-1111-1111-111111111111',
            clientId: '22222222-2222-2222-2222-222222222222',
            mailbox: 'noreply@client.com',
          },
          fromAddress: 'noreply@client.com',
        },
        'admin',
      ),
    ).rejects.toMatchObject({ code: 'mail.INVALID_SETTINGS' });
  });

  it('refuse un code deja utilise', async () => {
    const { service } = buildService();
    const input = {
      code: 'DOUBLON',
      name: 'Compte',
      providerType: 'SMTP' as const,
      settings: smtpSettings({ authType: 'NONE', username: undefined }),
      fromAddress: 'noreply@client.com',
    };
    await service.create(input, 'admin');

    await expect(service.create(input, 'admin')).rejects.toMatchObject({
      code: 'mail.INVALID_SETTINGS',
      details: { fields: ['code'] },
    });
  });

  it("conserve l'ancien secret quand la modification n'en fournit pas un nouveau", async () => {
    const { service } = buildService();
    const created = await service.create(
      {
        code: 'AVEC_SECRET',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
        secret: 'mot-de-passe-initial',
      },
      'admin',
    );

    await service.update(
      created.id,
      {
        rowVersion: created.rowVersion,
        name: 'Compte renomme',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    const resolved = await service.resolve(created.id);
    expect(resolved.secret).toBe('mot-de-passe-initial');
  });

  it('remet HealthStatus a UNTESTED quand les parametres changent', async () => {
    const { service, repository } = buildService();
    const created = await service.create(
      {
        code: 'CHANGE_PARAMS',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings({ authType: 'NONE', username: undefined }),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    repository.forceHealthStatus(created.id, 'OK');

    const updated = await service.update(
      created.id,
      {
        rowVersion: created.rowVersion,
        name: 'Compte',
        settings: smtpSettings({
          authType: 'NONE',
          username: undefined,
          port: 465,
        }),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    expect(updated.healthStatus).toBe('UNTESTED');
  });

  it('ne remet pas HealthStatus a UNTESTED quand rien ne change', async () => {
    const { service, repository } = buildService();
    const settings = smtpSettings({ authType: 'NONE', username: undefined });
    const created = await service.create(
      {
        code: 'SANS_CHANGEMENT',
        name: 'Compte',
        providerType: 'SMTP',
        settings,
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );
    repository.forceHealthStatus(created.id, 'OK');

    const updated = await service.update(
      created.id,
      {
        rowVersion: created.rowVersion,
        name: 'Compte',
        settings,
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    expect(updated.healthStatus).toBe('OK');
  });

  it('leve mail.CONCURRENT_UPDATE avec un rowVersion perime', async () => {
    const { service } = buildService();
    const created = await service.create(
      {
        code: 'CONCURRENCE',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings({ authType: 'NONE', username: undefined }),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    await service.update(
      created.id,
      {
        rowVersion: created.rowVersion,
        name: 'Premiere modification',
        settings: smtpSettings({ authType: 'NONE', username: undefined }),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    await expect(
      service.update(
        created.id,
        {
          rowVersion: created.rowVersion,
          name: 'Deuxieme modification avec un rowVersion perime',
          settings: smtpSettings({ authType: 'NONE', username: undefined }),
          fromAddress: 'noreply@client.com',
        },
        'admin',
      ),
    ).rejects.toMatchObject({ code: 'mail.CONCURRENT_UPDATE' });
  });

  it('ne renvoie jamais le secret, sauf par resolve', async () => {
    const { service } = buildService();
    const secret = 'secret-ultra-confidentiel';
    const created = await service.create(
      {
        code: 'SECRET_CACHE',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
        secret,
      },
      'admin',
    );
    const fetched = await service.get(created.id);
    const listed = await service.list();
    const updated = await service.update(
      created.id,
      {
        rowVersion: created.rowVersion,
        name: 'Compte renomme',
        settings: smtpSettings(),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    expect(JSON.stringify(created)).not.toContain(secret);
    expect(JSON.stringify(fetched)).not.toContain(secret);
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(JSON.stringify(updated)).not.toContain(secret);

    const resolved = await service.resolve(created.id);
    expect(resolved.secret).toBe(secret);
  });

  it('get() leve mail.ACCOUNT_NOT_FOUND pour un identifiant inconnu', async () => {
    const { service } = buildService();

    await expect(service.get(404)).rejects.toMatchObject({
      code: 'mail.ACCOUNT_NOT_FOUND',
    });
  });

  it('resolve() leve mail.ACCOUNT_NOT_FOUND pour un identifiant inconnu', async () => {
    const { service } = buildService();

    await expect(service.resolve(404)).rejects.toMatchObject({
      code: 'mail.ACCOUNT_NOT_FOUND',
    });
  });

  it('setEnabled() active et desactive un compte', async () => {
    const { service } = buildService();
    const created = await service.create(
      {
        code: 'ACTIVATION',
        name: 'Compte',
        providerType: 'SMTP',
        settings: smtpSettings({ authType: 'NONE', username: undefined }),
        fromAddress: 'noreply@client.com',
      },
      'admin',
    );

    const disabled = await service.setEnabled(created.id, false, 'admin');

    expect(disabled.isEnabled).toBe(false);
  });

  it('setEnabled() leve mail.ACCOUNT_NOT_FOUND pour un identifiant inconnu', async () => {
    const { service } = buildService();

    await expect(service.setEnabled(404, false, 'admin')).rejects.toMatchObject(
      {
        code: 'mail.ACCOUNT_NOT_FOUND',
      },
    );
  });
});
