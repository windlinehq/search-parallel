import { expect, test } from "bun:test";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigRecord, PluginContext, PluginDefinition, ToolsScopeProvider } from "@windline/sdk";
import { readConfig, validateConfig } from "../src/config";
import { resolveApiKey } from "../src/secrets";
import { tools } from "../src/runs";
import { extra } from "../src/extra";
import { kernel } from "./fixture";
import { configHandle } from "./context";
import { vault } from "./vault";
import { fakeApi, searchTool } from "./helpers";

const caller = { caller: "plugin:agent" };
const stranger = { caller: "plugin:other" };
const name = "windline-search-parallel";
const proof = { delegation: "test" };

function context(
  dataDir: string,
  baseUrl: string,
  values: ConfigRecord = {},
  scopes?: PluginContext["scopes"],
) {
  const config = configHandle({ baseUrl, apiKeyEnv: "WINDLINE_TEST_UNUSED_KEY", ...values });
  const events: unknown[] = [];
  const ctx = {
    name,
    dataDir,
    config,
    scopes: scopes ?? { providers: () => [], call: async () => { throw new Error("No secret provider."); } },
    permissions: {
      check(input: { principal?: string; userId?: string }) {
        const denied = input.principal === stranger.caller || input.userId === "denied";
        return { allowed: !denied, userId: input.userId ?? "owner" };
      },
    },
    tokens: {
      verifyDelegation(value: string) {
        if (value !== proof.delegation) throw new Error("Invalid delegation");
        return { userId: "owner", plugin: name };
      },
    },
    async emit(_scope: string, _event: string, data: unknown) {
      events.push(data);
      return { cancelled: false, errors: [], cancels: [] };
    },
  } as unknown as PluginContext;
  return { ctx, config, events };
}

test("tool runs authenticate with the live environment key and keep credentials out of records", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const headers: (string | null)[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      headers.push(req.headers.get(kernel.authHeader));
      return Response.json(kernel.reply);
    },
  });
  const { ctx } = context(tmp.path, server.url.href, { apiKeyEnv: "WINDLINE_SEARCH_TEST_KEY" });
  const previous = process.env.WINDLINE_SEARCH_TEST_KEY;
  process.env.WINDLINE_SEARCH_TEST_KEY = "kernel-key";
  const runs = tools(ctx);
  try {
    const scope = runs.scope;
    const req = { callId: "first", name: "web_search", input: { query: "test" }, sessionId: "a" };
    const result = await scope.invokeTool(caller, req);
    expect(result.content).toEqual([{ type: "text", text: kernel.output }]);
    expect((await scope.invokeTool(caller, req)).errorCode).toBe("TOOL_INVALID_INPUT");
    expect(await scope.getToolRun(stranger, req.callId)).toBeNull();
    expect(await scope.listToolRuns(stranger)).toEqual([]);
    expect(await scope.listToolRuns(caller, { sessionId: "b" })).toEqual([]);
    expect(await scope.getToolRun(caller, req.callId)).toMatchObject({ status: "completed", result });
    process.env.WINDLINE_SEARCH_TEST_KEY = "another-key";
    await scope.invokeTool(caller, { ...req, callId: "second" });
    expect(headers).toEqual([kernel.authValue, kernel.authValue.replace("kernel-key", "another-key")]);
    expect(JSON.stringify(await scope.listToolRuns(caller))).not.toContain("kernel-key");
    expect(JSON.stringify(ctx.config.get())).not.toContain("kernel-key");
  } finally {
    await runs.close();
    if (previous === undefined) delete process.env.WINDLINE_SEARCH_TEST_KEY;
    else process.env.WINDLINE_SEARCH_TEST_KEY = previous;
  }
});

