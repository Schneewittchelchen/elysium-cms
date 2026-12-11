---
title: Types and component scaffolds
description: Generate TypeScript types for everything the delivery API returns and a ready-made component for each content type in your framework.
updated: 2026-12-11
---

## TypeScript types for your content

Elysium CMS generates one TypeScript file for everything the delivery API returns, built from your content types:

```bash
curl https://cms.example.com/api/delivery/types.ts > types/elysium.ts
```

In the admin, the same file is behind **TypeScript types** on **Building blocks → Content types**. Fetch it again after every change to your content types.

With the types, the `type` of an element decides the shape of its `data`:

```ts
import type { ElysiumPageResponse, ElysiumElement } from '~/types/elysium';

const { page } = await $fetch<ElysiumPageResponse>('https://cms.example.com/page/products');

function render(el: ElysiumElement) {
  if (el.type === 'text-image') el.data.image?.url; // data has exactly the fields of this type
}
```

### In a starter

Every [website starter](starters.md) has a script for this:

```bash
npm run types
npm run types -- https://cms.example.com   # another address
```

It fetches `GET /api/delivery/types.ts` and writes `app/types/elysium.ts` (Nuxt) or `src/types/elysium.ts` (all others). The address comes from the argument, otherwise from the variable `ELYSIUM_URL`, otherwise from the line ending in `ELYSIUM_URL=` in `.env.local` or `.env`, otherwise `http://localhost:4000`. The script sends no token: if delivery is token-only, download the file in the admin instead.

### What the file contains

Each content type gets an interface named after its key: `text-image` becomes `TextImageData`, a record type `news` becomes `NewsRecordData`. The label and help text of each field become a doc comment. This excerpt is from the file that ships with the starters:

```ts
export interface FaqData {
  /** Überschrift */
  headline: string | null;
  /** Fragen */
  items: {
    _uid?: string;
    /** Frage */
    question: string | null;
    /** Antwort */
    answer: string | null;
  }[];
}

export interface TextImageData {
  /** Überschrift */
  headline: string | null;
  /** Text */
  body: ElysiumRichText | null;
  /** Bild */
  image: ElysiumMedia | null;
  /** Bildposition */
  imagePosition: "left" | "right" | null;
}
```

| Field type | TypeScript type |
|------------|-----------------|
| `text`, `textarea`, `date` | `string \| null` |
| `richtext` | `ElysiumRichText \| null` |
| `number` | `number \| null` |
| `boolean` | `boolean \| null` |
| `select` | its allowed values, for example `"left" \| "right" \| null`; an array with multiple selection |
| `link` | `ElysiumLink \| null` |
| `media` | `ElysiumMedia \| null` |
| `repeater` | an array of objects with `_uid` and the subfields |
| `blocks` (nested elements) | `ElysiumBlock<…>[]`, limited to the allowed content types |
| `record` (reference) | `ElysiumRecord<"news">`, nullable or as an array with multiple selection |

Around these, the file has the shared types:

| Type | What it describes |
|------|-------------------|
| `ElysiumPageResponse` | The response of `GET /page/...`: `site`, `page`, optional `navigation` |
| `ElysiumPage`, `ElysiumPageLink`, `ElysiumNavItem` | A page, a breadcrumb or child link, a navigation entry |
| `ElysiumElement<K>`, `ElysiumElementMap` | An element of a page; the map from content type key to data |
| `ElysiumBlock<K>` | A nested element (for example in columns) |
| `ElysiumRecord<K>`, `ElysiumRecordList<K>`, `ElysiumRecordMap` | A record, a list of records, the map from record type key to data |
| `ElysiumMedia`, `ElysiumLink`, `ElysiumRichText` | Image, link and rich text values |
| `ElysiumSearchResponse` | The response of `GET /api/delivery/search` |

## Component scaffold for a content type

For an element type, Elysium CMS writes a component as a starting point: every field is already connected, including the field paths for [visual editing](visual-editing.md). You do the structure and design yourself.

