/**
 * Focused, deterministic test of the graph layer (offline, no API cost).
 *
 * Multi-hop scenario: the answer fact ("Acme is headquartered in Berlin") is ORTHOGONAL to
 * the query embedding, so vector search ranks it below the candidate cutoff and never
 * retrieves it. But it shares the entity "Acme" with a fact the query DOES retrieve, so graph
 * expansion surfaces it. We run retrieval with the graph off vs on and assert the difference.
 *
 * Embeddings are hand-set (not model-derived) so the similarity ordering is exact and the
 * test is deterministic.
 *
 *   npm run test:graph
 */

import type { EmbeddingProvider } from "../providers/provider.js";
import { InMemoryVectorStore } from "../store/vectorStore.js";
import { MemoryGraph } from "../engine/graph.js";
import { retrieve } from "../engine/retriever.js";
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

function mem(id: string, text: string, embedding: number[], entities: string[]): Memory {
  return {
    id,
    text,
    embedding,
    entities,
    importance: 0.5,
    strength: 0,
    createdAt: now,
    lastAccessedAt: now,
    accessCount: 0,
    meta: {},
  };
}

async function main() {
  // query ~ [1,0,0,0]; A is close, distractors moderate, B (answer) orthogonal => lowest sim.
  const q = [1, 0, 0, 0];
  const facts = [
    mem("A", "Alice is my CTO and she works at Acme.", [0.95, 0.31, 0, 0], ["alice", "acme"]),
    mem("B", "Acme is headquartered in Berlin.", [0, 1, 0, 0], ["acme", "berlin"]), // answer
    mem("d1", "I had pasta for lunch yesterday.", [0.6, 0, 0.8, 0], ["pasta"]),
    mem("d2", "My dog's name is Rex.", [0.5, 0, 0, 0.87], ["rex"]),
    mem("d3", "I enjoy hiking on weekends.", [0.3, 0, 0.95, 0], ["hiking"]),
  ];

  const store = new InMemoryVectorStore();
  const graph = new MemoryGraph();
  for (const m of facts) {
    store.upsert(m);
    graph.link(m.id, m.entities);
  }

  const embedder = new StubEmbedder(q);
  const query = "What city is my CTO's employer based in?";
  const baseOpts = { tokenBudget: 1024, candidates: 3, weights: DEFAULT_WEIGHTS };
  const target = "Acme is headquartered in Berlin.";

  const without = await retrieve(embedder, store, query, now, { ...baseOpts, useRerank: false, useGraph: false });
  const withGraph = await retrieve(embedder, store, query, now, { ...baseOpts, useRerank: false, useGraph: true }, undefined, graph);

  const inWithout = without.selected.some((s) => s.memory.text === target);
  const inWith = withGraph.selected.some((s) => s.memory.text === target);

  console.log(`\nQuery: ${query}`);
  console.log(`Answer fact: "${target}"  (orthogonal to query embedding)\n`);
  console.log(`candidates fetched per query: ${baseOpts.candidates} (of ${facts.length} memories)\n`);
  console.log(`WITHOUT graph: answer fact retrieved? ${inWithout ? "✓ yes" : "✗ NO"}`);
  console.log(`   selected: ${without.selected.map((s) => s.memory.id).join(", ")}`);
  console.log(`\nWITH graph:    answer fact retrieved? ${inWith ? "✓ yes" : "✗ no"}  (graphExpanded=${withGraph.graphExpanded})`);
  console.log(`   selected: ${withGraph.selected.map((s) => s.memory.id).join(", ")}`);

  const pass = !inWithout && inWith;
  console.log(`\n${pass ? "✓ PASS" : "✗ FAIL"}: graph expansion surfaced a multi-hop fact that vector search missed.\n`);
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
