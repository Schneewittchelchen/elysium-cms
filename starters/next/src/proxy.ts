import { NextResponse, type NextRequest } from 'next/server';

/** Dateien von Next und die durchgereichten Dateien aus dem CMS – nur genau diese Pfade, nicht „/robots.txtx“ */
const NOT_A_PAGE = /^\/(_next\/|(favicon\.ico|sitemap\.xml|robots\.txt)$)/;

/**
 * Gibt den Pfad an das Layout weiter. Das Layout kennt die Seite sonst nicht – es braucht sie aber für
 * `<html lang>`, das schon in der ersten Antwort des Servers stimmen soll.
 *
 * Läuft für jeden Pfad (kein `matcher`): Wo es nicht liefe, käme eine Kopfzeile gleichen Namens, die der Besucher
 * selbst mitschickt, unverändert beim Layout an. Für Pfade, die keine Seite sind, wird sie deshalb entfernt.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const path = request.nextUrl.pathname;
  // PATH_HEADER in elysium/server.ts
  if (NOT_A_PAGE.test(path)) headers.delete('x-elysium-path');
  else headers.set('x-elysium-path', path);
  return NextResponse.next({ request: { headers } });
}
