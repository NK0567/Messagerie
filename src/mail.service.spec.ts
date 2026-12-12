import type {
  MailAttachmentStorage,
  ResolvedMailOptions,
} from './mail-options.js';
import type { ProviderAccount } from './accounts/account.types.js';
import { MailAdminService } from './admin/mail-admin.service.js';
import { MailDatabase } from './database/mail-database.js';
import type { MailDispatcher } from './dispatch/mail-dispatcher.js';
import { MailService } from './mail.service.js';
import { MessageRepository } from './messages/message.repository.js';
import type {
  InsertAttachmentRow,
  InsertBatchRow,
  InsertMessageRow,
  InsertRecipientRow,
  MessageSummaryRow,
} from './messages/message.types.js';
import { SuppressionRepository } from './suppression/suppression.repository.js';

class FakeMessageRepository {
  byIdempotencyKey = new Map<string, MessageSummaryRow>();
  insertedMessages: InsertMessageRow[] = [];
  insertedRecipients: InsertRecipientRow[] = [];
  insertedAttachments: InsertAttachmentRow[] = [];
  insertedBatches: InsertBatchRow[] = [];
  bulkMessageRows: InsertMessageRow[] = [];
  uniqueViolationOnInsert = false;
  winningMessage: MessageSummaryRow | null = null;
  private nextId = 1;

  findByIdempotencyKey(key: string): Promise<MessageSummaryRow | null> {
    return Promise.resolve(this.byIdempotencyKey.get(key) ?? null);
  }

  insertMessage(_tx: unknown, row: InsertMessageRow): Promise<number> {
    if (this.uniqueViolationOnInsert) {
      if (this.winningMessage && row.IdempotencyKey) {
        this.byIdempotencyKey.set(row.IdempotencyKey, this.winningMessage);
      }
      const error = new Error('duplicate key') as Error & { number: number };
      error.number = 2627;
      return Promise.reject(error);
    }
    const id = this.nextId++;
    this.insertedMessages.push(row);
    if (row.IdempotencyKey) {
      this.byIdempotencyKey.set(row.IdempotencyKey, {
        Id: id,
        PublicId: row.PublicId,
        Status: row.Status,
      });
    }
    return Promise.resolve(id);
  }

  insertRecipients(_tx: unknown, rows: InsertRecipientRow[]): Promise<void> {
    this.insertedRecipients.push(...rows);
    return Promise.resolve();
  }

  insertAttachments(_tx: unknown, rows: InsertAttachmentRow[]): Promise<void> {
    this.insertedAttachments.push(...rows);
    return Promise.resolve();
  }

  insertBatch(_tx: unknown, row: InsertBatchRow): Promise<number> {
    this.insertedBatches.push(row);
    return Promise.resolve(this.nextId++);
  }

  bulkInsertMessages(_tx: unknown, rows: InsertMessageRow[]): Promise<void> {
    this.bulkMessageRows.push(...rows);
    return Promise.resolve();
  }

  findIdsByBatchId(): Promise<MessageSummaryRow[]> {
    return Promise.resolve(
      this.bulkMessageRows.map((row, index) => ({
        Id: index + 1,
        PublicId: row.PublicId,
        Status: row.Status,
      })),
    );
  }

  bulkInsertRecipients(
    _tx: unknown,
    rows: InsertRecipientRow[],
  ): Promise<void> {
    this.insertedRecipients.push(...rows);
    return Promise.resolve();
  }

  bulkInsertAttachments(
    _tx: unknown,
    rows: InsertAttachmentRow[],
  ): Promise<void> {
    this.insertedAttachments.push(...rows);
    return Promise.resolve();
  }
}

class FakeSuppressionRepository {
  suppressed = new Set<string>();

  findActiveAmong(emails: string[]): Promise<Set<string>> {
    return Promise.resolve(
      new Set(emails.filter((email) => this.suppressed.has(email))),
    );
  }
}

class FakeMailAdminService {
  activeAccount: ProviderAccount | null = null;

  getActiveAccount(): Promise<ProviderAccount | null> {
    return Promise.resolve(this.activeAccount);
  }
}

