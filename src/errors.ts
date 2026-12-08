export type CarrotErrorCode =
  | 'timeout'
  | 'aborted'
  | 'not-found'
  | 'transport'
  | 'bad-reply'
  | 'invalid-argument'
  | 'printer-error';

export class CarrotError extends Error {
  override readonly name = 'CarrotError';
  readonly code: CarrotErrorCode;

  constructor(code: CarrotErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

export function isCarrotError(value: unknown, code?: CarrotErrorCode): value is CarrotError {
  return value instanceof CarrotError && (code === undefined || value.code === code);
}
