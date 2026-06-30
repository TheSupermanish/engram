/**
 * Deterministic tests of the Personalized-PageRank multi-hop ranker (no LLM, no embeddings).
 *
 * Scenario A (sanity): clean disjoint chain vs zero-path distractors. Per the adversarial
 *   review this is NEAR-TRIVIAL — distractors share no path so are provably 0. Kept only as a
 *   smoke test that mass propagates and decays.
 *
 * Scenario B (DECISIVE — the kill-gate): hub contamination. A high-degree "user" phrase links
 *   the seed's passage to 30 unrelated distractors, exactly the LongMemEval regime ("user"/"I"
 *   appear in every turn). The real question: does the 3-hop true answer (M_C) still outrank
 *   the hub-connected distractors, or does PPR mass flood the hub and bury the needle? It also
 *   runs the width-matched phrase-overlap control (experiment-7 null hypothesis): overlap
 *   cannot see M_C (shares no phrase with the seed), so PPR must surface it to earn its place.
 *
 *   npm run test:ppr
 */

import { MemoryGraph, type PageRankOpts } from "../engine/graph.js";

const OPTS: PageRankOpts = { d: 0.5, iters: 100, eps: 1e-9 };

function chain(g: MemoryGraph) {
  g.link("M_A", ["alice", "acme"]);
  g.addTriples("M_A", [{ s: "alice", r: "works_at", o: "acme" }]);
  g.link("M_B", ["acme", "berlin"]);
  g.addTriples("M_B", [{ s: "acme", r: "located_in", o: "berlin" }]);
  g.link("M_C", ["berlin", "oktoberfest"]);
  g.addTriples("M_C", [{ s: "berlin", r: "hosts", o: "oktoberfest" }]);
}

