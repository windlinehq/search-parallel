import { expect, test } from "bun:test";

const manifest = JSON.parse(await Bun.file(new URL("../windline.json", import.meta.url)).text()) as {
  provides: string[];
  permissions: string[];
  config: {
    $schema: string;
    properties: Record<string, Record<string, unknown>>;
  };
};

test("manifest exposes only safe configuration fields and uses the 2020-12 schema", () => {
  expect(manifest.config.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  expect(manifest.provides).toEqual(["tools@1"]);

  const properties = manifest.config.properties;
  const editable = Object.entries(properties)
    .filter(([, schema]) => (schema["x-windline"] as { editable?: boolean } | undefined)?.editable === true)
    .map(([name]) => name)
    .sort();
  expect(editable).toEqual([
    "apiKeySecret",
    "excludeDomains",
    "includeDomains",
    "maxCharacters",
    "mode",
    "numResults",
    "researchEffort",
    "researchEnabled",
    "timeoutMs",
    "extendedTimeoutMs",
  ].sort());
  expect(properties.baseUrl["x-windline"]).toEqual({ live: true });
  expect(properties.apiKeyEnv["x-windline"]).toEqual({ live: true, setup: true });
  expect(Object.keys(properties)).not.toContain("apiKey");
  expect(manifest.permissions).toContain("config.plugins.windline-search-parallel.read");
  expect(manifest.permissions).toContain("config.plugins.windline-search-parallel.write");
  expect(manifest.permissions).toContain("config.plugins.windline-search-parallel.action.store-api-key");
});
