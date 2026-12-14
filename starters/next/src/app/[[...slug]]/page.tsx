import type { Metadata } from 'next';
import { notFound, permanentRedirect, redirect } from 'next/navigation';
import { isPreview, linkPageTarget, pageHead } from '@/elysium/core';
import { getPage, pathFromSlug } from '@/elysium/server';
import PageView from '@/components/PageView';

type Query = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug?: string[] }>; searchParams: Promise<Query> };

/** Ziel einer Weiterleitung mit der Query der aufgerufenen Adresse (den Anker behält der Browser von selbst) */
function withQuery(to: string, query: Query): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) for (const v of [value ?? []].flat()) search.append(key, v);
  const qs = search.toString();
  return qs ? `${to}${to.includes('?') ? '&' : '?'}${qs}` : to;
}

/** Kopfangaben: Titel, Beschreibung, Robots, Open Graph und die Sprachfassungen */
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const result = await getPage(pathFromSlug((await params).slug));
  // Die Vorschau wartet noch auf die Daten aus dem Editor: gehört in keinen Suchindex. (Zwischengespeichert wird sie
  // nicht – die Seite wird bei jedem Aufruf neu erzeugt, Next sendet dafür „no-store“.)
  if (result.kind !== 'page') return isPreview(await searchParams) ? { robots: { index: false, follow: false } } : {};
  const head = pageHead(result.data);
  return {
    title: head.title,
    description: head.description,
    robots: head.robots,
    openGraph: {
      title: result.data.page.meta.seoTitle || undefined,
      description: head.description,
      images: head.ogImage ? [head.ogImage] : undefined,
    },
    alternates: { languages: Object.fromEntries(head.alternates.map((a) => [a.lang, a.path])) },
  };
}

/**
 * Jede Adresse ist eine Seite aus dem CMS – geladen auf dem Server, bevor etwas gesendet wird:
 * - nicht gefunden → not-found.tsx mit HTTP 404 (außer in der Vorschau des Backends: dort kommen die Daten aus dem Editor)
 * - CMS nicht erreichbar oder gestört → error.tsx mit HTTP 500 – nie ein 404, solange das CMS z. B. neu startet
 * - die Seite liegt unter einer anderen Adresse → Weiterleitung dorthin, die Query bleibt
 *   (Next sendet 308 statt 301 und 307 statt 302 – Suchmaschinen behandeln sie gleich)
 * - Weiterleitung auf eine andere Website und Seiten der Art „Link“ → der Browser wird dorthin geschickt
 */
export default async function Page({ params, searchParams }: Props) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const result = await getPage(pathFromSlug(slug));

  if (result.kind === 'redirect') {
    const to = result.external ? result.to : withQuery(result.to, query);
    if (result.status === 301) permanentRedirect(to);
    redirect(to);
  }
  if (result.kind === 'not-found' || result.kind === 'error') {
    if (isPreview(query)) return <PageView data={null} />;
    if (result.kind === 'error') throw new Error('Das CMS ist gerade nicht erreichbar.');
    notFound();
  }

  // Seiten der Art „Link“ führen auf eine andere Adresse
  const target = linkPageTarget(result.data);
  if (target) redirect(target);

  return <PageView data={result.data} />;
}
