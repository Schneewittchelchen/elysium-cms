---
title: Content model
description: Pages and the page tree, content types and fields, records, templates, global blocks, versions, publications and the trash.
updated: 2026-12-11
---

## Overview

Content in Elysium CMS is built from a few parts that fit together:

| Part | What it is |
| --- | --- |
| Page tree | Pages, folders and links in a hierarchy. The tree gives every page its path and the website its navigation. |
| Content element | One block on a page, such as a hero, a text or an FAQ. A page is an ordered list of elements. |
| Content type | The blueprint of an element or a record: its fields and their rules. |
| Record | An entry that stands on its own, such as a product or a team member. Records live in collections, not on pages. |
| Template, global block | Saved elements you reuse: as an independent copy, or as one shared piece of content. |

Your website gets all of this as JSON. How each part is delivered is described in [Fetching content](fetching-content.md).

## Pages and the page tree

You manage pages under **Pages**. Drag a page onto another to move it: the top third drops it before, the middle inside, the bottom third after the target. Create a page with **New** or with the `+` next to an existing page (as a subpage).

A tree entry has one of three kinds:

| Kind | Purpose |
| --- | --- |
| **Page** | Has a path and content elements. |
| **Folder** | Groups pages in the tree. It has no content and cannot be fetched. |
| **Link** | An entry in the navigation that leads somewhere else. |

### Paths and the home page

A page's path is built from the slugs of the page and its parents, for example `/products/alpha`. Elysium CMS checks paths when you save or move a page: duplicate paths and cycles (a page inside its own subpage) are refused. When you move a page next to one with the same slug, the slug is made unique (`team` becomes `team-2`).

The **home page** has the path `/`. Only a normal page can be the home page. Its subpages sit directly below it, so a child "Products" has the path `/products`, not `/home/products`.

When a page is moved or renamed, Elysium CMS creates a 301 redirect from the old address. The redirect points to the page itself, so moving a page several times does not build chains. You maintain your own redirects under **Redirects**.

### Properties of a page

The **Properties** tab of a page holds what applies to the page as a whole:

