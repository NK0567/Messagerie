import { AlertNotifier } from './alert-notifier.js';
import type { ResolvedMailOptions } from '../mail-options.js';

function buildOptions(onAlert?: jest.Mock): ResolvedMailOptions {
  return { onAlert } as unknown as ResolvedMailOptions;
}

describe('AlertNotifier', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('appelle onAlert avec le type, le compte et le message', () => {
    const onAlert = jest.fn();
    const notifier = new AlertNotifier(buildOptions(onAlert));

    notifier.raise('NO_ACTIVE_ACCOUNT', undefined, 'aucun compte actif');

    expect(onAlert).toHaveBeenCalledTimes(1);
    expect(onAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'NO_ACTIVE_ACCOUNT',
        message: 'aucun compte actif',
      }),
    );
  });

  it("n'emet pas deux fois la meme alerte (meme type, meme compte) en moins d'une heure", () => {
    jest.useFakeTimers();
    const onAlert = jest.fn();
    const notifier = new AlertNotifier(buildOptions(onAlert));

    notifier.raise('ACCOUNT_AUTH_ERROR', 'SMTP_1', 'echec auth');
    jest.advanceTimersByTime(59 * 60 * 1000);
    notifier.raise('ACCOUNT_AUTH_ERROR', 'SMTP_1', 'echec auth encore');

    expect(onAlert).toHaveBeenCalledTimes(1);
  });

  it('reemet la meme alerte apres une heure', () => {
    jest.useFakeTimers();
    const onAlert = jest.fn();
    const notifier = new AlertNotifier(buildOptions(onAlert));

    notifier.raise('ACCOUNT_AUTH_ERROR', 'SMTP_1', 'echec auth');
    jest.advanceTimersByTime(60 * 60 * 1000 + 1);
    notifier.raise('ACCOUNT_AUTH_ERROR', 'SMTP_1', 'echec auth encore');

    expect(onAlert).toHaveBeenCalledTimes(2);
  });

  it('traite chaque compte separement pour le meme type d-alerte', () => {
    const onAlert = jest.fn();
    const notifier = new AlertNotifier(buildOptions(onAlert));

    notifier.raise('ACCOUNT_AUTH_ERROR', 'SMTP_1', 'echec auth');
    notifier.raise('ACCOUNT_AUTH_ERROR', 'SMTP_2', 'echec auth');

    expect(onAlert).toHaveBeenCalledTimes(2);
  });

  it("n'interrompt rien quand onAlert n'est pas configure", () => {
    const notifier = new AlertNotifier(buildOptions(undefined));

    expect(() =>
      notifier.raise('NO_ACTIVE_ACCOUNT', undefined, 'aucun compte actif'),
    ).not.toThrow();
  });

  it('ne propage pas une exception synchrone levee par onAlert', () => {
    const onAlert = jest.fn(() => {
      throw new Error('onAlert casse');
    });
    const notifier = new AlertNotifier(buildOptions(onAlert));

    expect(() =>
      notifier.raise('NO_ACTIVE_ACCOUNT', undefined, 'aucun compte actif'),
    ).not.toThrow();
  });

  it('ne propage pas un rejet asynchrone leve par onAlert', async () => {
    const onAlert = jest.fn(() => Promise.reject(new Error('onAlert casse')));
    const notifier = new AlertNotifier(buildOptions(onAlert));

    expect(() =>
      notifier.raise('NO_ACTIVE_ACCOUNT', undefined, 'aucun compte actif'),
    ).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
