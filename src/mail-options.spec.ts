import type { ConnectionPool } from 'mssql';
import {
  MailAttachmentStorage,
  MailModuleOptions,
  resolveMailOptions,
} from './mail-options.js';
import { MailError } from './mail.errors.js';

const VALID_KEY = Buffer.alloc(32, 1).toString('base64');
const INVALID_KEY = Buffer.alloc(16, 1).toString('base64');

const fakeStorage: MailAttachmentStorage = {
  save: () => Promise.resolve('storage-key'),
  read: () => Promise.resolve(Buffer.alloc(0)),
  delete: () => Promise.resolve(undefined),
};

function baseOptions(
  overrides: Partial<MailModuleOptions> = {},
): MailModuleOptions {
  return {
    getPool: (): Promise<ConnectionPool> =>
      Promise.resolve({} as ConnectionPool),
    storage: fakeStorage,
    secretKeys: { 1: VALID_KEY },
    activeSecretKeyVersion: 1,
    environment: 'production',
    ...overrides,
  };
}

describe('resolveMailOptions', () => {
  it('accepte une configuration valide et applique les valeurs par defaut', () => {
    const resolved = resolveMailOptions(baseOptions());

    expect(resolved.runMigrationsOnStartup).toBe(true);
    expect(resolved.worker).toEqual({
      enabled: true,
      pollIntervalMs: 2000,
      maxClaim: 50,
      concurrency: 4,
      lockSeconds: 120,
    });
    expect(resolved.retention).toEqual({ contentDays: 90, historyMonths: 13 });
    expect(resolved.secretKeys.get(1)).toEqual(
      Buffer.from(VALID_KEY, 'base64'),
    );
  });

  it.each([
    ['getPool', { getPool: undefined }],
    ['storage', { storage: undefined }],
    ['environment', { environment: undefined }],
    ['activeSecretKeyVersion', { activeSecretKeyVersion: undefined }],
  ])('refuse une configuration sans %s', (_field, overrides) => {
    expect(() =>
      resolveMailOptions(baseOptions(overrides as Partial<MailModuleOptions>)),
    ).toThrow(MailError);
  });

  it('refuse une liste de cles secretes vide', () => {
    expect(() => resolveMailOptions(baseOptions({ secretKeys: {} }))).toThrow(
      MailError,
    );
  });

  it.each([{ contentDays: 0 }, { historyMonths: 0 }])(
    'refuse une retention sous le minimum: %j',
    (retention) => {
      expect(() => resolveMailOptions(baseOptions({ retention }))).toThrow(
        MailError,
      );
    },
  );

  it('refuse une cle secrete qui ne fait pas 32 octets', () => {
    expect(() =>
      resolveMailOptions(baseOptions({ secretKeys: { 1: INVALID_KEY } })),
    ).toThrow(MailError);
  });

  it('refuse une version active absente de secretKeys', () => {
    expect(() =>
      resolveMailOptions(baseOptions({ activeSecretKeyVersion: 2 })),
    ).toThrow(MailError);
  });

  it("refuse l'absence de redirectAllTo hors production", () => {
    expect(() =>
      resolveMailOptions(baseOptions({ environment: 'non-production' })),
    ).toThrow(MailError);
  });

  it('refuse une adresse de redirection invalide', () => {
    expect(() =>
      resolveMailOptions(
        baseOptions({
          environment: 'non-production',
          redirectAllTo: ['pas-une-adresse'],
        }),
      ),
    ).toThrow(MailError);
  });

  it.each([
    { pollIntervalMs: 100 },
    { pollIntervalMs: 70_000 },
    { maxClaim: 0 },
    { maxClaim: 501 },
    { concurrency: 0 },
    { concurrency: 17 },
    { lockSeconds: 10 },
    { lockSeconds: 1000 },
  ])('refuse une valeur de worker hors bornes: %j', (worker) => {
    expect(() => resolveMailOptions(baseOptions({ worker }))).toThrow(
      MailError,
    );
  });

  it("ne mentionne jamais la valeur d'une cle dans le message d'erreur", () => {
    expect.assertions(2);
    try {
      resolveMailOptions(baseOptions({ secretKeys: { 1: INVALID_KEY } }));
    } catch (error) {
      const mailError = error as MailError;
      expect(mailError.message).not.toContain(INVALID_KEY);
      expect(JSON.stringify(mailError.details)).not.toContain(INVALID_KEY);
    }
  });
});
