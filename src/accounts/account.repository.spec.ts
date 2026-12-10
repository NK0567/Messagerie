import type { ConnectionPool } from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { AccountRepository } from './account.repository.js';
import type {
  InsertProviderAccountRow,
  UpdateProviderAccountRow,
} from './account.repository.js';
import type { ProviderAccountListRow } from './account.types.js';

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
  VarChar: jest.fn(() => 'VarChar'),
  VarBinary: jest.fn(() => 'VarBinary'),
  Binary: jest.fn(() => 'Binary'),
  TinyInt: 'TinyInt',
  Date: 'Date',
  Bit: 'Bit',
  DateTime2: jest.fn(() => 'DateTime2'),
  MAX: 'MAX',
}));

const fakeRow = { Id: 1, Code: 'ACME' } as unknown as ProviderAccountListRow;

describe('AccountRepository', () => {
  let repository: AccountRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    const fakePool = {} as ConnectionPool;
    const database = new MailDatabase({
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions);
    repository = new AccountRepository(database);
  });

  it('findAll renvoie les lignes du recordset', async () => {
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const rows = await repository.findAll();

    expect(rows).toEqual([fakeRow]);
  });

  it('findById renvoie null quand aucune ligne ne correspond', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const row = await repository.findById(99);

    expect(row).toBeNull();
  });

  it('findByCode renvoie la ligne trouvee', async () => {
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const row = await repository.findByCode('ACME');

    expect(row).toEqual(fakeRow);
  });

  it('findSecret renvoie null quand le compte est sans secret', async () => {
    mockQuery.mockResolvedValue({
      recordset: [{ SecretCipher: null, SecretKeyVersion: null }],
    });

    const secret = await repository.findSecret(1);

    expect(secret).toBeNull();
  });

  it('findSecret renvoie le secret chiffre quand il existe', async () => {
    const cipher = Buffer.from('chiffre');
    mockQuery.mockResolvedValue({
      recordset: [{ SecretCipher: cipher, SecretKeyVersion: 1 }],
    });

    const secret = await repository.findSecret(1);

    expect(secret).toEqual({ SecretCipher: cipher, SecretKeyVersion: 1 });
  });

  it('insert renvoie l identifiant genere', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ Id: 42 }] });
    const row: InsertProviderAccountRow = {
      Code: 'ACME',
      Name: 'Acme',
      ProviderType: 'SMTP',
      Settings: '{}',
      SecretCipher: null,
      SecretKeyVersion: null,
      SecretExpiresAt: null,
      FromAddress: 'noreply@acme.com',
      FromName: null,
      ReplyToAddress: null,
      MaxMessagesPerMinute: null,
      MaxRecipientsPerDay: null,
      MaxMessageSizeKb: null,
      CreatedBy: 'test',
    };

    const id = await repository.insert(row);

    expect(id).toBe(42);
  });

  it('update renvoie le nombre de lignes modifiees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [1] });
    const row: UpdateProviderAccountRow = {
      Id: 1,
      RowVersion: Buffer.alloc(8),
      Name: 'Acme',
      Settings: '{}',
      SecretCipher: null,
      SecretKeyVersion: null,
      SecretExpiresAt: null,
      FromAddress: 'noreply@acme.com',
      FromName: null,
      ReplyToAddress: null,
      MaxMessagesPerMinute: null,
      MaxRecipientsPerDay: null,
      MaxMessageSizeKb: null,
      HealthStatus: 'UNTESTED',
      UpdatedBy: 'test',
    };

    const rowsAffected = await repository.update(row);

    expect(rowsAffected).toBe(1);
  });

  it('update renvoie 0 quand le RowVersion ne correspond plus', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [0] });
    const row: UpdateProviderAccountRow = {
      Id: 1,
      RowVersion: Buffer.alloc(8),
      Name: 'Acme',
      Settings: '{}',
      SecretCipher: null,
      SecretKeyVersion: null,
      SecretExpiresAt: null,
      FromAddress: 'noreply@acme.com',
      FromName: null,
      ReplyToAddress: null,
      MaxMessagesPerMinute: null,
      MaxRecipientsPerDay: null,
      MaxMessageSizeKb: null,
      HealthStatus: 'UNTESTED',
      UpdatedBy: 'test',
    };

    expect(await repository.update(row)).toBe(0);
  });

  it('setEnabled renvoie le nombre de lignes modifiees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [1] });

    expect(await repository.setEnabled(1, false, 'test')).toBe(1);
  });

  it('setHealth renvoie le nombre de lignes modifiees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [1] });

    expect(
      await repository.setHealth(1, 'OK', new Date(), 'test', null, null),
    ).toBe(1);
  });
});
