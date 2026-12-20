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
    const texts: (string | undefined)[] = [];
    const sources = new Map<string, string | undefined>();
    for (let i = 0; i < res.output.length; i++) {
      const item = res.output[i]!;
      if (item.type !== "message" || !item.content) continue;
      const content = item.content;
      for (let j = 0; j < content.length; j++) {
        const part = content[j]!;
        if (part.type !== "output_text") continue;
        texts.push(part.text);
        if (part.annotations) {
          for (let k = 0; k < part.annotations.length; k++) {
            const a = part.annotations[k]!;
            if (a.type === "url_citation" && a.url) sources.set(a.url, a.title);
          }
        }
      }
    }
    const answer = texts.join("\n").trim();
    if (!answer) throw new ProviderError("Parallel returned no research answer.");
    const text = clip(answer, maxCharacters ?? Math.min(50000, config.maxCharacters * 4));
    if (sources.size === 0) return text;
    const hits: { url: string; title: string | undefined }[] = [];
    for (const [url, title] of sources) hits.push({ url, title });
    return text + "\n\n" + formatHits(hits, config.maxCharacters);
  },
};
