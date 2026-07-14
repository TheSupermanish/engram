
import type { EmbeddingProvider } from "../providers/provider.js";
import { InMemoryVectorStore } from "../store/vectorStore.js";
import { MemoryGraph } from "../engine/graph.js";
import { retrieve } from "../engine/retriever.js";
import { activateConstraints } from "../engine/constraints.js";
import { DEFAULT_WEIGHTS, type Memory } from "../types.js";

/** Returns a fixed 4-d vector for the query; memory embeddings are set directly. */
class StubEmbedder implements EmbeddingProvider {
  readonly dim = 4;
  constructor(private queryVec: number[]) {}
  async embed(): Promise<number[][]> {
    return [this.queryVec];
  }
}

const now = 1_000_000;

function mem(id: string, text: string, embedding: number[], entities: string[], kind: Memory["kind"] = "episodic", governs: string[] = [], importance = 0.5): Memory {
  return {
    id,
    text,
    embedding,
    entities,
    importance,
    strength: 0,
    createdAt: now,
    lastAccessedAt: now,
    accessCount: 0,
    meta: {},
    kind,
    governs,
  };
}

async function main() {
  // query ~ E1, orthogonal to C1
  const q = [1, 0, 0, 0];
  const facts: Memory[] = [
    mem("E1", "We had a great dinner at a restaurant last week.", [0.95, 0.31, 0, 0], ["food", "dining"]),
    // The relevant constraint: orthogonal embedding (similarity can't find it), governs "food".
    mem("C1", "I am vegetarian.", [0, 1, 0, 0], [], "value", ["food", "dining", "restaurant"], 0.5),
    // A HIGHER-importance but IRRELEVANT constraint. The `standing` safety net (top-by-importance)
    // would surface THIS one, so passing requires the associative graph path to find C1 instead.
    mem("C2", "I am saving money to buy a house.", [0, 0, 1, 0], [], "goal", ["finance", "budget", "spending"], 0.9),
    mem("d1", "I need to buy a new laptop.", [0.6, 0, 0.8, 0], ["laptop"]),
    mem("d2", "The financial report is due next Tuesday.", [0.5, 0, 0, 0.87], ["report"]),
  ];

  const store = new InMemoryVectorStore();
  const graph = new MemoryGraph();
  for (const m of facts) {
    store.upsert(m);
    graph.link(m.id, m.entities);
    if (m.kind && m.governs) {
        graph.link(m.id, m.governs);
    }
  }

  const embedder = new StubEmbedder(q);
  const query = "Where should we eat tonight?";
  const baseOpts = { tokenBudget: 1024, candidates: 3, weights: DEFAULT_WEIGHTS };
  const constraint = facts.find((f) => f.id === "C1")!;

  const similarityResult = await retrieve(embedder, store, query, now, { ...baseOpts, useRerank: false, useGraph: false });
  const inSimilarity = similarityResult.selected.some((s) => s.memory.id === constraint.id);

  const seeds = ["food", "dining"];
  // standingLimit=1 => the safety net can only hold the single highest-importance constraint (C2,
  // the irrelevant one). So C1 can ONLY be surfaced by the associative graph path, not the fallback.
  const activationResult = activateConstraints(store, graph, seeds, { standingLimit: 1 });
  const inActivated = activationResult.activated.some((m) => m.id === constraint.id);
  const inStanding = activationResult.standing.some((m) => m.id === constraint.id);
  const inActivation = inActivated; // require the true associative path, not the standing fallback

  console.log(`
Query: ${query}`);
  console.log(`Constraint: "${constraint.text}" (orthogonal embedding)
`);
  console.log(`(a) Similarity-only retrieval: constraint retrieved? ${inSimilarity ? "✓ yes" : "✗ NO"}`)
  console.log(`   -> selected: ${similarityResult.selected.map((s) => s.memory.id).join(", ")}`);

  console.log(`
(b) Associative activation (seeds: ${seeds.join(", ")}): constraint retrieved? ${inActivation ? "✓ YES" : "✗ no"}`)
  console.log(`   -> activated: ${activationResult.activated.map((m) => m.id).join(", ") || "(none)"}`);
  console.log(`   -> standing: ${activationResult.standing.map((m) => m.id).join(", ") || "(none)"}`);

  const pass = !inSimilarity && inActivation;
  console.log(`
${pass ? "✓ PASS" : "✗ FAIL"}: associative activation surfaced a constraint that similarity search missed.
`);

  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
