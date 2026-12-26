# The Worker side

From kokemusu `apps/web/worker/`, renamed to a note-taking app: scopes `note:read`, `note:write`, `note:edit`, and `DB` with a `user` table. The code was type-checked under these names, not run (see the last unverified claim in SKILL.md).

```
worker/oauth/grant.ts        scopes, lifetimes, the shape of a credential
worker/oauth/server.ts       the authorization server, the grant record
worker/oauth/token-gate.ts   in front of /oauth/token
worker/account.ts            may this user still hold grants?
worker/routes/mcp.ts         /.well-known/*, /oauth/token, /mcp
worker/index.ts              headers and mounting
```

`noStore`, `apiRateLimit` and `requireSession` are the app's own middleware: `Cache-Control: no-store` on every answer, the rate-limit binding, and the cookie session behind the CSRF check.

## `wrangler.jsonc`

```jsonc
{
  "compatibility_date": "2026-08-20",
  // Without it the library does not advertise CIMD and refuses every client_id that is a URL.
  "compatibility_flags": ["global_fetch_strictly_public"],
  // The binding's name is the library's. No id: `wrangler deploy` creates the
  // namespace on the first deploy and finds it again afterwards.
  "kv_namespaces": [{ "binding": "OAUTH_KV" }]
}
```

- The flag sends every global `fetch()` in the Worker out through the public internet, so check the app's other fetches to hosts on its own zone. Service bindings are not affected.
- [Automatic provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning) does not write the id back to the repository when the deploy runs from GitHub. Workers Builds' default API token can create the namespace.
- `ORIGIN` is the public origin, without a trailing slash, and never taken from the request. The library answers 404 on any other origin, so agents cannot connect to a preview URL.
- `http` is accepted on loopback only. A dev server opened through a container's IP address cannot be used for this.

## `worker/oauth/grant.ts`

```ts
/** What one agent may do. Not the PATs' list: a scope added there reaches every PAT minted from it. */
export const GRANT_SCOPES = ["note:read", "note:write", "note:edit"] as const;
export type GrantScope = (typeof GRANT_SCOPES)[number];

/** Those of `names` this app has, each once, in the order above. */
export const grantScopes = (names: readonly string[]): GrantScope[] =>
  GRANT_SCOPES.filter((scope) => names.includes(scope));

export const ACCESS_TOKEN_SECONDS = 3600;
/** A grant unused this long is gone. */
export const GRANT_IDLE_SECONDS = 30 * 86_400;

/** Which grant a code or a token says it belongs to. */
export type GrantRef = { userId: string; grantId: string };

// `<userId>:<grantId>:<secret>`, the shape @cloudflare/workers-oauth-provider 1.5
// gives codes, access tokens and refresh tokens alike. The lengths keep a guess
// inside KV's 512-byte key.
const CREDENTIAL = /^([\w-]{1,64}):([\w-]{1,64}):[\w-]{1,128}$/;

/** Null for what this server cannot have issued, told without a KV read. */
export function grantRefOf(credential: string): GrantRef | null {
  const [, userId, grantId] = CREDENTIAL.exec(credential) ?? [];
  return userId === undefined || grantId === undefined ? null : { userId, grantId };
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Where a client issued an ID here may be sent back to: https, or http on the
 * machine it runs on. On loopback the library matches any port.
 */
export function isRedirectUri(raw: string): boolean {
  if (!URL.canParse(raw) || raw.includes("#")) return false;
  const { protocol, hostname, username, password } = new URL(raw);
  if (username !== "" || password !== "") return false;
  return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.includes(hostname));
}
```

Keep this list apart from the PAT scopes. If tokens are minted with `[...SCOPES]`, adding a scope there silently widens every new PAT.

## `worker/oauth/server.ts`

```ts
import {
  type Grant,
  OAuthAuthorizationServer,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import type { Bindings } from "../types";
import { ACCESS_TOKEN_SECONDS, GRANT_IDLE_SECONDS, GRANT_SCOPES, type GrantRef } from "./grant";

/** The one resource the tokens open, spelled as the person pastes it (RFC 8707). */
export const mcpUrl = (origin: string) => `${origin}/mcp`;

// No clientRegistrationEndpoint: it would let anyone write to KV.
export const authorizationServer = ({ ORIGIN }: Bindings) =>
  new OAuthAuthorizationServer<Bindings>({
    issuer: ORIGIN,
    resources: [mcpUrl(ORIGIN)],
    scopesSupported: [...GRANT_SCOPES],
    accessTokenTTL: ACCESS_TOKEN_SECONDS,
    // What a new grant has left to live, and what each refresh sets it back to.
    refreshTokenTTL: GRANT_IDLE_SECONDS,
    refreshTokenIdleTTL: GRANT_IDLE_SECONDS,
    clientIdMetadataDocumentEnabled: true,
    onError: ({ status, code, internal }) =>
      console.warn(`oauth refused: ${status} ${code} (${internal.category}: ${internal.reason})`),
  });

/** The part that is not a URL: reading a request, granting it, listing, revoking. */
export const oauthApi = (env: Bindings): OAuthHelpers => authorizationServer(env).getOAuthApi(env);

/** A grant's record, under the key the library 1.5 gives it. Null once revoked or expired. */
export const grantRecord = (kv: KVNamespace, { userId, grantId }: GrantRef) =>
  kv.get<Grant>(`grant:${userId}:${grantId}`, { type: "json" });
```

