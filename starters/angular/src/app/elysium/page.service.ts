import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { loadPage, onLiveChange, trackVisits, type ElysiumConfig } from '../../elysium/core';
import type { ElysiumPageResponse } from '../../types/elysium';
import { ELYSIUM_ENV, ELYSIUM_URL } from './env';

/** Wo das CMS läuft – aus der .env (NG_APP_ELYSIUM_URL, NG_APP_ELYSIUM_ENV), eingelesen von scripts/env.mjs */
export const elysiumConfig: ElysiumConfig = { url: ELYSIUM_URL, env: ELYSIUM_ENV || undefined };

/**
 * Aktuelle Seite – geteilt zwischen Layout (Navigation, Sprachumschalter), Seite und Elementen.
 * Geladen wird sie vor jeder Navigation im Guard `elysiumPage` (app.routes.ts), damit Layout und Seite
 * schon beim ersten Anzeigen dieselben Daten haben.
 */
@Injectable({ providedIn: 'root' })
export class ElysiumPageService {
  readonly config = elysiumConfig;
  /** Daten der gezeigten Seite; in der Vorschau des Backends ersetzt sie der Editor beim Tippen */
  readonly data = signal<ElysiumPageResponse | null>(null);
  /** Statt der Website die Fehlerseite zeigen: 404 = gibt es nicht, 503 = CMS nicht erreichbar; null = keine */
  readonly failure = signal<404 | 503 | null>(null);
  /** Läuft die Seite in der Vorschau des Backends (`?elysium-preview`)? */
  readonly preview = signal(false);
  /** Pfad der Adresse, die gerade angezeigt wird */
  readonly path = signal('/');

  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private loads = 0;

  constructor() {
    const sub = this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) this.path.set(event.urlAfterRedirects.split(/[?#]/)[0] || '/');
    });
    this.destroyRef.onDestroy(() => sub.unsubscribe());
  }

  /**
   * Nur im Browser, einmal beim Start:
   * - Besucherstatistik ohne Cookies (Statistiken im Backend)
   * - Live-Updates: Wird im Backend etwas veröffentlicht, zurückgezogen oder verschoben, lädt die gerade offene Seite
   *   ihre Daten neu – ohne dass Besucher neu laden müssen.
   * Beides bleibt in der Vorschau des Backends aus; dort kommen die Änderungen über die Bridge.
   */
  connect(): void {
    trackVisits(this.config);
    const off = onLiveChange(this.config, async () => {
      // Keine eigene Nummer ziehen – das würde eine laufende Navigation abbrechen. Nur merken, welche gerade die letzte ist.
      const ticket = this.loads;
      const path = this.path();
      const fresh = await loadPage(this.config, path);
      // Inzwischen weiter navigiert: die alte Seite gehört nicht auf die neue Adresse
      if (fresh.kind === 'page' && this.isLatest(ticket) && this.path() === path) this.data.set(fresh.data);
    });
    this.destroyRef.onDestroy(off);
  }

  /** Jede Ladung bekommt eine Nummer – so gewinnt bei schnellen Klicks immer die zuletzt angefragte Seite */
  startLoading(): number {
    return ++this.loads;
  }

  isLatest(ticket: number): boolean {
    return ticket === this.loads;
  }

  show(data: ElysiumPageResponse): void {
    this.data.set(data);
    this.failure.set(null);
    this.preview.set(false);
  }

  /**
   * Keine Seite: 404 (gibt es nicht) oder 503 (das CMS ist nicht erreichbar oder antwortet mit einem Fehler).
   * In der Vorschau kommt die Seite gleich aus dem Editor – dort keine Fehlerseite, sondern „Vorschau wird geladen …“
   */
  showFailure(status: 404 | 503, preview: boolean): void {
    this.data.set(null);
    this.failure.set(preview ? null : status);
    this.preview.set(preview);
  }
}
