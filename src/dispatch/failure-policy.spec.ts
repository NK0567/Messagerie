import { decide } from './failure-policy.js';
import type { FailurePolicyConfig } from './failure-policy.js';
import type { ErrorClass, SendOutcome } from '../transports/transport.types.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const POLICY: FailurePolicyConfig = {
  maxAttempts: 5,
  retryDelaysSeconds: [60, 300, 900, 3600],
  retryOnAmbiguous: true,
};

function accepted(rejectedRecipients: string[] = []): SendOutcome {
  return { status: 'ACCEPTED', rejectedRecipients };
}

function failed(
  errorClass: ErrorClass,
  retryAfterSeconds?: number,
): SendOutcome {
  return {
    status: 'FAILED',
    errorClass,
    message: 'erreur',
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

describe('decide - ACCEPTED', () => {
  it('SENT avec les destinataires refuses en production', () => {
    const decision = decide(
      accepted(['rejete@example.com']),
      0,
      ['a@example.com'],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'SENT',
      suppress: ['rejete@example.com'],
    });
  });

  it('SENT sans suppression hors production', () => {
    const decision = decide(
      accepted(['rejete@example.com']),
      0,
      ['a@example.com'],
      POLICY,
      'non-production',
      NOW,
    );
    expect(decision).toEqual({ kind: 'SENT', suppress: [] });
  });
});

describe('decide - TRANSIENT', () => {
  it('RETRY au delai correspondant a la tentative, tentative consommee', () => {
    const decision = decide(
      failed('TRANSIENT'),
      1,
      [],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'RETRY',
      nextAttemptAt: new Date(NOW.getTime() + 300_000),
      consumesAttempt: true,
    });
  });

  it('repete le dernier delai au-dela de la liste', () => {
    const decision = decide(
      failed('TRANSIENT'),
      10,
      [],
      { ...POLICY, maxAttempts: 20 },
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'RETRY',
      nextAttemptAt: new Date(NOW.getTime() + 3_600_000),
      consumesAttempt: true,
    });
  });

  it('FAIL a la derniere tentative autorisee', () => {
    const decision = decide(
      failed('TRANSIENT'),
      4,
      [],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'FAIL',
      consumesAttempt: true,
      suppress: [],
    });
  });

  it('retente immediatement quand aucun delai de relance n-est configure', () => {
    const decision = decide(
      failed('TRANSIENT'),
      0,
      [],
      { ...POLICY, retryDelaysSeconds: [] },
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'RETRY',
      nextAttemptAt: NOW,
      consumesAttempt: true,
    });
  });
});

describe('decide - THROTTLED', () => {
  it('RETRY au delai indique par le serveur, tentative non consommee', () => {
    const decision = decide(
      failed('THROTTLED', 120),
      0,
      [],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'RETRY',
      nextAttemptAt: new Date(NOW.getTime() + 120_000),
      consumesAttempt: false,
    });
  });

  it('RETRY a 60 secondes par defaut quand le serveur ne precise rien', () => {
    const decision = decide(
      failed('THROTTLED'),
      0,
      [],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'RETRY',
      nextAttemptAt: new Date(NOW.getTime() + 60_000),
      consumesAttempt: false,
    });
  });
});

describe('decide - AUTH', () => {
  it('WAIT_FOR_ACCOUNT dans 5 minutes', () => {
    const decision = decide(failed('AUTH'), 0, [], POLICY, 'production', NOW);
    expect(decision).toEqual({
      kind: 'WAIT_FOR_ACCOUNT',
      nextAttemptAt: new Date(NOW.getTime() + 300_000),
    });
  });
});

describe('decide - RECIPIENT_REJECTED', () => {
  it('FAIL avec tous les destinataires supprimes en production', () => {
    const decision = decide(
      failed('RECIPIENT_REJECTED'),
      0,
      ['a@example.com', 'b@example.com'],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'FAIL',
      consumesAttempt: true,
      suppress: ['a@example.com', 'b@example.com'],
    });
  });

  it('FAIL sans suppression hors production', () => {
    const decision = decide(
      failed('RECIPIENT_REJECTED'),
      0,
      ['a@example.com'],
      POLICY,
      'non-production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'FAIL',
      consumesAttempt: true,
      suppress: [],
    });
  });
});

describe('decide - CONTENT_REJECTED', () => {
  it('FAIL sans suppression', () => {
    const decision = decide(
      failed('CONTENT_REJECTED'),
      0,
      ['a@example.com'],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'FAIL',
      consumesAttempt: true,
      suppress: [],
    });
  });
});

describe('decide - AMBIGUOUS', () => {
  it('RETRY immediat quand retryOnAmbiguous est actif et des tentatives restent', () => {
    const decision = decide(
      failed('AMBIGUOUS'),
      0,
      [],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'RETRY',
      nextAttemptAt: NOW,
      consumesAttempt: true,
    });
  });

  it('FAIL quand retryOnAmbiguous est desactive', () => {
    const decision = decide(
      failed('AMBIGUOUS'),
      0,
      [],
      { ...POLICY, retryOnAmbiguous: false },
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'FAIL',
      consumesAttempt: true,
      suppress: [],
    });
  });

  it('FAIL a la derniere tentative meme avec retryOnAmbiguous actif', () => {
    const decision = decide(
      failed('AMBIGUOUS'),
      4,
      [],
      POLICY,
      'production',
      NOW,
    );
    expect(decision).toEqual({
      kind: 'FAIL',
      consumesAttempt: true,
      suppress: [],
    });
  });
});
