'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { connectEditor, isPreview, loadPage, onLiveChange, pageHead, trackVisits } from '@/elysium/core';
import { elysiumConfig } from '@/elysium/config';
import { ElysiumPageContext } from '@/components/elysium/context';
import { ElysiumElements } from '@/components/elysium/Elements';
import { RouterLink } from '@/components/elysium/RouterLink';
import type { ElysiumPageResponse } from '@/types/elysium';
import Layout from './Layout';

/**
 * Die Seite im Browser: Der Server liefert die Daten mit, hier bleiben sie aktuell –
 * - Vorschau im Backend: ungespeicherte Änderungen aus dem Editor übernehmen
 * - Live-Updates: Wird im Backend etwas veröffentlicht, zurückgezogen oder verschoben, lädt die gerade offene Seite
 *   ihre Daten neu – ohne dass Besucher neu laden müssen (ersetzt wird nur, wenn es die Seite noch gibt)
 * - Besucherstatistik ohne Cookies
 * Statistik und Live-Updates bleiben in der Vorschau des Backends aus; dort kommen die Änderungen über die Bridge.
 */
export default function PageView({ data: fromServer }: { data: ElysiumPageResponse | null }) {
  const [data, setData] = useState(fromServer);
  // Neue Daten vom Server (Seitenwechsel) ersetzen den Stand im Browser
  const [previous, setPrevious] = useState(fromServer);
  if (fromServer !== previous) {
    setPrevious(fromServer);
    setData(fromServer);
  }
  const inPreview = isPreview(useSearchParams());
  const page = data?.page;

  useEffect(() => connectEditor(elysiumConfig, setData), []);
  useEffect(() => {
    trackVisits(elysiumConfig);
    return onLiveChange(elysiumConfig, async () => {
      const path = window.location.pathname;
      const fresh = await loadPage(elysiumConfig, path);
      // Inzwischen auf eine andere Seite gewechselt? Dann gehört die Antwort nicht mehr hierher
      if (fresh.kind === 'page' && window.location.pathname === path) setData(fresh.data);
    });
  }, []);

  // Den übrigen Kopf setzt generateMetadata auf dem Server. Titel und Sprache folgen hier auch Änderungen im Browser
  // (Editor, Live-Updates) und Seitenwechseln, bei denen Next das Layout mit `<html lang>` nicht neu rendert.
  useEffect(() => {
    if (!data) return;
    const head = pageHead(data);
    document.title = head.title;
    document.documentElement.lang = head.lang;
  }, [data]);

  return (
    <ElysiumPageContext value={data}>
      <Layout data={data}>
        <div>
          {!page && inPreview ? (
            <div className="container preview-wait">Vorschau wird geladen …</div>
          ) : page ? (
            <>
              {page.breadcrumbs.length > 0 && (
                <nav className="container breadcrumbs" aria-label="Brotkrumen">
                  {page.breadcrumbs.map((b) => [
                    <RouterLink key={b.id} to={b.path}>
                      {b.title}
                    </RouterLink>,
                    <span key={`${b.id}-sep`} className="sep" aria-hidden="true">
                      /
                    </span>,
                  ])}
                  <span aria-current="page">{page.title}</span>
                </nav>
              )}

              <ElysiumElements elements={page.elements} />

              {!page.elements.length && <div className="container empty">Diese Seite hat noch keine Inhalte.</div>}

              {page.children.length > 0 && (
                <section className="container children">
                  <p className="eyebrow">Mehr in diesem Bereich</p>
                  <div className="child-grid">
                    {page.children.map((c) => (
                      <RouterLink key={c.id} to={c.path} className="child-card">
                        {c.title} <span>→</span>
                      </RouterLink>
                    ))}
                  </div>
                </section>
              )}
            </>
          ) : null}
        </div>
      </Layout>
    </ElysiumPageContext>
  );
}
