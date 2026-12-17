---
title: Visual editing
description: Connect your website to the visual editor of Elysium CMS so editors can change texts, images and elements right on the page.
updated: 2026-12-11
---

## What editors get

Under **Visual editing**, the admin shows your real website in the middle, with the page tree on the left. Editors work on the page as visitors see it:

- **Texts:** click and type. Text, multi-line and rich text fields are editable in place. In rich text, only the existing text changes; paragraphs, headings, list items, bold text and links keep their structure.
- **Buttons and images:** a click on a button lets you type its label and opens a small window for its link target. A click on an image opens a window to swap that image.
- **Everything else** (selects, list entries, empty fields, settings such as hiding or a time period) is behind **Fields** on the element.
- **Building the page:** a dashed bar **Add element** sits before, between and after the elements. Hovering an element shows buttons to move, duplicate and delete it. These appear only with edit permission and in the default language.
- **Saving:** changes collect in a bar at the bottom with **Discard**, **Save** and **Save & publish**.

With the AI features of the **Page assistant** extension switched on, an **AI** button next to the element revises it from a short instruction (see [AI assistant](ai-assistant.md)).

The [website starters](starters.md) do everything on this page already. Read on if you build your own website or want to know how it works.

## Connect your website

Three things, built in once, work for every content type, including new ones.

### 1. Load the bridge

```html
<script src="https://cms.example.com/bridge.js"></script>
```

The admin opens your website with `?elysium-preview=1` appended to the address. Load the script only when the address contains `elysium-preview`; visitors then never load it. Outside the editor the script does nothing.

### 2. Mark elements and text fields

```html
<section data-elysium-element="42">
  <h2 data-elysium-field="headline">Our products</h2>
  <p data-elysium-field="subline">Made in our own workshop.</p>
</section>
```

- `data-elysium-element` carries the `id` of the element from `page.elements`. Put it on the outermost node of the element: its edges are where the element starts and ends in the frame and in the previews. `margin` is outside, `padding` and background are inside.
- `data-elysium-field` carries the path of a text field. Only elements at the top level of the page get `data-elysium-element`; nested elements are reached through the field path.

### 3. Accept changes

```html
<script>
  elysium.onUpdate((json) => render(json));
</script>
```

While an editor types, the admin sends the page to your website in the same shape as the response of `GET /page/...`, including unsaved changes. Render it, and the change appears as they type. `onUpdate` returns a function that stops listening. A listener that registers late (for example after hydration) still gets the last update.

Without `onUpdate`, the preview still shows your website, but it loads the published page: changes appear there only after publishing.

## Field paths

| Field | Path | Example |
|-------|------|---------|
| Text or multi-line text | the field key | `headline` |
| Entry of a list field | field, position, subfield | `items.0.question` |
| Field of a nested element | field, id of the nested element, `data`, subfield | `left.k3j9x2.data.headline` |
| Rich text | field, then the path to the text node in the TipTap JSON | `body.content.0.content.0` |

For nested elements, use the `id` the API delivers for the nested element; its position in the list works too (`left.0.data.headline`). Rich text paths point at a single text node, so wrap each text node in its own element:

```html
<p><span data-elysium-field="body.content.0.content.0">First sentence.</span></p>
```

The starters build these paths for you: their rich text component takes a `field` prop, and nested elements get a field path prefix (`fp`).

## Buttons and images

| What is clicked | How Elysium CMS finds the field |
|-----------------|---------------------------------|
| Button (a link with a text field inside) | The editor types in the label; the link field is found by name (`ctaLabel` belongs to `ctaLink`) |
| Image (`<img>`) | Matched to its image field by the file name |
| Background image | Set by CSS, so it is reached through **Fields** on the element |

If the wrong link field opens, name it on the link:

```html
<a href="/contact" data-elysium-field="ctaLabel" data-elysium-link="ctaLink">Contact us</a>
```

## Register the website

1. Add the website's address under **Settings → Websites**, for example `http://localhost:3000` with the name `Dev`.
2. Open **Visual editing**. The website appears in the list above the preview, next to the built-in demo website under `/demo`.

The admin loads your website in a frame. Your website must allow that: do not send `X-Frame-Options: DENY`, and if you send a `Content-Security-Policy` with `frame-ancestors`, include the address of the CMS.

The bridge only accepts messages from the CMS it was loaded from. During local development (script loaded from `localhost`, `127.0.0.1` or `[::1]`), it also accepts the admin's development server on port 5173 (`npm run dev`), but no other port. If the admin runs under a different address than the script, name it:

```html
<script src="/bridge.js" data-admin-origin="https://cms.example.com"></script>
```

The admin, in turn, takes typed text and moved or duplicated elements from the preview only while you work in it (the preview has the keyboard). ⌘S / Ctrl+S inside the preview saves only after you clicked into a text there; otherwise save with the button below the preview.

A foreign website that frames yours gets nothing from the bridge: no editing and no injected content.

## Element previews in the page view

In **Pages**, every element is a collapsed row. With the switch **Preview from the website “Live”** above the elements (the name is that of your website), each row also shows a small preview that your website renders itself: the element exactly as it looks on the site, in its saved working state, also for drafts.

For this, the admin loads the page in a hidden frame for each element as its row comes into view, with `?elysium-preview=1&thumb=<element id>` appended. The admin hands the saved working state to `elysium.onUpdate`, and the bridge hides everything except that element. Your website needs nothing beyond what visual editing already uses.

- The previews come from the website chosen in **Visual editing**, otherwise from the first one under **Settings → Websites**, otherwise from the built-in demo website.
- A preview appears for collapsed elements that are not hidden, not hidden in the current language, and whose content type exists.
- If the website does not answer through the bridge within eight seconds, the admin shows "“Live” is not responding – no preview." and keeps the plain rows: title, type, a short excerpt and the first image.
- The switch is remembered in the browser.

## When something does not work

| What you see | Cause |
|--------------|-------|
| "without bridge" above the preview | The website does not load `bridge.js` |
| No frame when hovering an element | `data-elysium-element` is missing |
| Parts of an element are missing in the frame and the previews | The marker sits too far inside; put it on the outermost node |
| Changes appear only after publishing | `elysium.onUpdate` is missing |
| An accordion does not open | Click next to its text, not into it |

For the data your website renders, see [Fetching content](fetching-content.md).