class FakeMailDatabase {
  transaction<T>(work: (tx: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
}

class FakeDispatcher {
  wakeCalls = 0;

  wake(): void {
    this.wakeCalls += 1;
  }
}

class FakeStorage implements MailAttachmentStorage {
  saved: Array<{ content: Buffer; fileName: string }> = [];
  deleted: string[] = [];
  private nextKey = 1;

  save(content: Buffer, fileName: string): Promise<string> {
    const key = `key-${this.nextKey++}`;
    this.saved.push({ content, fileName });
    return Promise.resolve(key);
  }

  read(): Promise<Buffer> {
    return Promise.resolve(Buffer.alloc(0));
  }

  delete(storageKey: string): Promise<void> {
    this.deleted.push(storageKey);
    return Promise.resolve();
  }
}

function buildService(maxMessageSizeKb: number | null = null): {
  service: MailService;
  messageRepository: FakeMessageRepository;
  suppressionRepository: FakeSuppressionRepository;
  mailAdminService: FakeMailAdminService;
  dispatcher: FakeDispatcher;
  storage: FakeStorage;
} {
  const messageRepository = new FakeMessageRepository();
  const suppressionRepository = new FakeSuppressionRepository();
  const mailAdminService = new FakeMailAdminService();
  mailAdminService.activeAccount = { maxMessageSizeKb } as ProviderAccount;
  const dispatcher = new FakeDispatcher();
  const storage = new FakeStorage();
  const options = { storage } as unknown as ResolvedMailOptions;

  const service = new MailService(
    messageRepository as unknown as MessageRepository,
    suppressionRepository as unknown as SuppressionRepository,
    mailAdminService as unknown as MailAdminService,
    new FakeMailDatabase() as unknown as MailDatabase,
    dispatcher as unknown as MailDispatcher,
    options,
  );

  return {
    service,
    messageRepository,
    suppressionRepository,
    mailAdminService,
    dispatcher,
    storage,
  };
}

describe('MailService.send', () => {
  it('cree un message PENDING avec ses destinataires', async () => {
    const { service, messageRepository, dispatcher } = buildService();

    const result = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      to: [{ address: 'client@example.com' }],
      subject: 'Sujet',
      text: 'Corps',
    });

    expect(result.status).toBe('PENDING');
    expect(messageRepository.insertedMessages[0]).toMatchObject({
      Status: 'PENDING',
      Priority: 1,
      PublicId: result.publicId,
    });
    expect(messageRepository.insertedRecipients).toEqual([
      {
        MessageId: 1,
        Kind: 'TO',
        Email: 'client@example.com',
        DisplayName: null,
      },
    ]);
    expect(dispatcher.wakeCalls).toBe(1);
  });

  it('utilise la priorite 5 pour une notification', async () => {
    const { service, messageRepository } = buildService();

    await service.send({
      category: 'NOTIFICATION',
      sourceModule: 'test',
      to: [{ address: 'client@example.com' }],
      subject: 'Sujet',
      text: 'Corps',
    });

    expect(messageRepository.insertedMessages[0].Priority).toBe(5);
  });

  it('normalise les adresses et retire les doublons', async () => {
    const { service, messageRepository } = buildService();

    await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      to: [' Client@Example.COM ', 'client@example.com'],
      subject: 'Sujet',
      text: 'Corps',
    });

    expect(messageRepository.insertedRecipients).toHaveLength(1);
    expect(messageRepository.insertedRecipients[0].Email).toBe(
      'client@example.com',
    );
  });

  it('retire les destinataires supprimes', async () => {
    const { service, messageRepository, suppressionRepository } =
      buildService();
    suppressionRepository.suppressed.add('supprime@example.com');

    const result = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      to: [
        { address: 'client@example.com' },
        { address: 'supprime@example.com' },
      ],
      subject: 'Sujet',
      text: 'Corps',
    });

    expect(result.status).toBe('PENDING');
    expect(messageRepository.insertedRecipients).toHaveLength(1);
    expect(messageRepository.insertedRecipients[0].Email).toBe(
      'client@example.com',
    );
  });

  it('cree un message SUPPRESSED quand tous les destinataires to sont supprimes', async () => {
    const { service, messageRepository, suppressionRepository } =
      buildService();
    suppressionRepository.suppressed.add('supprime@example.com');

    const result = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      to: [{ address: 'supprime@example.com' }],
      subject: 'Sujet',
      text: 'Corps',
    });

    expect(result.status).toBe('SUPPRESSED');
    expect(messageRepository.insertedMessages[0].Status).toBe('SUPPRESSED');
    expect(messageRepository.insertedRecipients).toHaveLength(0);
  });

  it('renvoie le message existant sans rien creer de nouveau quand la cle est deja connue', async () => {
    const { service, messageRepository } = buildService();
    const first = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      idempotencyKey: 'cle-1',
      to: [{ address: 'client@example.com' }],
      subject: 'Sujet',
      text: 'Corps',
    });

    const second = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      idempotencyKey: 'cle-1',
      to: [{ address: 'autre@example.com' }],
      subject: 'Autre sujet',
      text: 'Autre corps',
    });

    expect(second).toEqual(first);
    expect(messageRepository.insertedMessages).toHaveLength(1);
  });

  it('nettoie les fichiers stockes et renvoie le message existant lors d-une violation concurrente', async () => {
    const { service, messageRepository, storage } = buildService();
    messageRepository.winningMessage = {
      Id: 99,
      PublicId: 'public-id-existant',
      Status: 'PENDING',
    };
    messageRepository.uniqueViolationOnInsert = true;

    const result = await service.send({
      category: 'TRANSACTIONAL',
      sourceModule: 'test',
      idempotencyKey: 'cle-concurrente',
      to: [{ address: 'client@example.com' }],
      subject: 'Sujet',
      text: 'Corps',
      attachments: [
        {
          fileName: 'a.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('x'),
        },
      ],
    });

    expect(result).toEqual({
      publicId: 'public-id-existant',
      status: 'PENDING',
    });
    expect(storage.deleted).toHaveLength(1);
  });
});

