# Tests, production checks, upgrades

From kokemusu `apps/web/vitest.config.ts`, `worker/{test-workerd,test-support}.ts`, `worker/routes/mcp.test.ts` and `e2e/mcp.spec.ts`, under the same generic names as [server.md](server.md).

## Vitest in plain Node

The library imports `cloudflare:workers` when it loads, reads `Cloudflare.compatibilityFlags`, and wants an `ExecutionContext`. Three small files stand in for workerd; if the app already tests through `@cloudflare/vitest-pool-workers`, none of them is needed.

`vitest.config.ts`

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": new URL("./worker/test-workerd.ts", import.meta.url).pathname,
    },
  },
  test: {
    include: ["worker/**/*.test.ts"],
    // The alias reaches only what Vite loads, and Vitest leaves node_modules to Node.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
});
```

`worker/test-workerd.ts`

```ts
// `cloudflare:workers` for unit tests in Node: as much of workerd as
// @cloudflare/workers-oauth-provider 1.5 looks for when it loads.
Object.assign(globalThis, {
  Cloudflare: { compatibilityFlags: { global_fetch_strictly_public: true } },
});

/** Only ever the right-hand side of an `instanceof`. */
export function WorkerEntrypoint() {}
```

`worker/test-support.ts`

```ts
export const TEST_ORIGIN = "http://localhost:5273"; // http is taken on loopback only
export const TEST_CALLBACK = "http://localhost/oauth/callback";
export const TEST_VERIFIER = "v".repeat(43);

/** What the OAuth library asks of KV, in memory. `entries` is what it holds; no TTL runs out. */
export function memoryKv() {
  const entries = new Map<string, { value: string; metadata: unknown }>();
  const kv = {
    get: (key: string, options?: { type: "json" }) => {
      const value = entries.get(key)?.value ?? null;
      return Promise.resolve(value !== null && options?.type === "json" ? JSON.parse(value) : value);
    },
    put: (key: string, value: string, options?: { metadata?: unknown }) => {
      entries.set(key, { value, metadata: options?.metadata ?? null });
      return Promise.resolve();
    },
    delete: (key: string) => {
      entries.delete(key);
      return Promise.resolve();
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({
        keys: [...entries]
          .filter(([name]) => name.startsWith(prefix))
          .map(([name, { metadata }]) => ({ name, metadata })),
        list_complete: true,
      }),
  };
  return { kv: kv as unknown as KVNamespace, entries };
}

/** app.request() gives no ExecutionContext of its own, and the library's fetch wants one. */
export const testCtx = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

/** The query an agent opens /authorize with; TEST_VERIFIER answers its PKCE challenge. */
export async function authorizeQuery(clientId: string, over: Record<string, string> = {}) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(TEST_VERIFIER));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: TEST_CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-1",
    ...over,
  })}`;
}
```

## `worker/routes/mcp.test.ts`

These pin the two repairs, and what they assume about the library's storage. Adapt the `DB` stub to the query in `mayHoldGrants`.

