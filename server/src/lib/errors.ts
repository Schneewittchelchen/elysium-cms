export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, 'BAD_REQUEST', message, details);
export const unauthorized = (message = 'Bitte melde dich an.') => new HttpError(401, 'UNAUTHENTICATED', message);
export const forbidden = (message = 'Dafür fehlt dir die Berechtigung.') => new HttpError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Nicht gefunden.') => new HttpError(404, 'NOT_FOUND', message);
export const conflict = (message: string, details?: unknown) => new HttpError(409, 'CONFLICT', message, details);
export const invalidFields = (fields: Record<string, string>) =>
  new HttpError(422, 'INVALID_FIELDS', 'Einige Felder sind ungültig.', { fields });
