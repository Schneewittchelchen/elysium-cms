import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';

export interface HeadTags {
  title: string;
  description?: string;
  robots?: string;
  ogTitle?: string;
  ogImage?: string;
  lang: string;
  alternates: { lang: string; path: string }[];
}

/** Kopfangaben der gezeigten Seite: Titel, Beschreibung, Robots, Open Graph, `<html lang>` und Sprachfassungen */
@Injectable({ providedIn: 'root' })
export class ElysiumHead {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  apply(head: HeadTags): void {
    this.title.setTitle(head.title);
    this.tag('name', 'description', head.description);
    this.tag('name', 'robots', head.robots);
    this.tag('property', 'og:title', head.ogTitle);
    this.tag('property', 'og:description', head.description);
    this.tag('property', 'og:image', head.ogImage);
    this.document.documentElement.lang = head.lang;

    // Eine <link rel="alternate" hreflang> je Sprachfassung – die alten der vorigen Seite fallen weg
    for (const link of Array.from(this.document.head.querySelectorAll('link[rel="alternate"][hreflang]'))) link.remove();
    for (const alt of head.alternates) {
      const link = this.document.createElement('link');
      link.setAttribute('rel', 'alternate');
      link.setAttribute('hreflang', alt.lang);
      link.setAttribute('href', alt.path);
      this.document.head.appendChild(link);
    }
  }

  /** Leere Angaben nehmen das Tag ganz heraus, statt ein leeres stehen zu lassen */
  private tag(attr: 'name' | 'property', key: string, content: string | undefined): void {
    const selector = `${attr}="${key}"`;
    if (content) this.meta.updateTag({ [attr]: key, content }, selector);
    else this.meta.removeTag(selector);
  }
}
