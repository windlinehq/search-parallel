# windline-search-parallel

An independent `tools@1` provider for Parallel. Its three tools are deferred by default. Windline Agent can discover them with `tool_search` and call them by provider and tool name.

## Install

Run from this checkout with Windline Core in the adjacent `core` directory.

```sh
bun ../core/bin/windline.ts plugin install --local "$PWD" --copy
bun ../core/bin/windline.ts config validate
```

Configuration is stored in the Windline home `config.toml` under `[windline-search-parallel]`. Defaults are plugin fallbacks and are not written into the file.

```toml
[windline-search-parallel]
apiKeyEnv = "PARALLEL_API_KEY"
baseUrl = "https://api.parallel.ai"
mode = "fast"
numResults = 8
maxCharacters = 2000
timeoutMs = 30000
extendedTimeoutMs = 120000
includeDomains = []
excludeDomains = []
researchEnabled = true
researchEffort = "medium"
# apiKeySecret = "secret:ID:PROVIDER"
```

Set `PARALLEL_API_KEY` in the Windline service environment, or store a key with the **Store Parallel API key** config action. The action sends the value directly to the selected `secret@1` provider as a write-only input. Then select the saved key under **API key secret**. The saved `secret:ID:PROVIDER` reference is kept in `config.toml`; the credential value is never returned to clients. A configured secret takes priority over the environment variable. Clear the reference to use the environment variable again.

`baseUrl` and `apiKeyEnv` are file-only options. Use a trusted API base URL because it receives the key. Other settings can be changed in config.toml or in the config UI. Live settings apply after Save, including defaults for search mode, result count, excerpt size, domain filters, timeouts, and research behavior. Explicit tool arguments override supported defaults.

The plugin requests read, list, write, and rotate access to its own plugin-scoped secret records. To use the config UI, grant the user's Core principal `config.plugins.windline-search-parallel.read`, `config.plugins.windline-search-parallel.write`, and `config.plugins.windline-search-parallel.action.store-api-key`. Secret provider permissions are checked again when the action runs.

## Interactive setup

Run `windline plugin search-parallel setup` in a terminal. Choose a credential source, set the default search mode and result count, then review and confirm the changes. Use `windline plugin search-parallel setup --help` for help.

Set `PARALLEL_API_KEY` in the Windline service environment and restart the service, or choose an existing `secret@1` reference. Only the variable name or the reference is stored in `config.toml`. Updating file-only settings from setup requires a Core version with CLI setup support. On older Core, use the operator settings below.

When Windline Local Secrets is available and writable, setup can also save or rotate a key through the masked **Store Parallel API key** action and select its reference. If an edit conflicts after the key is stored, rerun setup and choose **Use the saved local key**. For other secret providers, use the config UI action or enter an existing reference. Storage protection depends on the active Local Secrets backend. The default is plaintext SQLite. Run `windline plugin localsecret status` to check.

## Tools

Use this input to call a specific provider through Agent's `tool_call`.

```json
{"name":"windline-search-parallel/web_search","arguments":{"query":"Bun release notes","numResults":3,"includeDomains":["bun.sh"]}}
```

- `web_search` requires `query`. Optional fields include `numResults` (1 to 20), `includeDomains`, `excludeDomains`, `recency` (`day`, `week`, `month`, `year`) and `maxCharacters` per result. Describe the goal in `query` and optionally pass one to three short search strings as `keywords`. Without keywords the query doubles as the search string.
- `web_fetch` accepts `urls`, an array of 1 to 10 HTTP(S) URLs, plus optional `maxCharacters` per page. Results are numbered with their source URLs. Failed pages are listed separately.
- `web_research` takes a `query`, optional `maxCharacters` and `effort` of `low`, `medium` (default) or `high`. It calls [Parallel Responses](https://docs.parallel.ai/responses-api/responses-quickstart.md) and includes URL citations when supplied.

Tool arguments go to Parallel. Calls may consume credits, including calls interrupted after dispatch. The plugin keeps active calls and the 64 most recent finished calls in memory. Only the calling plugin or a principal with the corresponding `tools.runs.read` or `tools.runs.manage` permission can inspect or cancel them.

## Defaults

Supported search modes are `fast`, `turbo`, `basic`, and `advanced`. Search and fetch timeout defaults to 30 seconds; research defaults to 120 seconds. Character limits range from 100 to 50,000. Page text and synthesized answers default to four times the excerpt size, capped at 50,000.

Save **Domains to include** and **Domains to exclude** to set defaults for `web_search`. Each list accepts up to 100 unique hostnames such as `docs.example.org`. If a call supplies either domain filter, its filters replace both defaults for that call. These settings do not restrict access to sites.

Turn off **Enable web research** to hide `web_research` and reject new calls immediately. Calls already running continue. Set **Default research effort** to `low`, `medium`, or `high`. An explicit `effort` takes precedence for that request.

## Development

Run `bun install --ignore-scripts`, `bun run typecheck`, and `bun test`. Tests use local responses and temporary directories. The provider adapter and mapping tests were adapted from `valet-search-parallel` under AGPL-3.0.
