import type { ConnectionPool, Transaction } from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { RetentionRepository } from './retention.repository.js';

const mockInput = jest.fn();
const mockQuery = jest.fn();

class MockRequest {
  input = mockInput;
  query = mockQuery;
  constructor(public readonly target: unknown) {}
}

jest.mock('mssql', () => ({
  Request: jest
    .fn()
    .mockImplementation((target: unknown) => new MockRequest(target)),
  Int: 'Int',
  NVarChar: jest.fn(() => 'NVarChar'),
  MAX: 'MAX',
}));

const fakeTx = {} as Transaction;

describe('RetentionRepository', () => {
  let repository: RetentionRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    const fakePool = {} as ConnectionPool;
    const database = new MailDatabase({
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions);
    repository = new RetentionRepository(database);
  });

  it('purgeContentBatch renvoie le nombre purge et les cles de stockage', async () => {
    mockQuery.mockResolvedValue({
      recordsets: [
        [{ StorageKey: 'k1' }, { StorageKey: 'k2' }],
        [{ Total: 3 }],
      ],
    });

    const result = await repository.purgeContentBatch(fakeTx, 90, 500);

    expect(result).toEqual({ purgedCount: 3, storageKeys: ['k1', 'k2'] });
  });

  it('findOrphanedStorageKeys renvoie un tableau vide sans cles', async () => {
    const result = await repository.findOrphanedStorageKeys([]);

    expect(result).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('findOrphanedStorageKeys renvoie les cles non referencees', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ StorageKey: 'k1' }] });

    const result = await repository.findOrphanedStorageKeys(['k1', 'k2']);

    expect(result).toEqual(['k1']);
  });

  it('purgeOldMessagesBatch renvoie le nombre de lignes supprimees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [42] });

    const deleted = await repository.purgeOldMessagesBatch(fakeTx, 13, 500);

    expect(deleted).toBe(42);
  });

  it('purgeEmptyBatchesBatch renvoie le nombre de lignes supprimees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [7] });

    const deleted = await repository.purgeEmptyBatchesBatch(fakeTx, 13, 500);

    expect(deleted).toBe(7);
  });
});
