/**
 * Vector store interface + a pure-TS brute-force implementation for v0.
 *
 * Brute-force cosine is exact and dependency-free — perfect for v0 (thousands of memories).
 * The interface is the contract; for scale we drop in an HNSW/Qdrant-backed implementation
 * later WITHOUT touching the engine. (Vector ANN gives ~tens-of-ms search over millions of
 * items — see design doc §3.1.)
 */

import type { Memory } from "../types.js";

export interface VectorStore {
  upsert(memory: Memory): void;
  delete(id: string): void;
  get(id: string): Memory | undefined;
  all(): Memory[];
  /** Top-k by cosine similarity to `queryVec`. Returns memory + raw similarity in [-1,1]. */
  search(queryVec: number[], k: number): { memory: Memory; similarity: number }[];
  size(): number;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export class InMemoryVectorStore implements VectorStore {
  private memories = new Map<string, Memory>();

  upsert(memory: Memory): void {
    this.memories.set(memory.id, memory);
  }

  delete(id: string): void {
    this.memories.delete(id);
  }

  get(id: string): Memory | undefined {
    return this.memories.get(id);
  }

  all(): Memory[] {
    return [...this.memories.values()];
  }

  search(queryVec: number[], k: number): { memory: Memory; similarity: number }[] {
    const scored = this.all().map((memory) => ({
      memory,
      similarity: cosine(queryVec, memory.embedding),
    }));
    scored.sort((a, b) => b.similarity - a.similarity);
    return scored.slice(0, k);
  }

  size(): number {
    return this.memories.size;
  }
}
