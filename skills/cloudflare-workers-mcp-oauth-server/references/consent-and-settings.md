# Consent page and settings

From kokemusu `worker/routes/{grants,agents}.ts` and `src/{AuthorizeView,AgentsPanel}.tsx`, under the same generic names as [server.md](server.md).

## The flow

1. The agent opens `/authorize?…`. The SPA renders it, and if nobody is signed in, shows the login **without touching the address bar**: the query is the request, and it has to survive the login.
2. The page posts its query to `/api/grants/request` and shows who asks.
3. "Allow" posts the same query and the ticked scopes to `/api/grants`, and goes to the `redirectTo` it gets back.
4. "Refuse" is a plain link to `refuseTo`, so the agent learns of it (`error=access_denied`).

The server parses the query again in step 3. Nothing is stored between the steps, and nothing the page sends back is trusted except the choice of scopes.

## `worker/routes/grants.ts`

```ts
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type GrantSummary,
} from "@cloudflare/workers-oauth-provider";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireSession } from "../middleware";
import { GRANT_SCOPES, grantScopes } from "../oauth/grant";
import { oauthApi } from "../oauth/server";
import type { Env } from "../types";

/**
 * The query string the agent opened /authorize with, as the SPA found it. Every
 * step parses it anew, so nothing is kept between them and nothing the browser
 * sends back has to be trusted.
 */
const requestSchema = z.object({ query: z.string().max(8_192) });
const grantSchema = requestSchema.extend({ scopes: z.array(z.enum(GRANT_SCOPES)).min(1) });
const grantIdSchema = z.string().regex(/^[\w-]{1,64}$/);

/** An agent as the person is shown it, on the consent page and in the list afterwards. */
export type Agent = {
  name: string;
  /** Whose client ID it is, proven by the document behind it. Null for one issued here. */
  domain: string | null;
  /** Where its token goes. */
  redirectHost: string;
  /** That is the person's own machine: any program there can claim to be this agent. */
  local: boolean;
};

/** Who asks, and for what. Throws what `refusal` answers. */
async function readRequest(c: Context<Env>, query: string) {
  // parseAuthRequest takes a request to the advertised endpoint and no other URL.
  const url = new URL("/authorize", c.env.ORIGIN);
  url.search = query;
  const oauth = oauthApi(c.env);
  const request = await oauth.parseAuthRequest(new Request(url));
  const { clientName, clientDomain, redirectHost, redirectIsLoopback } =
    await oauth.describeConsent(request);
  const agent: Agent = {
    name: clientName.slice(0, 100),
    domain: clientDomain ?? null,
    redirectHost,
    local: redirectIsLoopback,
  };
  return { oauth, request, agent };
}

function refusal(c: Context<Env>, e: unknown) {
  if (e instanceof CimdFetchError) return c.json({ error: "agent_unreachable", detail: e.detail }, 502);
  if (e instanceof AuthorizationError) {
    return c.json({ error: "agent_request_invalid", detail: e.description }, 400);
  }
  throw e;
}

const toSummary = (grant: GrantSummary) => ({
  id: grant.id,
  agent: grant.metadata as Agent,
  scopes: grantScopes(grant.scope),
  createdAt: grant.createdAt * 1000,
  /** When it ends unless used before; null while the agent has yet to exchange its code. */
  expiresAt: grant.expiresAt === undefined ? null : grant.expiresAt * 1000,
});

// Session only, under the app's CSRF check: no credential may widen what another can do.
export const grantRoutes = new Hono<Env>()
  .use("*", requireSession)
  .get("/", async (c) => {
    const { items } = await oauthApi(c.env).listUserGrants(c.get("userId"));
    return c.json(items.map(toSummary).sort((a, b) => b.createdAt - a.createdAt));
  })
  .post("/request", async (c) => {
    const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "validation_error" }, 400);
    try {
      const { request, agent } = await readRequest(c, parsed.data.query);
      return c.json({
        agent,
        requested: grantScopes(request.scope),
        refuseTo: authorizationErrorRedirect(request, "access_denied"),
      });
    } catch (e) {
      return refusal(c, e);
    }
  })
  .post("/", async (c) => {
    const parsed = grantSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "validation_error" }, 400);
    try {
      const { oauth, request, agent } = await readRequest(c, parsed.data.query);
      const { redirectTo } = await oauth.completeAuthorization({
        request,
        userId: c.get("userId"), // must not contain ":"
        scope: grantScopes(parsed.data.scopes),
        metadata: agent, // stored in the clear; the list reads it back
        props: {},
        // One client ID serves every machine its agent runs on. The library's default
        // is false for a URL and true for an ID issued here.
        revokeExistingGrants: false,
      });
      return c.json({ redirectTo }, 201);
    } catch (e) {
      return refusal(c, e);
    }
  })
  .delete("/:id", async (c) => {
    const id = grantIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "validation_error" }, 400);
    // One already gone is a success, not a 404: KV may list it for a minute yet.
    await oauthApi(c.env).revokeGrant(id.data, c.get("userId"));
    return c.json({});
  });
```

