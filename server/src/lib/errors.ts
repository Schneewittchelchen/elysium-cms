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

/**
 * Fehler, die Fastify und seine Plugins selbst melden (englisch, z. B. „request file too large“), auf Deutsch – wie
 * alle anderen Meldungen. Unbekannte Fehler des Frameworks bekommen einen allgemeinen Text.
 */
const FRAMEWORK_MESSAGES: Record<string, string> = {
  FST_REQ_FILE_TOO_LARGE: 'Die Datei ist zu groß.',
  FST_ERR_CTP_BODY_TOO_LARGE: 'Die Anfrage ist zu groß.',
  FST_ERR_CTP_INVALID_JSON_BODY: 'Die Anfrage enthält kein gültiges JSON.',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'Die Anfrage ist leer.',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'Dieses Datenformat wird hier nicht angenommen.',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: 'Die Anfrage ist unvollständig angekommen.',
  FST_INVALID_MULTIPART_CONTENT_TYPE: 'Bitte als Datei-Upload senden.',
  FST_FILES_LIMIT: 'Bitte nur eine Datei auf einmal senden.',
  FST_PARTS_LIMIT: 'Die Anfrage enthält zu viele Teile.',
  FST_FIELDS_LIMIT: 'Die Anfrage enthält zu viele Felder.',
};
export function frameworkMessage(err: { code?: string; statusCode?: number; message: string }): string {
  if (err.code && err.code in FRAMEWORK_MESSAGES) return FRAMEWORK_MESSAGES[err.code]!;
  if (err.code?.startsWith('FST_')) return err.statusCode === 413 ? 'Die Anfrage ist zu groß.' : 'Die Anfrage ist ungültig.';
  return err.message;
}
