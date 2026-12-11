import { Component, effect, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { ElysiumHead } from '../elysium/head';

/**
 * Fehlerseite, wenn es zu einer Adresse keine Seite gibt (404) oder das CMS nicht erreichbar ist (503).
 * Die App läuft nur im Browser und kann deshalb keine echte Antwort 404 oder 503 schicken – stattdessen hält
 * `noindex` die Adresse aus Suchmaschinen heraus.
 */
@Component({
  selector: 'app-not-found',
  template: `
    <div class="error-page">
      <p class="error-code">{{ status() }}</p>
      <h1>{{ status() === 404 ? 'Diese Seite gibt es nicht.' : 'Etwas ist schiefgelaufen.' }}</h1>
      <button class="btn" (click)="home()">Zur Startseite</button>
    </div>
  `,
})
export class NotFoundComponent {
  readonly status = input<404 | 503>(404);

  private readonly router = inject(Router);

  constructor() {
    const head = inject(ElysiumHead);
    effect(() => {
      const status = this.status();
      head.apply({ title: status === 404 ? '404 – Seite nicht gefunden' : `${status} – Fehler`, robots: 'noindex', lang: 'de', alternates: [] });
    });
  }

  protected home(): void {
    void this.router.navigateByUrl('/');
  }
}
