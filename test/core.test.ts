import { expect, test } from "bun:test";
import { startCore } from "@windline/core";
import type { PluginContext, PluginDefinition, ToolResult, ToolSpec } from "@windline/sdk";
import { mkdir, mkdtempDisposable, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { provider } from "../src/provider";
import { extra } from "../src/extra";
import { kernel } from "./fixture";

test("Core loads the plugin and routes deferred calls to a local API", async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "search-core-"));
  const home = tmp.path;
  const requests: string[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(new URL(req.url).pathname);
      return Response.json(kernel.reply);
    },
  });
  const name = "windline-search-" + provider.id;
  const fixture = join(home, "plugins", "test-client");
  await mkdir(fixture, { recursive: true });
  await symlink(resolve(import.meta.dir, ".."), join(home, "plugins", name), "dir");
  await writeFile(
    join(home, "config.toml"),
    `[${name}]\nbaseUrl = "${server.url.href}"\napiKeyEnv = "TEST_SEARCH_KEY"\nincludeDomains = ["example.test"]\nresearchEnabled = true\nresearchEffort = "low"\n`,
  );
  await writeFile(
    join(fixture, "windline.json"),
    JSON.stringify({
      name: "test-client",
      entry: "index.js",
      require: ["tools@1"],
    }),
  );
  let ctx!: PluginContext;
  const path = join(fixture, "index.js");
  await writeFile(path, "export default {};");
  Object.assign((await import(path)).default, {
    init(context) {
      ctx = context;
    },
  } satisfies PluginDefinition);
  const previous = process.env.TEST_SEARCH_KEY;
  process.env.TEST_SEARCH_KEY = "test-key";
  try {
    const core = await startCore({ home, log() {} });
    try {
      expect(core.rejected).toEqual([]);
      const description = await ctx.config.describe(core.getRootCliToken(), name);
      expect(description.values).toMatchObject({ includeDomains: ["example.test"], researchEffort: "low" });
      expect(description.values).not.toHaveProperty("baseUrl");
      expect(description.values).not.toHaveProperty("apiKeyEnv");
      const call = (method: string, ...args: unknown[]) => ctx.scopes.call("tools@1", name, method, ...args);
      const specs = (await call("listTools")) as ToolSpec[];
      expect(specs.map((spec) => spec.name)).toEqual(["web_search", "web_fetch", extra.name]);
      expect(
        specs.every((spec) => spec.deferred && spec.provider === name && spec.tags?.includes(provider.id)),
      ).toBe(true);
      expect(await call("listTools", { tags: ["extract"] })).toEqual([specs[1]!]);
      expect(await call("getTool", extra.name)).toEqual(specs[2]);
      expect(specs[2]?.inputSchema.properties).toMatchObject({ effort: { default: "low" } });
      const result = (await call("invokeTool", {
        name: "web_search",
        callId: "search",
        input: { query: "test" },
      })) as ToolResult;
      expect(result.content).toEqual([{ type: "text", text: kernel.output }]);
      await call("invokeTool", {
        name: "web_fetch",
        callId: "fetch",
        input: { urls: ["https://example.test/a"] },
      });
      expect(requests).toEqual([kernel.searchPath, kernel.fetchPath]);
    } finally {
      await core.stop();
      expect(core.unloadErrors).toEqual([]);
    }
  } finally {
    if (previous === undefined) delete process.env.TEST_SEARCH_KEY;
    else process.env.TEST_SEARCH_KEY = previous;
  }
});