- These routes are behind the session and the app's CSRF `Origin` check, and refuse PATs. With several kinds of account, also refuse those that `mayHoldGrants` refuses.
- `revokeExistingGrants: false`: a published client ID is the same on every machine, so the library cannot tell a second laptop from a reconnect. Reconnecting leaves the old grant in the list until it expires unused.
- The app's own error handler should log and hide everything `refusal` rethrows.

## `src/ConsentPage.tsx`

```tsx
import { useEffect, useState } from "react";
import { postJson } from "./api";

const SCOPES = {
  "note:read": ["Read", "Your notes reach the agent's provider in plain text."],
  "note:write": ["Add", "It can add new notes."],
  "note:edit": ["Edit", "It can overwrite notes. The old text is not kept, so for a body this is as good as deleting."],
} as const;

type Agent = { name: string; domain: string | null; redirectHost: string; local: boolean };
type Asked = { agent: Agent; requested: string[]; refuseTo: string };

/** Rendered at /authorize for a signed-in person. The address bar holds the request, through the login as well. */
export function ConsentPage() {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    postJson<Asked>("/api/grants/request", { query: window.location.search }).then(setAsked, (e) =>
      setError(String(e)),
    );
  }, []);

  const give = async (scopes: FormDataEntryValue[]) => {
    if (scopes.length === 0) return setError("Choose at least one thing to allow.");
    setBusy(true);
    setError(null);
    try {
      const { redirectTo } = await postJson<{ redirectTo: string }>("/api/grants", {
        query: window.location.search,
        scopes,
      });
      // Still busy: the page is leaving, and a second press would make a second grant.
      window.location.assign(redirectTo);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  // An error is shown here and never redirected: anyone can host a client document,
  // so an automatic redirect would make this page an open redirector.
  if (asked === null) return <p role={error === null ? undefined : "alert"}>{error ?? "…"}</p>;
  const { agent, requested, refuseTo } = asked;
  return (
    <main>
      <h1>
        Let “<bdi>{agent.name}</bdi>” in?
      </h1>
      <dl>
        <dt>Client ID</dt>
        <dd>{agent.domain === null ? "issued here" : <strong>published by {agent.domain}</strong>}</dd>
        <dt>Its token goes to</dt>
        <dd>
          <strong>{agent.redirectHost}</strong>
        </dd>
      </dl>
      <p>
        Allow this only if you started connecting this agent yourself.
        {agent.local && " The token goes to this computer, where any program can use the same name."}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void give(new FormData(e.currentTarget).getAll("scope"));
        }}
      >
        {Object.entries(SCOPES).map(([scope, [label, note]]) => (
          <label key={scope}>
            {/* Never ticked beforehand, not even what was asked for: a click lured from another window gives nothing. */}
            <input type="checkbox" name="scope" value={scope} />
            {label} {requested.includes(scope) && "(asked for)"} — {note}
          </label>
        ))}
        {error !== null && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          Allow
        </button>
        <a href={refuseTo}>Refuse</a>
      </form>
    </main>
  );
}
```

