import { expect, test } from "bun:test";
import { extra } from "../src/extra";
import { defaults } from "../src/settings";
import { fakeApi } from "./helpers";

test("research uses bearer auth, ignores intermediate items and deduplicates citations", async () => {
  const citation = { type: "url_citation", url: "https://a.test", title: "Source" };
  const { seen, client } = fakeApi(() => ({
    output: [
      { type: "web_search_call" },
      { type: "message", content: [{ type: "output_text", text: "Answer", annotations: [citation, citation] }] },
    ],
  }));
  const result = await extra.execute(
    { query: "topic", effort: "high" },
    defaults,
    client,
    AbortSignal.timeout(500),
  );
  expect(seen[0]).toMatchObject({
    path: "/v1/responses",
    body: { input: "topic", reasoning: { effort: "high" } },
  });
  expect(seen[0]?.headers.get("authorization")).toBe("Bearer k-123");
  expect(result).toBe("Answer\n\n[1] Source\nhttps://a.test");
});

test("research sends the configured default effort when omitted", async () => {
  const { client, seen } = fakeApi(() => ({
    output: [{ type: "message", content: [{ type: "output_text", text: "Answer" }] }],
  }));
  await extra.execute({ query: "topic" }, { ...defaults, researchEffort: "low" }, client, AbortSignal.timeout(500));
  expect(seen[0]?.body.reasoning).toEqual({ effort: "low" });
});
