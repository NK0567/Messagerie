import { AlertChecks } from './alert-checks.js';
import type { AccountRepository } from '../accounts/account.repository.js';
import type { ProviderAccountListRow } from '../accounts/account.types.js';
import { AlertNotifier } from './alert-notifier.js';
import type {
  AttemptRepository,
  HighFailureRateAccount,
} from '../dispatch/attempt.repository.js';

function buildAccount(
  overrides: Partial<ProviderAccountListRow> = {},
): ProviderAccountListRow {
  return {
    Id: 1,
    Code: 'SMTP_1',
    Name: 'Compte',
    ProviderType: 'SMTP',
    Settings: '{}',
    SecretKeyVersion: 1,
    SecretExpiresAt: null,
    FromAddress: 'noreply@example.com',
    FromName: null,
    ReplyToAddress: null,
    MaxMessagesPerMinute: null,
    MaxRecipientsPerDay: null,
    MaxMessageSizeKb: null,
    IsEnabled: true,
    HealthStatus: 'OK',
    LastTestAt: null,
    LastTestBy: null,
    LastError: null,
    LastErrorAt: null,
    CreatedAt: new Date(),
    CreatedBy: 'test',
    UpdatedAt: null,
    UpdatedBy: null,
    RowVersion: Buffer.alloc(8),
    ...overrides,
  };
}

function buildAlertChecks(
  accounts: ProviderAccountListRow[],
  highFailureAccounts: HighFailureRateAccount[],
) {
  const onAlert = jest.fn();
  const alertNotifier = new AlertNotifier({ onAlert } as never);
  const accountRepository = {
    findAll: jest.fn().mockResolvedValue(accounts),
  };
  const attemptRepository = {
    findHighFailureRateAccounts: jest
      .fn()
      .mockResolvedValue(highFailureAccounts),
  };
  const alertChecks = new AlertChecks(
    accountRepository as unknown as AccountRepository,
    attemptRepository as unknown as AttemptRepository,
    alertNotifier,
  );
  return { alertChecks, onAlert, accountRepository, attemptRepository };
}

describe('AlertChecks', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('leve SECRET_EXPIRING pour un compte dont le secret expire dans les 30 jours', async () => {
    jest.useFakeTimers();
    const soon = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const { alertChecks, onAlert } = buildAlertChecks(
      [buildAccount({ Code: 'SMTP_SOON', SecretExpiresAt: soon })],
      [],
    );

    alertChecks.start();
    await jest.advanceTimersByTimeAsync(0);
    alertChecks.stop();

    expect(onAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'SECRET_EXPIRING',
        accountCode: 'SMTP_SOON',
      }),
    );
  });

  it('ne leve pas SECRET_EXPIRING pour un secret qui expire dans plus de 30 jours ou sans expiration', async () => {
    jest.useFakeTimers();
    const far = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    const { alertChecks, onAlert } = buildAlertChecks(
      [
        buildAccount({ Code: 'SMTP_FAR', SecretExpiresAt: far }),
        buildAccount({ Code: 'SMTP_NONE', SecretExpiresAt: null }),
      ],
      [],
    );

    alertChecks.start();
    await jest.advanceTimersByTimeAsync(0);
    alertChecks.stop();

    expect(onAlert).not.toHaveBeenCalled();
  });

  it('leve HIGH_FAILURE_RATE pour un compte renvoye par le repository', async () => {
    jest.useFakeTimers();
    const { alertChecks, onAlert } = buildAlertChecks(
      [],
      [{ ProviderAccountId: 1, Code: 'SMTP_1', Total: 25, Failed: 10 }],
    );

    alertChecks.start();
    await jest.advanceTimersByTimeAsync(0);
    alertChecks.stop();

    expect(onAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'HIGH_FAILURE_RATE',
        accountCode: 'SMTP_1',
      }),
    );
  });

  it('relance chaque verification apres son intervalle', async () => {
    jest.useFakeTimers();
    const { alertChecks, accountRepository, attemptRepository } =
      buildAlertChecks([], []);

    alertChecks.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(accountRepository.findAll).toHaveBeenCalledTimes(1);
    expect(attemptRepository.findHighFailureRateAccounts).toHaveBeenCalledTimes(
      1,
    );

    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(attemptRepository.findHighFailureRateAccounts).toHaveBeenCalledTimes(
      2,
    );
    expect(accountRepository.findAll).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(accountRepository.findAll).toHaveBeenCalledTimes(2);

    alertChecks.stop();
  });

  it('stop() empeche toute nouvelle verification programmee', async () => {
    jest.useFakeTimers();
    const { alertChecks, accountRepository } = buildAlertChecks([], []);

    alertChecks.start();
    await jest.advanceTimersByTimeAsync(0);
    alertChecks.stop();
    await jest.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);

    expect(accountRepository.findAll).toHaveBeenCalledTimes(1);
  });

  it('une verification en echec est journalisee et n-empeche pas la suivante', async () => {
    jest.useFakeTimers();
    const onAlert = jest.fn();
    const alertNotifier = new AlertNotifier({ onAlert } as never);
    const accountRepository = {
      findAll: jest
        .fn()
        .mockRejectedValueOnce(new Error('panne base'))
        .mockResolvedValue([]),
    };
    const attemptRepository = {
      findHighFailureRateAccounts: jest.fn().mockResolvedValue([]),
    };
    const alertChecks = new AlertChecks(
      accountRepository as unknown as AccountRepository,
      attemptRepository as unknown as AttemptRepository,
      alertNotifier,
    );

    alertChecks.start();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    alertChecks.stop();

    expect(accountRepository.findAll).toHaveBeenCalledTimes(2);
  });
});
