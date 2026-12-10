import type { ErrorClass, SendOutcome } from './transport.types.js';

interface SmtpErrorLike {
  code?: string;
  responseCode?: number;
  response?: string;
  command?: string;
}

const TRANSIENT_NETWORK_CODES = [
  'ECONNECTION',
  'EDNS',
  'ETIMEDOUT',
  'ESOCKET',
  'ECONNRESET',
];
const AMBIGUOUS_NETWORK_CODES = ['ETIMEDOUT', 'ESOCKET', 'ECONNRESET'];

export function classifySmtpError(error: unknown): SendOutcome {
  const smtpError = toSmtpErrorLike(error);
  const message = toMessage(error);
  const extendedCode = extractExtendedCode(smtpError.response);

  if (
    smtpError.code === 'EAUTH' ||
    isOneOf(smtpError.responseCode, [530, 534, 535])
  ) {
    return failed('AUTH', smtpError, message);
  }
  if (is5xx(smtpError.responseCode) && extendedCode?.startsWith('5.7.')) {
    return failed('AUTH', smtpError, message);
  }
  if (smtpError.code === 'EENVELOPE') {
    return failed('RECIPIENT_REJECTED', smtpError, message);
  }
  if (
    isOneOf(smtpError.responseCode, [550, 551, 553]) &&
    extendedCode?.startsWith('5.1.')
  ) {
    return failed('RECIPIENT_REJECTED', smtpError, message);
  }
  if (
    isOneOf(smtpError.responseCode, [552, 554]) ||
    extendedCode === '5.3.4' ||
    extendedCode?.startsWith('5.6.')
  ) {
    return failed('CONTENT_REJECTED', smtpError, message);
  }
  if (is5xx(smtpError.responseCode)) {
    return failed('CONTENT_REJECTED', smtpError, message);
  }
  if (is4xx(smtpError.responseCode) && extendedCode?.startsWith('4.7.')) {
    return failed('THROTTLED', smtpError, message, 60);
  }
  if (is4xx(smtpError.responseCode)) {
    return failed('TRANSIENT', smtpError, message);
  }
  if (
    smtpError.code !== undefined &&
    AMBIGUOUS_NETWORK_CODES.includes(smtpError.code) &&
    smtpError.command === 'DATA'
  ) {
    return failed('AMBIGUOUS', smtpError, message);
  }
  if (
    smtpError.code !== undefined &&
    TRANSIENT_NETWORK_CODES.includes(smtpError.code)
  ) {
    return failed('TRANSIENT', smtpError, message);
  }
  return failed('TRANSIENT', smtpError, message);
}

function toSmtpErrorLike(error: unknown): SmtpErrorLike {
  if (typeof error !== 'object' || error === null) {
    return {};
  }
  const candidate = error as Record<string, unknown>;
  return {
    code: typeof candidate.code === 'string' ? candidate.code : undefined,
    responseCode:
      typeof candidate.responseCode === 'number'
        ? candidate.responseCode
        : undefined,
    response:
      typeof candidate.response === 'string' ? candidate.response : undefined,
    command:
      typeof candidate.command === 'string' ? candidate.command : undefined,
  };
}

function toMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Erreur SMTP inconnue.';
}

function extractExtendedCode(response: string | undefined): string | undefined {
  if (!response) {
    return undefined;
  }
  const match = /\b[245]\.\d{1,3}\.\d{1,3}\b/.exec(response);
  return match ? match[0] : undefined;
}

function is5xx(responseCode: number | undefined): boolean {
  return (
    typeof responseCode === 'number' &&
    responseCode >= 500 &&
    responseCode < 600
  );
}

function is4xx(responseCode: number | undefined): boolean {
  return (
    typeof responseCode === 'number' &&
    responseCode >= 400 &&
    responseCode < 500
  );
}

function isOneOf(value: number | undefined, candidates: number[]): boolean {
  return value !== undefined && candidates.includes(value);
}

function failed(
  errorClass: ErrorClass,
  smtpError: SmtpErrorLike,
  message: string,
  retryAfterSeconds?: number,
): SendOutcome {
  return {
    status: 'FAILED',
    errorClass,
    code: smtpError.code,
    message,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}
