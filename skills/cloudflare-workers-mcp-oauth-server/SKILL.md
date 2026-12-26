---
name: cloudflare-workers-mcp-oauth-server
description: Let AI agents (Claude, ChatGPT, Codex, Gemini CLI) into an existing Cloudflare Workers app through a remote MCP server at /mcp, with the same Worker as its OAuth 2.1 authorization server (@cloudflare/workers-oauth-provider 1.x, @modelcontextprotocol/server 2.x, Workers KV, no Durable Objects). The app keeps its own login and the signed-in person ticks scopes on a consent page. Use when building or reviewing an MCP server or an OAuth provider on Workers, when a PAT is too broad for an agent, when an access token still works after its grant was revoked, when anonymous requests to the token endpoint can spend the KV free tier, when a client fails at discovery or says "does not support dynamic client registration", when /.well-known returns index.html, when CSP form-action or COOP breaks the consent page, or when `claude mcp login` ends on a localhost page that refuses to connect. Not for adding third-party MCP servers to your own coding agent.
license: MIT
compatibility: Designed for Claude Code and similar agents. Targets Cloudflare Workers with Hono 4, Workers KV and wrangler 4. Checked against @cloudflare/workers-oauth-provider 1.5.0 and @modelcontextprotocol/server 2.6.0 (MCP revision 2026-07-28); the templates also use zod 4, D1, React and Vitest 4. Needs an app with a sign-in that yields a user id (passkeys, OAuth, anything) and a page that can render the consent.
metadata:
  author: okayus
  version: "0.1.0"
---

# Remote MCP server and its OAuth 2.1 authorization server in one Worker

Get a Worker app that already has its own login to the state where **an AI agent reaches a chosen part of it, only as far as the signed-in person ticked on a consent page, and stops when they take it back**. The agent is given one thing, the app's `/mcp` URL.

