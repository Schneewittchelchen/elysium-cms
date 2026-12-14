import { inject } from '@angular/core';
import { RedirectCommand, Router, type CanActivateFn, type Routes } from '@angular/router';
import { isCurrentUrl, isPreview, linkPageTarget, loadPage } from '../elysium/core';
import { ElysiumPageService } from './elysium/page.service';
import { PageComponent } from './pages/page.component';

/**
 * Lädt vor jeder Navigation die passende Seite aus dem CMS:
 * - nicht gefunden → Fehlerseite 404, CMS nicht erreichbar oder gestört → Fehlerseite 503
 *   (beides nicht in der Vorschau des Backends: dort kommen die Daten aus dem Editor)
 * - die Seite liegt unter einer anderen Adresse → Browser-Adresse auf den neuen Pfad umstellen
 * - Weiterleitung auf eine andere Website (oder Seite der Art „Link“) → der Browser wird dorthin geschickt
 *
 * Die App läuft nur im Browser: Eine echte Antwort 404 oder 301 gibt es hier nicht (siehe README).
 */
export const elysiumPage: CanActivateFn = async (route, state) => {
  const page = inject(ElysiumPageService);
  const router = inject(Router);
  const path = state.url.split(/[?#]/)[0] || '/';
  const ticket = page.startLoading();

  const result = await loadPage(page.config, path);
  // Inzwischen wurde schon weiter navigiert – diese Antwort zählt nicht mehr
  if (!page.isLatest(ticket)) return false;

  if (result.kind === 'redirect') {
    if (result.external) {
      window.location.replace(result.to);
      return false;
    }
    // Abfrage und Anker der aufgerufenen Adresse bleiben erhalten
    return new RedirectCommand(router.parseUrl(result.to + state.url.slice(path.length)), { replaceUrl: true });
  }
  if (result.kind === 'page') {
    // Seiten der Art „Link“ führen auf eine andere Adresse
    const target = linkPageTarget(result.data);
    if (target) {
      // Zeigt sie wieder hierher, ginge das endlos im Kreis – dafür die Fehlerseite
      if (isCurrentUrl(target, new URL(state.url, window.location.origin).href)) {
        page.showFailure(404, isPreview(route.queryParams));
        return true;
      }
      window.location.replace(target);
      return false;
    }
    page.show(result.data);
    return true;
  }
  page.showFailure(result.kind === 'error' ? 503 : 404, isPreview(route.queryParams));
  return true;
};

/** Jede Adresse ist eine Seite aus dem CMS */
export const routes: Routes = [{ path: '**', component: PageComponent, canActivate: [elysiumPage] }];
