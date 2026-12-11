'use client';
import type { ComponentType } from 'react';
import { fieldPrefix, type ElysiumAnyElement } from '@/elysium/core';
import { useElysiumData } from './context';
import Hero from './elements/Hero';
import Text from './elements/Text';
import TextImage from './elements/TextImage';
import Faq from './elements/Faq';
import Gallery from './elements/Gallery';
import Columns from './elements/Columns';
import Cta from './elements/Cta';
import Formular from './elements/Formular';
import Generic from './elements/Generic';

/** Anker und Markierung für die Vorschau – jedes Element legt sie auf seinen äußersten Knoten: `<section {...attrs}>` */
export interface ElysiumElementAttrs {
  id?: string;
  'data-elysium-element'?: number | string;
}

/** Was jede Element-Komponente von ElysiumElements bekommt */
export interface ElysiumElementProps<T> {
  /** Inhalt des Elements – die Form steht in src/types/elysium.ts (HeroData, TextData, …) */
  data: T;
  /** Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
  fp?: string;
  /** React reicht unbekannte Attribute nicht von selbst weiter – darum kommen Anker und Markierung als eigene Prop */
  attrs?: ElysiumElementAttrs;
  /** Schlüssel des Inhaltstyps im CMS (braucht „Generic“ für seinen Hinweis) */
  type?: string;
  /** ID des Elements – nur oben auf der Seite, verschachtelte Elemente haben keine eigene (braucht das Formular) */
  elementId?: number | string;
  /** Sprache der gezeigten Seite (braucht das Formular für Meldungen in der richtigen Sprache) */
  lang?: string;
}

type ElementComponent<T> = ComponentType<ElysiumElementProps<T>>;

/**
 * Schlüssel des Inhaltstyps im CMS → Komponente. Alles, was hier fehlt, stellt „Generic“ automatisch dar.
 * (`never`: jede Komponente erwartet ihre eigene Form von `data` – geprüft wird in der Komponente selbst.)
 */
const registry: Record<string, ElementComponent<never>> = {
  hero: Hero,
  text: Text,
  'text-image': TextImage,
  faq: Faq,
  gallery: Gallery,
  columns: Columns,
  cta: Cta,
  formular: Formular,
};

/**
 * nested: verschachtelte Elemente (z. B. in Spalten). prefix: Feldpfad zum Elternfeld, z. B. "left." –
 * daraus wird "left.<id>.data.headline", damit der Editor den Text im richtigen Element ändert.
 */
export function ElysiumElements({ elements, nested = false, prefix }: { elements: ElysiumAnyElement[]; nested?: boolean; prefix?: string }) {
  const lang = useElysiumData()?.page.lang;
  return (
    <div className={nested ? 'nested-elements' : 'elements'}>
      {elements.map((el) => {
        const Component = (Object.hasOwn(registry, el.type) ? registry[el.type]! : Generic) as ElementComponent<ElysiumAnyElement['data']>;
        return (
          <Component
            key={el.id}
            data={el.data}
            type={el.type}
            fp={fieldPrefix(el, nested, prefix)}
            attrs={{ id: el.anchor, 'data-elysium-element': nested ? undefined : el.id }}
            elementId={nested ? undefined : el.id}
            lang={lang}
          />
        );
      })}
    </div>
  );
}
