import { Component, DestroyRef, computed, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { connectEditor, pageHead } from '../../elysium/core';
import { ElysiumElements } from '../elysium/elements.component';
import { ElysiumHead } from '../elysium/head';
import { ElysiumPageService } from '../elysium/page.service';

/**
 * Jede Seite: Kopfangaben, Brotkrumen, Elemente, Unterseiten. Geladen wird sie vorher im Guard (app.routes.ts).
 * In der Vorschau des Backends übernimmt sie ungespeicherte Änderungen aus dem Editor.
 */
@Component({
  selector: 'app-page',
  imports: [RouterLink, ElysiumElements],
  template: `
    @if (!page() && service.preview()) {
      <div class="container preview-wait">Vorschau wird geladen …</div>
    } @else if (page(); as page) {
      @if (page.breadcrumbs.length) {
        <nav class="container breadcrumbs" aria-label="Brotkrumen">
          @for (b of page.breadcrumbs; track b.id) {
            <a [routerLink]="b.path">{{ b.title }}</a><span class="sep" aria-hidden="true">/</span>
          }
          <span aria-current="page">{{ page.title }}</span>
        </nav>
      }

      <elysium-elements [elements]="page.elements" />

      @if (!page.elements.length) {
        <div class="container empty">Diese Seite hat noch keine Inhalte.</div>
      }

      @if (page.children.length) {
        <section class="container children">
          <p class="eyebrow">Mehr in diesem Bereich</p>
          <div class="child-grid">
            @for (c of page.children; track c.id) {
              <a [routerLink]="c.path" class="child-card">{{ c.title }} <span>→</span></a>
            }
          </div>
        </section>
      }
    }
  `,
})
export class PageComponent {
  protected readonly service = inject(ElysiumPageService);
  protected readonly page = computed(() => this.service.data()?.page);

  constructor() {
    const head = inject(ElysiumHead);
    effect(() => {
      const data = this.service.data();
      const tags = data ? pageHead(data) : null;
      head.apply({
        title: tags?.title ?? '',
        description: tags?.description,
        robots: tags?.robots,
        ogTitle: data?.page.meta.seoTitle || undefined,
        ogImage: tags?.ogImage,
        lang: tags?.lang ?? 'de',
        alternates: tags?.alternates ?? [],
      });
    });

    // Vorschau im Backend: ungespeicherte Änderungen aus dem Editor ersetzen die gezeigte Seite
    const off = connectEditor(this.service.config, (json) => this.service.data.set(json));
    inject(DestroyRef).onDestroy(off);
  }
}