- **Title**, address (slug), **Navigation title** and the SEO details (**SEO title**, description, **Don't index**, **Social media image**).
- **Hide in navigation**: the page stays reachable at its path but does not appear in the navigation. A crossed-out eye marks it in the tree.
- **Schedule**: **Online from** and **Offline from**. Elysium CMS checks these on every request, so no cron job is needed.
- **Environments**: limit a page to some of your websites, for example "Staging only". The limit also applies to all subpages. A limited page is only delivered to a website that identifies itself with `?env=Staging` or the header `X-Elysium-Env: Staging`; for every other request it does not exist. Only people who may publish can change this. A small globe marks such pages in the tree.

> **Note:** An environment name is not a secret. Anyone who knows it can fetch pages limited to it. For confidential content, keep the page as a draft or switch delivery to tokens.

## Content elements

A page consists of content elements. In the page editor you add one with **Add element**, or with the `+` that appears between two elements. Sort them with the handle or the arrows, hide them with the eye. Changes take effect when you **Save**.

Each element has a **Settings** tab next to its content:

| Setting | Effect |
| --- | --- |
| **Visibility** | Hidden elements are not delivered. |
| **Period** | The element appears and disappears on its own (from / until), checked on every request. The preview still shows it. |
| **Environments** | Deliver the element only to some websites (`?env=…` or `X-Elysium-Env`). |
| **Anchor** | Delivered as `anchor`, for links such as `/contact#form`. |
| **Languages** | Show the element only in some languages. See [Multilingual content](multilingual.md). |

Elements can be copied, duplicated and pasted onto any page. A copy includes settings, visibility, translations and nested elements.

## Content types

A content type is the blueprint of an element or a record. You create and edit content types under **Building blocks → Content types**; this needs the permission "Manage content types". Each type has:

- a **key** (lower-case letters, digits and hyphens, for example `text-image`) – it appears as `type` in the JSON,
- a name, description, icon and an optional **group** that filters the "Add element" dialog,
- a **kind**: *Element* (a block on a page) or *Record* (an entry in a collection),
- a list of fields.

A fresh installation comes with seven element types: `hero`, `text`, `text-image`, `faq`, `gallery`, `columns` (two columns of nested elements) and `cta` (call to action). Their names in the admin are created in German and can be changed. Types that an extension registers in code are read-only in the admin. A type that is still in use cannot be deleted, and its kind can only change while nothing uses it.

> **Tip:** Choose field keys carefully. The key is what your website reads; renaming it breaks the link to existing values. The label can change at any time.

### Field types

| Type | Name in the admin | Stored as |
| --- | --- | --- |
| `text` | Text | `string`, one line (default limit 1,000 characters) |
| `textarea` | Multi-line | `string` (default limit 20,000 characters) |
| `richtext` | Rich text | A ProseMirror/TipTap document, rebuilt against an allow-list of nodes and marks. Paragraphs and headings can carry `attrs.textAlign` (`center` or `end`) |
| `number` | Number | `number` |
| `boolean` | Yes/No toggle | `boolean` |
| `select` | Selection | `string`, or `string[]` with `multiple` |
| `date` | Date | `"YYYY-MM-DD"` |
| `link` | Link | `{ "type": "page", "pageId": 4, "newTab": false }` or `{ "type": "url", "url": "https://…", "newTab": false }` |
| `media` | File | ID of a file in **Media**; delivered as an object with URL, alt text and size |
| `repeater` | Repeater | A list of entries with their own sub-fields |
| `blocks` | Elements | Nested content elements, for example columns |
| `record` | Reference | The ID of a record, or a list of IDs with `multiple`; delivered as the resolved records |

Options per field:

| Option | Applies to | Meaning |
| --- | --- | --- |
| `key`, `label` | all | Key in the JSON (starts with a letter; letters, digits, `_`) and label in the form |
| `required` | all | The value must be filled in before saving |
| `help`, `placeholder` | all | Help text and placeholder in the form |
| `maxLength` | `text`, `textarea` | Maximum number of characters |
| `min`, `max` | `number` | Smallest and largest value |
| `options`, `multiple` | `select` | Allowed values (at least one); `multiple` allows several |
| `fields`, `maxItems` | `repeater` | Sub-fields and the maximum number of entries |
| `allowedTypes`, `maxItems` | `blocks` | Which content types may be nested (empty = all) and how many |
| `recordType`, `multiple`, `maxItems` | `record` | Which record type is referenced, one or several (at most 100 by default) |

In the admin, a link leads to a page, a web address, an **email address** or a **phone number**; the last two are stored as `mailto:` and `tel:` addresses, so every frontend handles them. Link fields accept addresses that start with `http://`, `https://`, `mailto:`, `tel:` or `/`. Unknown keys in submitted data are dropped.

### Nested elements

A `blocks` field holds other content elements, each as `{ "_uid", "type", "data" }`. Elements can be nested at most three levels deep. Repeaters cannot contain another repeater, and a `blocks` field cannot sit inside a repeater.

## Records and collections

For content without a page of its own – news, products, team members, categories, footer texts – use **records**. A collection is a content type of the kind *Record*. Create one under **Records → Create collection**, or under content types.

- Records have a working copy and a published version, like pages: **Save**, **Publish**, **Discard**.
- Each publication of a record is kept as a version (the last 30). **Restore** makes an older version the working copy.
- A `record` field puts records into page elements, for example a "News list" element that references several news items. Only published records are delivered.
- Your website can also fetch them directly: `GET /api/delivery/records/news`.
- Permissions: "Create, edit & delete records" (`records.edit`) and "Publish records" (`records.publish`).
- Records are single-language for now.

## Working copy and published version

Saving only changes the **working copy**. The delivery API always returns the last **published** version, even while someone works on a live page.

- **Publish** freezes the content of the page – its elements with their translations – as a new version and puts it live.
- **Discard** resets the working copy to the live version.
- The status shows *Draft*, *Live* or *Unpublished changes*. In the tree, a green dot means live and an orange ring means draft.
- Title, slug, SEO details and the position in the tree are not versioned. They take effect at once because they change paths and navigation for all pages. On a published page you need the permission to publish to change them.

If someone else saves an element or record you have open, Elysium CMS tells you when you save. You can load their version or deliberately overwrite it.

### Versions

The **Versions** tab lists every publication of a page with who, when and how many elements. **Restore** loads a version into the working copy; it goes live only when you publish. An unsaved working copy is kept as a *Backup* before it is replaced.

### Trash

Deleted pages (with subpages, elements, translations, versions and redirects) and deleted records stay in the **Trash** for 30 days. Restoring brings them back with their old IDs, so links from other pages and the page areas of roles still match.

- Something that was published comes back published only if you may publish; otherwise it returns as a draft.
- If the former parent page no longer exists, the page lands at the top level. If its path is taken, it gets a new slug. The message tells you.
- **Delete permanently** and **Empty trash** are available to everyone who may delete. After 30 days the trash empties itself.

Files from **Media** do not go to the trash. They are deleted right away.

## Templates and global blocks

Both live under **Building blocks** and are inserted where you add new elements: **Add element**, then the tab **Templates** or **Global blocks**.

- A **template** is a saved element (element menu → **Save as template**) or the content of a whole page (page menu in the tree). Inserting it creates **independent copies** with settings and translations. New pages can start from a page template.
- A **global block** is maintained in one place and appears on every page that shows it, for example a contact banner. On the page sits an ordinary element that points to the block. Delivery takes the type and content from the block – also on published pages, without publishing them again. Your website receives a normal element. Visibility, period and anchor stay adjustable per page.

Because a global block changes all pages at once, only people who may publish can edit it. **Detach from block** turns the element back into an independent one with the same content. Deleting a block does the same on every page; published pages keep its last content.

## Publications

A **publication** collects pages and records that should go live together, for example all pages of a campaign. Create one under **Publications**, or from the page editor with **Publish together**. In the API it is called `releases`.

- The list shows beforehand what will happen to each entry: *goes online*, *updating* or *no change*.
- **Publish now**, or set a date. Elysium CMS checks dates every 20 seconds.
- All or nothing: every entry is checked first (permissions, page areas, required fields of records, objections from extensions). If one fails, nothing goes online.
- A scheduled publication runs with the permissions of the person who scheduled it, as they are at that moment. If it fails, it stays open and the reason is shown.
- While a date is set, only people who may publish can change the pages and records in it.

## Quality check

**Quality check** goes through all pages in your page area and lists what should be fixed before publishing: links to deleted or unpublished pages, empty required fields, forgotten placeholder texts, images without alt text, missing SEO details, published pages without content, missing translations and changes that have been unpublished for more than two weeks. It checks the working copy. People who may edit pages can have external links requested on demand (at most 80 per run, 10 runs per person and hour); the result only says whether a link works.
