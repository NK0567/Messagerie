import type { ActiveAccountState } from './config-cache.js';
import { ActiveProviderStrategy, RoutingService } from './routing.service.js';

function buildAccountState(
  overrides: Partial<ActiveAccountState> = {},
): ActiveAccountState {
  return {
    account: {
      id: 1,
      code: 'SMTP1',
      providerType: 'SMTP',
      settings: {} as never,
      fromAddress: 'noreply@example.com',
      fromName: null,
      replyToAddress: null,
    },
    isEnabled: true,
    healthStatus: 'OK',
    maxMessagesPerMinute: null,
    maxRecipientsPerDay: null,
    ...overrides,
  };
}

describe('ActiveProviderStrategy', () => {
  it('renvoie le compte actif quand il est active et en bonne sante', () => {
    const strategy = new ActiveProviderStrategy();
    const state = buildAccountState();

    expect(strategy.pick({ account: state })).toBe(state.account);
  });

  it("renvoie null quand il n'y a pas de compte actif", () => {
    const strategy = new ActiveProviderStrategy();

    expect(strategy.pick({ account: null })).toBeNull();
  });

  it('renvoie null quand le compte est desactive', () => {
    const strategy = new ActiveProviderStrategy();
    const state = buildAccountState({ isEnabled: false });

    expect(strategy.pick({ account: state })).toBeNull();
  });

  it('renvoie null quand le compte est en ERROR', () => {
    const strategy = new ActiveProviderStrategy();
    const state = buildAccountState({ healthStatus: 'ERROR' });

    expect(strategy.pick({ account: state })).toBeNull();
  });

  it("accepte un compte dans l'etat UNTESTED", () => {
    const strategy = new ActiveProviderStrategy();
    const state = buildAccountState({ healthStatus: 'UNTESTED' });

    expect(strategy.pick({ account: state })).toBe(state.account);
  });
});

describe('RoutingService', () => {
  it('delegue a sa strategie', () => {
    const service = new RoutingService();
    const state = buildAccountState();

    expect(service.pick({ account: state })).toBe(state.account);
    expect(service.pick({ account: null })).toBeNull();
  });
});
