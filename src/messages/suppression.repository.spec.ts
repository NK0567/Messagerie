import type { ConnectionPool, Transaction } from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { SuppressionRepository } from './suppression.repository.js';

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
  VarChar: jest.fn(() => 'VarChar'),
  MAX: 'MAX',
}));

const fakeTx = {} as Transaction;

describe('SuppressionRepository', () => {
  let repository: SuppressionRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    const fakePool = {} as ConnectionPool;
    const database = new MailDatabase({
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions);
    repository = new SuppressionRepository(database);
  });

  it('findActiveAmong renvoie un ensemble vide sans adresses', async () => {
    const result = await repository.findActiveAmong([]);

    expect(result).toEqual(new Set());
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('findActiveAmong renvoie les adresses actives', async () => {
    mockQuery.mockResolvedValue({
      recordset: [{ Email: 'a@b.com' }, { Email: 'c@d.com' }],
    });

    const result = await repository.findActiveAmong(['a@b.com', 'c@d.com']);

    expect(result).toEqual(new Set(['a@b.com', 'c@d.com']));
  });

  it('addIfMissing envoie la requete conditionnelle', async () => {
    mockQuery.mockResolvedValue({});

    await repository.addIfMissing(fakeTx, 'a@b.com', 'HARD_BOUNCE', 1, 'test');

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('findByEmail renvoie null sans correspondance', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const row = await repository.findByEmail('inconnu@b.com');

    expect(row).toBeNull();
  });

  it('findByEmail renvoie la ligne trouvee', async () => {
    const fakeRow = { Id: 1, Email: 'a@b.com', Reason: 'MANUAL' };
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const row = await repository.findByEmail('a@b.com');

    expect(row).toEqual(fakeRow);
  });

  it('list renvoie les suppressions paginees et le total', async () => {
    const items = [{ Id: 1, Email: 'a@b.com', Reason: 'MANUAL' }];
    mockQuery.mockResolvedValue({ recordsets: [[{ Total: 1 }], items] });

    const result = await repository.list({ email: 'a@b.com' }, { page: 1 });

    expect(result).toEqual({ items, total: 1, page: 1, pageSize: 50 });
  });

  it('insertManual renvoie l-Id insere', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ Id: 9 }] });

    const id = await repository.insertManual('a@b.com', 'commentaire', 'admin');

    expect(id).toBe(9);
  });

  it('remove renvoie le nombre de lignes supprimees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [1, 1] });

    const rowsAffected = await repository.remove(1, 'admin');

    expect(rowsAffected).toBe(1);
  });

  it('remove renvoie 0 quand rien n-est supprime', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [0, 0] });

    const rowsAffected = await repository.remove(99, 'admin');

    expect(rowsAffected).toBe(0);
  });
});
