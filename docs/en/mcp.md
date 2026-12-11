---
title: MCP server
description: Connect Claude, Cursor or your own AI agent to Elysium CMS through the built-in MCP server, with the permissions of the token's user.
updated: 2026-12-11
---

## What it does

Elysium CMS has a built-in server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). Through it, an AI agent – Claude, Cursor or one you write yourself – reads and edits pages, elements, records, alt texts and translations. Every call goes through the same checks as the admin.

## Connect an agent

1. Under **Settings → API access**, create a **New token** of the type **Agent**, or **Agent · read only** for an agent that should only read. Copy the token; it is shown once.
2. Add Elysium CMS to your agent as an MCP server of the type "HTTP", with the address `https://cms.example.com/api/mcp` and the header `Authorization: Bearer mdt_…`.

In Claude Code that is one command:

```bash
claude mcp add --transport http elysium https://cms.example.com/api/mcp \
  --header "Authorization: Bearer mdt_…"
```

Other programs take the same two values: the address and the header. The token dialog in the admin shows the command with your address after you create the token.

## The endpoint

| | |
| --- | --- |
| Address | `POST /api/mcp` |
| Transport | Streamable HTTP without sessions – each request is answered on its own. `GET` and `DELETE` answer `405`. |
| Authentication | `Authorization: Bearer mdt_…` with an Agent token. Other token types are refused with `401`. |
| Messages | JSON-RPC 2.0, single messages or batches of up to 50 |
| Methods | `initialize`, `ping`, `tools/list`, `tools/call` |
| Limit | 240 requests per minute |

Requests from web pages on other addresses are refused: if a request carries an `Origin` header, its host must be the CMS itself.

You can try the endpoint with `curl`:

```bash
curl -X POST https://cms.example.com/api/mcp \
  -H "Authorization: Bearer mdt_…" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

When an agent connects, the server sends short instructions along: read `list_pages` and `list_content_types` first, changes land in the working copy, and publish only when asked.

## Tools

There are 27 tools. A read-only token only sees and can only call the reading tools.

| Group | Tools |
| --- | --- |
| Read | `site_info`, `list_pages`, `get_page`, `list_content_types`, `search`, `list_records`, `get_record`, `list_media`, `get_page_translation` |
| Pages | `create_page`, `update_page`, `move_page`, `publish_page`, `unpublish_page`, `delete_page` |
| Elements | `add_element`, `update_element`, `move_element`, `delete_element` |
| Records | `create_record`, `update_record`, `publish_record`, `unpublish_record`, `delete_record` |
| Media and languages | `update_media`, `set_page_translation`, `set_element_translation` |

Some details:

- `site_info` returns the site name, the languages (the first is the default language) and the websites.
- `create_page` creates a page, folder or link as a draft. `update_page` changes title, slug, SEO details or the navigation flag; on a published page that takes effect at once and needs the permission to publish.
- `add_element` takes the key of a content type of the kind *element*; `create_record` one of the kind *record*. The `data` must match the type's fields, which `list_content_types` describes.
- `update_element` and `update_record` replace the field values – send every field that should stay.
- `update_media` sets the alt text of a file.
- `set_page_translation` without `status` (or without `meta`) keeps the current state: a published translation stays online when the agent only corrects its title. `status: "draft"` takes it offline; `status: "published"` puts it live and needs the permission to publish.
- `unpublish_page`, `delete_page`, `delete_element`, `unpublish_record` and `delete_record` are marked as destructive, so clients can ask before running them.

A refused call returns the reason as text, for example a missing permission or an invalid field.

## What an agent may do

An Agent token acts **as the account that created it**:

- It has that account's current permissions and page area – no more. If the account loses a permission, the agent loses it at the same moment. If the account is deactivated or deleted, the token stops working.
- Each tool calls the same internal route as the admin, so the same rules apply. Changes go to the working copy and are live only after `publish_page`. Deleted pages and records go to the trash.
- Users, roles, tokens and settings are out of reach for agents.
- Every action appears under **Activity** with the note that it was made through an Agent token.
- Agent tokens are revoked when the person changes their password, turns on the authenticator app, removes a passkey, or has their password or sign-in protection reset. See [Roles and permissions](roles-and-permissions.md#when-tokens-are-revoked).

> **Tip:** Create a separate account for an agent and give it a role with only the permissions it needs, for example limited to one page area. The agent's token then carries exactly these limits.

## The assistant in the admin

For editors who want AI help without connecting an external agent, the page assistant works inside the admin. See [AI assistant](ai-assistant.md).
