import type { ErrorClass, SendOutcome } from './transport.types.js';

export type GraphErrorPhase = 'TOKEN' | 'DRAFT' | 'UPLOAD' | 'SEND' | 'VERIFY';

export interface GraphHttpErrorInfo {
  status: number;
  errorCode?: string;
  errorMessage?: string;
  retryAfterSeconds?: number;
}

export class GraphApiError extends Error {
  readonly info: GraphHttpErrorInfo;

  constructor(info: GraphHttpErrorInfo) {
    super(info.errorMessage ?? `Erreur Microsoft Graph (HTTP ${info.status}).`);
    this.info = info;
  }
}

export function classifyGraphThrown(
  error: unknown,
  phase: GraphErrorPhase,
): SendOutcome {
  if (error instanceof GraphApiError) {
    return classifyGraphHttpError(error.info);
  }
  return classifyGraphNetworkError(error, phase);
}

export function classifyGraphHttpError(info: GraphHttpErrorInfo): SendOutcome {
  const { status, errorCode, retryAfterSeconds } = info;

  if (
    status === 400 &&
    (errorCode === 'invalid_client' || errorCode === 'unauthorized_client')
  ) {
    return failed('AUTH', info);
  }
  if (status === 401 || status === 403 || status === 404) {
    return failed('AUTH', info);
  }
  if (status === 429 || (status === 503 && retryAfterSeconds !== undefined)) {
    return failed('THROTTLED', info, retryAfterSeconds ?? 60);
  }
  if (
    status === 400 &&
    errorCode !== undefined &&
    errorCode.includes('Recipient')
  ) {
    return failed('RECIPIENT_REJECTED', info);
  }
  if (status === 400 || status === 413) {
    return failed('CONTENT_REJECTED', info);
  }
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return failed('TRANSIENT', info);
  }
  return failed('TRANSIENT', info);
}

export function classifyGraphNetworkError(
  error: unknown,
  phase: GraphErrorPhase,
): SendOutcome {
  const errorClass: ErrorClass = phase === 'SEND' ? 'AMBIGUOUS' : 'TRANSIENT';
  return {
    status: 'FAILED',
    errorClass,
    message: toMessage(error),
  };
}

function toMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Erreur Microsoft Graph inconnue.';
}

function failed(
  errorClass: ErrorClass,
  info: GraphHttpErrorInfo,
  retryAfterSeconds?: number,
): SendOutcome {
  return {
    status: 'FAILED',
    errorClass,
    code: info.errorCode ?? String(info.status),
    message:
      info.errorMessage ?? `Erreur Microsoft Graph (HTTP ${info.status}).`,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}