- The two TTLs together make a sliding window. `refreshTokenTTL` alone is an absolute lifetime counted from the code exchange.
- `requiredScopes` stays unset because the consent page decides. The 401 then names no scope, and agents mostly ask for none; the page must work with an empty `requested`.
- KV holds hashes of codes and tokens. `props` is encrypted; the user id, the scopes and `metadata` are in the clear, so put nothing private there.

## `worker/oauth/token-gate.ts`

```ts
// In front of the token endpoint. The library resolves the client_id before it
// looks at the code or the token, and a client_id that is a URL makes it fetch
// that URL and write to KV, on anybody's word. So the credential is looked up
// first: only what this server issued goes through, under the client_id it was
// issued to. Whether it is live, and proven by PKCE, stays the library's to check.

import type { Token } from "@cloudflare/workers-oauth-provider";
import { createMiddleware } from "hono/factory";
import type { Env } from "../types";
import { grantRefOf } from "./grant";
import { grantRecord } from "./server";

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The client_id a code or a token was issued to; null when it is none of ours. */
async function issuedTo(kv: KVNamespace, credential: string): Promise<string | null> {
  const ref = grantRefOf(credential);
  if (ref === null) return null;
  const grant = await grantRecord(kv, ref);
  if (grant === null) return null;
  const hash = await sha256Hex(credential);
  if ([grant.authCodeId, grant.refreshTokenId, grant.previousRefreshTokenId].includes(hash)) {
    return grant.clientId;
  }
  // An access token, which comes here only to be revoked. The key is the library's too.
  const key = `token:${ref.userId}:${ref.grantId}:${hash}`;
  const token = await kv.get<Token>(key, { type: "json" });
  return token?.grant.clientId ?? null;
}

export const tokenGate = createMiddleware<Env>(async (c, next) => {
  // Anything else the library answers without a look at KV.
  if (c.req.method !== "POST") return next();

  const form = new URLSearchParams(await c.req.text());
  const credential = form.get("code") || form.get("refresh_token") || form.get("token");
  const clientId = credential ? await issuedTo(c.env.OAUTH_KV, credential) : null;
  if (clientId === null || (form.get("client_id") || clientId) !== clientId) {
    console.warn("oauth refused: not a credential issued here to this client");
    // Revoking what is not there succeeds (RFC 7009 §2.2).
    if (form.has("token") && !form.has("grant_type")) return c.body(null, 200);
    return c.json({ error: credential ? "invalid_grant" : "invalid_request" }, 400);
  }

  form.set("client_id", clientId);
  // The form alone: an Authorization header would name a client of its own.
  c.req.raw = new Request(c.req.url, { method: "POST", body: form });
  return next();
});
```

What it does not do: it does not check PKCE, expiry or reuse. A code that is used twice, or a wrong verifier, reaches the library and is refused there.

A confidential client (`client_secret_basic`) does not get through, since the gate drops the `Authorization` header. The clients issued in this design are public (`none`). `private_key_jwt`, which ChatGPT uses, is not in the way: its `client_assertion` is in the body and stays there.

## `worker/account.ts`

```ts
import type { Bindings } from "./types";

/** Whether this user is still there, and still one who may let agents in. Read on every call. */
export async function mayHoldGrants(env: Bindings, userId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 FROM user WHERE id = ? AND status = 'active'")
    .bind(userId)
    .first();
  return row !== null;
}
```

Replace the condition with the app's own. In an app with invited or demo accounts, this is where they are kept out; the consent API must ask the same question.

## `worker/routes/mcp.ts`