test("validates arguments, delegation and tool identity before dispatch", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const { ctx } = context(tmp.path, "http://127.0.0.1:1");
  const runs = tools(ctx);
  const scope = runs.scope;
  try {
    const req = { name: "web_search", callId: "check", input: { query: "test" } };
    expect((await scope.invokeTool(caller, { ...req, name: "other" })).errorCode).toBe("TOOL_NOT_FOUND");
    expect((await scope.invokeTool(caller, { ...req, delegation: "bad" })).errorCode).toBe("TOOL_PERMISSION_DENIED");
    expect((await scope.invokeTool(caller, { ...req, ...proof, ownerUserId: "someone" })).errorCode).toBe(
      "TOOL_PERMISSION_DENIED",
    );
    for (const input of [{ query: " " }, { query: "q", numResults: 99 }, { query: "q", apiKey: "key" }])
      expect((await scope.invokeTool(caller, { ...req, input })).errorCode).toBe("TOOL_INVALID_INPUT");
    for (const urls of [[], ["file:///tmp/a"], ["https://user:pass@example.org"], Array(11).fill("https://example.org")])
      expect((await scope.invokeTool(caller, { ...req, name: "web_fetch", input: { urls } })).errorCode).toBe(
        "TOOL_INVALID_INPUT",
      );
    expect(await scope.listToolRuns(caller)).toEqual([]);
  } finally {
    await runs.close();
  }
});

test("owner cancellation, timeout, caller signal and unload interrupt pending secret lookup", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const scopes = {
    providers: () => ["vault"],
    call: (...args: unknown[]) => {
      expect(args).toEqual(["secret@1", "vault", "get", { id: "search-key" }]);
      return new Promise(() => {});
    },
  } as unknown as PluginContext["scopes"];
  const { ctx } = context(tmp.path, "http://127.0.0.1:1", { apiKeySecret: "secret:search-key:vault" }, scopes);
  const runs = tools(ctx);
  try {
    const req = { name: "web_search", callId: "cancel", input: { query: "test" } };
    const first = runs.scope.invokeTool(caller, req);
    expect(await runs.scope.cancelToolRun(stranger, req.callId)).toBe(false);
    expect(await runs.scope.cancelToolRun(caller, req.callId)).toBe(true);
    expect((await first).errorCode).toBe("TOOL_ABORTED");
    const timeout = await runs.scope.invokeTool(caller, { ...req, callId: "timeout", timeoutMs: 15 });
    expect(timeout.errorCode).toBe("TOOL_TIMEOUT");
    const abort = await runs.scope.invokeTool(caller, { ...req, callId: "signal", signal: AbortSignal.abort() });
    expect(abort.errorCode).toBe("TOOL_ABORTED");
    const last = runs.scope.invokeTool(caller, { ...req, callId: "unload" });
    await runs.close();
    expect((await last).errorCode).toBe("TOOL_PROVIDER_UNLOADED");
  } finally {
    await runs.close();
  }
});

test("resolves an explicitly selected secret on demand without exposing its value", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const store = vault();
  const { ctx, config } = context(
    tmp.path,
    "http://127.0.0.1:1",
    { apiKeySecret: "secret:search-key:vault" },
    store.scopes,
  );
  const ref = await store.scopes.call("secret@1", "vault", "put", {
    name: "external-fixture",
    value: "first",
    scope: { kind: "plugin", plugin: name },
    ifNotExists: true,
  }) as { id: string };
  config.set({ ...config.get(), apiKeySecret: `secret:${ref.id}:vault` });
  expect(await resolveApiKey(ctx, readConfig(config.get()))).toBe("first");
  store.values.set(ref.id, "second");
  expect(await resolveApiKey(ctx, readConfig(config.get()))).toBe("second");
  expect(JSON.stringify(config.get())).not.toContain("second");
});

