/**
 * Focused, deterministic test of the temporal SOFT-RANK path (offline, no API cost).
 *
 * Two facts are made EQUALLY relevant to the query (identical embeddings) but carry different
 * world-times (validFrom). The only thing that can break the tie is the temporal-fit term, so
 * this isolates it:
 *   - "...in 2022"     → the 2022-dated fact must rank first (point-in-time proximity).
 *   - "...now"         → the most recent fact must rank first ("latest" freshness).
 *   - no time in query → tie preserved (temporal term is a constant 0.5, ranking untouched).
 * Also unit-checks resolveQueryTime and temporalFit directly.
 *
 *   npm run test:temporalrank
 */

import type { EmbeddingProvider } from "../providers/provider.js";
import { InMemoryVectorStore } from "../store/vectorStore.js";
import { retrieve } from "../engine/retriever.js";
import { resolveQueryTime } from "../engine/router.js";
import { temporalFit } from "../engine/scorer.js";
import { DEFAULT_WEIGHTS, type Memory } from "../types.js";

class StubEmbedder implements EmbeddingProvider {
  readonly dim = 4;
  constructor(private queryVec: number[]) {}
  async embed(): Promise<number[][]> {
    return [this.queryVec];
  }
}

const Y2022 = Date.UTC(2022, 6, 1);
const Y2024 = Date.UTC(2024, 6, 1);
const NOW = Date.UTC(2024, 11, 31);

function mem(id: string, text: string, validFrom: number): Memory {
  return {
    id,
    text,
    embedding: [1, 0, 0, 0], // identical relevance for both facts → temporal term decides
    entities: [],
    importance: 0.5,
    strength: 0,
    createdAt: validFrom,
    lastAccessedAt: validFrom,
    accessCount: 0,
    meta: {},
    validFrom,
    validTo: null,
    valid: true,
  };
}

let pass = 0;
let fail = 0;
function check(label: string, cond: boolean) {
  console.log(`${cond ? "✓" : "✗"} ${label}`);
  cond ? pass++ : fail++;
}

async function topId(store: InMemoryVectorStore, query: string): Promise<string> {
  const embedder = new StubEmbedder([1, 0, 0, 0]);
  const tQuery = resolveQueryTime(query);
  const res = await retrieve(embedder, store, query, NOW, {
    tokenBudget: 1024,
    candidates: 10,
    useRerank: false,
    useGraph: false,
    tQuery,
    weights: DEFAULT_WEIGHTS,
  });
  return res.ranked[0]?.memory.id ?? "(none)";
}

async function main() {
  // --- resolveQueryTime unit checks ---
  check("resolveQueryTime('...in 2022') → a 2022 timestamp", resolveQueryTime("What job did I have in 2022?") === Y2022);
  check("resolveQueryTime('...where do I work now') → 'latest'", resolveQueryTime("Where do I work now?") === "latest");
  check("resolveQueryTime('what is my dog\\'s name') → undefined", resolveQueryTime("What is my dog's name?") === undefined);

  // --- temporalFit unit checks ---
  const older = mem("old", "old", Y2022);
  const newer = mem("new", "new", Y2024);
  check("temporalFit(undefined) is a constant 0.5 (no ranking effect)", temporalFit(older, undefined, NOW) === 0.5 && temporalFit(newer, undefined, NOW) === 0.5);
  check("temporalFit(2022) favours the 2022 fact", temporalFit(older, Y2022, NOW) > temporalFit(newer, Y2022, NOW));
  check("temporalFit('latest') favours the newer fact", temporalFit(newer, "latest", NOW) > temporalFit(older, "latest", NOW));
  check("temporalFit is neutral (0.5) when validFrom is missing", temporalFit({ ...older, validFrom: null }, Y2022, NOW) === 0.5);

  // --- integration through retrieve() ---
  const store = new InMemoryVectorStore();
  store.upsert(mem("job2022", "[2022] I worked as a barista.", Y2022));
  store.upsert(mem("job2024", "[2024] I work as a software engineer.", Y2024));

  check("point-in-time: 'what job in 2022' ranks the 2022 fact first", (await topId(store, "What job did I have in 2022?")) === "job2022");
  check("latest: 'what job do I have now' ranks the 2024 fact first", (await topId(store, "What job do I have now?")) === "job2024");

  console.log(`\n${fail === 0 ? "✓ PASS" : "✗ FAIL"}: ${pass}/${pass + fail} temporal-rank checks passed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
