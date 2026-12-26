---
title: Forms
description: Build contact and inquiry forms in the admin, place them on pages, and receive submissions in the admin, by email or at a URL.
updated: 2026-12-17
---

## What you get

The bundled extension `forms` lets editors build forms – contact, inquiry, callback – without a developer. A form is placed on a page with the element "Formular" (form). Visitors' submissions arrive in the admin, and on request by email or as JSON at another service. Elysium CMS checks every submission on the server and keeps spam out without a captcha.

Turn it on under **Settings → Extensions → Installed**. The installer also offers to turn it on.

## Build a form

After switching it on, the menu has a new item **Forms** with two tabs: one with your forms and one with the submissions.

1. In the forms tab, click the button for a new form.
2. Enter a **name** – it identifies the form in the page element and in submissions.
3. Add up to 20 **fields**. Each has a label, a kind and a "required" switch. The kinds are: single line, email address, phone number, multi-line and checkbox (for example for consent).
4. Optionally set the **button text** and the **message after sending**.
5. **Publish** the form. As with records, only the published version counts.

The forms list shows each form with its number of fields, the pages it is used on and its state: *Live*, *Draft*, or live with unpublished changes.

> **Note:** The screens inside the **Forms** area are not translated yet and appear in German in every interface language. The tabs are called *Formulare* (forms) and *Einsendungen* (submissions).

## Place it on a page

In the page editor, add the element **Formular** (in the group "Marketing"). It has a headline, an introduction (rich text) and the choice of the form. One form can stand on several pages; changes to it apply everywhere once they are published.

- A page whose form is not published yet cannot be published. The message names the form.
- A form that is still used on a page – in the working copy or live – cannot be deleted or unpublished. The message names the pages.
- Put the form directly on the page, not inside columns.

## What the page delivers

The element type is `formular`. Besides `headline`, `text` (the introduction) and `form` (the chosen form as a resolved record), the element carries the fields of the published form at the top of its data, so your website can render it directly (shortened):

```json
{
  "id": 42,
  "type": "formular",
  "data": {
    "headline": "Write to us",
    "text": { "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "We reply within two days." }] }] },
    "intro": "We reply within two days.",
    "form": { "id": 3, "type": "formular-vorlage", "title": "Contact", "data": { "…": "…" } },
    "fields": [
      { "label": "Name", "type": "text", "required": true },
      { "label": "Email", "type": "email", "required": true },
      { "label": "Message", "type": "textarea", "required": false },
      { "label": "I agree to the privacy policy", "type": "checkbox", "required": true }
    ],
    "submitLabel": "Send",
    "success": "Thank you!"
  }
}
```

- `text` is the introduction as [rich text](content-model.md), or `null`. `intro` is the same introduction as plain text, for websites built for 0.9 or earlier. Both are always delivered, also for pages published before 0.9.1.
- `type` of a field is `text`, `email`, `tel`, `textarea` or `checkbox`.
- If no form is chosen, or the chosen one is not published, `fields` is empty and submitting answers `404`. In the preview, the draft of the form counts.
- Forms are only delivered through pages: there is no list at `/api/delivery/records/formular-vorlage`, no single fetch and no search result.

The [website starters](starters.md) already contain a component for this element.

## Submit from your website

Send the answers in the order of the fields to the ID of the form **element**:

```http
POST /api/ext/forms/submit/42
Content-Type: application/json

{ "values": ["Ada Lovelace", "ada@example.com", "Please call me back.", true], "website": "", "elapsedMs": 8200, "lang": "en" }
```

| Field | Meaning |
| --- | --- |
| `values` | The answers, in the order of `fields`. Text as strings; checkboxes as `true` (also `"true"` or `"on"`). |
| `website` | A field people never see. Render it hidden and leave it empty. |
| `elapsedMs` | Milliseconds from showing the form to sending it. Required. |
| `lang` | The language of the page the form is on (`page.lang` from the delivery API). Recommended on multilingual sites. |

With `lang`, the form of the published translation counts – a translation can choose a different form. Without `lang`, with an unknown language or without a published translation, the form of the default language counts.

