/**
 * Deterministic test of the A-MEM replication (no real LLM). A controlled stub Provider returns
 * valid analyze/evolution JSON and topic-coded embeddings, so we can assert the paper's
 * mechanics actually happen: note construction (K/G/X), link generation, memory evolution
 * (neighbour tags/context updated), and cosine retrieval.
 *
 *   npm run test:amem
 */

import type { ChatMessage, Provider } from "../providers/provider.js";
import { AMem } from "../amem/amem.js";

// topic-coded embeddings so cosine ranking is fully controlled
const TOPICS: Record<string, number[]> = {
  typescript: [1, 0, 0, 0],
  tokyo: [0, 1, 0, 0],
  business: [0, 0, 1, 0],
  commute: [0, 0, 0, 1],
};
function topicVec(text: string): number[] {
  const t = text.toLowerCase();
  for (const k of Object.keys(TOPICS)) if (t.includes(k)) return TOPICS[k]!;
  return [0.25, 0.25, 0.25, 0.25];
}

class StubProvider implements Provider {
  readonly dim = 4;
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map(topicVec);
  }
  async chat(messages: ChatMessage[]): Promise<string> {
    const sys = messages[0]?.content ?? "";
    const user = messages[messages.length - 1]?.content ?? "";
    if (sys.includes("structured analysis")) {
      const kw = (user.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length > 4).slice(0, 3);
      return JSON.stringify({ keywords: kw, context: "about " + (kw[0] ?? "general"), tags: ["personal"] });
    }
    if (sys.includes("evolution agent")) {
      const ids = [...user.matchAll(/id:([0-9a-f-]{36})/g)].map((m) => m[1]);
      return JSON.stringify({
        should_evolve: true,
        actions: ["strengthen", "update_neighbor"],
        suggested_connections: ids.slice(0, 1),
        tags_to_update: ["evolved-self"],
        new_context_neighborhood: ids.map(() => "evolved context"),
        new_tags_neighborhood: ids.map(() => ["evolved-nbr"]),
      });
    }
    return "{}";
  }
}

async function main() {
  const amem = new AMem(new StubProvider(), { topK: 5 });
  const n1 = await amem.addNote("The user strongly prefers TypeScript over Python.");
  const n2 = await amem.addNote("The user lives in Tokyo and leads engineering.");
  await amem.addNote("The user graduated with a Business Administration degree.");
  await amem.addNote("The user's commute is 45 minutes each way.");

  const all = amem.all();
  const linked = all.filter((n) => n.links.length > 0);
  const evolvedNbr = all.some((n) => n.tags.includes("evolved-nbr"));
  const constructed = all.every((n) => n.keywords.length > 0 && n.context !== "General");

  const r = await amem.retrieve("Do I prefer TypeScript or Python?", 1);
  const topIsTs = r.length > 0 && r[0]!.id === n1.id;

  const checks: [string, boolean][] = [
    ["note construction populated K/G/X for every note", constructed],
    ["link generation created at least one link", linked.length > 0],
    ["memory evolution updated a neighbour's tags", evolvedNbr],
    ["self-note got strengthened tags (evolved-self)", all.some((n) => n.tags.includes("evolved-self"))],
    ["retrieval returns the TypeScript note for a TS query", topIsTs],
    ["all 4 notes stored", amem.size() === 4],
    ["links reference real note ids", linked.every((n) => n.links.every((id) => all.some((m) => m.id === id)))],
  ];

  console.log(`\nA-MEM replication — mechanics check (stub LLM, deterministic)\n`);
  console.log(`notes: ${amem.size()} · linked: ${linked.length} · n2.links=${n2.links.length}`);
  let pass = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
  }
  console.log(`\n${pass}/${checks.length} checks passed\n`);
  process.exit(pass === checks.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
