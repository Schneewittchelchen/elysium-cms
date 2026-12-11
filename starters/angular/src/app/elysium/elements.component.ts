import { Component, Directive, Renderer2, ViewContainerRef, booleanAttribute, effect, inject, input, reflectComponentType, untracked, type ComponentRef, type Type } from '@angular/core';
import { fieldPrefix, type ElysiumAnyElement } from '../../elysium/core';
import { ColumnsElement } from './elements/columns.component';
import { CtaElement } from './elements/cta.component';
import { FaqElement } from './elements/faq.component';
import { FormularElement } from './elements/formular.component';
import { GalleryElement } from './elements/gallery.component';
import { GenericElement } from './elements/generic.component';
import { HeroElement } from './elements/hero.component';
import { TextImageElement } from './elements/text-image.component';
import { TextElement } from './elements/text.component';

/** Schlüssel des Inhaltstyps im CMS → Komponente. Alles, was hier fehlt, stellt „Generic“ automatisch dar. */
const registry: Record<string, Type<unknown>> = {
  hero: HeroElement,
  text: TextElement,
  'text-image': TextImageElement,
  faq: FaqElement,
  gallery: GalleryElement,
  columns: ColumnsElement,
  cta: CtaElement,
  formular: FormularElement,
};

/**
 * Setzt die Komponente eines Elements an seinen Platz. Ihr Host ist die <section> selbst (Selektor
 * `section[elysium-…]`), deshalb bekommt er hier die Marker für die Vorschau: den Anker als `id` und
 * `data-elysium-element` – nur oben auf der Seite, nie bei verschachtelten Elementen.
 * Ändern sich die Daten (Editor, Live-Update), bleibt die Komponente stehen und bekommt nur neue Eingaben –
 * ein halb ausgefülltes Formular oder eine offene Frage bleiben so, wie sie sind.
 */
@Directive({ selector: '[elysiumElement]' })
export class ElysiumElementOutlet {
  readonly element = input.required<ElysiumAnyElement>({ alias: 'elysiumElement' });
  readonly nested = input(false);
  readonly prefix = input('');

  private readonly container = inject(ViewContainerRef);
  private readonly renderer = inject(Renderer2);
  private ref: ComponentRef<unknown> | undefined;

  constructor() {
    effect(() => {
      const el = this.element();
      const nested = this.nested();
      const prefix = this.prefix();
      untracked(() => this.render(el, nested, prefix));
    });
  }

  private render(el: ElysiumAnyElement, nested: boolean, prefix: string): void {
    const component = Object.hasOwn(registry, el.type) ? registry[el.type]! : GenericElement;
    if (this.ref?.componentType !== component) {
      this.container.clear();
      this.ref = this.container.createComponent(component);
    }
    const ref = this.ref;
    // `type` und `elementId` bekommt nur, wer sie kennt (Generic bzw. Formular)
    const inputs = new Set(reflectComponentType(component)?.inputs.map((i) => i.templateName));
    ref.setInput('data', el.data);
    ref.setInput('fp', fieldPrefix(el, nested, prefix));
    if (inputs.has('type')) ref.setInput('type', el.type);
    if (inputs.has('elementId')) ref.setInput('elementId', nested ? undefined : el.id);

    const host = ref.location.nativeElement as HTMLElement;
    this.attr(host, 'id', el.anchor || undefined);
    this.attr(host, 'data-elysium-element', nested ? undefined : String(el.id));
  }

  private attr(host: HTMLElement, name: string, value: string | undefined): void {
    if (value === undefined) this.renderer.removeAttribute(host, name);
    else this.renderer.setAttribute(host, name, value);
  }
}

/**
 * Die Elemente einer Seite, untereinander. Der Host ist selbst die Liste (`.elements`), damit die Abstände aus
 * main.css (`.elements > * + *`) direkt zwischen den Elementen liegen.
 * nested: verschachtelte Elemente (z. B. in Spalten). prefix: Feldpfad zum Elternfeld, z. B. "left." –
 * daraus wird "left.<id>.data.headline", damit der Editor den Text im richtigen Element ändert.
 */
@Component({
  selector: 'elysium-elements',
  imports: [ElysiumElementOutlet],
  host: { '[class]': "nested() ? 'nested-elements' : 'elements'" },
  template: `
    @for (el of elements(); track el.id) {
      <ng-container [elysiumElement]="el" [nested]="nested()" [prefix]="prefix()" />
    }
  `,
})
export class ElysiumElements {
  readonly elements = input.required<ElysiumAnyElement[]>();
  readonly nested = input(false, { transform: booleanAttribute });
  readonly prefix = input('');
}
