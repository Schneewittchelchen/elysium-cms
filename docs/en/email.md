---
title: Email
description: Set up sending email for password resets, invitations and form notifications – with a sending service, your own SMTP server or environment variables.
updated: 2026-12-11
---

Elysium CMS sends email for four things:

- **Forgot password?** on the sign-in page.
- **Invitations:** a new user gets a link and chooses their own password, so you never have to pass one on.
- **Reset links from an admin:** in the user list, menu ⋯ → **Send reset link**.
- **Form submissions,** with the **forms** extension; see [Forms](forms.md).

Without email set up, or with sending switched off, everything works as before: the sign-in page shows no "Forgot password?" link, new users are created with a password, the ⋯ menu in the user list offers no emails, and form submissions are only in the admin.

## Set it up in the admin

Open **Settings → Email**.

The easiest way is a sending service. Choose **Resend**, **Brevo** or **Mailjet** as **Provider**, paste its key and set the sender address. Server, port and encryption are filled in for you. All three have a free plan that is usually enough for a CMS. While the key is missing, the tab shows the steps:

1. Create an account with the service.
2. Confirm your domain there. The service shows which DNS entries you need.
3. Copy the key into the tab:
   - **Resend:** an **API key**.
   - **Brevo:** the **SMTP login** and an **SMTP key** (in Brevo's settings under "SMTP & API").
   - **Mailjet:** the **API key** and the **Secret key**.

The sender address must belong to the confirmed domain; otherwise the test email reports that the provider rejects the sender address. For a first try, Resend accepts the sender `onboarding@resend.dev`, but such mails only reach the address of your own Resend account.

If you already have a mail server, choose **Your own mail server** and enter its values. Any provider with SMTP works, for example Google Workspace, Microsoft 365, Mailgun or Postmark. Gmail and Google Workspace usually need an app password.

| Field | Meaning |
| --- | --- |
| **Provider** | Resend, Brevo, Mailjet or **Your own mail server** |
| **Outgoing mail server (SMTP)**, **Port** | Only for your own mail server, e.g. `smtp.example.com` and `587` |
| **Encryption** | Only for your own mail server: **STARTTLS** (usually port 587), **TLS** (usually 465) or **None (local only)** |
| **Username**, **Password** | Only for your own mail server. Leave both empty if the server needs no sign-in. A username needs a password |
| **Sender address**, **Sender name** | How the emails appear in the inbox. Without a name, only the address is shown |
| **Address for links** | Where the links in emails lead, e.g. `https://cms.example.com`; see [Address for links](#address-for-links) |

Elysium CMS stores a sending service the same way as your own mail server (`smtp.resend.com`, `smtp-relay.brevo.com` or `in-v3.mailjet.com`, port 587, STARTTLS); the tab recognises the service by its server.

The password is never shown and never returned by the API; the tab only says that one is saved. Leave the field empty to keep it. If you change the server, enter the password again – a saved password only applies to the server it was entered for.

### Send a test email

**Send me a test email** sends a mail to your own address with the saved values; unsaved changes are saved first. The mail also names the address links in emails lead to. If sending fails, the message names the cause – sign-in failed, server not reachable, invalid certificate, no STARTTLS – together with the answer of the mail server. The original error is in the server log.

To try email on your own computer, [Mailpit](https://mailpit.axllent.org) catches every mail: port `1025`, encryption **None (local only)**.

### Turn sending off

The **Send emails** switch at the top of the tab turns all sending off without losing the settings. It saves immediately. Use it, for example, on a staging copy with real accounts that must not email real people.

While it is off, Elysium CMS sends no emails at all: no "Forgot password?", no invitations, no links from the user list, no mails from extensions such as forms. Links that were already sent keep working, because redeeming them needs no email. The test email still goes out, so you can check everything before you turn sending on. The switch also applies when the values come from environment variables.

### Status line

The line at the top of the tab tells you where you stand:

| Status | Meaning |
| --- | --- |
| **Set up** | Ready, and sending is on |
| **Set via environment variables** | Ready, with values from the environment |
| **Turned off** | Ready, but **Send emails** is off |
| **Not set up yet** | Nothing saved |
| **Not set up – missing: …** | Names what is missing |
| **Set via environment variables – missing: …** | Names the missing variables |

"Set up" means: server, sender address and address for links are known, a username has a password, and the connection is allowed (unencrypted only to a local server). Only then – and with sending on – does `GET /api/meta` report `"mail": true`. Whether mails really arrive only the test email shows.

### Who may change it

- With the permission **Change settings**, people can open the tab, use the **Send emails** switch and send a test email.
- Only an administrator can change the mail server and the address for links. Whoever controls them would also receive the reset emails for other people's accounts.

## Configure with environment variables

Instead of the admin, you can set the mail server in the environment (Docker, `.env`):

```bash
ELYSIUM_SMTP_HOST=smtp.example.com
ELYSIUM_SMTP_PORT=587
ELYSIUM_SMTP_SECURE=starttls          # starttls, tls or none
ELYSIUM_SMTP_USER=cms@example.com
ELYSIUM_SMTP_PASSWORD=…
ELYSIUM_MAIL_FROM="Elysium <cms@example.com>"
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `ELYSIUM_SMTP_HOST` | – | Outgoing mail server. Once set, all mail server values come from the environment |
| `ELYSIUM_SMTP_PORT` | `587` (`465` with `tls`, `25` with `none`) | Port |
| `ELYSIUM_SMTP_SECURE` | `tls` on port 465, otherwise `starttls` | `starttls`, `tls` or `none` |
| `ELYSIUM_SMTP_USER` | – | Username; leave it out if the server needs no sign-in |
| `ELYSIUM_SMTP_PASSWORD` | – | Password |
| `ELYSIUM_MAIL_FROM` | – | Sender: `cms@example.com` or `Elysium <cms@example.com>`. Required, otherwise email counts as not set up |

- **All or nothing:** once `ELYSIUM_SMTP_HOST` is set, every mail server value and the sender come from the environment, and the fields in the admin no longer apply. There is no mixing field by field. The tab shows the values read-only, never the password.
- The **Address for links** stays editable in the tab unless `ELYSIUM_PUBLIC_URL` is set.
- An unknown value for `ELYSIUM_SMTP_SECURE` counts as if it were not set, so it never becomes "unencrypted".

## Encryption

Use STARTTLS (usually port 587) or TLS (usually 465). Unencrypted connections are allowed only to a mail server on the same machine or network: `localhost`, `127.0.0.1`, `::1` or a name without a dot, such as a Docker service called `mailpit`. Otherwise passwords and links would travel the network in plain text. This also applies to environment variables: `ELYSIUM_SMTP_SECURE=none` with another server counts as not set up, and the status line says why.

Elysium CMS also never connects to an IP address of internal services of the server, such as a cloud provider's metadata service. Mail servers on the same machine or in your internal network are allowed.

## Address for links

Links in emails lead to `<address>/admin/reset#token=…` and `<address>/admin/invite#token=…`. The token sits after the `#`, so the browser never sends it to the server or a proxy, and it does not end up in their logs. Links from emails sent by earlier versions (`?token=…`) keep working until they expire. The address is `ELYSIUM_PUBLIC_URL` if set, otherwise the **Address for links** saved in the tab. The tab suggests the address it is currently open at. Without an address, email counts as not set up.

The address never comes from the incoming request. Otherwise someone could trigger "Forgot password?" with a forged host name and redirect the link, token included, to their own domain.

If the address points to `localhost` or `127.0.0.1` while you use the admin at another address, the tab warns you: such links only work on the server itself. This mostly affects Docker – the bundled `docker-compose.yml` sets `ELYSIUM_PUBLIC_URL: http://localhost:4000`, so change it before you send mail.

## What the emails do

### Forgot password

- The "Forgot password?" link under the password field appears only when email is set up and switched on.
- The page always shows the same sentence, whether the account exists or not. A mail goes out only to existing, active accounts.
- The link is valid for **1 hour** and works **once**. Only the newest reset link of a person counts.
- Setting a new password lifts lockouts, ends all of that person's sessions and revokes their agent and preview tokens. The person is not signed in automatically.
- The authenticator app is still asked for at the next sign-in. Accounts with a passkey confirm the reset with one of them; see [Security](security.md).

### Invitations

- When you create a user under **Users**, choose **Invite by email** (preselected when email is available) or **Set password**.
- The invitation link is valid for **7 days**. Until the person accepts, they cannot sign in; the user list shows **Invited** or **Invitation expired**.
- **Resend invitation** in the ⋯ menu sends a new link; the old one stops working once the new mail is out. If sending fails when you create the user, the account stays and you can resend.

### Reset link from an admin

In the ⋯ menu of a person, **Send reset link** sends the same email as "Forgot password?" (1 hour, once). It needs the permission **Manage users**. It is not offered for your own account (change your password in your profile) or for invited people (resend the invitation instead).

### Form submissions

The **forms** extension mails each submission to the addresses in its settings or of the form, with a button to the submissions in the admin. The submission is always saved, even if the mail cannot be sent. Details are in [Forms](forms.md).

## Languages

Emails come in the eight languages of the admin interface (German, English, French, Spanish, Italian, Dutch, Chinese, Japanese):

| Email | Language |
| --- | --- |
| Forgot password, reset link from an admin | The interface language of the person, otherwise German |
| Invitation | The language chosen for the new user, otherwise that of the inviting admin |
| Test email | Your own interface language |
| Mails from extensions (forms) | The language of the account with that address, otherwise the default language of the website if it is one of these, otherwise English |

## Limits and timeouts

| What | Limit |
| --- | --- |
| Connecting to the mail server | 10 seconds |
| Sending a mail | 20 seconds |
| "Forgot password?" per network (IPv4 address or IPv6 /64) | 5 requests in 15 minutes |
| "Forgot password?" mails per account | 1 in 5 minutes, 5 per day; further requests are dropped silently |
| **Send reset link** and **Resend invitation** | 10 requests per minute |
| Test email | 5 per minute |
| Mails per extension | 60 per hour, at most 10 recipients per mail |

The counters per account are kept in memory; a restart resets them. Someone else can use up the limit of an account by requesting links for its address. The last link sent still works for its hour, and an admin can always send a reset link – that limit does not apply there.

During the trial run of an [update](updating.md), no emails are sent.

The **Activity** log records changes to the email settings, test emails, invitations and reset links from admins, passwords set through a link, and every mail that could not be sent, with the reason.
