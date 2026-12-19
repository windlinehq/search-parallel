import type { Definition } from "./tools";
import { clip, formatHits } from "./format";
import { ProviderError } from "./http";
import type { Config } from "./config";

interface Part {
  type: string;
  text?: string;
  annotations?: { type: string; url?: string; title?: string }[];
}

export const extra: Definition = {
  name: "web_research",
  tags: ["research", "deep", "synthesis", "citations"],
  description:
    "Research a question and synthesize sources using Parallel Responses. Higher effort takes longer and may cost more.",
  required: ["query"],
  properties: {
    query: { type: "string", pattern: "\\S", maxLength: 8192 },
    effort: { type: "string", enum: ["low", "medium", "high"] },
  },
  async execute({ query, effort, maxCharacters }, config: Config, http, signal) {
    const res = (await http.post(
      "/v1/responses",
      {
        model: "parallel",
        input: query,
        reasoning: { effort: effort ?? config.researchEffort },
      },
      signal,
    )) as { output: { type: string; content?: Part[] }[] };
    const parts = res.output
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === "output_text");
    const answer = parts
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (!answer) throw new ProviderError("Parallel returned no research answer.");
    const sources = new Map<string, string | undefined>();
    for (const part of parts)
      for (const a of part.annotations ?? []) {
        if (a.type === "url_citation" && a.url) sources.set(a.url, a.title);
      }
    const text = clip(answer, maxCharacters ?? Math.min(50000, config.maxCharacters * 4));
    const hits = [...sources].map(([url, title]) => ({ url, title }));
    return hits.length ? text + "\n\n" + formatHits(hits, config.maxCharacters) : text;
  },
};