`lang` also sets the language of the answers: German for `de` (also `de-AT` and the like), English for every other language. Without `lang`, the site's default language decides.

In plain JavaScript:

```js
const startedAt = Date.now(); // when the form is shown

async function send(elementId, values, website, lang) {
  const res = await fetch(`https://cms.example.com/api/ext/forms/submit/${elementId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values, website, elapsedMs: Date.now() - startedAt, lang }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
```

The starters do the same with `submitForm(config, elementId, { values, website, elapsedMs, lang })` from `elysium/core.ts`. It returns `{ ok: true, message }` or `{ ok: false, message, fields }`.

### Responses

| Status | Body | When |
| --- | --- | --- |
| `200` | `{ "ok": true, "message": "<success message>" }` | Accepted |
| `422` | `{ "error": "INVALID_FIELDS", "message": "…", "fields": { "1": "…" } }` | A field is invalid. The keys of `fields` are the positions of the fields (0 = first). |
| `422` | `{ "error": "EMPTY", "message": "…" }` | Nothing was filled in |
| `400` | `{ "error": "BAD_REQUEST", "message": "…" }` | `elapsedMs` is missing |
| `401` | `{ "error": "TOKEN_REQUIRED", "message": "…" }` | Delivery is not public and the request has no API token – see [Sites without public delivery](#sites-without-public-delivery) |
| `404` | `{ "error": "NOT_FOUND", "message": "…" }` | No such form element, or it is not public: hidden, outside its period, on an unpublished page, or its form is not published |
| `429` | `{ "error": "RATE_LIMITED", "message": "…" }` | More than 6 attempts per minute, or more than 20 accepted submissions per hour, from the same sender |
| `429` | `{ "error": "TOO_MANY_SUBMISSIONS", "message": "…" }` | The form has had 100 submissions in the last hour, or all forms together 500 (suspected spam does not count) |

The messages come from the server, in German or English (see `lang` above), and are written for visitors. Show `fields` next to the matching inputs and `message` above the form. Both `429` answers carry a `Retry-After` header.

### What the server checks

- Required fields, the form of email addresses and lengths (single line 300, email 200, phone 60, multi-line 5,000 characters) – against the published form. Checks in the browser are only for convenience.
- Submissions are accepted only for forms on published, publicly visible pages. In a global block, the form of the block counts, as in delivery.

## Spam protection

No captcha. These things keep automated submissions out:

- **Hidden field:** if `website` is filled in, Elysium CMS answers as if all went well and stores nothing.
- **Minimum time:** if `elapsedMs` is below 1.5 seconds, the same happens. If `elapsedMs` is missing completely, the answer is `400`, so a website that forgets it notices.
- **Rate limits per sender:** at most 6 attempts per minute (failed ones included) and 20 accepted submissions per hour – enough for many visitors behind one address (an office, the Wi-Fi at an event), while a single sender cannot use up the limit of a form for everybody else. Because one IPv6 connection often has many networks, a whole /48 network may send 60 per hour.
- **Limits per hour:** at most 100 submissions per form and 500 for all forms together, so that real rushes such as event sign-ups still get through. Submissions marked as suspected spam do not count. Above that, visitors get a friendly "please try again in an hour". These limits only bite during a flood from many senders. They need no setting.
- **At most 5,000 stored submissions:** above that, new ones replace old ones. A day with unusually many submissions (more than 200) gives way first, so a flood pushes out itself and not the messages of the days before; otherwise the oldest are deleted. Suspected spam is counted separately (at most 500), so it never pushes out genuine submissions.
- **Suspected spam:** a submission with link markup (`<a href…>`, `[url]`) or three or more links is stored but marked *Spamverdacht* (suspected spam). It sends no email, so advertising cannot use up the hourly email limit, and it does not count as new.

## Submissions in the admin

The submissions tab of **Forms** lists date, form and sender. The sender is the first answer that is an email address; without one, the name. The content of a submission is not shown in the table: click a row to open it with all answers and the page – it then counts as read. In the row or the window you can mark it as new again or delete it. The tab shows the number of new submissions, and the area opens there when there are new ones. A **Form submissions** widget for the overview shows how many are new.

The list shows 50 submissions per page, newest first, with buttons for the previous and next page below it. Below the list, **Alle löschen** (delete all) and – if there are any – **Spamverdacht löschen** (delete suspected spam) remove many submissions at once after a confirmation. People with a page area delete only the submissions from their own pages.

A submission stores only the answers and the page – no IP address.

## Notifications

### By email

Elysium CMS can send each submission by email. Email sending must be set up and switched on under **Settings → Email** – see [Email](email.md). Otherwise the forms area shows that sending is off.

- **For all forms:** in the extension's settings (**Settings → Extensions → Installed**), enter one or more addresses in **Email submissions to**, separated by commas (at most 5). Invalid addresses are skipped and logged.
- **Per form:** in the forms tab, below the list, each form can have its own recipients (same rules; invalid addresses are refused on saving). Then its submissions go only there; when empty, the addresses from the settings apply.

The recipients are deliberately not part of the form itself: people who may edit forms cannot redirect submissions to themselves. Per-form recipients are maintained only by people with the permission "View and delete form submissions" who may work in the whole page tree.

The email has the subject "New submission: <form> – <page>" (in the recipient's language), lists every field as "Label: value" and has a button to the submissions in the admin. It is written in the language of the account with that address, otherwise in the site's default language, otherwise in English; recipients with different languages get one email per language. If the form has an email field, **Reply** goes straight to the person who filled it in. At most 60 emails per hour are sent; above that, or if the mail server fails, no email goes out – the submission is **always stored** in the admin. Submissions marked as suspected spam send no email.

### By webhook URL

In the extension's settings, **Notify on every submission (address)** takes a URL. Elysium CMS then sends each submission there as JSON – for example to a service that turns it into a chat message:

```json
{ "event": "form:submitted", "sentAt": "2026-12-11T09:30:00.000Z",
  "data": { "id": 17, "form": "Contact", "page": "Contact", "fields": [{ "label": "Name", "value": "Ada Lovelace" }], "spam": false } }
