import type { ConnectionPool } from 'mssql';
import type { ResolvedMailOptions } from './mail-options.js';
import { MailLifecycle } from './mail-lifecycle.js';
import { runMailMigrations } from './migrations/migration-runner.js';

jest.mock('./migrations/migration-runner.js', () => ({
  runMailMigrations: jest.fn(),
}));

const mockRunMailMigrations = jest.mocked(runMailMigrations);

describe('MailLifecycle', () => {
  beforeEach(() => {
    mockRunMailMigrations.mockReset();
    mockRunMailMigrations.mockResolvedValue(undefined);
  });

  it('lance les migrations au demarrage quand runMigrationsOnStartup vaut vrai', async () => {
    const fakePool = {} as ConnectionPool;
    const options = {
      runMigrationsOnStartup: true,
      getPool: () => Promise.resolve(fakePool),
    } as ResolvedMailOptions;

    await new MailLifecycle(options).onModuleInit();

    expect(mockRunMailMigrations).toHaveBeenCalledWith(fakePool);
  });

  it('ne lance pas les migrations quand runMigrationsOnStartup vaut faux', async () => {
    const options = {
      runMigrationsOnStartup: false,
      getPool: () => Promise.resolve({} as ConnectionPool),
    } as ResolvedMailOptions;

    await new MailLifecycle(options).onModuleInit();

    expect(mockRunMailMigrations).not.toHaveBeenCalled();
  });
});