function report(name: string, checks: [string, boolean][]): number {
  console.log(`\n--- ${name} ---`);
  let pass = 0;
  for (const [c, ok] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${c}`);
    if (ok) pass++;
  }
  return pass;
}

function scenarioA(): number {
  const g = new MemoryGraph();
  chain(g);
  for (const [id, ents, tri] of [
    ["D1", ["bob", "pizza"], { s: "bob", r: "likes", o: "pizza" }],
    ["D2", ["carol", "tennis"], { s: "carol", r: "plays", o: "tennis" }],
    ["D3", ["dave", "tesla"], { s: "dave", r: "drives", o: "tesla" }],
  ] as const) {
    g.link(id, ents as unknown as string[]);
    g.addTriples(id, [tri]);
  }
  const ppr = g.pageRank(new Map([["alice", 1]]), OPTS);
  const s = (id: string) => ppr.get(id) ?? 0;
  const maxD = Math.max(s("D1"), s("D2"), s("D3"));
  console.log(`\n[A clean] M_A=${s("M_A").toFixed(5)} M_B=${s("M_B").toFixed(5)} M_C=${s("M_C").toFixed(5)} maxDistractor=${maxD.toFixed(5)}`);
  return report("Scenario A (sanity: zero-path distractors)", [
    ["1-hop M_A > distractors", s("M_A") > maxD],
    ["2-hop M_B > distractors", s("M_B") > maxD],
    ["3-hop M_C > distractors", s("M_C") > maxD],
  ]);
}

function scenarioB(): number {
  const g = new MemoryGraph();
  chain(g);
  // The seed's own passage co-occurs with the hub "user" (realistic: query entity + "user").
  g.link("M_A", ["alice", "acme", "user"]);
  g.addTriples("M_A", [{ s: "alice", r: "works_at", o: "acme" }]);
  const N = 30;
  const distractors: string[] = [];
  for (let k = 1; k <= N; k++) {
    const id = `D${k}`;
    distractors.push(id);
    g.link(id, ["user", `topic${k}`]);
    g.addTriples(id, [{ s: "user", r: "mentions", o: `topic${k}` }]);
  }
  console.log(`\nhub graph: ${JSON.stringify(g.stats())} (1 hub 'user' shared by M_A + ${N} distractors)`);

  const ppr = g.pageRank(new Map([["alice", 1]]), OPTS);
  const s = (id: string) => ppr.get(id) ?? 0;
  const dScores = distractors.map(s);
  const maxD = Math.max(...dScores);
  const argmaxD = distractors[dScores.indexOf(maxD)];
  console.log(`[B hub] M_A=${s("M_A").toFixed(5)} M_B=${s("M_B").toFixed(5)} M_C(3-hop answer)=${s("M_C").toFixed(5)}`);
  console.log(`[B hub] worst hub distractor ${argmaxD}=${maxD.toFixed(5)}  (over ${N} distractors)`);

  // Width-matched overlap control: passages sharing a phrase with the seed {alice}. Only M_A
  // shares "alice"; M_C shares nothing → overlap baseline scores M_C = 0 and cannot retrieve it.
  const overlapSeesMC = g.neighbors(["M_A"]).includes("M_C"); // 1-hop overlap reach from seed passage
  console.log(`[B ctrl] width-matched overlap can reach M_C in 1 hop? ${overlapSeesMC} (it shares no phrase with seed)`);

  return report("Scenario B (DECISIVE: hub contamination + experiment-7)", [
    ["3-hop answer M_C > every hub distractor (over-smoothing survived)", s("M_C") > maxD],
    ["chain M_B > every hub distractor", s("M_B") > maxD],
    ["PPR surfaces M_C that overlap-baseline cannot (graph earns its place)", s("M_C") > 0 && !overlapSeesMC],
  ]);
}

/** Scenario C1 — ON-PATH hub (the strong over-smoothing form the round-2 critic demanded).
 *  A chain node (acme, 1-hop from seed) is itself a hub linking to N distractors. Mass to the
 *  3-hop answer must pass THROUGH the contended hub. Diagnostic: reports whether M_C survives. */
function scenarioC1(): void {
  const g = new MemoryGraph();
  chain(g);
  const N = 20;
  const E: string[] = [];
  for (let k = 1; k <= N; k++) {
    const id = `E${k}`;
    E.push(id);
    g.link(id, ["acme", `t${k}`]); // acme is ON the alice→...→M_C path
    g.addTriples(id, [{ s: "acme", r: "relates", o: `t${k}` }]);
  }
  for (const spec of [false, true]) {
    const ppr = g.pageRank(new Map([["alice", 1]]), { ...OPTS, specificity: spec });
    const s = (id: string) => ppr.get(id) ?? 0;
    const maxE = Math.max(...E.map(s));
    const survived = s("M_C") > maxE;
    console.log(`\n[C1 on-path hub, acme→${N} distractors${spec ? " | +specificity" : ""}] M_C=${s("M_C").toFixed(5)} M_B=${s("M_B").toFixed(5)} worstDistractor=${maxE.toFixed(5)}`);
    console.log(`     ${survived ? "✓ M_C survived" : "✗ M_C BURIED by on-path hub"}`);
  }
}

/** Scenario C2 — SEED IS THE HUB. The query entity ("user") is itself the high-degree node, so
 *  teleport mass floods all distractors directly each iteration (the most likely real-data break). */
function scenarioC2(): void {
  const g = new MemoryGraph();
  // chain rooted at the hub: user→acme→berlin→oktoberfest
  g.link("M_A", ["user", "acme"]);
  g.addTriples("M_A", [{ s: "user", r: "works_at", o: "acme" }]);
  g.link("M_B", ["acme", "berlin"]);
  g.addTriples("M_B", [{ s: "acme", r: "located_in", o: "berlin" }]);
  g.link("M_C", ["berlin", "oktoberfest"]);
  g.addTriples("M_C", [{ s: "berlin", r: "hosts", o: "oktoberfest" }]);
  const N = 30;
  const D: string[] = [];
  for (let k = 1; k <= N; k++) {
    const id = `D${k}`;
    D.push(id);
    g.link(id, ["user", `topic${k}`]);
    g.addTriples(id, [{ s: "user", r: "mentions", o: `topic${k}` }]);
  }
  for (const spec of [false, true]) {
    const ppr = g.pageRank(new Map([["user", 1]]), { ...OPTS, specificity: spec });
    const s = (id: string) => ppr.get(id) ?? 0;
    const maxD = Math.max(...D.map(s));
    const survived = s("M_C") > maxD;
    console.log(`\n[C2 seed-IS-hub, user→${N} distractors${spec ? " | +specificity" : ""}] M_C=${s("M_C").toFixed(5)} M_B=${s("M_B").toFixed(5)} worstDistractor=${maxD.toFixed(5)}`);
    console.log(`     ${survived ? "✓ M_C survived" : "✗ M_C BURIED when seed is the hub"}`);
  }
}

function main() {
  const a = scenarioA();
  const b = scenarioB();
  console.log(`\n=== ADVERSARIAL diagnostics (critic round 2): designed to break PPR, reported honestly ===`);
  scenarioC1();
  scenarioC2();
  const sanityPass = a + b === 6;
  console.log(`\n==== sanity(A)+offpath(B) = ${a + b}/6; C1/C2 are honest diagnostics (see above) ====\n`);
  process.exit(sanityPass ? 0 : 1);
}

main();