```ts
import { describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { GRANT_SCOPES, type GrantScope } from "../oauth/grant";
import { oauthApi } from "../oauth/server";
import {
  authorizeQuery,
  memoryKv,
  TEST_CALLBACK,
  TEST_ORIGIN,
  TEST_VERIFIER,
  testCtx,
} from "../test-support";
import type { Bindings } from "../types";

const USER = "user-1";
const REVISION = "2026-07-28";

/** A D1 that says yes to mayHoldGrants and fails on anything else. */
const DB = {
  prepare: (sql: string) => ({
    bind: () => ({
      first: () => (sql.includes("FROM user") ? Promise.resolve({ 1: 1 }) : Promise.reject(new Error(sql))),
    }),
  }),
} as unknown as D1Database;

function world() {
  const { kv, entries } = memoryKv();
  const env: Bindings = { DB, OAUTH_KV: kv, ORIGIN: TEST_ORIGIN };
  return { env, entries };
}

/** A client ID, and a code for a new grant of it. */
async function newGrant(env: Bindings, scope: readonly GrantScope[] = GRANT_SCOPES) {
  const oauth = oauthApi(env);
  const { clientId } = await oauth.createClient({
    clientName: "agent",
    redirectUris: [TEST_CALLBACK],
    tokenEndpointAuthMethod: "none",
  });
  const request = await oauth.parseAuthRequest(
    new Request(`${TEST_ORIGIN}/authorize${await authorizeQuery(clientId)}`),
  );
  const { redirectTo } = await oauth.completeAuthorization({
    request,
    userId: USER,
    scope: [...scope],
    metadata: {},
    props: {},
  });
  return { clientId, code: new URL(redirectTo).searchParams.get("code") ?? "" };
}

const askToken = (env: Bindings, form: Record<string, string>) =>
  app.request(`${TEST_ORIGIN}/oauth/token`, { method: "POST", body: new URLSearchParams(form) }, env, testCtx);

type Tokens = { access_token: string; refresh_token: string };

async function newTokens(env: Bindings, scope?: readonly GrantScope[]) {
  const { clientId, code } = await newGrant(env, scope);
  const res = await askToken(env, {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: TEST_VERIFIER,
    redirect_uri: TEST_CALLBACK,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Tokens;
}

/** One request of revision 2026-07-28: the headers repeat the body, and the envelope is in `_meta`. */
const rpc = (env: Bindings, token: string, method: string, params: { name?: string; arguments?: object } = {}) =>
  app.request(
    `${TEST_ORIGIN}/mcp`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": REVISION,
        "Mcp-Method": method,
        ...(params.name === undefined ? {} : { "Mcp-Name": params.name }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": REVISION,
            "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    },
    env,
    testCtx,
  );

describe("/oauth/token", () => {
  it("neither fetches nor writes for one who holds nothing issued here", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const { env, entries } = world();
    const { code } = await newGrant(env);
    const before = new Map(entries);
    const client_id = "https://evil.example/client.json";
    const guess = `${code.slice(0, code.lastIndexOf(":"))}:${"x".repeat(32)}`; // a real grant, a made-up secret

    for (const form of [
      { grant_type: "authorization_code", code: "junk" },
      { grant_type: "authorization_code", code: guess },
      { grant_type: "refresh_token", refresh_token: guess },
    ]) {
      const res = await askToken(env, { client_id, ...form });
      expect([res.status, await res.json()]).toEqual([400, { error: "invalid_grant" }]);
    }
    expect((await askToken(env, { client_id, token: guess })).status).toBe(200); // a revocation

    expect(fetched).not.toHaveBeenCalled();
    expect(entries).toEqual(before);
    vi.unstubAllGlobals();
  });

  // These two, and the one on /mcp, fail when the library moves what the gate reads.
  it("refreshes with the current refresh token, and with the one before it", async () => {
    const { env } = world();
    const { refresh_token } = await newTokens(env);
    const refresh = () => askToken(env, { grant_type: "refresh_token", refresh_token });
    expect((await refresh()).status).toBe(200);
    expect((await refresh()).status).toBe(200); // as after an answer that got lost
  });

  it("lets an agent give its token up", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env);
    expect((await askToken(env, { token: access_token })).status).toBe(200);
    expect((await rpc(env, access_token, "tools/list")).status).toBe(401);
  });
});

describe("/mcp", () => {
  it("closes once the grant is revoked, to a token KV did not list yet as well", async () => {
    const { env, entries } = world();
    const { access_token } = await newTokens(env);
    expect((await rpc(env, access_token, "tools/list")).status).toBe(200);
    const [grant] = (await oauthApi(env).listUserGrants(USER)).items;
    const list = () => Promise.resolve({ keys: [], list_complete: true });
    const OAUTH_KV = { ...env.OAUTH_KV, list } as unknown as KVNamespace;
    await oauthApi({ ...env, OAUTH_KV }).revokeGrant(grant?.id ?? "", USER);
    // The token's own record is still there: without the look at the grant this would be a 200.
    expect([...entries.keys()].filter((key) => key.startsWith("token:"))).toHaveLength(1);
    expect((await rpc(env, access_token, "tools/list")).status).toBe(401);
  });
});
```

Others worth having, all with the same helpers:

