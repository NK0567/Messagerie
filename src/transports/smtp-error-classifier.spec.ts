import { classifySmtpError } from './smtp-error-classifier.js';
import type { ErrorClass } from './transport.types.js';

interface FakeSmtpErrorProps {
  code?: string;
  responseCode?: number;
  response?: string;
  command?: string;
}

function smtpError(props: FakeSmtpErrorProps): Error {
  return Object.assign(new Error('erreur smtp'), props);
}

describe('classifySmtpError', () => {
  it.each<[string, unknown, ErrorClass, number | undefined]>([
    ['code EAUTH', smtpError({ code: 'EAUTH' }), 'AUTH', undefined],
    ['responseCode 530', smtpError({ responseCode: 530 }), 'AUTH', undefined],
    ['responseCode 534', smtpError({ responseCode: 534 }), 'AUTH', undefined],
    ['responseCode 535', smtpError({ responseCode: 535 }), 'AUTH', undefined],
    [
      'responseCode 5xx avec code etendu 5.7.x',
      smtpError({
        responseCode: 550,
        response: '550 5.7.1 Relay access denied',
      }),
      'AUTH',
      undefined,
    ],
    [
      'code EENVELOPE',
      smtpError({ code: 'EENVELOPE' }),
      'RECIPIENT_REJECTED',
      undefined,
    ],
    [
      'responseCode 550 avec code etendu 5.1.x',
      smtpError({ responseCode: 550, response: '550 5.1.1 User unknown' }),
      'RECIPIENT_REJECTED',
      undefined,
    ],
    [
      'responseCode 551 avec code etendu 5.1.x',
      smtpError({ responseCode: 551, response: '551 5.1.6 User moved' }),
      'RECIPIENT_REJECTED',
      undefined,
    ],
    [
      'responseCode 553 avec code etendu 5.1.x',
      smtpError({ responseCode: 553, response: '553 5.1.3 Bad address' }),
      'RECIPIENT_REJECTED',
      undefined,
    ],
    [
      'responseCode 552',
      smtpError({ responseCode: 552 }),
      'CONTENT_REJECTED',
      undefined,
    ],
    [
      'responseCode 554',
      smtpError({ responseCode: 554 }),
      'CONTENT_REJECTED',
      undefined,
    ],
    [
      'code etendu 5.3.4',
      smtpError({ responseCode: 500, response: '500 5.3.4 Message too big' }),
      'CONTENT_REJECTED',
      undefined,
    ],
    [
      'code etendu 5.6.x',
      smtpError({
        responseCode: 500,
        response: '500 5.6.1 Media not supported',
      }),
      'CONTENT_REJECTED',
      undefined,
    ],
    [
      'autre responseCode 5xx',
      smtpError({ responseCode: 503 }),
      'CONTENT_REJECTED',
      undefined,
    ],
    [
      'responseCode 4xx avec code etendu 4.7.x',
      smtpError({ responseCode: 450, response: '450 4.7.1 Too many messages' }),
      'THROTTLED',
      60,
    ],
    [
      'autre responseCode 4xx',
      smtpError({ responseCode: 421 }),
      'TRANSIENT',
      undefined,
    ],
    [
      'ETIMEDOUT avec command DATA',
      smtpError({ code: 'ETIMEDOUT', command: 'DATA' }),
      'AMBIGUOUS',
      undefined,
    ],
    [
      'ESOCKET avec command DATA',
      smtpError({ code: 'ESOCKET', command: 'DATA' }),
      'AMBIGUOUS',
      undefined,
    ],
    [
      'ECONNRESET avec command DATA',
      smtpError({ code: 'ECONNRESET', command: 'DATA' }),
      'AMBIGUOUS',
      undefined,
    ],
    [
      'ECONNECTION sans command DATA',
      smtpError({ code: 'ECONNECTION' }),
      'TRANSIENT',
      undefined,
    ],
    [
      'EDNS sans command DATA',
      smtpError({ code: 'EDNS' }),
      'TRANSIENT',
      undefined,
    ],
    [
      'ETIMEDOUT sans command DATA',
      smtpError({ code: 'ETIMEDOUT' }),
      'TRANSIENT',
      undefined,
    ],
    ['erreur sans code', new Error('panne reseau'), 'TRANSIENT', undefined],
    [
      'valeur qui n est pas une Error',
      'une simple chaine',
      'TRANSIENT',
      undefined,
    ],
    ['valeur undefined', undefined, 'TRANSIENT', undefined],
  ])(
    'classe : %s',
    (_description, error, expectedClass, expectedRetryAfterSeconds) => {
      const outcome = classifySmtpError(error);

      expect(outcome.status).toBe('FAILED');
      if (outcome.status === 'FAILED') {
        expect(outcome.errorClass).toBe(expectedClass);
        expect(outcome.retryAfterSeconds).toBe(expectedRetryAfterSeconds);
      }
    },
  );

  it('conserve le code brut de l erreur quand il existe', () => {
    const outcome = classifySmtpError(smtpError({ code: 'EAUTH' }));

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.code).toBe('EAUTH');
    }
  });

  it('reprend le message de l erreur', () => {
    const outcome = classifySmtpError(new Error('mot de passe invalide'));

    expect(outcome.status).toBe('FAILED');
    if (outcome.status === 'FAILED') {
      expect(outcome.message).toBe('mot de passe invalide');
    }
  });
});