```

`spam` is `true` for submissions marked as suspected spam, so the receiving service can skip them. The request follows the rules for outgoing requests: no redirects and, in production, no internal addresses. If it fails, the error is logged and the submission is still stored.

Such addresses often contain the key of the service. The admin therefore treats the address like a password: once saved, it shows only dots, and the extension list shows the settings only to people who also hold the extension's own permission ("View and delete form submissions").

## Sites without public delivery

If **Publicly available** under **Settings → Delivery** is off, every delivery request needs an API token. Forms follow the same rule: a submission needs an API token too (`Authorization: Bearer …`, any token the delivery API accepts), for example when your website's server passes the submission on. Without a token the answer is `401 TOKEN_REQUIRED`, and the submissions tab says why nothing arrives.

If visitors send the form straight from the browser – where no token may be – switch on **Einsendungen ohne API-Token annehmen** (accept submissions without an API token) in the extension's settings. All other protections stay.

**After the update from 0.8:** up to 0.8, forms took submissions without a token even when delivery was not public. So that nothing stops working, sites that update with delivery not public get this setting switched on automatically. The submissions tab then shows a short note; if your website sends its forms through its own server with a token, switch the setting off to accept only submissions with a token. New installations start with the setting off.

## Retention

Submissions are deleted automatically after 180 days. Change this under **Keep submissions (days)** in the extension's settings (1 to 3650). A daily task does the cleanup; it appears under **Installed** and can be run by hand.

## Permissions

| Who | May |
| --- | --- |
| People with "View pages" | See the forms tab |
| People with "Create, edit & delete records" | Create and edit forms |
| People with "View and delete form submissions" | See and delete submissions – with a page area, only those from their own pages |

Forms are records and therefore not bound to page areas: whoever may edit records can also change a form that is used on pages outside their area.

## Forms from version 1.x

Before version 2 of the extension, the fields stood directly in the element. Such elements are converted automatically on start: each becomes a form in the **Forms** area, and the element then chooses it. Nothing new goes live through the conversion. An element that cannot be converted keeps its own fields, is delivered with them and keeps accepting submissions.
