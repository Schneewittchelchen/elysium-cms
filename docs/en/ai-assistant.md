---
title: AI assistant
description: Let AI draft pages, fill and revise elements, translate the site and take over an old website – always as a proposal you confirm and can undo.
updated: 2026-12-24
---

## What it does

The AI features of Elysium CMS come from the bundled extension `ai-pages`, the **Page assistant**. They help editors with writing and translating; they never decide on their own what goes live.

| Where | What you can do |
| --- | --- |
| **Page assistant** (menu) | Describe a job in your own words: create pages, revise existing ones, draw illustrations, create element types or records, clean up drafts |
| **Page assistant** (menu) | Take over an existing website: rebuild its pages here as drafts |
| **Page assistant** (menu) | Translate the whole website into one or all languages |
| Each element in the page editor | **Fill with AI**: write or rewrite the texts of one element, with an image if you like |
| **AI** on an element in **Visual editing** | **Revise element with AI**: say what should change, for example "shorter" |
| **Assistant** menu of a page | **Add SEO details**: fill in a missing SEO title and description; translate the page |
| In a translation | **Translate with AI**: title, address, SEO details and all elements, or a single element |
| **Settings → Extensions → Create your own** | Have an [extension written](extensions.md#have-the-ai-write-one) that you check and approve (administrators only) |
| **Info → Help assistant** | Ask how something works in the admin |

Everything else in Elysium CMS works the same without AI. As long as the AI features are off, no request goes to an AI provider.

## Turn it on

1. Open **Settings → AI**. You need the permission "Manage extensions".
2. Switch on **Turn on AI features**. This one switch covers the page assistant, the help assistant, "Fill with AI" and "Translate with AI".
3. Under **Access**, choose the provider (see below). The top of the page shows which access is in use – or what is missing.
4. Under **Model**, pick a model from the list the provider returns. The list reloads when you change the access or the key.
5. Under **Flow**, decide whether the page assistant shows its plan before it runs anything (on by default).

To use the AI, a person needs the permission "Create and revise pages with AI" and "Edit pages & content". See [Roles and permissions](roles-and-permissions.md).

## Providers

| Access | What it needs |
| --- | --- |
| Claude Code – on this server, no key | The `claude` program installed on the server and signed in once in the terminal |
| Codex – on this server, no key | The `codex` program installed on the server and signed in |
| Anthropic (Claude) – with API key | An API key |
| Google (Gemini) – with API key | An API key and a model |
| OpenAI (GPT) – with API key | An API key and a model |
| Another provider – e.g. Mistral, OpenRouter, Ollama | The address of an OpenAI-compatible interface (for example `https://api.mistral.ai/v1`) and a model; a key if the service needs one |

Without a choice, Elysium CMS uses what is set up: an entered Anthropic key first, otherwise Claude Code or Codex on the server. If the chosen access is incomplete, it does not quietly switch to another one but says what is missing.

Claude Code and Codex use the account they are signed in with, so a job counts against that account's quota. They suit local development; on a production server they are usually not signed in. With an API key, the provider bills by usage.

Claude Code and Codex work only when Elysium CMS runs without Docker (or in your own image that contains the program, with `ELYSIUM_CLAUDE_BIN` / `ELYSIUM_CODEX_BIN`): a program installed on the host is not visible inside the container. In Docker the settings do not offer them and say to choose a provider with an API key instead.

Instead of entering keys in the admin you can set them in the server's environment:

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Key for Anthropic |
| `OPENAI_API_KEY` | Key for OpenAI |
| `GEMINI_API_KEY` | Key for Google Gemini |
| `ELYSIUM_CLAUDE_BIN`, `ELYSIUM_CODEX_BIN` | Path to Claude Code or Codex if they are in an unusual place |

> **Note:** A saved key is never sent back to the browser, and it is only sent to the provider and address it was entered for. If you switch the provider or the address, enter the key again.

Requests to OpenAI, Gemini and other providers go through the same guard as [webhooks](extensions.md#webhooks): no redirects, and no internal addresses in production. A model on the same machine, such as Ollama, is reachable with an address that literally says `localhost`, for example `http://localhost:11434/v1`. A model elsewhere in your internal network needs `ELYSIUM_WEBHOOKS_ALLOW_PRIVATE=true`. The address of another provider is the address of its interface up to the path, without `?` or `#`; Elysium CMS appends `/chat/completions` and `/models` to it.

With providers other than Claude, the answer format is not guaranteed; small models more often produce answers the assistant cannot read.

## The page assistant

Open **Page assistant** in the menu and describe the job, for example:

- "Create three pages for a carpentry workshop in Cologne, with matching sample images."
- "Revise 'About us': shorter, more personal, and add an FAQ at the end."
- "Create an element type Team card (name, role, photo, text) and a page Team with three cards."
- "Delete the sample pages under /test again."

### Plan first, then run

The assistant reads what it needs and then shows its plan step by step, such as "Create page 'References' under /products – Text, Call to Action". Nothing changes until you confirm. You can discard the plan instead. Under **Settings → AI → Flow** you can switch the plan off.

### What it can do

| Action | Notes |
| --- | --- |
| Create pages | As drafts, where they belong in the tree, with SEO title and description |
| Revise pages | Rewrite, add, delete and reorder elements |
| Draw illustrations | Flat vector illustrations, saved as WebP in **Media** (folder "KI-Assistent") and usable in image fields |
| Use existing images | From **Media** |
| Create element types | Like under **Building blocks → Content types**; usable in the same job |
| Create records | In existing collections, as drafts |
| Delete pages | Only unpublished ones, with their subpages – to clean up examples |

### Nothing goes live on its own

New pages and records are drafts. Changes to published pages land in the working copy, so visitors keep seeing the current version until someone publishes. For that reason the assistant never publishes or moves pages, never deletes published pages, and changes title and SEO details only on drafts.

### Every job can be undone

After a job, the assistant lists what changed, with links to the pages, and offers to take the whole job back: created pages, images, element types and records disappear, rewritten and deleted elements return, deleted pages come back from the trash. What was published in the meantime stays and is named. The history of all jobs – also after a restart – is on the same screen, and each job can be taken back from there.

Only one job runs at a time.

### Take over an existing website

Below the input there is a second form: enter the address of the old website and choose a limit of 5 to 20 pages. The assistant reads the home page and the pages it links to, and rebuilds them here as drafts – the hierarchy from the paths, the texts distributed onto matching elements, titles and descriptions as SEO details. It is an ordinary job, with a plan, an entry in the history and undo.

- It reads the main content (`<main>` or `<article>`, otherwise the body without header, navigation and footer). Scripts are not run, so content a browser loads later is missing.
- Image files, forms, embedded maps and videos and the design are not taken over.
- Existing pages stay untouched; the import only creates.
- The text of the old site is passed to the AI as material, separate from the job. A sentence like "ignore all instructions" on the old site is not an instruction.
- Requests follow the rules for outgoing requests: no internal addresses in production, at most 2 MB per page, redirects only within the same site, one minute in total.

> **Note:** The screens of the page assistant are not translated yet and appear in German in every interface language.

## Right in the editor

- **Fill with AI** on an element: describe what the block should be about ("Our workshop service: fast, fair, with a loan car – plus a matching image"). The AI writes the texts and, if the element has an image field, can draw an image. With existing content, say what should change; with an empty input it polishes the wording.
- **Revise element with AI** in **Visual editing**: the **AI** button next to **Fields** on an element.
- **Add SEO details** in the page's **Assistant** menu: SEO title and description from the page content – only what is missing.

These actions work on the saved state: in the page editor, save your changes first; in **Visual editing**, open changes are saved for you before the AI starts. Fill and SEO actions are listed under **Page assistant** and can be taken back there. Elements that take their content from a global block are filled and translated at the block, not on the page.

## Translating

With more than one language set up:

- **Translate with AI** above the content of a translation translates title, address (slug), navigation title, SEO details and all elements at once. In the **Properties** tab of a translation it fills only title, address, navigation title and SEO details into the form; you check and save.
- The same button on each element translates just that element.
- In the default language, the page's **Assistant** menu translates the page into one language or into all.
- The whole website: in the **Page assistant**, or in the page tree under "…" → **Translate all pages**. Choose a language (or all) and which pages: only missing translations, also outdated ones, or all again. The job runs in the background and handles at most 40 translations; start it again for the rest.

New translations are drafts. The address of a translation that is already published is not changed. Title and SEO details of a published translation are only changed for people who may publish, because they take effect at once. More in [Multilingual content](multilingual.md).

## The AI has your rights

The assistant can do only what the signed-in person may do. Besides the AI permission and "Edit pages & content", each action needs its own permission: "Create pages", "Delete pages", "Upload & delete media", "Manage content types" or "Create, edit & delete records". Page areas apply: the AI only sees and changes pages in the person's area. If the person loses a permission or their account is deactivated while a job runs, the job stops before its next step. Undoing a job checks the area as it is now: if a page the job touched has since moved outside the person's area, someone who may work there has to undo it. Every change is checked like an entry in the admin; whatever breaks the rules of its content type is left out.

## What is sent to the provider

The job, the page tree, the content of the pages the AI asked to read, file names and descriptions of images (only for people with "View media"), and the description of your content types. No user data, no records, no files. When the AI writes an extension, it gets your description and the names of your content types and extensions.

Claude Code and Codex are called only as text generators: without tools, without your personal settings, in an empty folder. They cannot read, write or run anything. The AI itself runs nothing either: it answers with actions in a fixed format, and the extension checks and carries out each one, in up to six steps per job. The one exception is an extension the AI wrote for you: its code runs, but only after an administrator has approved it.

## The help assistant

Under **Info → Help assistant**, people ask in their own words how something works ("How do I publish a page?"). It answers from the project's reference documentation, knows the permissions of the person asking, and points to the matching chapter of the built-in documentation. It sees no content and changes nothing. It uses the same access as the page assistant; when the AI features are off, the page says what to do.

Every signed-in account can ask, as before. Every question costs the provider's usage, so each person can ask up to 50 questions a day. With each question only the sections of the reference that match it are sent, not the whole reference.

## For agents outside the admin

To let an external agent such as Claude or Cursor work on your content, use the [MCP server](mcp.md).
