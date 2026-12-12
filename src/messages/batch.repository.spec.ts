import type { ConnectionPool, Transaction } from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { BatchRepository } from './batch.repository.js';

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
  BigInt: 'BigInt',
  NVarChar: jest.fn(() => 'NVarChar'),
  UniqueIdentifier: 'UniqueIdentifier',
}));

const fakeTx = {} as Transaction;

describe('BatchRepository', () => {
  let repository: BatchRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    const fakePool = {} as ConnectionPool;
    const database = new MailDatabase({
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions);
    repository = new BatchRepository(database);
  });

  it('list renvoie les envois groupes pagines et le total', async () => {
    const items = [{ Id: 1, PublicId: 'batch-1', Label: 'Campagne' }];
    mockQuery.mockResolvedValue({ recordsets: [[{ Total: 1 }], items] });

    const result = await repository.list({ page: 1 });

    expect(result).toEqual({ items, total: 1, page: 1, pageSize: 50 });
  });

  it('findByPublicId renvoie null quand l-envoi groupe est introuvable', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const row = await repository.findByPublicId('inconnu');

    expect(row).toBeNull();
  });

  it('findByPublicId renvoie la ligne trouvee', async () => {
    const fakeRow = { Id: 1, PublicId: 'batch-1', Label: 'Campagne' };
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const row = await repository.findByPublicId('batch-1');

    expect(row).toEqual(fakeRow);
  });

  it('countsByStatus construit un objet Status -> Count', async () => {
    mockQuery.mockResolvedValue({
      recordset: [
        { Status: 'PENDING', Count: 10 },
        { Status: 'SENT', Count: 90 },
      ],
    });

    const counts = await repository.countsByStatus(1);

    expect(counts).toEqual({ PENDING: 10, SENT: 90 });
  });

  it('countsByStatus renvoie un objet vide sans message', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const counts = await repository.countsByStatus(1);

    expect(counts).toEqual({});
  });

  it('cancel annule les messages en attente puis l-envoi groupe', async () => {
    mockQuery.mockResolvedValue({});

    await repository.cancel(fakeTx, 1, 'admin');

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });
});