1. Open the content type under **Building blocks → Content types**.
2. Choose **Component scaffold**. The button is there for element types once they are saved; record types have no scaffold, because the website shows records in its own lists and detail pages.
3. The dialog shows the file name, the code and the folder it **Goes into**. **Copy** puts the code on the clipboard.
4. Place the file in that folder and register it under the key of the content type, as described in [Website starters](starters.md#add-a-component-for-a-new-content-type).

The scaffold is generated for the framework set under **Settings → Websites → Framework** (Nuxt unless you change it; the installer sets it when you choose a starter). The **Framework** select in the dialog switches it for a look.

| Framework | File | Folder | Register in |
|-----------|------|--------|-------------|
| Nuxt | `Faq.vue` | `app/components/elysium/elements` | `Elements.vue` |
| Vue | `Faq.vue` | `src/components/elysium/elements` | `Elements.vue` |
| Next.js | `Faq.tsx` | `src/components/elysium/elements` | `Elements.tsx` |
| React | `Faq.tsx` | `src/components/elysium/elements` | `Elements.tsx` |
| Angular | `faq.component.ts` | `src/app/elysium/elements` | `elements.component.ts` |

The folders match the [website starters](starters.md). React and Next.js get the same code.

### What the scaffold contains

- The props: `data` typed with the generated interface, and `fp`, the field path prefix that is only set when the element is nested. React components also get `attrs` (anchor and visual editing marker) to spread on the outermost node.
- An outer `<section>` with the classes `container el-<key>`.
- The first text field as an `<h2>`, every other field below it: texts as paragraphs, rich text, images and links through the starter's components, lists as `<ul>` with one `<li>` per entry, nested elements through the starter's element list, references as their titles.
- `boolean` and `select` fields as a comment naming the field and its values, for example to use as a class.
- A `data-elysium-field` path on every text, so editors can type in it.

The comments in the generated code are in German.

### Examples

These are the scaffolds for the FAQ content type of a fresh installation (a heading and a list of questions with answers).

Nuxt and Vue (Vue imports from `@/types/elysium` instead of `~/types/elysium`):

```vue
<script setup lang="ts">
// Inhaltstyp „FAQ“ (faq) – Gerüst aus Elysium CMS. In der Zuordnung eintragen: 'faq': Faq
import type { FaqData } from '~/types/elysium';

/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
defineProps<{ data: FaqData; fp?: string }>();
</script>

<template>
  <section class="container el-faq">
    <h2 v-if="data.headline" :data-elysium-field="`${fp ?? ''}headline`">{{ data.headline }}</h2>
    <ul v-if="data.items?.length">
      <li v-for="(item, i) in data.items" :key="item._uid ?? i">
        <p v-if="item.question" :data-elysium-field="`${fp ?? ''}items.${i}.question`">{{ item.question }}</p>
        <p v-if="item.answer" class="multiline" :data-elysium-field="`${fp ?? ''}items.${i}.answer`">{{ item.answer }}</p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.el-faq {
}
</style>
```

React and Next.js:

```tsx
import type { FaqData } from '@/types/elysium';
import type { ElysiumElementProps } from '@/components/elysium/Elements';

// Inhaltstyp „FAQ“ (faq) – Gerüst aus Elysium CMS. In Elements.tsx eintragen: 'faq': Faq
/**
 * fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung).
 * attrs: Anker und Markierung für die Vorschau – gehören auf den äußersten Knoten.
 */
export default function Faq({ data, fp = '', attrs }: ElysiumElementProps<FaqData>) {
  return (
    <section {...attrs} className="container el-faq">
      {data.headline && <h2 data-elysium-field={`${fp}headline`}>{data.headline}</h2>}
      {!!data.items?.length && (
        <ul>
          {data.items.map((item, i) => (
            <li key={item._uid ?? i}>
              {item.question && <p data-elysium-field={`${fp}items.${i}.question`}>{item.question}</p>}
              {item.answer && <p className="multiline" data-elysium-field={`${fp}items.${i}.answer`}>{item.answer}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
```

Angular, where the component is the `<section>` itself (selector `section[elysium-<key>]`, classes in `host`):

```ts
import { Component, input } from '@angular/core';
import type { FaqData } from '../../../types/elysium';

// Inhaltstyp „FAQ“ (faq) – Gerüst aus Elysium CMS. In elements.component.ts eintragen: 'faq': FaqElement
/** fp: Feldpfad-Präfix – nur gesetzt, wenn das Element verschachtelt ist (für die Inline-Bearbeitung) */
@Component({
  selector: 'section[elysium-faq]',
  host: { class: 'container el-faq' },
  template: `
    @if (data().headline) {
      <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
    }
    @if (data().items?.length) {
      <ul>
        @for (item of data().items; track item._uid ?? i; let i = $index) {
          <li>
            @if (item.question) {
              <p [attr.data-elysium-field]="fp() + 'items.' + i + '.' + 'question'">{{ item.question }}</p>
            }
            @if (item.answer) {
              <p class="multiline" [attr.data-elysium-field]="fp() + 'items.' + i + '.' + 'answer'">{{ item.answer }}</p>
            }
          </li>
        }
      </ul>
    }
  `,
})
export class FaqElement {
  readonly data = input.required<FaqData>();
  readonly fp = input('');
}
```

### Through the API

The admin fetches the scaffold from the admin API, so you need to be signed in:

```text
GET /api/admin/content-types/faq/component?framework=react
```

`framework` is one of `nuxt`, `next`, `react`, `vue` or `angular`; without it, the setting under **Settings → Websites** applies. The response is `{ "file", "code", "framework", "folder" }`. A record type answers `400`, an unknown framework `422`.