test("config action stores a write-only key and advertises only safe secret references", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const store = vault();
  const { ctx, config } = context(tmp.path, "http://127.0.0.1:1", {}, store.scopes);
  let invalidated = "";
  config.onInvalidate((plugin) => { invalidated = plugin; });
  const plugin = (await import("../src/index")).default as PluginDefinition;
  await plugin.init(ctx);
  try {
    const query = { values: config.get(), userId: "owner" };
    const details = await plugin.config?.describe?.(query);
    expect(details?.actions?.[0]).toMatchObject({ id: "store-api-key" });
    expect(details?.actions?.[0]?.input?.properties).toMatchObject({
      apiKey: { writeOnly: true },
    });
    expect(JSON.stringify(details)).not.toContain("parallel-private-key");

    await plugin.config?.action?.({
      ...query,
      id: "store-api-key",
      input: { provider: "vault", apiKey: "parallel-private-key" },
    });
    expect(store.values.size).toBe(1);
    expect([...store.values.values()]).toEqual(["parallel-private-key"]);
    expect(invalidated).toBe(name);
    expect(JSON.stringify(config.get())).not.toContain("parallel-private-key");

    await plugin.config?.action?.({
      ...query,
      id: "store-api-key",
      input: { provider: "vault", apiKey: "parallel-rotated-key" },
    });
    expect(store.values.size).toBe(1);
    expect([...store.values.values()]).toEqual(["parallel-rotated-key"]);

    const refreshed = await plugin.config?.describe?.({ values: config.get(), userId: "owner" });
    const option = refreshed?.options?.parallelApiKeys.find((item) => item.label === "Parallel API key (vault)");
    expect(option?.value).toBe(`secret:${[...store.values.keys()][0]}:vault`);
    expect(JSON.stringify(refreshed)).not.toContain("parallel-rotated-key");
    config.set({ ...config.get(), apiKeySecret: option?.value as string });
    expect(await resolveApiKey(ctx, readConfig(config.get()))).toBe("parallel-rotated-key");
  } finally {
    await plugin.unload?.();
  }
});

test("config actions recheck user access and current secret providers", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const store = vault();
  const { ctx } = context(tmp.path, "http://127.0.0.1:1", {}, store.scopes);
  const { runConfigurationAction } = await import("../src/secrets");
  await expect(
    runConfigurationAction(ctx, {
      id: "store-api-key",
      input: { provider: "missing", apiKey: "key" },
      values: ctx.config.get(),
      userId: "owner",
    }),
  ).rejects.toThrow("unavailable or read-only");
  await expect(
    runConfigurationAction(ctx, {
      id: "store-api-key",
      input: { provider: "vault", apiKey: "key" },
      values: ctx.config.get(),
      userId: "denied",
    }),
  ).rejects.toThrow("not allowed");
  expect(store.values.size).toBe(0);
});

test("domain defaults and config validation retain host and endpoint rules", async () => {
  expect(() => validateConfig({ includeDomains: ["docs.example.org", "DOCS.EXAMPLE.ORG"] })).toThrow();
  expect(() => validateConfig({ baseUrl: "https://user:pass@example.org" })).toThrow();
  expect(() => validateConfig({ apiKeySecret: "raw-api-key" })).toThrow();

  const config = readConfig({ includeDomains: ["docs.example.org"] });
  const { client, seen } = fakeApi(() => ({ results: [] }));
  await searchTool(client, config).invoke({ query: "topic" });
  expect(seen[0]?.body).toHaveProperty("advanced_settings.source_policy.include_domains", ["docs.example.org"]);
  expect(config.researchEnabled).toBe(true);
});

test("research configuration changes preserve ToolsChanged events and tool availability", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-parallel-"));
  const { ctx, config, events } = context(tmp.path, "http://127.0.0.1:1");
  const plugin = (await import("../src/index")).default as PluginDefinition;
  await plugin.init(ctx);
  const scope = plugin.scopes?.["tools@1"] as unknown as ToolsScopeProvider;
  try {
    expect((await scope.listTools(caller)).map((tool) => tool.name)).toEqual(["web_search", "web_fetch", extra.name]);
    await config.set({ ...config.get(), researchEnabled: false });
    expect((await scope.listTools(caller)).map((tool) => tool.name)).toEqual(["web_search", "web_fetch"]);
    expect(await scope.getTool(caller, extra.name)).toBeNull();
    const disabled = await scope.invokeTool(caller, { name: extra.name, callId: "disabled", input: { query: "topic" } });
    expect(disabled.errorCode).toBe("TOOL_NOT_FOUND");
    await config.set({ ...config.get(), researchEnabled: true });
    expect(await scope.getTool(caller, extra.name)).toMatchObject({ name: extra.name });
    await config.set({ ...config.get(), researchEffort: "low" });
    expect(await scope.getTool(caller, extra.name)).toMatchObject({ inputSchema: { properties: { effort: { default: "low" } } } });
    expect(events).toEqual([
      { provider: name, reason: "removed", added: [], removed: [extra.name] },
      { provider: name, reason: "added", added: [extra.name], removed: [] },
      { provider: name, reason: "updated", added: [], removed: [] },
    ]);
  } finally {
    await plugin.unload?.();
  }
});
