import { NextResponse, type NextRequest } from 'next/server';

/**
 * Gibt den Pfad an das Layout weiter. Das Layout kennt die Seite sonst nicht – es braucht sie aber für
 * `<html lang>`, das schon in der ersten Antwort des Servers stimmen soll.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set('x-elysium-path', request.nextUrl.pathname); // PATH_HEADER in elysium/server.ts
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Nicht für Dateien von Next und die durchgereichten Dateien aus dem CMS – nur genau diese Pfade, nicht „/robots.txtx“
  matcher: ['/((?!_next/|favicon\\.ico$|sitemap\\.xml$|robots\\.txt$).*)'],
};