What the page has to say, and why:

| Shown | Reason |
|---|---|
| The redirect host | Required by the [MCP spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations). It is the only thing that says where access goes |
| The domain of the client ID | The name is whatever the document claims; the domain is proven by the fetch. In `<bdi>`, the name cannot reorder the text around it |
| The loopback warning | Any program on the machine can use `localhost` and claim Claude Code's client ID |
| "Only if you started connecting" | The defence against a link somebody sends |
| No box ticked, requested ones marked | One lured click gives nothing. Cloudflare's example pre-checks them |
| What each scope costs the owner | Reading hands plain text to the agent's provider; editing without history is as good as deleting |

## Errors

| From the API | Show |
|---|---|
| `agent_request_invalid` | The link is broken or the client is not known here. Start again from the agent |
| `agent_unreachable` | The agent's client document could not be read (`detail` says why). Try again later |
| 401 | The session ended: show the login on the same URL |

## `worker/routes/clients.ts`

```ts
import type { ClientInfo } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../middleware";
import { isRedirectUri } from "../oauth/grant";
import { oauthApi } from "../oauth/server";
import type { Env } from "../types";

const createClientSchema = z.object({
  name: z.string().trim().min(1).max(100),
  redirectUri: z.string().trim().max(2_048).refine(isRedirectUri),
});

// As the library makes them. A URL must not pass: it is the ID of a client that
// publishes its own, and deleteClient() revokes every grant of the ID it is given.
const clientIdSchema = z.string().regex(/^[\w-]{1,64}$/);

const toSummary = ({ clientId, clientName, redirectUris, registrationDate }: ClientInfo) => ({
  id: clientId,
  name: clientName ?? clientId,
  redirectUri: redirectUris[0] ?? "",
  createdAt: (registrationDate ?? 0) * 1000,
});

// listClients() and deleteClient() know no owner: the clients are the server's.
// With more than one user, only an operator may reach these routes.
export const clientRoutes = new Hono<Env>()
  .use("*", requireSession)
  .get("/", async (c) => {
    const { items } = await oauthApi(c.env).listClients();
    return c.json(items.map(toSummary).sort((a, b) => b.createdAt - a.createdAt));
  })
  .post("/", async (c) => {
    const parsed = createClientSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "validation_error" }, 400);
    const client = await oauthApi(c.env).createClient({
      clientName: parsed.data.name,
      redirectUris: [parsed.data.redirectUri],
      tokenEndpointAuthMethod: "none", // no secret: the ID only names who asks
    });
    return c.json(toSummary(client), 201);
  })
  .delete("/:id", async (c) => {
    const id = clientIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "validation_error" }, 400);
    await oauthApi(c.env).deleteClient(id.data);
    return c.json({});
  });
```

An issued client ID is not a secret. Dynamic registration is what it replaces, for agents that publish no document (Gemini CLI, see [connecting-agents.md](connecting-agents.md)).

In the form, `type="url"` with `pattern="https://.+|http://(localhost|127\.0\.0\.1|\[::1\])(:|/).*"` catches most mistakes before the request; the server's `isRedirectUri` decides. Say next to the field that a `localhost` address works with any port.

## The settings panel

- The `/mcp` URL with a copy button comes first. It is all most agents need.
- For each grant: the name, the scopes, the domain or "issued here", the redirect host, and until when it lives if unused. `expiresAt` is null until the agent has exchanged its code.
- Read the lists when the panel opens, not with the page: each opening takes two of the 1,000 daily list operations.
- After issuing or revoking, edit the list in memory. Reading it again brings back what was just removed, for up to a minute.
- State that revoking can take about a minute to reach everywhere.
