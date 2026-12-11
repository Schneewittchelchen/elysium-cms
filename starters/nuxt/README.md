# Elysium CMS starter for Nuxt

A complete website on top of [Elysium CMS](https://github.com/Schneewittchelchen/elysium-cms): every page, the navigation and all content come from the CMS, and editors can change texts right on the page ("Visual editing" in the admin).

```bash
npm install
cp env.example .env     # set the address of your CMS
npm run dev             # http://localhost:3000
```

| Variable | Default | Meaning |
|----------|---------|---------|
| `NUXT_PUBLIC_ELYSIUM_URL` | `http://localhost:4000` | Where the CMS runs |
| `NUXT_PUBLIC_ELYSIUM_ENV` | empty | Name of this frontend as entered in the CMS under Settings → Websites (for elements and pages that only appear there) |

In the CMS, add the address of this frontend under **Settings → Websites** and take it over into the allowed origins (CORS). Then it shows up under "Visual editing".

## What is in here

```
app/
  elysium/core.ts               the framework-independent core: load pages, redirects, links, images, rich text,
                                preview, live updates, forms
  types/elysium.ts              TypeScript types of your content types – refresh with `npm run types`
  assets/main.css               the look: colours and fonts at the top in :root, one section per element below
  middleware/elysium.global.ts  loads the page before every navigation (404, redirects)
  composables/elysium.ts        useElysiumPage(), useElysiumConfig()
  plugins/elysium.client.ts     visitor statistics and live updates
  layouts/default.vue           navigation, language switch, footer
  pages/[...slug].vue           every page: head tags, breadcrumbs, elements, child pages
  components/elysium/
    Elements.vue                content type → component (register new types here)
    RichText.vue, Link.vue, Image.vue
    elements/*.vue              one component per content type: Hero, Text, TextImage, Faq, Gallery, Columns, Cta,
                                Formular – and Generic for everything unknown
server/routes/                  sitemap.xml and robots.txt passed through from the CMS
```

## A new content type

It shows up right away: `Generic.vue` recognises the fields by their content. For a look of its own, open the content type in the CMS (Building blocks → Content types), copy the generated component into `app/components/elysium/elements/` and register it in `Elements.vue` under its key. Then run `npm run types` so the editor knows the new fields.

## Types

`npm run types` fetches `GET /api/delivery/types.ts` from the CMS and writes `app/types/elysium.ts`. Run it after every change to your content types.

## Visual editing

Elements carry `data-elysium-element`, text fields `data-elysium-field`. Inside the admin the page loads the bridge script from the CMS and shows unsaved changes while typing; visitors never load it.