describe('MailService.sendBatch', () => {
  it('cree un message par destinataire avec le statut SUPPRESSED pour les adresses supprimees', async () => {
    const { service, messageRepository, suppressionRepository } =
      buildService();
    suppressionRepository.suppressed.add('b@example.com');

    const result = await service.sendBatch({
      label: 'Campagne',
      sourceModule: 'test',
      subject: 'Sujet commun',
      text: 'Corps commun',
      recipients: [
        { address: 'a@example.com' },
        { address: 'b@example.com' },
        { address: 'c@example.com' },
      ],
      createdBy: 'admin',
    });

    expect(result.total).toBe(3);
    expect(result.suppressed).toBe(1);
    expect(messageRepository.bulkMessageRows).toHaveLength(3);
    expect(messageRepository.bulkMessageRows.map((row) => row.Status)).toEqual([
      'PENDING',
      'SUPPRESSED',
      'PENDING',
    ]);
    expect(
      messageRepository.bulkMessageRows.every((row) => row.Category === 'BULK'),
    ).toBe(true);
    expect(
      messageRepository.bulkMessageRows.every((row) => row.Priority === 9),
    ).toBe(true);
  });

  it('partage la meme piece jointe stockee entre tous les messages', async () => {
    const { service, messageRepository, storage } = buildService();

    await service.sendBatch({
      label: 'Campagne',
      sourceModule: 'test',
      subject: 'Sujet commun',
      text: 'Corps commun',
      attachments: [
        {
          fileName: 'brochure.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('x'),
        },
      ],
      recipients: [{ address: 'a@example.com' }, { address: 'b@example.com' }],
      createdBy: 'admin',
    });

    expect(storage.saved).toHaveLength(1);
    expect(messageRepository.insertedAttachments).toHaveLength(2);
    const [first, second] = messageRepository.insertedAttachments;
    expect(first.StorageKey).toBe(second.StorageKey);
  });

  it('personnalise le sujet et le corps par destinataire', async () => {
    const { service, messageRepository } = buildService();

    await service.sendBatch({
      label: 'Campagne',
      sourceModule: 'test',
      subject: 'Sujet commun',
      text: 'Corps commun',
      recipients: [
        { address: 'a@example.com' },
        {
          address: 'b@example.com',
          subject: 'Sujet personnalise',
          text: 'Corps personnalise',
        },
      ],
      createdBy: 'admin',
    });

    expect(messageRepository.bulkMessageRows[0].Subject).toBe('Sujet commun');
    expect(messageRepository.bulkMessageRows[1].Subject).toBe(
      'Sujet personnalise',
    );
    expect(messageRepository.bulkMessageRows[1].BodyText).toBe(
      'Corps personnalise',
    );
  });
});
