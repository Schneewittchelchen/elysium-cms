/**
 * Einstieg für `npm start` im Server-Paket (ohne Wächter): immer Produktivbetrieb – wie bisher
 * „NODE_ENV=production tsx …“, nur in Code, damit es auch unter Windows startet.
 * Der Server wird erst danach geladen (ein statischer Import liefe vor dieser Zeile).
 */
process.env.NODE_ENV = 'production';
await import('./index');

export {};
