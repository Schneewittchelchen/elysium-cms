import { cache } from 'react';
import { baseUrl, loadPage } from './core';
import { elysiumConfig } from './config';

/**
 * Seite laden – auf dem Server, einmal je Aufruf: Layout (für `<html lang>`), `generateMetadata` und die Seite selbst
 * fragen mit demselben Pfad und bekommen dank `cache()` dieselbe Antwort. `no-store`: Was im Backend veröffentlicht
 * wird, ist beim nächsten Aufruf sofort da.
 */
export const getPage = cache((path: string) => loadPage(elysiumConfig, path, { cache: 'no-store' }));

/** Pfad der Website aus den Segmenten der Route: [] → „/“, ["produkte", "alpha"] → „/produkte/alpha“ */
export const pathFromSlug = (slug: string[] | undefined) => `/${(slug ?? []).map(encodeURIComponent).join('/')}`;

/** Name der Kopfzeile, in der proxy.ts den Pfad an das Layout weitergibt */
export const PATH_HEADER = 'x-elysium-path';

/** Datei aus dem CMS durchreichen (sitemap.xml, robots.txt) – mit der Domain dieses Frontends */
export async function passThrough(file: string, contentType: string): Promise<Response> {
  const query = elysiumConfig.env ? `?frontend=${encodeURIComponent(elysiumConfig.env)}` : '';
  try {
    const res = await fetch(`${baseUrl(elysiumConfig)}/${file}${query}`, { cache: 'no-store' });
    if (!res.ok) return new Response(null, { status: res.status === 404 ? 404 : 502 });
    return new Response(await res.text(), { headers: { 'content-type': contentType } });
  } catch {
    return new Response(null, { status: 502 });
  }
}
