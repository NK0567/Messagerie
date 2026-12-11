import {
  GraphApiError,
  classifyGraphHttpError,
  classifyGraphNetworkError,
  classifyGraphThrown,
  type GraphHttpErrorInfo,
} from './graph-error-classifier.js';
import type { ErrorClass } from './transport.types.js';

describe('classifyGraphHttpError', () => {
  it.each<[string, GraphHttpErrorInfo, ErrorClass, number | undefined]>([
    [
      'jeton refuse : 400 invalid_client',
      { status: 400, errorCode: 'invalid_client' },
      'AUTH',
      undefined,
    ],
    [
      'jeton refuse : 400 unauthorized_client',
      { status: 400, errorCode: 'unauthorized_client' },
      'AUTH',
      undefined,
    ],
    ['jeton refuse : 401', { status: 401 }, 'AUTH', undefined],
    ['boite introuvable : 403', { status: 403 }, 'AUTH', undefined],
    ['boite introuvable : 404', { status: 404 }, 'AUTH', undefined],
    ['limitation : 429 sans Retry-After', { status: 429 }, 'THROTTLED', 60],
    [
      'limitation : 429 avec Retry-After',
      { status: 429, retryAfterSeconds: 120 },
      'THROTTLED',
      120,
    ],
    [
      'limitation : 503 avec Retry-After',
      { status: 503, retryAfterSeconds: 30 },
      'THROTTLED',
      30,
    ],
    [
      'destinataire refuse : 400 avec code contenant Recipient',
      { status: 400, errorCode: 'ErrorInvalidRecipients' },
      'RECIPIENT_REJECTED',
      undefined,
    ],
    [
      'autre 400',
      { status: 400, errorCode: 'ErrorInvalidRequest' },
      'CONTENT_REJECTED',
      undefined,
    ],
    ['413', { status: 413 }, 'CONTENT_REJECTED', undefined],
    ['500', { status: 500 }, 'TRANSIENT', undefined],
    ['502', { status: 502 }, 'TRANSIENT', undefined],
    ['504', { status: 504 }, 'TRANSIENT', undefined],
    ['503 sans Retry-After', { status: 503 }, 'TRANSIENT', undefined],
  ])(
    'classe : %s',
    (_description, info, expectedClass, expectedRetryAfterSeconds) => {
      const outcome = classifyGraphHttpError(info);

      expect(outcome.status).toBe('FAILED');
      if (outcome.status === 'FAILED') {
        expect(outcome.errorClass).toBe(expectedClass);
        expect(outcome.retryAfterSeconds).toBe(expectedRetryAfterSeconds);
      }
    },
  );
});

describe('classifyGraphNetworkError', () => {
  it('classe en AMBIGUOUS une erreur reseau pendant l envoi (SEND)', () => {
    const outcome = classifyGraphNetworkError(new Error('timeout'), 'SEND');

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.errorClass).toBe('AMBIGUOUS');
    }
  });

  it.each(['TOKEN', 'DRAFT', 'UPLOAD', 'VERIFY'] as const)(
    'classe en TRANSIENT une erreur reseau pendant %s',
    (phase) => {
      const outcome = classifyGraphNetworkError(new Error('timeout'), phase);

      expect(outcome.status).toBe('FAILED');
      if (outcome.status === 'FAILED') {
        expect(outcome.errorClass).toBe('TRANSIENT');
      }
    },
  );
});

describe('classifyGraphThrown', () => {
  it('classe une GraphApiError via classifyGraphHttpError', () => {
    const outcome = classifyGraphThrown(
      new GraphApiError({ status: 401 }),
      'TOKEN',
    );

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.errorClass).toBe('AUTH');
    }
  });

  it('classe une erreur quelconque via classifyGraphNetworkError', () => {
    const outcome = classifyGraphThrown(new Error('panne reseau'), 'SEND');

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.errorClass).toBe('AMBIGUOUS');
    }
  });
});
