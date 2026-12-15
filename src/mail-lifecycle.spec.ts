import type { ConnectionPool } from 'mssql';
import type { AlertChecks } from './alerts/alert-checks.js';
import type { MailDispatcher } from './dispatch/mail-dispatcher.js';
import type { ResolvedMailOptions } from './mail-options.js';
import { MailLifecycle } from './mail-lifecycle.js';
import { runMailMigrations } from './migrations/migration-runner.js';
import type { RetentionJob } from './retention/retention.job.js';

jest.mock('./migrations/migration-runner.js', () => ({
  runMailMigrations: jest.fn(),
}));

const mockRunMailMigrations = jest.mocked(runMailMigrations);

class FakeDispatcher {
  startCalls = 0;
  stopCalls = 0;

  start(): void {
    this.startCalls += 1;
  }

  stop(): Promise<void> {
    this.stopCalls += 1;
    return Promise.resolve();
  }
}

class FakeAlertChecks {
  startCalls = 0;
  stopCalls = 0;

  start(): void {
    this.startCalls += 1;
  }

  stop(): void {
    this.stopCalls += 1;
  }
}

class FakeRetentionJob {
  startCalls = 0;
  stopCalls = 0;

  start(): void {
    this.startCalls += 1;
  }

  stop(): Promise<void> {
    this.stopCalls += 1;
    return Promise.resolve();
  }
}

function buildLifecycle(options: Partial<ResolvedMailOptions> = {}): {
  lifecycle: MailLifecycle;
  dispatcher: FakeDispatcher;
  alertChecks: FakeAlertChecks;
  retentionJob: FakeRetentionJob;
} {
  const dispatcher = new FakeDispatcher();
  const alertChecks = new FakeAlertChecks();
  const retentionJob = new FakeRetentionJob();
  const lifecycle = new MailLifecycle(
    dispatcher as unknown as MailDispatcher,
    alertChecks as unknown as AlertChecks,
    retentionJob as unknown as RetentionJob,
    {
      runMigrationsOnStartup: false,
      getPool: () => Promise.resolve({} as ConnectionPool),
      ...options,
    } as ResolvedMailOptions,
  );
  return { lifecycle, dispatcher, alertChecks, retentionJob };
}

describe('MailLifecycle', () => {
  beforeEach(() => {
    mockRunMailMigrations.mockReset();
    mockRunMailMigrations.mockResolvedValue(undefined);
  });

  it('lance les migrations au demarrage quand runMigrationsOnStartup vaut vrai', async () => {
    const fakePool = {} as ConnectionPool;
    const { lifecycle } = buildLifecycle({
      runMigrationsOnStartup: true,
      getPool: () => Promise.resolve(fakePool),
    });

    await lifecycle.onModuleInit();

    expect(mockRunMailMigrations).toHaveBeenCalledWith(fakePool);
  });

  it('ne lance pas les migrations quand runMigrationsOnStartup vaut faux', async () => {
    const { lifecycle } = buildLifecycle({ runMigrationsOnStartup: false });

    await lifecycle.onModuleInit();

    expect(mockRunMailMigrations).not.toHaveBeenCalled();
  });

  it('demarre le dispatcher, les alertes et la purge au demarrage de l-application', () => {
    const { lifecycle, dispatcher, alertChecks, retentionJob } =
      buildLifecycle();

    lifecycle.onApplicationBootstrap();

    expect(dispatcher.startCalls).toBe(1);
    expect(alertChecks.startCalls).toBe(1);
    expect(retentionJob.startCalls).toBe(1);
  });

  it('arrete le dispatcher, les alertes et la purge a l-arret de l-application', async () => {
    const { lifecycle, dispatcher, alertChecks, retentionJob } =
      buildLifecycle();

    await lifecycle.onApplicationShutdown();

    expect(dispatcher.stopCalls).toBe(1);
    expect(alertChecks.stopCalls).toBe(1);
    expect(retentionJob.stopCalls).toBe(1);
  });
});
