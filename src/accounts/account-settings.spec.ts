import { MailError } from '../mail.errors.js';
import { parseSettings } from './account-settings.js';
import type { GraphSettings } from './account.types.js';

const VALID_GUID_1 = '11111111-1111-1111-1111-111111111111';
const VALID_GUID_2 = '22222222-2222-2222-2222-222222222222';

function validSmtp(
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

function validGraph(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tenantId: VALID_GUID_1,
    clientId: VALID_GUID_2,
    mailbox: 'noreply@client.com',
    ...overrides,
  };
}

describe('parseSettings SMTP', () => {
  it('accepte des parametres SMTP valides et applique les valeurs par defaut', () => {
    const settings = parseSettings(
      'SMTP',
      validSmtp(),
      'production',
      'noreply@client.com',
    );

    expect(settings).toEqual({
      host: 'smtp.hebergeur.com',
      port: 587,
      security: 'STARTTLS',
      authType: 'LOGIN',
      username: 'noreply@client.com',
      rejectUnauthorized: true,
      pool: { maxConnections: 5, maxMessages: 100 },
      connectionTimeoutMs: 30_000,
    });
  });

  it.each([
    ['host manquant', { host: undefined }],
    ['host du mauvais type', { host: 42 }],
    ['port manquant', { port: undefined }],
    ['port du mauvais type', { port: '587' }],
    ['security inconnue', { security: 'SSL' }],
    ['authType inconnu', { authType: 'OAUTH2' }],
    ['username manquant alors que authType = LOGIN', { username: undefined }],
    [
      'username present alors que authType = NONE',
      { authType: 'NONE', username: 'x' },
    ],
    ['rejectUnauthorized du mauvais type', { rejectUnauthorized: 'true' }],
    ['pool du mauvais type', { pool: 'beaucoup' }],
    ['pool.maxConnections invalide', { pool: { maxConnections: 0 } }],
    ['pool.maxMessages invalide', { pool: { maxMessages: -1 } }],
    ['connectionTimeoutMs invalide', { connectionTimeoutMs: 0 }],
    ['cle inconnue', { extra: 'valeur' }],
  ])('refuse : %s', (_description, overrides) => {
    expect(() =>
      parseSettings(
        'SMTP',
        validSmtp(overrides),
        'non-production',
        'noreply@client.com',
      ),
    ).toThrow(MailError);
  });

  it('refuse security: NONE en production', () => {
    expect(() =>
      parseSettings(
        'SMTP',
        validSmtp({ security: 'NONE' }),
        'production',
        'noreply@client.com',
      ),
    ).toThrow(MailError);
  });

  it('accepte security: NONE hors production', () => {
    const settings = parseSettings(
      'SMTP',
      validSmtp({ security: 'NONE', authType: 'NONE', username: undefined }),
      'non-production',
      'noreply@client.com',
    );
    expect(settings).toMatchObject({ security: 'NONE' });
  });

  it("n'exige pas username quand authType vaut NONE", () => {
    const settings = parseSettings(
      'SMTP',
      validSmtp({ authType: 'NONE', username: undefined }),
      'non-production',
      'noreply@client.com',
    );
    expect(settings).toMatchObject({ authType: 'NONE', username: undefined });
  });

  it('cite les champs en cause dans details.fields', () => {
    expect.assertions(1);
    try {
      parseSettings(
        'SMTP',
        validSmtp({ host: undefined, port: undefined }),
        'production',
        'x',
      );
    } catch (error) {
      expect((error as MailError).details?.fields).toEqual(['host', 'port']);
    }
  });
});

describe('parseSettings MS_GRAPH', () => {
  it('accepte des parametres Graph valides et applique les valeurs par defaut', () => {
    const settings = parseSettings(
      'MS_GRAPH',
      validGraph(),
      'production',
      'noreply@client.com',
    );

    expect(settings).toEqual({
      tenantId: VALID_GUID_1,
      clientId: VALID_GUID_2,
      mailbox: 'noreply@client.com',
      saveToSentItems: false,
      largeAttachmentThresholdKb: 3072,
    });
  });

  it('accepte une mailbox qui ne differe que par la casse de FromAddress', () => {
    const settings = parseSettings(
      'MS_GRAPH',
      validGraph({ mailbox: 'NOREPLY@CLIENT.COM' }),
      'production',
      'noreply@client.com',
    );
    expect((settings as GraphSettings).mailbox).toBe('NOREPLY@CLIENT.COM');
  });

  it.each([
    ['tenantId manquant', { tenantId: undefined }],
    ['tenantId mal forme', { tenantId: 'pas-un-guid' }],
    ['clientId manquant', { clientId: undefined }],
    ['clientId mal forme', { clientId: 'pas-un-guid' }],
    ['mailbox manquante', { mailbox: undefined }],
    ['mailbox differente de FromAddress', { mailbox: 'autre@client.com' }],
    ['saveToSentItems du mauvais type', { saveToSentItems: 'oui' }],
    ['largeAttachmentThresholdKb invalide', { largeAttachmentThresholdKb: 0 }],
    ['cle inconnue', { extra: 'valeur' }],
  ])('refuse : %s', (_description, overrides) => {
    expect(() =>
      parseSettings(
        'MS_GRAPH',
        validGraph(overrides),
        'production',
        'noreply@client.com',
      ),
    ).toThrow(MailError);
  });
});
