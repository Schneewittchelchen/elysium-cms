/**
 * Einstieg für `npm run dev`: Entwicklungsmodus, wenn nichts anderes gesetzt ist – hier in Code statt mit
 * „NODE_ENV=development tsx …“ im Skript, denn diese Schreibweise kennt die Windows-Eingabeaufforderung nicht.
 * Der Server wird erst danach geladen (ein statischer Import liefe vor dieser Zeile).
 */
process.env.NODE_ENV ??= 'development';
await import('./index');

export {};
