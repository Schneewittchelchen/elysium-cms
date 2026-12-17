---
title: Roles and permissions
description: Users, built-in and custom roles, page areas, API tokens and sign-in protection – who may do what in Elysium CMS, and where.
updated: 2026-12-11
---

## How access works

Permissions belong to **roles**, and people get roles. A person can have several roles; their permissions add up. A role can also be limited to parts of the page tree, its **page area**. The server checks permissions on every request – hiding a button in the admin is never the only protection.

You manage people under **Users** and roles under **Users → Roles**. Seeing **Users** needs the permission "Manage users"; seeing **Roles** needs "Manage roles".

## Built-in roles

A fresh installation has three roles:

| Role | Permissions |
| --- | --- |
| Administrator | Everything (`*`). This role cannot be changed or deleted. |
| Redaktion (editors) | View, create, edit, publish and delete pages; create, edit and publish records; view and manage media; view statistics |
| Autor (authors) | View, create and edit pages; create and edit records; view and manage media – no publishing, no deleting |

The two roles besides Administrator are created with German names. Rename them or change their permissions as you like.

## Permissions

Custom roles are built from single permissions. When you edit a role, the dialog shows one row per group with how much is allowed ("All", "None" or "3 of 9"); click a row to switch single permissions.

| Permission | Key | Allows |
| --- | --- | --- |
| View pages | `pages.view` | See pages, records, templates, publications, quality check and trash |
| Create pages | `pages.create` | Create pages |
| Edit pages & content | `pages.edit` | Change content, properties and translations |
| Publish pages | `pages.publish` | Put pages live, unpublish them, edit global blocks, change environments, change the address of folders and of pages with published subpages |
| Delete pages | `pages.delete` | Move pages to the trash |
| Create, edit & delete records | `records.edit` | Work on records |
| Publish records | `records.publish` | Put records live; delete or unpublish published records |
| Manage content types | `contentTypes.manage` | **Building blocks → Content types** |
| Manage redirects | `redirects.manage` | **Redirects** |
| View statistics | `stats.view` | **Statistics** and the visitor widgets on the overview |
| View media | `media.view` | See files in **Media** |
| Upload & delete media | `media.manage` | Upload, edit and delete files |
| Manage users | `users.manage` | **Users** |
| Manage roles | `roles.manage` | **Roles** |
| Manage API tokens | `tokens.manage` | **Settings → API access** |
| Manage extensions | `extensions.manage` | **Settings → Extensions** and **Settings → AI** |
| Change settings | `settings.manage` | **Settings → General**, **Email**, **Update**, webhooks |
| View activity log | `audit.view` | **Activity** |

Extensions add their own permissions, named `ext.<extension>.<key>`. The bundled ones add "Create and revise pages with AI" (`ext.ai-pages.generate`), "Ask the help assistant" (`ext.ai-pages.help` – the bundled roles have it, and every role that existed before 0.9 got it once with the update; untick it per role to switch the assistant off), "View and delete form submissions" (`ext.forms.view`) and "View reading-time statistics" (`ext.reading-time.stats`). They appear in the role dialog once the extension is installed.

Without "Manage content types", **Building blocks** only shows templates and global blocks.

## Page areas

A role can be limited to subtrees of the page tree, for example "the careers team works only below `/careers`". When a role has page permissions, the last row of the role dialog is the **Page area**.

A person is limited only if every role that gives them page permissions has a page area; their area is then the combination of these areas. For people who are limited:

- The page tree shows only their areas. The quality check, comments, redirects and the lists on the overview only cover pages from their areas.
- Their own redirects can only point to a page in their areas, never to a free address (such as another website).
- They cannot change the home page and cannot create Preview tokens. Their Agent tokens carry the same limit.
- Templates they save from their area are visible only to themselves, to unrestricted people and to others whose area contains the source page.
- Global blocks that only stand on unpublished pages outside their area are locked for them.
- They can restore a page from the trash only into their area.

New areas must point to existing pages. If the start page of an area is in the trash, the role stays limited to it (its people then see nothing there) until the page is restored.