- a code under another client's ID is refused and still works under its own; a wrong PKCE verifier is refused; a code used twice ends the grant
- `tools/list` returns exactly the tools of each scope; calling one outside the grant is an error
- every property in every `inputSchema` has a description
- a tool whose query throws answers `isError` without any SQL in the text, and the error is logged once
- a request without the `_meta` envelope and the `MCP-Protocol-Version` header (a client of the 2025 revisions) gets its tools. Its answer can be an event stream: read the JSON after `data: `
- a user who may no longer hold grants gets 401 on `/mcp`; an agent's token gets 401 on `/api`
- on the consent API: a published client (stub `fetch` with a JSON document whose `client_id` is its own URL), a redirect URI that is not in the document, and an unreachable document

## One e2e

Runs against `wrangler dev` or the Vite plugin, with local KV and D1. The spec plays the agent with plain HTTP requests:

1. Issue a client ID in the settings, with redirect URI `http://localhost/oauth/callback`.
2. `POST /mcp` without a token; follow `resource_metadata`, then `authorization_servers[0]`, to the two endpoints.
3. Open `/authorize?…` **signed out**, sign in, and check that the consent page appears. Press "Allow" with nothing ticked: refused.
4. Tick, allow, and catch the redirect with `page.route` on `http://localhost:7777`. Exchange the code.
5. Add, read and edit a note through the tools, and check the rows. Edit with the old `updatedAt`: refused, nothing changed.
6. Call `/api` with the token: 401.
7. Revoke in the settings. `/mcp` answers 401 and the refresh token 400.

Resetting D1 leaves KV as it was, so delete the issued clients at the start of the run. A published client needs https and the network; leave it to the unit tests.

## Production smoke

Needs no credentials. The values are those of kokemusu in production (2026-12-26).

```bash
O=https://notes.example.workers.dev
curl -s $O/.well-known/oauth-protected-resource/mcp
curl -s $O/.well-known/oauth-authorization-server
curl -s -o /dev/null -w '%{http_code}\n' $O/.well-known/openid-configuration
curl -s -D - -o /dev/null -X POST $O/mcp
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: https://evil.example' $O/mcp
curl -s -w ' %{http_code}\n' -d 'grant_type=refresh_token&refresh_token=a:b:c&client_id=https://example.com/client.json' $O/oauth/token
curl -sI $O/authorize
```

| Request | Expected |
|---|---|
| protected-resource | `resource` is exactly the URL people paste, path included; `authorization_servers` has the origin |
| authorization-server | `client_id_metadata_document_supported: true`, `none` among the auth methods, `S256`, `authorization_response_iss_parameter_supported: true`, no `registration_endpoint` |
| openid-configuration | 404 |
| `/mcp`, no token | 401, `www-authenticate: Bearer … resource_metadata="…/oauth-protected-resource/mcp"`, `cache-control: no-store` |
| `/mcp`, another site's `Origin` | 403 |
| `/oauth/token`, invented refresh token | 400 `{"error":"invalid_grant"}`, and no `cimd:v2:` key appears in KV |
| `/authorize` | `cross-origin-opener-policy: unsafe-none`; `same-origin` on `/` |

`client_id_metadata_document_supported` missing means that the compatibility flag did not reach the deployment.

Then connect one real agent ([connecting-agents.md](connecting-agents.md)), call a tool, revoke the grant, and call again.

## Logs

- `oauth refused: …` comes from `onError`, with the library's category and reason; `advanced-configuration.md` in the package lists them.
- `mcp refused: …` is a request the SDK rejected.
- CPU time per call is `$workers.cpuTimeMs` in [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/). Free allows 10 ms per request.
- Never log the token, the code, the request body or a tool's arguments. A `SyntaxError` from `JSON.parse` quotes the body.

## Upgrading `@cloudflare/workers-oauth-provider`

1. Read the package's migration guide and the changes to `docs/`.
2. Run the tests above. The refresh, "gives its token up" and revocation tests fail when a key name, the credential's form or a hash field has moved.
3. See whether the token endpoint now checks the credential before it resolves the client, and whether `validateToken` reads the grant. Once it does, delete the gate or the extra read.
