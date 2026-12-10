import { createHash } from 'node:crypto';
import type { ConnectionPool } from 'mssql';
import type { MailMigration } from './migration.types.js';
import { runMigrations } from './migration-runner.js';

const mockRequestInput = jest.fn();
const mockRequestQuery = jest.fn();
const mockPoolQuery = jest.fn();
const mockBegin = jest.fn();
const mockCommit = jest.fn();
const mockRollback = jest.fn();

class MockRequest {
  input = mockRequestInput;
  query = mockRequestQuery;
  constructor(public readonly target: unknown) {}
}

class MockTransaction {
  begin = mockBegin;
  commit = mockCommit;
  rollback = mockRollback;
  constructor(public readonly pool: unknown) {}
}

jest.mock('mssql', () => ({
  Request: jest
    .fn()
    .mockImplementation((target: unknown) => new MockRequest(target)),
  Transaction: jest
    .fn()
    .mockImplementation((pool: unknown) => new MockTransaction(pool)),
  NVarChar: jest.fn(() => 'NVarChar'),
  Char: jest.fn(() => 'Char'),
  Int: 'Int',
}));

function checksumOf(migration: MailMigration): string {
  return createHash('sha256')
    .update(migration.statements.join('\n'))
    .digest('hex');
}

const fakeMigration: MailMigration = {
  version: 1,
  name: 'test-migration',
  statements: ['SELECT 1;', 'SELECT 2;'],
};

describe('migration-runner', () => {
  const fakePool = {
    request: () => ({ query: mockPoolQuery }),
  } as unknown as ConnectionPool;

  beforeEach(() => {
    jest.clearAllMocks();
    mockBegin.mockResolvedValue(undefined);
    mockCommit.mockResolvedValue(undefined);
    mockRollback.mockResolvedValue(undefined);
    mockPoolQuery.mockResolvedValue(undefined);
  });

  it('applique les migrations non appliquees, dans l ordre, et valide la transaction', async () => {
    mockRequestQuery
      .mockResolvedValueOnce({ recordset: [{ LockResult: 0 }] })
      .mockResolvedValueOnce({ recordset: [] })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);

    await runMigrations(fakePool, [fakeMigration]);

    expect(mockRequestQuery).toHaveBeenCalledTimes(5);
    expect(mockCommit).toHaveBeenCalledTimes(1);
    expect(mockRollback).not.toHaveBeenCalled();
  });

  it('ne reapplique pas une migration deja appliquee avec la meme empreinte', async () => {
    mockRequestQuery
      .mockResolvedValueOnce({ recordset: [{ LockResult: 0 }] })
      .mockResolvedValueOnce({
        recordset: [{ Version: 1, Checksum: checksumOf(fakeMigration) }],
      });

    await runMigrations(fakePool, [fakeMigration]);

    expect(mockRequestQuery).toHaveBeenCalledTimes(2);
    expect(mockCommit).toHaveBeenCalledTimes(1);
  });

  it('leve mail.DATABASE_NEWER_THAN_PACKAGE si une version appliquee est inconnue du package', async () => {
    mockRequestQuery
      .mockResolvedValueOnce({ recordset: [{ LockResult: 0 }] })
      .mockResolvedValueOnce({
        recordset: [{ Version: 999, Checksum: 'whatever' }],
      });

    await expect(
      runMigrations(fakePool, [fakeMigration]),
    ).rejects.toMatchObject({
      code: 'mail.DATABASE_NEWER_THAN_PACKAGE',
    });
    expect(mockRollback).toHaveBeenCalledTimes(1);
    expect(mockCommit).not.toHaveBeenCalled();
  });

  it('leve mail.MIGRATION_CHECKSUM_MISMATCH si l empreinte appliquee ne correspond plus au code', async () => {
    mockRequestQuery
      .mockResolvedValueOnce({ recordset: [{ LockResult: 0 }] })
      .mockResolvedValueOnce({
        recordset: [{ Version: 1, Checksum: 'empreinte-perimee' }],
      });

    await expect(
      runMigrations(fakePool, [fakeMigration]),
    ).rejects.toMatchObject({
      code: 'mail.MIGRATION_CHECKSUM_MISMATCH',
    });
    expect(mockRollback).toHaveBeenCalledTimes(1);
  });

  it('echoue si le verrou de migration ne peut pas etre obtenu', async () => {
    mockRequestQuery.mockResolvedValueOnce({ recordset: [{ LockResult: -1 }] });

    await expect(runMigrations(fakePool, [fakeMigration])).rejects.toThrow();
    expect(mockRollback).toHaveBeenCalledTimes(1);
    expect(mockCommit).not.toHaveBeenCalled();
  });

  it('annule la transaction si une instruction de migration echoue', async () => {
    const failure = new Error('instruction invalide');
    mockRequestQuery
      .mockResolvedValueOnce({ recordset: [{ LockResult: 0 }] })
      .mockResolvedValueOnce({ recordset: [] })
      .mockRejectedValueOnce(failure);

    await expect(runMigrations(fakePool, [fakeMigration])).rejects.toThrow(
      failure,
    );
    expect(mockRollback).toHaveBeenCalledTimes(1);
    expect(mockCommit).not.toHaveBeenCalled();
  });
});
