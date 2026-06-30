/**
 * Deterministic test of bi-temporal valid-time (no LLM). Models a fact that CHANGED:
 * "user lives in Berlin" (valid t1..t3) → superseded by "user lives in Munich" (valid t3..).
 * Checks both LongMemEval question modes resolve from the same store:
 *   - point-in-time: "where at t2?" → Berlin; "where at t4?" → Munich
 *   - latest:        "where now?"  → Munich (Berlin tombstoned, not deleted)
 *
 *   npm run test:temporal
 */

import { filterTemporal, activeAt, invalidate, isCurrent } from "../engine/temporal.js";
import type { Memory } from "../types.js";

const t1 = 1000, t2 = 2000, t3 = 3000, t4 = 4000;

function mem(id: string, text: string, validFrom: number, validTo: number | null): Memory {
  return {
    id, text, embedding: [], entities: [], importance: 0.5, strength: 0,
    createdAt: validFrom, lastAccessedAt: validFrom, accessCount: 0, meta: {},
    validFrom, validTo, valid: true,
  };
}

function main() {
  const berlin = mem("berlin", "user lives in Berlin", t1, null);
  const munich = mem("munich", "user lives in Munich", t3, null);
  // Munich supersedes Berlin at t3 → close Berlin's window non-destructively.
  invalidate(berlin, munich.id, t3);

  const store = [berlin, munich];
  const ids = (ms: Memory[]) => ms.map((m) => m.id).sort().join(",");

  const atT2 = filterTemporal(store, t2);
  const atT4 = filterTemporal(store, t4);
  const latest = filterTemporal(store, "latest");

  console.log(`\nberlin: validFrom=${berlin.validFrom} validTo=${berlin.validTo} valid=${berlin.valid} supersededBy=${berlin.supersededBy}`);
  console.log(`munich: validFrom=${munich.validFrom} validTo=${munich.validTo} valid=${munich.valid}`);
  console.log(`point-in-time @t2 → [${ids(atT2)}]   @t4 → [${ids(atT4)}]   latest → [${ids(latest)}]`);

  const checks: [string, boolean][] = [
    ["invalidate closed Berlin's window (validTo=t3)", berlin.validTo === t3],
    ["invalidate tombstoned Berlin (valid=false)", berlin.valid === false],
    ["Berlin records supersededBy=munich", berlin.supersededBy === "munich"],
    ["point-in-time @t2 → Berlin only", ids(atT2) === "berlin"],
    ["point-in-time @t4 → Munich only", ids(atT4) === "munich"],
    ["latest → Munich only (Berlin tombstoned but NOT deleted)", ids(latest) === "munich"],
    ["Berlin still in store (queryable for 'before')", store.some((m) => m.id === "berlin")],
    ["activeAt Berlin @t2 true, @t4 false", activeAt(berlin, t2) && !activeAt(berlin, t4)],
    ["isCurrent: munich yes, berlin no", isCurrent(munich) && !isCurrent(berlin)],
  ];

  let pass = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${name}`);
    if (ok) pass++;
  }
  console.log(`\n${pass}/${checks.length} checks passed\n`);
  process.exit(pass === checks.length ? 0 : 1);
}

main();
