import { Component, computed, forwardRef, input, isDevMode } from '@angular/core';
import { genericParts } from '../../../elysium/core';
import { ElysiumElements } from '../elements.component';
import { ElysiumImage } from '../image.component';
import { ElysiumLink } from '../link.component';
import { ElysiumRichText } from '../rich-text.component';

/**
 * Automatische Darstellung für Inhaltstypen ohne eigene Komponente – z. B. einen Typ, der gerade erst im CMS
 * angelegt wurde. Für volle Kontrolle über das Aussehen: eigene Komponente in diesem Ordner anlegen (im Backend unter
 * Bausteine → Inhaltstypen gibt es dafür ein fertiges Gerüst) und in elements.component.ts eintragen.
 */
@Component({
  selector: 'section[elysium-generic]',
  // forwardRef: ElysiumElements führt diese Komponente selbst in seiner Liste
  imports: [forwardRef(() => ElysiumElements), ElysiumImage, ElysiumLink, ElysiumRichText],
  host: { class: 'container generic' },
  template: `
    <div class="intro" [class.split]="el().images.length > 0">
      <div class="copy">
        @if (el().title; as title) {
          <h2 [attr.data-elysium-field]="title.key">{{ title.value }}</h2>
        }
        @for (t of el().texts; track t.key) {
          <p [attr.data-elysium-field]="t.key">{{ t.value }}</p>
        }
        @for (d of el().docs; track d.key) {
          <elysium-rich-text [doc]="d.value" [field]="d.key" />
        }
        @if (el().links.length) {
          <p class="actions">
            @for (l of el().links; track $index; let i = $index) {
              <a [elysiumLink]="l" [class]="i === 0 ? 'btn' : 'text-link'">{{ l.type === 'page' ? l.title : 'Mehr erfahren' }}</a>
            }
          </p>
        }
      </div>
      @if (el().images[0]; as image) {
        <div class="media">
          <elysium-image [image]="image" [width]="900" [ratio]="4 / 3" sizes="(min-width: 900px) 50vw, 100vw" />
        </div>
      }
    </div>

    @for (list of el().lists; track list.key) {
      <div class="cards">
        @for (item of list.items; track $index) {
          <article class="card" [class.linked]="item.links.length > 0">
            @if (item.images[0]; as image) {
              <div class="card-media">
                <elysium-image [image]="image" [width]="720" [ratio]="3 / 2" sizes="(min-width: 1000px) 33vw, 100vw" />
              </div>
            }
            <div class="card-body">
              @if (item.title; as title) {
                <h3 [attr.data-elysium-field]="title.key">{{ title.value }}</h3>
              }
              @for (t of item.texts; track t.key) {
                <p [attr.data-elysium-field]="t.key">{{ t.value }}</p>
              }
              @for (d of item.docs; track d.key) {
                <elysium-rich-text [doc]="d.value" [field]="d.key" />
              }
              @if (item.links[0]; as link) {
                <a [elysiumLink]="link" class="text-link">Mehr erfahren</a>
              }
            </div>
          </article>
        }
      </div>
    }

    @for (n of el().nested; track n.key) {
      <elysium-elements [elements]="n.elements" nested [prefix]="n.key + '.'" />
    }

    @if (dev) {
      <p class="hint">Automatische Darstellung für „{{ type() }}“ – für ein eigenes Aussehen eine Komponente in <code>src/app/elysium/elements</code> anlegen.</p>
    }
  `,
})
export class GenericElement {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly data = input.required<Record<string, any>>();
  readonly type = input('');
  readonly fp = input('');

  protected readonly dev = isDevMode();
  protected readonly el = computed(() => genericParts(this.data(), this.fp()));
}
