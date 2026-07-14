/**
 * Memory graph — entity/triple knowledge graph with Personalized PageRank (HippoRAG 2).
 *
 * Two edge families over three node kinds:
 *   - PASSAGE nodes  = memory ids
 *   - PHRASE  nodes  = normalized entities / triple endpoints
 *   - context edges  : passage <-> its phrases            (co-occurrence, weight 1)
 *   - relation edges : phrase  <-> phrase  (from triples) (weight 1)
 *
 * `neighbors()` (1-hop) is the cheap fallback used by the legacy retriever path. `pageRank()`
 * is the multi-hop ranker: a single power-iteration pass propagates query-seeded mass across
 * relation+context edges, so a query about A surfaces C through A-rel-B, B-in-passage-C — the
 * multi-hop reasoning pure vector search cannot do, at sub-ms cost (no per-hop LLM call).
 *
 * Triple extraction (the LLM write path that fills `addTriples`) layers on top; with no triples
 * the graph degrades to the entity co-occurrence behavior. All signatures are backward-compatible.
 */

export interface KGEdge {
  src: string; // normalized phrase
  dst: string; // normalized phrase
  label: string; // relation r
  memoryId: string; // provenance
}

export interface PageRankOpts {
  d: number; // damping (HippoRAG: 0.5 — keeps mass near seeds)
  iters: number; // power-iteration cap
  eps: number; // L1 convergence threshold
  /** Down-weight edges INTO high-degree hub nodes by 1/degree(target). Mitigation for the
   *  over-smoothing failure (hubs like "user" flooding mass). Off by default (legacy behavior). */
  specificity?: boolean;
}

export class MemoryGraph {
  private entityToMemories = new Map<string, Set<string>>();
  private memoryToEntities = new Map<string, string[]>();
  private relEdges: KGEdge[] = [];

  private norm(e: string): string {
    return e.trim().toLowerCase();
  }

  link(memoryId: string, entities: string[]): void {
    this.unlink(memoryId); // idempotent: re-linking on UPDATE replaces old entities + edges
    const norm = entities.map((e) => this.norm(e)).filter(Boolean);
    this.memoryToEntities.set(memoryId, norm);
    for (const e of norm) {
      let set = this.entityToMemories.get(e);
      if (!set) {
        set = new Set();
        this.entityToMemories.set(e, set);
      }
      set.add(memoryId);
    }
  }

  /** Add relation edges from a memory's triples; triple endpoints also become phrase nodes of
   *  the passage (context edges), so PPR can route through them. Call AFTER link(). */
  addTriples(memoryId: string, triples: { s: string; r: string; o: string }[]): void {
    if (!triples.length) return;
    const phrases = new Set(this.memoryToEntities.get(memoryId) ?? []);
    for (const t of triples) {
      const s = this.norm(t.s);
      const o = this.norm(t.o);
      if (!s || !o) continue;
      this.relEdges.push({ src: s, dst: o, label: t.r || "rel", memoryId });
      for (const p of [s, o]) {
        if (!phrases.has(p)) {
          phrases.add(p);
          let set = this.entityToMemories.get(p);
          if (!set) {
            set = new Set();
            this.entityToMemories.set(p, set);
          }
          set.add(memoryId);
        }
      }
    }
    this.memoryToEntities.set(memoryId, [...phrases]);
  }

  unlink(memoryId: string): void {
    const ents = this.memoryToEntities.get(memoryId);
    if (ents) {
      for (const e of ents) {
        const set = this.entityToMemories.get(e);
        if (set) {
          set.delete(memoryId);
          if (!set.size) this.entityToMemories.delete(e);
        }
      }
      this.memoryToEntities.delete(memoryId);
    }
    if (this.relEdges.length) {
      this.relEdges = this.relEdges.filter((e) => e.memoryId !== memoryId);
    }
  }

  /** Memory ids sharing >=1 phrase with any seed (1-hop), excluding the seeds themselves. */
  neighbors(seedIds: string[], limit = 20): string[] {
    const seeds = new Set(seedIds);
    const found = new Set<string>();
    for (const id of seedIds) {
      for (const e of this.memoryToEntities.get(id) ?? []) {
        for (const other of this.entityToMemories.get(e) ?? []) {
          if (!seeds.has(other)) found.add(other);
          if (found.size >= limit) return [...found];
        }
      }
    }
    return [...found];
  }

  /** True if the phrase exists as a node (used for query-to-phrase seeding). */
  hasPhrase(phrase: string): boolean {
    return this.entityToMemories.has(this.norm(phrase));
  }

  /** Associative lookup: all memory ids linked to ANY of the given concepts/entities.
   *  This is the concept -> memory direction (vs neighbors() which is memory -> memory), used by
   *  cognitive-constraint activation: a query concept ("food") reaches the constraint that
   *  governs it ("vegetarian") even when their TEXT is dissimilar. */
  memoriesForEntities(entities: string[]): string[] {
    const out = new Set<string>();
    for (const e of entities) {
      const set = this.entityToMemories.get(this.norm(e));
      if (set) for (const id of set) out.add(id);
    }
    return [...out];
  }

  /** IDF-like specificity: rare phrases (in few passages) get more seeding weight than hubs. */
  specificity(phrase: string): number {
    const n = this.entityToMemories.get(this.norm(phrase))?.size ?? 1;
    return 1 / n;
  }

