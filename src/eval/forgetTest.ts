/**
 * Deterministic test of the Ebbinghaus forgetting layer (no LLM). Simulates time passing via
 * injected `now` offsets and checks retention behaves: important & reinforced memories persist,
 * trivial unused ones decay below the archival threshold. Also prints the retention CURVE so we
 * can sanity-check the decay time-constant (a common calibration bug: decaying in hours not days).
 *
 *   npm run test:forget
 */

import { retention, reinforce, sweep, DEFAULT_FORGETTING } from "../engine/forgetting.js";
import type { Memory } from "../types.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const t0 = 1_000_000_000_000;

function mem(id: string, importance: number): Memory {
  return {
    id,
    text: id,
    embedding: [],
    entities: [],
    importance,
    strength: 0,
    createdAt: t0,
    lastAccessedAt: t0,
    accessCount: 0,
    meta: {},
  };
}

function main() {
  const cfg = DEFAULT_FORGETTING;
  const trivial = mem("trivial", 0.1);
  const critical = mem("critical", 0.95);

  console.log(`\nforgetting config: ${JSON.stringify(cfg)}`);
  console.log(`\nretention curve (R = exp(-Δt/S)):`);
  console.log(`horizon      trivial(imp0.1)   critical(imp0.95)`);
  for (const [label, dt] of [["1 hour", HOUR], ["1 day", DAY], ["7 days", 7 * DAY], ["30 days", 30 * DAY]] as const) {
    const rt = retention(trivial, t0 + dt, cfg);
    const rc = retention(critical, t0 + dt, cfg);
    console.log(`${label.padEnd(12)} ${rt.toFixed(4).padEnd(17)} ${rc.toFixed(4)}`);
  }

  // Reinforcement: recall the trivial memory 5x at t0, then re-measure at 1 day.
  const reinforced = mem("reinforced", 0.1);
  for (let i = 0; i < 5; i++) reinforce(reinforced, t0);
  const rPlain = retention(mem("plain", 0.1), t0 + DAY, cfg);
  const rReinf = retention(reinforced, t0 + DAY, cfg);

  // Sweep at 7 days: which memories get archived?
  const pool = [mem("t", 0.1), mem("c", 0.95)];
  const reinf = mem("r", 0.1);
  for (let i = 0; i < 5; i++) reinforce(reinf, t0);
  pool.push(reinf);
  const archived = new Set(sweep(pool, t0 + 7 * DAY, cfg));

  const checks: [string, boolean][] = [
    ["critical retains longer than trivial (30d)", retention(critical, t0 + 30 * DAY, cfg) > retention(trivial, t0 + 30 * DAY, cfg)],
    ["reinforcement raises retention", rReinf > rPlain],
    ["decays monotonically over time", retention(trivial, t0 + HOUR, cfg) > retention(trivial, t0 + DAY, cfg)],
    ["sweep archives trivial unused memory", archived.has("t")],
    ["sweep keeps critical memory", !archived.has("c")],
    ["sweep keeps reinforced memory", !archived.has("r")],
  ];

  console.log(`\nreinforced(1d)=${rReinf.toFixed(4)} vs plain(1d)=${rPlain.toFixed(4)}`);
  console.log(`swept(archived) at 7d: [${[...archived].join(", ")}]\n`);

  let pass = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
  }

  // Calibration sanity (not a hard fail — a documented finding): a CRITICAL memory should
  // still be meaningfully retained after a week of multi-session use.
  const critical7d = retention(critical, t0 + 7 * DAY, cfg);
  console.log(`\nCALIBRATION CHECK: critical memory retention @7d = ${critical7d.toFixed(4)}` +
    (critical7d < 0.05 ? "  ⚠ decays far too fast (time-constant likely in hours, not days)" : "  ok"));

  console.log(`\n${pass}/${checks.length} behavioral checks passed\n`);
  process.exit(pass === checks.length ? 0 : 1);
}

main();
