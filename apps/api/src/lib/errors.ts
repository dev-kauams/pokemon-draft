/**
 * Erros de aplicação com código estável.
 *
 * O código viaja na resposta HTTP e no acknowledgement do Socket.IO, para que
 * o frontend reaja sem interpretar texto livre (README §7).
 */

export type AppErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_REQUEST'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: AppErrorCode, message: string, statusCode?: number, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode ?? defaultStatusFor(code);
    this.details = details;
  }
}

function defaultStatusFor(code: AppErrorCode): number {
  switch (code) {
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'CONFLICT':
      return 409;
    case 'INVALID_REQUEST':
      return 400;
    case 'RATE_LIMITED':
      return 429;
    case 'INTERNAL_ERROR':
      return 500;
  }
}

/** Erro de validação de payload (Zod) → 400. */
export function invalidRequest(message: string, details?: unknown): AppError {
  return new AppError('INVALID_REQUEST', message, 400, details);
}

/** Converte qualquer erro em `AppError`, preservando o código quando já existe. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (isZodError(error)) {
    return new AppError(
      'INVALID_REQUEST',
      'Payload inválido.',
      400,
      error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }
  if (error instanceof Error) {
    // Erros de plugins e do framework (ex.: rate-limit) trazem `statusCode`.
    // Sem isso, um 429 viraria 500 e o cliente perderia o motivo da recusa.
    const statusCode = readStatusCode(error);
    if (statusCode !== undefined) {
      return new AppError(codeForStatus(statusCode), error.message, statusCode);
    }
    return new AppError('INTERNAL_ERROR', error.message);
  }
  return new AppError('INTERNAL_ERROR', 'Erro inesperado.');
}

function readStatusCode(error: Error): number | undefined {
  const candidate = error as { statusCode?: unknown; status?: unknown };
  const value = candidate.statusCode ?? candidate.status;
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < 400 || value > 599) return undefined;
  return value;
}

function codeForStatus(statusCode: number): AppErrorCode {
  switch (statusCode) {
    case 400:
      return 'INVALID_REQUEST';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'INTERNAL_ERROR';
  }
}

function isZodError(error: unknown): error is { issues: Array<{ path: PropertyKey[]; message: string }> } {
  return (
    typeof error === 'object' &&
    error !== null &&
    Array.isArray((error as { issues?: unknown }).issues)
  );
}
