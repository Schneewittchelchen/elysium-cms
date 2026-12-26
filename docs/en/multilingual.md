---
title: Multilingual sites
description: Translate pages, addresses and content in Elysium CMS and deliver each language under its own path, with hreflang data for your website.
updated: 2026-12-11
---

## Add languages

Add the languages of your website under **Settings → Languages**. Each has a code such as `en`, `fr` or `de-ch` and a name. The first language is the default language: its addresses have no prefix. Every other language lives under its code:

```bash
curl https://cms.example.com/page/products        # default language
curl https://cms.example.com/page/fr/produits     # French
curl https://cms.example.com/page/fr              # French home page
```

**Default** next to another language makes it the default language.

## What is translated

All languages share one page tree and one order of elements. You add, move and delete elements in the default language; a translation changes the content only. Per page and language you translate:

- the title, the URL segment (slug) and the navigation title,
- the SEO title and description,
- the content of every element.

To translate a page, choose the language at the top right of the page editor. The list shows for each language how far it is. For a page without a translation, the form is filled with the original; change what you need and choose **Create translation**. A translation has its own publish switch: until it is published, visitors get the default language (see [Fallback](#fallback)), and translated element texts appear only once the translation of the page is published.

Records are not translated; they come in one language.

## Paths per language

Each language builds its paths from the translated slugs. A page without a translation takes its slug from the default language, below the language prefix. Paths are unique within a language: an address that is already taken in that language is rejected, and new pages with an automatic slug move aside (for example `products-2`).

## Fallback

**Fall back to default language** under **Settings → Languages** decides what happens when a page has no published translation:

| Setting | Untranslated page in another language |
|---------|----------------------------------------|
| On (default) | Delivered with the content of the default language under the language prefix |
| Off | Not available in that language: `404`, and missing from the navigation, the routes and the sitemap |

## Language data for your website

Every page response says which language it is in and where the other versions are:

```json
{
  "site": {
    "languages": [{ "code": "en", "name": "English" }, { "code": "fr", "name": "Français" }],
    "defaultLanguage": "en"
  },
  "page": {
    "path": "/fr/produits",
    "lang": "fr",
    "alternates": [
      { "lang": "en", "path": "/products" },
      { "lang": "fr", "path": "/fr/produits" }
    ]
  }
}
```

- Set `<html lang>` from `page.lang`.
- Build the language switch and the `hreflang` links from `page.alternates`. It lists only the languages in which the page is available.
- Breadcrumbs, child pages, navigation and links to other pages already carry the paths of the current language.

For endpoints that take no path, ask for a language with `?lang=`:

```bash
curl "https://cms.example.com/api/delivery/navigation?lang=fr"
curl "https://cms.example.com/api/delivery/search?q=atelier&lang=fr"
```

`GET /api/delivery/routes` returns the paths of all languages at once, each with its `lang`. The sitemap lists every language version with `hreflang` links.

The [website starters](starters.md) do all of this: they set the page language, write the alternate links and show a language switch.

## Elements in some languages only

An element can be limited to certain languages, for example when something must not appear in one country, or only there. Set it in the element's **Settings** tab under **Languages**. In a translation, the element's menu has a shortcut: **Hide in English** (with the name of the language you are in). The delivery API leaves such elements out in the other languages, in the preview too.

## Stale translations

When you save the translation of an element, Elysium CMS remembers which version of the original it came from. If the original's content changes later, the translation shows **Original changed** on the element, in the language list and as a count above the content. Translate it again, or confirm it with **Still fits**, and the hint goes away. Changed settings of an element (hiding, period, environments) do not count as a change.

## Translate with the AI assistant

With the AI features switched on, a translation has a **Translate with AI** button above its content. It translates the title, the address, the navigation title, the SEO fields and all elements at once. Each element has the same button for itself. In the page's **Properties**, the button only fills in the form; you save by hand. When translating a whole page, the AI does not change the address of a translation that is already published.

To translate every page at once, use **Translate all pages** in the "…" menu of the page tree. See [AI assistant](ai-assistant.md) for setting it up.

## Publish all languages

**Publish all** in the "…" menu of the page tree puts every page with open changes online at once, and translation drafts too if you choose. Pages with a fixed publishing date or in a scheduled release stay as they are.