## Who may assign what

Elysium CMS prevents people from giving themselves or others more than they have:

- Nobody can grant permissions they do not have themselves.
- A person with a page area cannot give anyone – including themselves – a role with a larger area, and cannot manage accounts with a larger area. They can change a role only if they could edit everyone who has it.
- The last active administrator cannot be deleted, deactivated or demoted. Invited people who have not accepted yet do not count as active administrators.
- You cannot deactivate or delete your own account. You change your own password, email address and sign-in protection under **My account**, with your current password.

## Users

Under **Users** you create, edit, deactivate and delete accounts. Each account has a name, email address, roles, an **Interface language** and an active flag. A deactivated account cannot sign in, and its Agent and Preview tokens stop working.

When email is set up, you can invite people instead of choosing a password for them, and send someone a reset link from the menu (⋯) of the user list. The details are in [Email](email.md).

Under **Activity** you see who did what and when, including sign-ins, locked accounts and every action made through an Agent token.

## API tokens

Tokens give programs access without a session. Create them under **Settings → API access** with **New token**. Send them as a header:

```bash
curl -H "Authorization: Bearer mdt_…" "https://cms.example.com/page/contact?preview=1"
```

| Type | For |
| --- | --- |
| **Delivery** | Fetching published content when delivery is not public |
| **Preview** | Like Delivery, plus drafts with `?preview=1` |
| **Agent** | AI agents that read and edit content through the [MCP server](mcp.md) |
| **Agent · read only** | AI agents that only read through MCP |

- Creating a token asks for your current password. The token is shown once; only a hash is stored.
- A token can expire after 30, 90 or 365 days, or never.
- Administrators see and revoke all tokens. Others with "Manage API tokens" see and revoke only their own.
- Published pages are public by default. To require a Delivery token for every request, turn off **Publicly available** under **Settings → General** (section *Delivery*).

### Preview tokens

A Preview token needs the permission "View pages" and an account without a page area. It shows drafts only as long as the account that created it is active, may view pages and has no page area.

### Agent tokens

An Agent token acts as the account that created it, with that account's current permissions and page area. If the account loses a permission, the agent loses it at the same moment. If the account is deactivated or deleted, the token stops working.

### When tokens are revoked

A person's **Agent and Preview tokens** are revoked when:

- they change their password under **My account**,
- an administrator sets a new password for them, or `npm run cli -- reset-password` runs,
- their sign-in protection is reset (**Reset login protection** in the user list, or `npm run cli -- reset-2fa`),
- they turn on the authenticator app or remove a passkey,
- they set a new password through a link from an email.

**Delivery tokens stay.** They only show published content and usually sit inside the website; revoking them would take the website offline. If you suspect misuse, revoke them by hand and create new ones. A website that shows drafts needs a new Preview token after a revocation. Other account changes (name, roles, language) leave all tokens alone.

## Sign-in protection

Under **My account** each person can add a second step to their sign-in. Both are optional:

- **Authenticator app:** after the password, Elysium CMS asks for a six-digit code. Setting it up shows ten **Recovery codes**, once.
- **Passkeys:** **Sign in with passkey** uses a fingerprint, face or device PIN instead of password and code. Passkeys need HTTPS (or `localhost`) and a domain name. Behind a reverse proxy, set `ELYSIUM_PUBLIC_URL`, because the passkey is bound to that address.

Turning either on or off and creating new recovery codes require the current password. If someone loses their device, an administrator chooses **Reset login protection** in the user list, or you run `npm run cli -- reset-2fa`.

### Lockout

Five wrong passwords pause only the sender (an IPv4 address or IPv6 /64 network) for 15 minutes; the account itself stays usable from elsewhere. Twenty failures from the same IPv6 /48 pause that /48. Only 50 failures within 15 minutes from at least 10 different networks lock the account for everyone. An administrator lifts a lock with **Unlock** in the user list; `npm run cli -- reset-password` resets a password and lifts the lock from the terminal.

Sessions end after 12 hours without activity and after 7 days at the latest. More about the built-in protection is on the [Security](security.md) page.
