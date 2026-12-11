import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { isSafePath } from '@/elysium/core';
import { getPage, PATH_HEADER } from '@/elysium/server';
import '@/assets/main.css';

/**
 * Äußerster Rahmen: `<html>` und `<body>`. Die Sprache kommt aus derselben Antwort des CMS wie die Seite
 * (`getPage` fragt je Aufruf nur einmal). Beim Wechsel zwischen Seiten im Browser rendert Next das Layout nicht neu –
 * dann stellt PageView die Sprache um.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  // Die Kopfzeile setzt proxy.ts; was dort nicht wie ein Pfad der Website aussieht, zählt nicht
  const path = (await headers()).get(PATH_HEADER);
  const result = path && isSafePath(path) ? await getPage(path) : null;
  const lang = result?.kind === 'page' ? result.data.page.lang : 'de';
  return (
    <html lang={lang}>
      <body>{children}</body>
    </html>
  );
}
