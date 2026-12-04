import { createHash } from 'node:crypto';

/**
 * Fingerabdruck des Originals, aus dem eine Übersetzung entstanden ist (der gespeicherte Inhalt des Elements als Text).
 * Ändert jemand später das Original, passt der Fingerabdruck nicht mehr – die Übersetzung gilt als veraltet.
 */
export const sourceHash = (storedData: string): string => createHash('sha1').update(storedData).digest('hex');
