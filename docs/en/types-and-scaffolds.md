---
title: Types and component scaffold
description: Generate TypeScript types for everything the delivery API returns and a ready-made Vue component for each content type.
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

### What the file contains

Each content type gets an interface named after its key: `text-image` becomes `TextImageData`, a record type `news` becomes `NewsRecordData`. The label and help text of each field become a doc comment. This excerpt shows two content types of a fresh installation:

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

## Vue scaffold for a content type

For an element type, Elysium CMS writes a Vue component as a starting point: every field is already connected, including the field paths for [visual editing](visual-editing.md). You do the structure and design yourself.

1. Open the content type under **Building blocks → Content types**.
2. Choose **Vue starter**. The button is there for element types once they are saved; record types have no scaffold, because the website shows records in its own lists and detail pages.
3. The dialog shows the file name and the code. **Copy** puts the code on the clipboard.

The scaffold is written for Nuxt. It imports the types from `~/types/elysium` and uses four components that you provide in your project:

| Component | Props | What it renders |
|-----------|-------|-----------------|
| `ElysiumRichText` | `doc`, `field` | A rich text field; `field` is its field path for visual editing |
| `ElysiumLink` | `link` | A link field |
| `ElysiumImage` | `image`, `width` | An image field |
| `ElysiumElements` | `elements`, `nested`, `prefix` | Nested elements, for example in columns |

In another Vue setup, adjust the import path and register these components.

### What the scaffold contains

- The props: `data` typed with the generated interface, and `fp`, the field path prefix that is only set when the element is nested.
- An outer `<section>` with the classes `container el-<key>`.
- The first text field as an `<h2>`, every other field below it: texts as paragraphs, rich text, images and links through the components above, lists as `<ul>` with one `<li>` per entry, nested elements through `ElysiumElements`, references as the title of the record.
- `boolean` and `select` fields as a comment naming the field and its values, for example to use as a class.
- A `data-elysium-field` path on every text, so editors can type in it.

The comments in the generated code are in German.

### Example

This is the scaffold for the FAQ content type of a fresh installation (a heading and a list of questions with answers):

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

### Through the API

The admin fetches the scaffold from the admin API, so you need to be signed in:

```text
GET /api/admin/content-types/faq/component
```

The response is `{ "file", "code" }`. A record type answers `400`.
