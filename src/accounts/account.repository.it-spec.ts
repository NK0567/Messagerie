import * as sql from 'mssql';
import { connectItDatabase } from '../../test/it-database.js';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { runMailMigrations } from '../migrations/migration-runner.js';
import { SecretCipher } from '../secrets/secret-cipher.js';
import { AccountRepository } from './account.repository.js';
import type {
  InsertProviderAccountRow,
  UpdateProviderAccountRow,
} from './account.repository.js';

const PLAIN_SECRET = 'mot-de-passe-smtp-reel';
const secretCipher = new SecretCipher({
  secretKeys: new Map([[1, Buffer.alloc(32, 7)]]),
  activeSecretKeyVersion: 1,
} as ResolvedMailOptions);

const SETTINGS_JSON = JSON.stringify({
  host: 'smtp.example.com',
  port: 587,
  security: 'STARTTLS',
  authType: 'LOGIN',
  username: 'noreply@example.com',
  rejectUnauthorized: true,
  pool: { maxConnections: 5, maxMessages: 100 },
  connectionTimeoutMs: 30_000,
});

describe('AccountRepository (integration)', () => {
  let pool: sql.ConnectionPool;
  let repository: AccountRepository;
  let accountId: number;

  beforeAll(async () => {
    pool = await connectItDatabase();
    await runMailMigrations(pool);
    const database = new MailDatabase({
      getPool: () => Promise.resolve(pool),
    } as ResolvedMailOptions);
    repository = new AccountRepository(database);
  });

  afterAll(async () => {
    await pool.close();
  });

  it('cree un compte avec un secret chiffre', async () => {
    const encrypted = secretCipher.encrypt(PLAIN_SECRET);
    const insertRow: InsertProviderAccountRow = {
      Code: 'IT_SMTP_ACCOUNT',
      Name: 'Compte de test',
      ProviderType: 'SMTP',
      Settings: SETTINGS_JSON,
      SecretCipher: encrypted.cipher,
      SecretKeyVersion: encrypted.keyVersion,
      SecretExpiresAt: null,
      FromAddress: 'noreply@example.com',
      FromName: null,
      ReplyToAddress: null,
      MaxMessagesPerMinute: null,
      MaxRecipientsPerDay: null,
      MaxMessageSizeKb: null,
      CreatedBy: 'test',
    };

    accountId = await repository.insert(insertRow);

    const created = await repository.findById(accountId);
    if (!created) {
      throw new Error('compte introuvable apres creation');
    }
    expect(created.Code).toBe('IT_SMTP_ACCOUNT');
    expect(created.HealthStatus).toBe('UNTESTED');

    const secret = await repository.findSecret(accountId);
    if (!secret) {
      throw new Error('secret introuvable apres creation');
    }
    expect(secret.SecretCipher.toString('utf8')).not.toContain(PLAIN_SECRET);
    expect(
      secretCipher.decrypt({
        cipher: secret.SecretCipher,
        keyVersion: secret.SecretKeyVersion,
      }),
    ).toBe(PLAIN_SECRET);
  });

  it('modifie un compte et detecte un conflit de RowVersion', async () => {
    const current = await repository.findById(accountId);
    if (!current) {
      throw new Error('compte introuvable');
    }

    const encrypted = secretCipher.encrypt(PLAIN_SECRET);
    const updateRow: UpdateProviderAccountRow = {
      Id: accountId,
      RowVersion: current.RowVersion,
      Name: 'Compte renomme',
      Settings: SETTINGS_JSON,
      SecretCipher: encrypted.cipher,
      SecretKeyVersion: encrypted.keyVersion,
      SecretExpiresAt: null,
      FromAddress: current.FromAddress,
      FromName: null,
      ReplyToAddress: null,
      MaxMessagesPerMinute: null,
      MaxRecipientsPerDay: null,
      MaxMessageSizeKb: null,
      HealthStatus: 'OK',
      UpdatedBy: 'test',
    };

    const rowsAffected = await repository.update(updateRow);
    expect(rowsAffected).toBe(1);

    const updated = await repository.findById(accountId);
    expect(updated?.Name).toBe('Compte renomme');
    expect(updated?.HealthStatus).toBe('OK');

    const staleUpdate = await repository.update({
      ...updateRow,
      RowVersion: current.RowVersion,
      Name: 'Conflit de version',
    });
    expect(staleUpdate).toBe(0);
  });

  it("garde l'ancienne version dans la table d'historique apres une modification", async () => {
    const request = pool.request();
    request.input('id', sql.Int, accountId);
    const history = await request.query<{ Name: string }>(`
      SELECT Name FROM mail.ProviderAccountHistory WHERE Id = @id;
    `);

    expect(history.recordset.some((row) => row.Name === 'Compte de test')).toBe(
      true,
    );
  });

  it('le secret reste chiffre et illisible dans la base', async () => {
    const request = pool.request();
    request.input('code', sql.NVarChar(50), 'IT_SMTP_ACCOUNT');
    const result = await request.query<{
      Code: string;
      HealthStatus: string;
      SecretLength: number;
      SecretCipher: Buffer;
    }>(`
      SELECT Code, HealthStatus, DATALENGTH(SecretCipher) AS SecretLength, SecretCipher
      FROM mail.ProviderAccount WHERE Code = @code;
    `);

    expect(result.recordset[0]).toMatchObject({
      Code: 'IT_SMTP_ACCOUNT',
      HealthStatus: 'OK',
    });
    expect(Number(result.recordset[0].SecretLength)).toBeGreaterThan(0);
    expect(result.recordset[0].SecretCipher.toString('utf8')).not.toContain(
      PLAIN_SECRET,
    );
  });
});
