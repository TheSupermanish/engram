import { loadEnv } from "../env.js";
loadEnv();
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProvider } from "../providers/factory.js";
import { MemoryAgent } from "../engine/memoryAgent.js";
import { isConstraint } from "../types.js";
import { cosine } from "../store/vectorStore.js";
import { queryConcepts } from "../engine/retriever.js";

// Diagnose WHY Wave 2 concept-embedding activation fires 0%: is governsEmbedding set, and what are
// the real query<->governs cosines vs the 0.6 threshold?
async function main() {
  const { provider } = makeProvider();
  const data = JSON.parse(readFileSync(join(process.cwd(), ".data", "locomo_plus.json"), "utf8"));
  const N = Number(process.env.DIAG_N ?? 4);
  // one of each type
  const seenTypes = new Set<string>();
  const cases = [] as any[];
  for (const e of data) { if (!seenTypes.has(e.relation_type)) { seenTypes.add(e.relation_type); cases.push(e); } if (cases.length >= N) break; }

  for (const c of cases) {
    let clock = Date.UTC(2024, 0, 1);
    const agent = new MemoryAgent(provider, { clock: () => clock });
    await agent.remember(c.cue_dialogue, {});
    const constraints = agent.allMemories().filter(isConstraint);
    const concepts = queryConcepts(c.trigger_query);
    const [qVec] = await provider.embed([c.trigger_query]);          // full trigger sentence
    const [cVec] = await provider.embed([concepts.join(", ")]);      // concept-focused
    console.log(`\n=== ${c.relation_type} ===`);
    console.log(`TRIGGER: ${c.trigger_query}`);
    console.log(`query concepts: [${concepts.join(", ")}]`);
    if (!constraints.length) { console.log("  (no constraints created)"); continue; }
    for (const m of constraints) {
      const hasEmb = !!m.governsEmbedding?.length;
      const cosFull = hasEmb && qVec ? cosine(qVec, m.governsEmbedding!) : null;
      const cosConc = hasEmb && cVec ? cosine(cVec, m.governsEmbedding!) : null;
      console.log(`  [${m.kind}] "${m.text}"`);
      console.log(`     governs: [${(m.governs ?? []).join(", ")}]`);
      console.log(`     cos(fullTrigger,governs)=${cosFull === null ? "n/a" : cosFull.toFixed(3)}  cos(concepts,governs)=${cosConc === null ? "n/a" : cosConc.toFixed(3)}  gain=${cosFull !== null && cosConc !== null ? (cosConc - cosFull >= 0 ? "+" : "") + (cosConc - cosFull).toFixed(3) : "n/a"}`);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
