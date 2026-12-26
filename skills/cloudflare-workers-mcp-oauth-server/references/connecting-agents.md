# Connecting agents

Read from the vendors' documentation on 2026-12-26, and compared with the client documents behind the four client IDs below. Only Claude Code has been connected to the original app. Check the linked page before relying on a value.

## Who announces itself how

| Agent | Client ID | Redirect URI | Source |
|---|---|---|---|
| Claude (web, Desktop, mobile, Cowork) | publishes one, used when the server advertises `client_id_metadata_document_supported: true` and `none` | `https://claude.ai/api/mcp/auth_callback` | [Claude docs](https://claude.com/docs/connectors/building/authentication) |
| Claude Code | `https://claude.ai/oauth/claude-code-client-metadata` | `http://localhost/callback`, `http://127.0.0.1/callback`, any port | same page |
| ChatGPT | `https://chatgpt.com/oauth/client.json`, signing its token requests (`private_key_jwt`) | `https://chatgpt.com/connector_platform_oauth_redirect` | [OpenAI docs](https://developers.openai.com/plugins/build/auth) |
| Codex CLI | `https://chatgpt.com/oauth/codex/client.json` | `http://127.0.0.1/callback`, `http://localhost/callback`, any port | [Codex docs](https://developers.openai.com/codex/mcp) |
| VS Code | `https://vscode.dev/oauth/client-metadata.json` | `http://127.0.0.1:33418/`, `https://vscode.dev/redirect` | [VS Code docs](https://code.visualstudio.com/api/extension-guides/ai/mcp) |
| Gemini CLI | none documented: issue one, set `oauth.clientId` | `http://localhost/oauth/callback`, any port | [Gemini CLI docs](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md) |

The ChatGPT and Codex rows hold for servers that send `iss` with the authorization response (RFC 9207), which this library always does. Without it, both add an ID per server to the client ID and the redirect URI.

What this asks of the server is already the library's behaviour: loopback redirects match on any port, for `localhost` as well as `127.0.0.1`; `S256` is advertised; refresh failures are `invalid_grant`. Left to you are `resource` equal to the pasted URL to the character, and answers from the token endpoint within 10 seconds.

ChatGPT cannot send an API key or a client-credentials grant, so a PAT is no fallback there.

## Claude Code

```bash
claude mcp add --transport http notes https://notes.example.workers.dev/mcp
claude mcp login notes
```

`add` writes to the local scope: the server exists only for the project directory it was run in. Add `--scope user` for all projects.

### Signing in from a sandbox, a container or over SSH

The redirect goes to `http://localhost:<port>/callback` in the browser, and Claude Code listens on another machine or in another network namespace. The browser shows "localhost refused to connect". Consent was given and the code is in the address bar:

1. Leave `claude mcp login` running. Over SSH, connect with `ssh -t`; the paste needs a terminal.
2. Copy the **whole** URL from the address bar of the failed page.
3. Paste it at the prompt, within 10 minutes of consenting (the library's codes live 600 seconds, and work once).

`--no-browser` asks for the URL from the start. The URL holds a live code until it is exchanged, so do not paste it into a chat or an issue.

A run without a terminal (`claude -p`, CI) cannot sign in. Sign in interactively first.

## Failures by symptom

| Symptom | Cause |
|---|---|
| The server sees `POST /mcp` and nothing after it | The 401 has no `resource_metadata`, or the document's `resource` differs from the pasted URL (a missing `/mcp`, `www`, a trailing slash) |
| "does not support dynamic client registration" | The agent did not use CIMD. Check that the metadata advertises it (compatibility flag) and lists `none`; otherwise issue a client ID in the settings |
| The consent page says the request is invalid, right away | `redirect_uri` is not among the client's, or the API passed a URL other than `/authorize` to `parseAuthRequest` |
| The consent page cannot read the agent's document | The document's host is down, redirects, or takes over 10 seconds |
| `invalid_grant` when exchanging the code | More than 10 minutes, a second use, or another `client_id`. A second use also ends the grant: start again |
| Connected, but a tool is missing | The grant does not cover it. Connect again and tick more; the old grant stays in the list until it is revoked |
| Works for an hour, then asks to sign in | Refreshing fails: look for `oauth refused` in the logs, then at the day's KV writes |
| 503 from `/mcp` | KV or D1 failed. The error is in the logs; the library's answer does not say |
