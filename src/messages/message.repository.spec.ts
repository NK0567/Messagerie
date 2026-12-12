import type { ConnectionPool, Transaction } from 'mssql';
import { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { MessageRepository } from './message.repository.js';
import type { MessageListFilter } from './message.types.js';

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
  UniqueIdentifier: 'UniqueIdentifier',
  TinyInt: 'TinyInt',
  Bit: 'Bit',
  DateTime2: jest.fn(() => 'DateTime2'),
  MAX: 'MAX',
}));

const fakeTx = {} as Transaction;

describe('MessageRepository', () => {
  let repository: MessageRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    const fakePool = {} as ConnectionPool;
    const database = new MailDatabase({
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions);
    repository = new MessageRepository(database);
  });

  it('findByIdempotencyKey renvoie null sans correspondance', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const row = await repository.findByIdempotencyKey('abc');

    expect(row).toBeNull();
  });

  it('findByIdempotencyKey renvoie la ligne trouvee', async () => {
    const fakeRow = { Id: 1, PublicId: 'p1', Status: 'PENDING' };
    mockQuery.mockResolvedValue({ recordset: [fakeRow] });

    const row = await repository.findByIdempotencyKey('abc');

    expect(row).toEqual(fakeRow);
  });

  it('insertMessage renvoie l-Id insere', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ Id: 42 }] });

    const id = await repository.insertMessage(fakeTx, {
      PublicId: 'p1',
      BatchId: null,
      IdempotencyKey: null,
      Category: 'TRANSACTIONAL',
      SourceModule: 'test',
      SourceReference: null,
      Priority: 5,
      ReplyToAddress: null,
      Subject: 'Sujet',
      BodyHtml: null,
      BodyText: 'Texte',
      Status: 'PENDING',
      CreatedBy: 'test',
    });

    expect(id).toBe(42);
  });

  it('insertRecipients envoie une requete par destinataire', async () => {
    mockQuery.mockResolvedValue({});

    await repository.insertRecipients(fakeTx, [
      { MessageId: 1, Kind: 'TO', Email: 'a@b.com', DisplayName: null },
      { MessageId: 1, Kind: 'CC', Email: 'c@d.com', DisplayName: 'C D' },
    ]);

    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('insertAttachments envoie une requete par piece jointe', async () => {
    mockQuery.mockResolvedValue({});

    await repository.insertAttachments(fakeTx, [
      {
        MessageId: 1,
        FileName: 'f.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 10,
        StorageKey: 'k1',
        ContentId: null,
      },
    ]);

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('insertBatch renvoie l-Id insere', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ Id: 7 }] });

    const id = await repository.insertBatch(fakeTx, {
      PublicId: 'batch-1',
      Label: 'Campagne',
      SourceModule: 'test',
      SourceReference: null,
      TotalCount: 10,
      CreatedBy: 'test',
    });

    expect(id).toBe(7);
  });

  it('findIdsByBatchId renvoie les lignes du recordset', async () => {
    const rows = [{ Id: 1, PublicId: 'p1', Status: 'PENDING' }];
    mockQuery.mockResolvedValue({ recordset: rows });

    const result = await repository.findIdsByBatchId(fakeTx, 1);

    expect(result).toEqual(rows);
  });

  it('countDuePending renvoie le total', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ Total: 5 }] });

    const total = await repository.countDuePending();

    expect(total).toBe(5);
  });

  it('findForSend renvoie null quand le message est introuvable', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const result = await repository.findForSend(99);

    expect(result).toBeNull();
  });

  it('findForSend assemble message, destinataires et pieces jointes', async () => {
    const message = { Id: 1, PublicId: 'p1', Subject: 'S', AttemptCount: 0 };
    const recipients = [{ Kind: 'TO', Email: 'a@b.com', DisplayName: null }];
    const attachments = [
      {
        FileName: 'f.pdf',
        ContentType: 'application/pdf',
        StorageKey: 'k1',
        ContentId: null,
      },
    ];
    mockQuery
      .mockResolvedValueOnce({ recordset: [message] })
      .mockResolvedValueOnce({ recordset: recipients })
      .mockResolvedValueOnce({ recordset: attachments });

    const result = await repository.findForSend(1);

    expect(result).toEqual({ message, recipients, attachments });
  });

  it('applyDecision met a jour le message', async () => {
    mockQuery.mockResolvedValue({});

    await repository.applyDecision(fakeTx, 1, {
      status: 'SENT',
      nextAttemptAt: null,
      sentAt: new Date(),
      sentViaAccountId: 2,
      providerMessageId: 'abc',
      attemptIncrement: 1,
      lastErrorClass: null,
      lastError: null,
    });

    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('recoverStuck renvoie les identifiants recuperes', async () => {
    mockQuery.mockResolvedValue({ recordset: [{ Id: 1 }, { Id: 2 }] });

    const ids = await repository.recoverStuck(fakeTx, {
      retryOnAmbiguous: true,
      maxAttempts: 5,
    });

    expect(ids).toEqual([1, 2]);
  });

  it('list renvoie les messages pagines et le total', async () => {
    const items = [
      {
        PublicId: 'p1',
        Status: 'SENT',
        Category: 'TRANSACTIONAL',
        SourceModule: 'test',
        SourceReference: null,
        Subject: 'S',
        AttemptCount: 1,
        CreatedAt: new Date(),
        SentAt: new Date(),
      },
    ];
    mockQuery.mockResolvedValue({
      recordsets: [[{ Total: 1 }], items],
    });
    const filter: MessageListFilter = { status: 'SENT' };

    const result = await repository.list(filter, { page: 1 });

    expect(result).toEqual({ items, total: 1, page: 1, pageSize: 50 });
  });

  it('findDetailByPublicId renvoie null quand le message est introuvable', async () => {
    mockQuery.mockResolvedValue({ recordset: [] });

    const result = await repository.findDetailByPublicId('inconnu');

    expect(result).toBeNull();
  });

  it('findDetailByPublicId assemble le detail complet', async () => {
    const message = { Id: 1, PublicId: 'p1', Status: 'SENT' };
    const recipients = [{ Kind: 'TO', Email: 'a@b.com', DisplayName: null }];
    const attachments = [
      {
        FileName: 'f.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 10,
        StorageKey: 'k1',
        ContentId: null,
      },
    ];
    const attempts = [{ AttemptNo: 1, Outcome: 'ACCEPTED' }];
    mockQuery
      .mockResolvedValueOnce({ recordset: [message] })
      .mockResolvedValueOnce({ recordset: recipients })
      .mockResolvedValueOnce({ recordset: attachments })
      .mockResolvedValueOnce({ recordset: attempts });

    const result = await repository.findDetailByPublicId('p1');

    expect(result).toEqual({ message, recipients, attachments, attempts });
  });

  it('retry renvoie le nombre de lignes affectees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [1] });

    const rowsAffected = await repository.retry(fakeTx, 'p1');

    expect(rowsAffected).toBe(1);
  });

  it('retry renvoie 0 quand aucune ligne ne correspond', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [0] });

    const rowsAffected = await repository.retry(fakeTx, 'p1');

    expect(rowsAffected).toBe(0);
  });

  it('cancel renvoie le nombre de lignes affectees', async () => {
    mockQuery.mockResolvedValue({ rowsAffected: [1] });

    const rowsAffected = await repository.cancel(fakeTx, 'p1', 'admin');

    expect(rowsAffected).toBe(1);
  });
});
