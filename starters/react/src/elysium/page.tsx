import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { connectEditor, isCurrentUrl, isPreview, linkPageTarget, loadPage, onLiveChange } from './core';
import { elysiumConfig } from './config';
import { ElysiumPageContext } from '@/components/elysium/context';
import type { ElysiumPageResponse } from '@/types/elysium';

/**
 * loading: die erste Seite ist noch unterwegs · ready: Seite da (oder Vorschau wartet auf den Editor) · not-found ·
 * error: das CMS ist nicht erreichbar oder gestört
 */
export type PageStatus = 'loading' | 'ready' | 'not-found' | 'error';

interface PageState {
  data: ElysiumPageResponse | null;
  status: PageStatus;
}

const StateContext = createContext<PageState & { inPreview: boolean }>({ data: null, status: 'loading', inPreview: false });

/**
 * Lädt bei jedem Wechsel der Adresse die passende Seite aus dem CMS – geteilt zwischen Layout (Navigation,
 * Sprachumschalter) und Seite:
 * - nicht gefunden → Fehlerseite (außer in der Vorschau des Backends: dort kommen die Daten aus dem Editor)
 * - CMS nicht erreichbar oder gestört → Fehlerseite „Etwas ist schiefgelaufen.“ (in der Vorschau wie „nicht gefunden“)
 * - die Seite liegt unter einer anderen Adresse → Browser-Adresse auf den neuen Pfad umstellen (Query und Anker bleiben)
 * - Weiterleitung auf eine andere Website und Seiten der Art „Link“ → der Browser wird dorthin geschickt
 *   (eine Seite der Art „Link“ auf sich selbst → Fehlerseite)
 * Die Seite entsteht erst im Browser: Eine Weiterleitung oder ein 404 kann deshalb kein HTTP-Status sein.
 */
export function ElysiumPageProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState<PageState>({ data: null, status: 'loading' });

  useEffect(() => {
    const { pathname, search, hash } = location;
    let current = true;
    loadPage(elysiumConfig, pathname).then((result) => {
      if (!current) return;
      if (result.kind === 'page') {
        // Seiten der Art „Link“ führen auf eine andere Adresse – zeigt sie wieder hierher, ginge das endlos im Kreis:
        // dann die Fehlerseite
        const target = linkPageTarget(result.data);
        if (!target) setState({ data: result.data, status: 'ready' });
        else if (isCurrentUrl(target, window.location.href)) setState({ data: null, status: 'not-found' });
        else window.location.replace(target);
      } else if (result.kind === 'redirect') {
        if (result.external) window.location.replace(result.to);
        else navigate({ pathname: result.to, search, hash }, { replace: true });
      } else {
        setState({ data: null, status: isPreview(search) ? 'ready' : result.kind });
      }
    });
    return () => {
      current = false;
    };
    // Neu laden nur, wenn sich der Pfad ändert – Query und Anker gehören zur selben Seite
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  // Vorschau im Backend: ungespeicherte Änderungen aus dem Editor übernehmen
  useEffect(() => connectEditor(elysiumConfig, (json) => setState({ data: json, status: 'ready' })), []);

  // Live-Updates: Wird im Backend etwas veröffentlicht, zurückgezogen oder verschoben, lädt die gerade offene Seite
  // ihre Daten neu – ohne dass Besucher neu laden müssen. Ersetzt wird nur, wenn es die Seite noch gibt.
  useEffect(
    () =>
      onLiveChange(elysiumConfig, async () => {
        const path = window.location.pathname;
        const fresh = await loadPage(elysiumConfig, path);
        // Inzwischen auf eine andere Seite gewechselt? Dann gehört die Antwort nicht mehr hierher
        if (fresh.kind === 'page' && window.location.pathname === path) setState({ data: fresh.data, status: 'ready' });
      }),
    [],
  );

  return (
    <ElysiumPageContext value={state.data}>
      <StateContext value={{ ...state, inPreview: isPreview(location.search) }}>{children}</StateContext>
    </ElysiumPageContext>
  );
}

/** Aktuelle Seite in Layout und Seite verwenden. In der Vorschau des Backends kommen hier auch die Änderungen aus dem Editor an. */
export const useElysiumPage = () => useContext(StateContext);
