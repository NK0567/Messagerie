import type { ConnectionPool } from 'mssql';
import type { ResolvedMailOptions } from '../mail-options.js';
import { MailDatabase } from './mail-database.js';

const mockRequestInput = jest.fn();
const mockRequestQuery = jest.fn();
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
  Int: 'Int',
}));

describe('MailDatabase', () => {
  const fakePool = {} as ConnectionPool;
  const options = {
    getPool: () => Promise.resolve(fakePool),
  } as ResolvedMailOptions;

  beforeEach(() => {
    jest.clearAllMocks();
    mockBegin.mockResolvedValue(undefined);
    mockCommit.mockResolvedValue(undefined);
    mockRollback.mockResolvedValue(undefined);
  });

  it("cree une requete a partir du pool quand aucune transaction n'est fournie", async () => {
    const database = new MailDatabase(options);

    const request = await database.request();

    expect((request as unknown as MockRequest).target).toBe(fakePool);
  });

  it('cree une requete a partir de la transaction fournie', async () => {
    const database = new MailDatabase(options);
    const tx = {} as never;

    const request = await database.request(tx);

    expect((request as unknown as MockRequest).target).toBe(tx);
  });

  it('valide la transaction quand le travail reussit', async () => {
    const database = new MailDatabase(options);

    const result = await database.transaction(() => Promise.resolve('ok'));

    expect(result).toBe('ok');
    expect(mockBegin).toHaveBeenCalledTimes(1);
    expect(mockCommit).toHaveBeenCalledTimes(1);
    expect(mockRollback).not.toHaveBeenCalled();
  });

  it('annule la transaction et relance l erreur quand le travail echoue', async () => {
    const database = new MailDatabase(options);
    const failure = new Error('echec du travail');

    await expect(
      database.transaction(() => Promise.reject(failure)),
    ).rejects.toThrow(failure);

    expect(mockCommit).not.toHaveBeenCalled();
    expect(mockRollback).toHaveBeenCalledTimes(1);
  });

  it.each([
    [0, true],
    [-1, false],
  ])(
    'lock() renvoie %s -> %s selon le resultat de sp_getapplock',
    async (lockResult, expected) => {
      mockRequestQuery.mockResolvedValue({
        recordset: [{ LockResult: lockResult }],
      });
      const database = new MailDatabase(options);
      const tx = {} as never;

      const acquired = await database.lock(tx, 'ma-ressource', 1000);

      expect(acquired).toBe(expected);
      expect(mockRequestInput).toHaveBeenCalledWith(
        'resource',
        'NVarChar',
        'ma-ressource',
      );
      expect(mockRequestInput).toHaveBeenCalledWith('timeout', 'Int', 1000);
    },
  );
});
