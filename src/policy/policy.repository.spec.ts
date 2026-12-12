import type { ConnectionPool, Transaction } from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { PolicyRepository } from './policy.repository.js';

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
  TinyInt: 'TinyInt',
  Bit: 'Bit',
  VarChar: jest.fn(() => 'VarChar'),
  NVarChar: jest.fn(() => 'NVarChar'),
}));

const fakeTx = {} as Transaction;

describe('PolicyRepository', () => {
  let repository: PolicyRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    const fakePool = {} as ConnectionPool;
    const database = new MailDatabase({
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions);
    repository = new PolicyRepository(database);
  });

  it('getActivePolicy renvoie null sans politique active', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const policy = await repository.getActivePolicy();

    expect(policy).toBeNull();
  });

  it('getActivePolicy renvoie la politique active', async () => {
    const fakeRow = { Id: 1, Code: 'DEFAULT', MaxAttempts: 5 };
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const policy = await repository.getActivePolicy();

    expect(policy).toEqual(fakeRow);
  });

  it('getActiveMember renvoie null sans membre actif', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const member = await repository.getActiveMember(1);

    expect(member).toBeNull();
  });

  it('getActiveMember renvoie le membre trouve', async () => {
    const fakeRow = { PolicyId: 1, ProviderAccountId: 2, Priority: 1 };
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const member = await repository.getActiveMember(1);

    expect(member).toEqual(fakeRow);
  });

  it('replaceMember remplace le membre de la politique', async () => {
    mockQuery.mockResolvedValue({});

    await repository.replaceMember(fakeTx, 1, 2, 'admin');

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('update envoie la mise a jour de la politique', async () => {
    mockQuery.mockResolvedValue({});

    await repository.update(
      1,
      {
        maxAttempts: 3,
        retryDelaysSeconds: '60,300',
        retryOnAmbiguous: false,
        bulkRateSharePercent: 50,
      },
      'admin',
    );

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockInput).toHaveBeenCalledWith('maxAttempts', 'TinyInt', 3);
  });
});