  /**
   * Personalized PageRank over the undirected union of context + relation edges.
   *   x_{t+1}[n] = d * reset[n] + (1-d) * Σ_{m~n} x_t[m] * w(m,n) / outdeg(m)
   * `reset` is the (already-normalized) personalization vector over node ids (phrases AND
   * passage ids). Returns stationary scores for every reachable node. Read passage-node
   * (memory id) entries for the ranked memories.
   */
  pageRank(reset: Map<string, number>, opts: PageRankOpts): Map<string, number> {
    // Deduped weighted adjacency: a phrase that is both a linked entity AND a triple endpoint
    // must NOT get a double-weighted edge (critic bug #3). Map<node, Map<nbr, weight>> + max.
    const adj = new Map<string, Map<string, number>>();
    const addEdge = (a: string, b: string, w: number) => {
      let m = adj.get(a);
      if (!m) {
        m = new Map();
        adj.set(a, m);
      }
      m.set(b, Math.max(m.get(b) ?? 0, w));
    };
    for (const [mid, phrases] of this.memoryToEntities) {
      for (const p of phrases) {
        addEdge(mid, p, 1); // context edge (undirected)
        addEdge(p, mid, 1);
      }
    }
    for (const e of this.relEdges) {
      addEdge(e.src, e.dst, 1); // relation edge (undirected)
      addEdge(e.dst, e.src, 1);
    }

    // Raw degree per node (for the specificity hub-damping mitigation).
    const deg = new Map<string, number>();
    for (const [n, nbrs] of adj) deg.set(n, nbrs.size);
    // Effective edge weight: optionally divide by target degree so mass prefers SPECIFIC
    // (low-degree) neighbors over hubs.
    const ew = (target: string, w: number) =>
      opts.specificity ? w / (deg.get(target) ?? 1) : w;

    const outW = new Map<string, number>();
    for (const [n, nbrs] of adj) {
      let s = 0;
      for (const [nbr, w] of nbrs) s += ew(nbr, w);
      outW.set(n, s);
    }

    // Normalize the reset vector to sum 1 so mass is conserved even for weighted multi-seed
    // resets (e.g. specificity-weighted seeds summing to >1) — otherwise scores aren't
    // comparable across queries (round-2 critic note).
    let rs = 0;
    for (const v of reset.values()) rs += v;
    const R = rs > 0 ? new Map([...reset].map(([k, v]) => [k, v / rs] as const)) : reset;

    // Standard personalized PageRank, mass-conserving. NO per-iteration renormalization
    // (critic bug #1 — it corrupted the stationary distribution and the convergence test).
    // Dangling mass (nodes with no out-edges) is redistributed over the reset vector
    // (critic bug #2 — previously this mass silently vanished).
    let x = new Map(R);
    for (let it = 0; it < opts.iters; it++) {
      const next = new Map<string, number>();
      for (const [n, r] of R) next.set(n, opts.d * r); // teleport
      let dangling = 0;
      for (const [n, xn] of x) {
        if (xn === 0) continue;
        const nbrs = adj.get(n);
        const out = outW.get(n) ?? 0;
        if (!nbrs || out === 0) {
          dangling += (1 - opts.d) * xn; // node has no out-edges → reteleport its mass
          continue;
        }
        const share = ((1 - opts.d) * xn) / out;
        for (const [nbr, w] of nbrs) next.set(nbr, (next.get(nbr) ?? 0) + share * ew(nbr, w));
      }
      if (dangling > 0) for (const [n, r] of R) next.set(n, (next.get(n) ?? 0) + dangling * r);
      let delta = 0;
      for (const k of new Set([...x.keys(), ...next.keys()]))
        delta += Math.abs((next.get(k) ?? 0) - (x.get(k) ?? 0));
      x = next;
      if (delta < opts.eps) break;
    }
    return x;
  }

  stats(): { entities: number; linked: number; relations: number } {
    return {
      entities: this.entityToMemories.size,
      linked: this.memoryToEntities.size,
      relations: this.relEdges.length,
    };
  }

  /**
   * Force-graph snapshot for the UI: entity nodes (with degree = #memories they appear in),
   * memory nodes, and the memory↔entity context edges. Capped by picking the highest-degree
   * entities first (the connective tissue of the graph), then only memories/edges touching them,
   * so the visualization stays legible on large stores.
   */
  snapshot(entityCap = 60, memoryCap = 200): {
    entities: { id: string; degree: number }[];
    memories: string[];
    edges: { from: string; to: string }[];
    relations: { src: string; dst: string; label: string }[];
  } {
    const entities = [...this.entityToMemories.entries()]
      .map(([id, mems]) => ({ id, degree: mems.size }))
      .sort((a, b) => b.degree - a.degree)
      .slice(0, entityCap);
    const keepEnt = new Set(entities.map((e) => e.id));
    const memSet = new Set<string>();
    const edges: { from: string; to: string }[] = [];
    for (const [mid, phrases] of this.memoryToEntities) {
      for (const p of phrases) {
        if (!keepEnt.has(p)) continue;
        if (memSet.size >= memoryCap && !memSet.has(mid)) continue;
        memSet.add(mid);
        edges.push({ from: mid, to: p });
      }
    }
    // Typed entity→entity relation edges (the GraphRAG knowledge graph), deduped and scoped
    // to the kept entities so the viz stays legible.
    const seen = new Set<string>();
    const relations: { src: string; dst: string; label: string }[] = [];
    for (const e of this.relEdges) {
      if (!keepEnt.has(e.src) || !keepEnt.has(e.dst)) continue;
      const key = `${e.src} ${e.label} ${e.dst}`;
      if (seen.has(key)) continue;
      seen.add(key);
      relations.push({ src: e.src, dst: e.dst, label: e.label });
    }
    return { entities, memories: [...memSet], edges, relations };
  }
}
