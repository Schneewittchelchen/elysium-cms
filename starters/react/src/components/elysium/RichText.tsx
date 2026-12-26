import { createElement, type ReactNode } from 'react';
import { richText, type RichNode } from '@/elysium/core';
import type { ElysiumRichText as RichTextValue } from '@/types/elysium';
import { RouterLink } from './RouterLink';

function render(node: RichNode, key: number): ReactNode {
  if (typeof node === 'string') return node;
  const children = node.children.map(render);
  // Kinder einzeln übergeben: <br> und <hr> dürfen gar keine Kinder haben, auch keine leere Liste
  if (node.to) return createElement(RouterLink, { key, to: node.to }, ...children);
  return createElement(node.tag, { key, ...node.attrs, ...(node.align && { style: { textAlign: node.align } }) }, ...children);
}

/**
 * Stellt Richtext aus dem CMS dar. Nie als HTML-Text – der Kern liefert einen Baum erlaubter Tags, Text bleibt immer Text.
 * field: Feldpfad (z. B. "body") – macht die Texte in der Vorschau des Backends direkt bearbeitbar.
 */
export function ElysiumRichText({ doc, field }: { doc: RichTextValue | null; field?: string }) {
  return <div className="prose">{richText(doc, field).map(render)}</div>;
}
