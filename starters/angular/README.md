# Elysium CMS starter for Angular

A complete website on top of [Elysium CMS](https://github.com/Schneewittchelchen/elysium-cms): every page, the navigation and all content come from the CMS, and editors can change texts right on the page ("Visual editing" in the admin).

```bash
npm install
cp env.example .env     # set the address of your CMS
npm run dev             # http://localhost:4200
```

| Variable | Default | Meaning |
|----------|---------|---------|
| `NG_APP_ELYSIUM_URL` | `http://localhost:4000` | Where the CMS runs |
| `NG_APP_ELYSIUM_ENV` | empty | Name of this frontend as entered in the CMS under Settings → Websites (for elements and pages that only appear there) |

In the CMS, add the address of this frontend under **Settings → Websites** and take it over into the allowed origins (CORS). Then it shows up under "Visual editing".

`.env` is the only place for these settings. An Angular app runs in the browser and cannot read environment variables, so `scripts/env.mjs` runs before `dev`, `build` and `typecheck`. It writes the values into `src/app/elysium/env.ts`, a generated file that is not committed. Without a `.env` the defaults above are used. A variable set in the shell (for example in CI) wins over the file. After changing `.env`, restart `npm run dev`.

`npm run build` writes the site to `dist/browser`. `npm run preview` serves that folder (port 3000) and answers every unknown path with `index.html`. Any static host with such a fallback works the same way.

### Rendered in the browser only

This starter is a single page app. It has no server of its own, which has three consequences:

- A page that does not exist shows the error page (404). If the CMS cannot be reached or answers with an error, the error page says so (503). In both cases the HTTP status stays 200. While the error page is shown it sets `<meta name="robots" content="noindex">`.
- Redirects from the CMS happen in the browser. Internal ones change the address without reloading the page. External ones use `window.location.replace`. No 301 or 302 reaches search engines.
- Head tags (title, description, Open Graph) are set by script once the page has loaded.

If search engines or link previews matter for the site, use the Nuxt or Next starter: both render on the server.

## What is in here

```
src/
  elysium/core.ts                 the framework-independent core: load pages, redirects, links, images, rich text,
                                  preview, live updates, forms
  types/elysium.ts                TypeScript types of your content types – refresh with `npm run types`
  assets/main.css                 the look: colours and fonts at the top in :root, one section per element below
  angular.css                     Angular only: how the component host elements fit into the layout
  app/
    app.routes.ts                 the catch-all route and its guard: loads the page before every navigation (404, 503, redirects)
    app.config.ts                 router, visitor statistics and live updates
    app.component.ts              navigation, language switch, footer
    pages/page.component.ts       every page: head tags, breadcrumbs, elements, child pages
    pages/not-found.component.ts  the error page (404, or 503 when the CMS is unreachable)
    elysium/
      page.service.ts             ElysiumPageService: the current page as signals, the CMS config
      head.ts                     title, meta tags, <html lang>, alternate links
      elements.component.ts       content type → component (register new types here)
      rich-text.component.ts, link.component.ts, image.component.ts
      elements/*.component.ts     one component per content type: Hero, Text, TextImage, Faq, Gallery, Columns, Cta,
                                  Formular – and Generic for everything unknown
scripts/
  env.mjs                         .env → src/app/elysium/env.ts
  types.mjs                       fetches the types from the CMS
```

## A new content type

It shows up right away: `generic.component.ts` recognises the fields by their content. For a look of its own, open the content type in the CMS (Building blocks → Content types), copy the generated component into `src/app/elysium/elements/` and register it in `elements.component.ts` under its key. Then run `npm run types` so the editor knows the new fields.

An element component is a `<section>` itself: its selector is `section[elysium-<key>]` and its classes go into `host`. That way the spacing between elements in `main.css` applies unchanged. It takes the inputs `data` and `fp`:

```ts
import { Component, input } from '@angular/core';
import type { TextData } from '../../../types/elysium';
import { ElysiumRichText } from '../rich-text.component';

@Component({
  selector: 'section[elysium-text]',
  imports: [ElysiumRichText],
  host: { class: 'container narrow' },
  template: `
    <h2 [attr.data-elysium-field]="fp() + 'headline'">{{ data().headline }}</h2>
    <elysium-rich-text [doc]="data().body" [field]="fp() + 'body'" />
  `,
})
export class TextElement {
  readonly data = input.required<TextData>();
  readonly fp = input('');
}
```

Images and links come from `../image.component` (`<elysium-image [image]="data().image" />`) and `../link.component`. A link from the CMS goes directly on the `<a>`, so its classes stay there: `<a [elysiumLink]="data().link" class="btn">{{ data().buttonLabel }}</a>`.

## Types

`npm run types` fetches `GET /api/delivery/types.ts` from the CMS and writes `src/types/elysium.ts`. It takes the address from `NG_APP_ELYSIUM_URL` in `.env`. Run it after every change to your content types.

## Visual editing

Elements carry `data-elysium-element`, text fields `data-elysium-field`. Inside the admin the page loads the bridge script from the CMS and shows unsaved changes while typing; visitors never load it.
