import type { Transaction } from 'mssql';
import type { MailDatabase } from '../database/mail-database.js';
import type { ResolvedMailOptions } from '../mail-options.js';
import { RetentionJob } from './retention.job.js';
import type {
  ContentPurgeBatchResult,
  RetentionRepository,
} from './retention.repository.js';

class FakeDatabase {
  lockResult = true;
  lockCalls = 0;

  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    return work({} as Transaction);
  }

  lock(): Promise<boolean> {
    this.lockCalls += 1;
    return Promise.resolve(this.lockResult);
  }
}

class FakeRetentionRepository {
  contentBatches: ContentPurgeBatchResult[] = [];
  oldMessageBatches: number[] = [];
  emptyBatchBatches: number[] = [];
  orphanedKeys: string[] = [];
  purgeContentCalls = 0;
  purgeOldMessagesCalls = 0;
  purgeEmptyBatchesCalls = 0;
  findOrphanedStorageKeysCalls: string[][] = [];

  purgeContentBatch(): Promise<ContentPurgeBatchResult> {
    const result = this.contentBatches[this.purgeContentCalls] ?? {
      purgedCount: 0,
      storageKeys: [],
    };
    this.purgeContentCalls += 1;
    return Promise.resolve(result);
  }

  findOrphanedStorageKeys(keys: string[]): Promise<string[]> {
    this.findOrphanedStorageKeysCalls.push(keys);
    return Promise.resolve(this.orphanedKeys);
  }

  purgeOldMessagesBatch(): Promise<number> {
    const result = this.oldMessageBatches[this.purgeOldMessagesCalls] ?? 0;
    this.purgeOldMessagesCalls += 1;
    return Promise.resolve(result);
  }

  purgeEmptyBatchesBatch(): Promise<number> {
    const result = this.emptyBatchBatches[this.purgeEmptyBatchesCalls] ?? 0;
    this.purgeEmptyBatchesCalls += 1;
    return Promise.resolve(result);
  }
}

function buildJob(storageDeleteMock = jest.fn().mockResolvedValue(undefined)) {
  const database = new FakeDatabase();
  const retentionRepository = new FakeRetentionRepository();
  const options = {
    retention: { contentDays: 90, historyMonths: 13 },
    storage: { delete: storageDeleteMock },
  } as unknown as ResolvedMailOptions;
  const job = new RetentionJob(
    database as unknown as MailDatabase,
    retentionRepository as unknown as RetentionRepository,
    options,
  );
  return { job, database, retentionRepository, storageDeleteMock };
}

describe('RetentionJob', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('purge le contenu en plusieurs lots de 500 jusqu-a epuisement', async () => {
    jest.useFakeTimers();
    const { job, retentionRepository } = buildJob();
    retentionRepository.contentBatches = [
      { purgedCount: 500, storageKeys: [] },
      { purgedCount: 120, storageKeys: [] },
    ];

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    await job.stop();

    expect(retentionRepository.purgeContentCalls).toBe(2);
  });

  it('supprime les fichiers dont la cle de stockage n-est plus referencee', async () => {
    jest.useFakeTimers();
    const { job, retentionRepository, storageDeleteMock } = buildJob();
    retentionRepository.contentBatches = [
      { purgedCount: 10, storageKeys: ['k1', 'k2'] },
    ];
    retentionRepository.orphanedKeys = ['k1'];

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    await job.stop();

    expect(retentionRepository.findOrphanedStorageKeysCalls).toEqual([
      ['k1', 'k2'],
    ]);
    expect(storageDeleteMock).toHaveBeenCalledWith('k1');
    expect(storageDeleteMock).toHaveBeenCalledTimes(1);
  });

  it('purge l-historique des messages puis des envois groupes vides', async () => {
    jest.useFakeTimers();
    const { job, retentionRepository } = buildJob();
    retentionRepository.oldMessageBatches = [500, 50];
    retentionRepository.emptyBatchBatches = [500, 30];

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    await job.stop();

    expect(retentionRepository.purgeOldMessagesCalls).toBe(2);
    expect(retentionRepository.purgeEmptyBatchesCalls).toBe(2);
  });

  it('s-arrete immediatement quand le verrou n-est pas obtenu', async () => {
    jest.useFakeTimers();
    const { job, database, retentionRepository } = buildJob();
    database.lockResult = false;

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    await job.stop();

    expect(retentionRepository.purgeContentCalls).toBe(0);
    expect(retentionRepository.purgeOldMessagesCalls).toBe(0);
  });

  it('relance une purge toutes les 24 heures', async () => {
    jest.useFakeTimers();
    const { job, retentionRepository } = buildJob();
    retentionRepository.contentBatches = [{ purgedCount: 0, storageKeys: [] }];

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(retentionRepository.purgeContentCalls).toBe(1);

    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(retentionRepository.purgeContentCalls).toBe(2);

    await job.stop();
  });

  it('stop() empeche toute nouvelle purge programmee', async () => {
    jest.useFakeTimers();
    const { job, retentionRepository } = buildJob();
    retentionRepository.contentBatches = [{ purgedCount: 0, storageKeys: [] }];

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    await job.stop();
    await jest.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);

    expect(retentionRepository.purgeContentCalls).toBe(1);
  });

  it('une purge en echec est journalisee et n-empeche pas la suivante', async () => {
    jest.useFakeTimers();
    const database = new FakeDatabase();
    const retentionRepository = {
      purgeContentBatch: jest
        .fn()
        .mockRejectedValueOnce(new Error('panne base'))
        .mockResolvedValue({ purgedCount: 0, storageKeys: [] }),
      findOrphanedStorageKeys: jest.fn().mockResolvedValue([]),
      purgeOldMessagesBatch: jest.fn().mockResolvedValue(0),
      purgeEmptyBatchesBatch: jest.fn().mockResolvedValue(0),
    };
    const options = {
      retention: { contentDays: 90, historyMonths: 13 },
      storage: { delete: jest.fn() },
    } as unknown as ResolvedMailOptions;
    const job = new RetentionJob(
      database as unknown as MailDatabase,
      retentionRepository as unknown as RetentionRepository,
      options,
    );

    job.start();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    await job.stop();

    expect(retentionRepository.purgeContentBatch).toHaveBeenCalledTimes(2);
  });
});