Extracted from kokemusu (a private diary; ADR-0013, PR #95, in production since 2026-12-25). What is not confirmed yet is listed under [Unverified claims](#unverified-claims--confirm-while-implementing-then-write-back).

**The shape in one sentence**: `/mcp` answers a bare request with a 401 that points to `/.well-known`, the agent sends the person to the app's own `/authorize`, trades the code at `/oauth/token`, and calls tools with a token that opens `/mcp` and nothing else.

## Read the installed docs first

The OAuth library reached 1.0 on 2026-09-24 and the MCP SDK 2.0 on 2026-07-27, so older examples (including `McpAgent`, now deprecated) mislead. Take API details from:

- `node_modules/@cloudflare/workers-oauth-provider/docs/`: `authorization-server.md` (every option, client registration, scopes), `resource-servers.md`, `consent-page.md`, `mcp-discovery.md`, `advanced-configuration.md`, `migration-1.x.md`
- Cloudflare: [Authorization](https://developers.cloudflare.com/agents/model-context-protocol/protocol/authorization/), [createMcpHandler](https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/), [Securing MCP servers](https://developers.cloudflare.com/agents/model-context-protocol/guides/securing-mcp-server/)
- [MCP authorization spec 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)

This skill holds what they leave out: the choices for an app that already exists, and the places where the library does something its docs do not say.

## When to use this skill

- An AI agent should read, add or edit a person's data in an app you own, and today the only ways are a PAT or handing it a logged-in browser
- You review an MCP server on Workers that uses `@cloudflare/workers-oauth-provider`
- Symptoms:
  - a token keeps working after the grant was revoked → [trap 2](#2-revoking-a-grant-can-leave-its-newest-token-working)
  - unknown callers cause outbound fetches or KV writes → [trap 1](#1-the-token-endpoint-fetches-any-client_id-url-before-it-looks-at-the-code)
  - `/authorize` fails on its first request with a valid query → [trap 3](#3-parseauthrequest-takes-only-the-advertised-url)
  - the client finds the server but not the authorization server → [trap 5](#5-the-spa-fallback-answers-well-known-with-indexhtml)
  - "Allow" does nothing in Chrome, or the agent's popup never reports back → [trap 6](#6-csp-and-coop-on-the-consent-page)
  - "localhost refused to connect" after consenting → [references/connecting-agents.md](references/connecting-agents.md)

Do **not** use for:

- Your own CLI, Cron or sibling Worker calling your API: a PAT is one table and no consent page (`cloudflare-workers-pat-bearer-auth`)
- Tools over public data with nobody behind the request: `createMcpHandler` alone, no OAuth
- An MCP server whose users sign in with GitHub or Google: the library's `upstream-sign-in.md`; nothing here covers that leg
- Connecting your coding agent to other people's MCP servers: `cloudflare-mcp-claude-tooling`

## Decisions

| Question | Chosen | Instead of | Why |
|---|---|---|---|
| What the agent holds | an OAuth grant per agent, picked on a consent page | a PAT with a read scope | A PAT that reads everything ends up in plain text in an agent's config, usually without an expiry. ChatGPT cannot present one at all ([OpenAI docs](https://developers.openai.com/plugins/build/auth)) |
| Who signs the person in | the app's existing login | Cloudflare Access managed OAuth | Access puts a second login in front of the app's own, and its docs show no way to tick read, add and edit separately (2026-12). Choose Access when people already come in through it |
| Where the authorization server runs | in the app's Worker | a second Worker behind a Service Binding, the layout Cloudflare's docs build | The login page, the user table and the app's secrets are already here. Split when several MCP servers share one login |
| MCP runtime | the SDK's own stateless `createMcpHandler` | `McpAgent`, or the `agents` package's wrapper | No Durable Object and one dependency fewer. The `agents` wrapper also checks `Origin` and adds CORS; the SDK's handler does neither, so the route checks `Origin` itself |
| How agents register | Client ID Metadata Documents (CIMD), plus client IDs issued in the settings for agents that publish none | Dynamic Client Registration | DCR lets anyone write to KV, and MCP 2026-07-28 deprecates it |
| What a grant opens | `/mcp` | the REST API as well | One small surface to review, and no existing route changes |

## Deliverables (completion criteria)

- [ ] `wrangler.jsonc` has `"kv_namespaces": [{ "binding": "OAUTH_KV" }]` (the library's fixed name) and `"compatibility_flags": ["global_fetch_strictly_public"]`
- [ ] Both metadata documents answer 200, every other `/.well-known/*` answers 404, and there is no `registration_endpoint`
- [ ] `/oauth/token` sits behind the rate limit, a body limit and the token gate
- [ ] `/mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata="…"`, 403 to another site's `Origin`, and reads the grant and the user on every call
- [ ] An agent's token gets 401 on every `/api` route, and no PAT gained a scope
- [ ] Granting, listing and revoking are behind the session and the CSRF check; no token of any kind can grant
- [ ] The consent page shows the agent's name, its domain, the redirect host and the loopback warning, with nothing ticked
- [ ] The settings show the `/mcp` URL, the grants with a revoke button, and the issued client IDs
- [ ] Tools outside the grant are not registered; every input field has a description, held by a test
- [ ] Unit tests cover the token gate and revocation; one e2e walks consent → tool call → revocation ([references/testing-and-ops.md](references/testing-and-ops.md))
- [ ] The production smoke passes and one real agent has connected
- [ ] Every `UNVERIFIED:` bullet below was checked on the real app and written back

## Architecture in one screen

```
agent ─ POST /mcp, no token ─▶ 401 + resource_metadata
      ─ GET /.well-known/oauth-protected-resource/mcp, then /.well-known/oauth-authorization-server
      ─ opens a browser ─▶ /authorize?client_id=…            the app's page: login if needed, then consent
                             ├─ POST /api/grants/request     session + CSRF: who asks, for what
                             └─ POST /api/grants             session + CSRF: { redirectTo } → location.assign
      ─ POST /oauth/token ─▶ rate limit → body limit → token gate → library
      ─ POST /mcp, Bearer ─▶ rate limit → Origin → library + grant record + user row → tools of this grant

KV OAUTH_KV   grant:<user>:<grant>   token:<user>:<grant>:<sha256>   client:<id>   cimd:v2:<sha256>
```

`/mcp`, `/oauth/token` and `/.well-known/*` are mounted outside `/api`: they read no cookie, and the session, CSRF and PAT middleware must not see them. Code for all of it is in [references/server.md](references/server.md) and [references/consent-and-settings.md](references/consent-and-settings.md).

## Traps in the library (1.5.0, read in its source)

### 1. The token endpoint fetches any `client_id` URL before it looks at the code

With CIMD on, a `client_id` may be a URL. `parseTokenEndpointRequest` resolves the client first and checks the code or refresh token afterwards, so a `POST /oauth/token` from anybody, with any code, makes the Worker fetch the URL it names and store the document in KV (`cimd:v2:…`). A URL that answers with a redirect or 410 costs a KV delete instead. With a new URL each time, 1,000 requests use up the Free plan's daily writes, and after that no token can be refreshed; spent deletes block revoking.

`clientIdMetadataDocumentFallback: false` stops the writes but not the fetches or the deletes. The fix is a middleware in front of the endpoint that hashes the presented code or token, compares it with the grant's record, and lets it through only under the `client_id` it was issued to. An unknown token in a revocation request still gets 200 (RFC 7009 §2.2).

`parseAuthRequest`, `describeConsent` and `completeAuthorization` resolve the client too, so they belong behind the session check.

### 2. Revoking a grant can leave its newest token working

`validateToken` reads the token's own KV record and never the grant's. `revokeGrant` finds the tokens to delete with a KV `list`, which [can lag by up to 60 seconds](https://developers.cloudflare.com/kv/api/list-keys/): a token issued just before can be missing from it, and then works until it expires, an hour by default. The library's `resource-servers.md` says "revocation is immediate"; that holds for the tokens the list returned.

The fix is one more KV read per call: require `grant:<userId>:<grantId>` to exist, next to the user's own row. Other locations can still take 60 seconds or more to see the deletion, so say "within a minute or so" in the UI. KV has no compare-and-set either: a refresh that overlaps the revocation can write the grant back, so tell people to reopen the list later and look.

### 3. `parseAuthRequest()` takes only the advertised URL

It refuses a request that is not addressed to `${issuer}/authorize`. When the SPA renders `/authorize` and an API route does the parsing, send the query string to the API and rebuild the request there: `new Request(new URL("/authorize" + query, ORIGIN))`.

### 4. Clients are the server's, not a user's

`listClients()` and `deleteClient()` take no user, and `deleteClient()` revokes every user's grants for that client. In an app with more than one account, only an operator may reach the routes that issue and delete client IDs. Refuse a URL as the id to delete, for the same reason.

### Before upgrading the library

Traps 1 and 2 are closed by code that relies on KV key names, on the `<userId>:<grantId>:<secret>` form of codes and tokens, and on three hash fields of the grant record. The tests in [references/testing-and-ops.md](references/testing-and-ops.md) fail when one of them moves. If a move slips through, agents cannot connect or stay connected. The one quiet failure is an agent handing its own token back: it gets a 200 and the token lives on until it expires.

## Traps in the Worker around it

### 5. The SPA fallback answers `/.well-known/*` with `index.html`

Clients probe several well-known paths. An SPA catch-all returns HTML with status 200 for the ones you do not serve, such as `/.well-known/openid-configuration`. Add an explicit 404 for the rest of `/.well-known/*`.

### 6. CSP and COOP on the consent page

- `form-action 'self'` applies to the redirect after a form POST in Chrome, not in Firefox ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action)), so a classic consent form cannot send the person back to the agent. Send the decision with `fetch` and leave with `window.location.assign(redirectTo)`; the CSP stays as it is.
- Hono's `secureHeaders` sends `Cross-Origin-Opener-Policy: same-origin`, which separates `/authorize` from a page that opened it as a popup. Send `unsafe-none` on `/authorize` only, and keep `frame-ancestors 'none'` and `X-Frame-Options: DENY`.

### 7. KV on the Free plan

Reads are 100,000 a day; writes, deletes and lists are 1,000 a day each ([pricing](https://developers.cloudflare.com/kv/platform/pricing/)). A tool call takes two reads. A refresh takes two writes, one more when the client signs its request (ChatGPT) and one when the copy of its document is renewed. With one-hour tokens, an agent in constant use takes 50 to 100 writes a day. Opening the settings list takes two list operations: read it when the panel opens, not with the page. After a revoke or an issue, change the list on screen instead of reading it again, because KV keeps listing what is gone.

Grants are not in a D1 backup; if the namespace is lost, people connect again. Whoever can write to the namespace can forge a grant, so treat that permission like write access to the user table.

## Traps in the tools

Code and wording in [references/tools.md](references/tools.md).

- Register only the tools the grant covers. A tool that is registered and then refuses is still listed to the agent.
- Catch exceptions in the handler. The SDK passes `error.message` to the agent, and an ORM's message quotes the SQL and its parameters.
- An edit takes the `updatedAt` the agent last saw and changes nothing if the row moved on; without it an agent writes an old text over a newer one. Fields left out stay as they are.
- Build input schemas from the app's own zod schema and add `.describe()`. Copied limits drift.
- An add-only or edit-only grant must not leak through answers: return the id and `updatedAt`, not the content, and do not include the current content when refusing a stale edit.

Tell the owner, on the consent page and in the security notes: reading sends the text in the clear to the agent's provider, editing without version history is as good as deleting, and prompt injection cannot be stopped on this side. An agent that reads the app and the web can be talked into carrying one to the other; separate scopes only limit how much.

## Unverified claims — confirm while implementing, then write back

- UNVERIFIED: a real agent finishing the connection and calling a tool in production. Claude Code got through discovery, CIMD and consent, and the code came back to the browser (2026-12-25); the exchange that follows has only been seen in e2e.
- UNVERIFIED: `/mcp` within the Free plan's 10 ms of CPU per request. Look at the CPU time of `/mcp` invocations in Workers Logs; over the limit the client sees error 1102.
- UNVERIFIED: revocation across locations in production. The late-listed token is covered by a unit test with a stubbed `list`.
- UNVERIFIED: agents other than Claude Code. Their rows in the agents table come from the vendors' docs and published client documents, not from a connection.
- UNVERIFIED: that any hosted agent opens `/authorize` in a popup. The COOP exception is a precaution.
- UNVERIFIED: the templates as written here. They are the kokemusu code renamed and shortened, with the edit rewritten from Drizzle to plain SQL. They were type-checked against the versions above and the edit's SQL was run on SQLite, but their tests have not been run. The original passes its unit tests and e2e.

## Scope boundary — what this skill does NOT cover

- The login itself: `cloudflare-workers-passkey-auth`, or any other that yields a user id
- PATs for your own CLI and Workers: `cloudflare-workers-pat-bearer-auth`
- The rate-limit binding used in front of `/mcp` and `/oauth/token`: `cloudflare-workers-bot-scan-defense`
- MCP resources, prompts, elicitation and subscriptions; enterprise-managed authorization; token exchange
- Listing the server in a vendor's directory

## References

- [references/server.md](references/server.md) — `wrangler.jsonc`, the authorization server, the token gate, the `/mcp` route, mounting
- [references/consent-and-settings.md](references/consent-and-settings.md) — the consent API, the consent page, issuing client IDs, headers, the settings panel
- [references/tools.md](references/tools.md) — a tool server built per grant, the edit that refuses stale writes, what to write in `instructions`
- [references/testing-and-ops.md](references/testing-and-ops.md) — Vitest in plain Node, the tests that pin the library's internals, e2e, the production smoke, logs
- [references/connecting-agents.md](references/connecting-agents.md) — client IDs and redirect URIs per agent, signing in from a sandbox or over SSH, failures by symptom