```ts
import { OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { mayHoldGrants } from "../account";
import { toolServer, type Grantee } from "../mcp/tools";
import { apiRateLimit, noStore } from "../middleware";
import { grantRefOf, grantScopes } from "../oauth/grant";
import { authorizationServer, grantRecord, mcpUrl } from "../oauth/server";
import { tokenGate } from "../oauth/token-gate";
import type { Bindings, Env } from "../types";

const MAX_CALL_BYTES = 256 * 1024; // the largest body a tool takes, with every character escaped
const MAX_TOKEN_REQUEST_BYTES = 16 * 1024;

type Held = Pick<Grantee, "userId" | "scopes">;

/**
 * The grant an access token stands for, or null. The library goes by the token's
 * own record, which can outlive the grant: revoking finds a grant's tokens by a
 * KV list, and that misses what was issued in the last minute or so. So the
 * grant must be there as well.
 */
async function heldBy(env: Bindings, token: string) {
  const ref = grantRefOf(token);
  if (ref === null) return null; // junk costs no KV read
  const valid = await authorizationServer(env).validateToken(mcpUrl(env.ORIGIN), token, env);
  if (valid === null || (await grantRecord(env.OAUTH_KV, ref)) === null) return null;
  const { userId, scope, audience, expiresAt } = valid;
  if (!(await mayHoldGrants(env, userId))) return null;
  return { audience, expiresAt, props: { userId, scopes: grantScopes(scope) } };
}

const resourceServer = ({ ORIGIN }: Bindings) =>
  new OAuthResourceServer<Bindings, Held>({
    resourceMetadata: {
      resource: mcpUrl(ORIGIN),
      authorization_servers: [ORIGIN],
      resource_name: "Notes",
    },
    validateToken: (env) => (_resource, token) =>
      heldBy(env, token).catch((e: unknown) => {
        console.error(e); // the library answers a bare 503
        throw e;
      }),
    handler: {
      fetch: (request, env, { props }) =>
        createMcpHandler(() => toolServer({ env, ...props }), {
          maxRequestBodySize: MAX_CALL_BYTES,
          // A SyntaxError quotes the body it could not read.
          onerror: (e) => console.warn(`mcp refused: ${e.name === "SyntaxError" ? e.name : e.message}`),
        }).fetch(request),
    },
  });

/** Hand a request to either half of the library as it came. */
const serve =
  (server: (env: Bindings) => Pick<OAuthResourceServer<Bindings>, "fetch">) => (c: Context<Env>) =>
    server(c.env).fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext);

export const mcpRoutes = new Hono<Env>()
  .all("/.well-known/oauth-authorization-server", serve(authorizationServer))
  .all("/.well-known/oauth-protected-resource/*", serve(resourceServer))
  // With an SPA fallback, a client probing for a document would get index.html with a 200.
  .all("/.well-known/*", (c) => c.json({ error: "not_found" }, 404))
  .all(
    "/oauth/token",
    noStore,
    apiRateLimit,
    bodyLimit({
      maxSize: MAX_TOKEN_REQUEST_BYTES,
      onError: (c) => c.json({ error: "invalid_request" }, 413),
    }),
    tokenGate,
    serve(authorizationServer),
  )
  .all("/mcp", noStore, apiRateLimit, (c) => {
    // The SDK's handler checks no Origin. An agent is no page and sends none.
    const { hostname } = new URL(c.env.ORIGIN);
    return originValidationResponse(c.req.raw, [hostname]) ?? serve(resourceServer)(c);
  });
```

- `originValidationResponse` lets a request without `Origin` pass and refuses other sites. A client that runs inside a web page cannot connect; if you want one, allow its hostname and answer CORS preflights.
- The handler is built per request because its factory closes over that request's grant. An `McpServer` kept at module level would carry one person's tools into another's request.
- The defaults also serve clients of the 2025 revisions, statelessly. `GET` and `DELETE` answer 405.
- If the rate limit is keyed by IP address, a hosted agent's users share one budget: the calls come from its vendor's addresses.

## `worker/index.ts`

```ts
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { clientRoutes } from "./routes/clients";
import { grantRoutes } from "./routes/grants";
import { mcpRoutes } from "./routes/mcp";
import type { Env } from "./types";

export const app = new Hono<Env>();

const headers = (popup: boolean) =>
  secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"] },
    // An agent on the web may open /authorize in a popup and wait for it to come
    // back to its own page. hono's default, same-origin, cuts the two apart.
    crossOriginOpenerPolicy: popup ? "unsafe-none" : true,
    xFrameOptions: "DENY",
  });
const [everywhere, authorize] = [headers(false), headers(true)];
app.use("*", (c, next) => (c.req.path === "/authorize" ? authorize : everywhere)(c, next));

const api = new Hono<Env>();
api.route("/grants", grantRoutes);
api.route("/clients", clientRoutes);
app.route("/api", api);
// Not under /api: an agent's token opens /mcp and nothing else.
app.route("/", mcpRoutes);
```

With `run_worker_first` and an SPA fallback, `app.notFound` serves `index.html`, and `/authorize` reaches the SPA that way. Mount `mcpRoutes` before the fallback.
