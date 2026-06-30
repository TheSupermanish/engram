/**
 * Deterministic test of the Mem0 replication (no real LLM). A controlled stub Provider drives
 * the extraction + update tool-call so we can assert all four operations and retrieval:
 *   ADD (Berlin) → UPDATE (moved to Munich) → ADD (tea) → NOOP (tea again) → DELETE (no longer tea).
 *
 *   npm run test:mem0
 */

import type { ChatMessage, Provider } from "../providers/provider.js";
import { Mem0 } from "../mem0/mem0.js";

function topicVec(text: string): number[] {
  const t = text.toLowerCase();
  if (/berlin|munich|live|lives/.test(t)) return [1, 0, 0]; // location
  if (/tea|drink/.test(t)) return [0, 1, 0]; // drink
  return [0, 0, 1];
}

class StubProvider implements Provider {
  readonly dim = 3;
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map(topicVec);
  }
  async chat(messages: ChatMessage[]): Promise<string> {
    const sys = messages[0]?.content ?? "";
    const user = messages[messages.length - 1]?.content ?? "";
    const u = user.toLowerCase();

    if (sys.includes("extract salient")) {
      // only the LATEST message should drive extraction (the prompt also carries recent
      // context, which must NOT contaminate what we extract).
      const latest = (u.split("latest message:")[1] ?? u);
      let fact = "";
      if (latest.includes("no longer")) fact = "User no longer drinks tea";
      else if (latest.includes("munich")) fact = "User lives in Munich";
      else if (latest.includes("berlin")) fact = "User lives in Berlin";
      else if (latest.includes("tea")) fact = "User prefers tea";
      return JSON.stringify({ facts: fact ? [fact] : [] });
    }

    if (sys.includes("maintain a memory store")) {
      // parse similar memories "id:<uuid>\t<text>"
      const sims = [...user.matchAll(/id:([0-9a-f-]{36})\t([^\n]+)/g)].map((m) => ({ id: m[1]!, text: m[2]!.toLowerCase() }));
      const cand = (user.match(/CANDIDATE fact:\n([^\n]+)/)?.[1] ?? "").toLowerCase();
      const find = (kw: string) => sims.find((s) => s.text.includes(kw));
      if (cand.includes("munich")) { const b = find("berlin"); if (b) return JSON.stringify({ op: "UPDATE", id: b.id, text: "User lives in Munich" }); }
      if (cand.includes("no longer")) { const t = find("tea"); if (t) return JSON.stringify({ op: "DELETE", id: t.id }); }
      if (cand.includes("tea")) { return JSON.stringify(find("tea") ? { op: "NOOP" } : { op: "ADD" }); }
      return JSON.stringify({ op: "ADD" });
    }
    return "{}";
  }
}

async function main() {
  const mem = new Mem0(new StubProvider(), { recentWindow: 5, topSimilar: 5 });
  const trace: [string, number][] = [];

  await mem.addMessage("user", "I live in Berlin.");
  trace.push(["after ADD Berlin", mem.size()]);
  const afterBerlin = mem.size();

  await mem.addMessage("user", "Actually I moved to Munich.");
  const locText = mem.all().find((m) => /munich|berlin/i.test(m.text))?.text ?? "";
  trace.push(["after UPDATE→Munich", mem.size()]);

  await mem.addMessage("user", "I prefer tea.");
  trace.push(["after ADD tea", mem.size()]);
  const afterTea = mem.size();

  await mem.addMessage("user", "I prefer tea.");
  trace.push(["after NOOP (tea again)", mem.size()]);
  const afterNoop = mem.size();

  await mem.addMessage("user", "I no longer drink tea.");
  trace.push(["after DELETE tea", mem.size()]);
  const afterDelete = mem.size();

  const r = await mem.search("where do I live now?", 1);
  const topLoc = r[0]?.text ?? "";

  console.log("\nMem0 replication — two-phase mechanics (stub LLM, deterministic)\n");
  trace.forEach(([k, v]) => console.log(`  ${k}: ${v} memories`));
  console.log(`  location memory text: "${locText}"`);
  console.log(`  search('where do I live') → "${topLoc}"\n`);

  const checks: [string, boolean][] = [
    ["ADD: first fact stored", afterBerlin === 1],
    ["UPDATE: 'moved' merged into the same memory (size stays 1)", mem.all().filter((m) => /munich|berlin/i.test(m.text)).length === 1],
    ["UPDATE: text now says Munich, not Berlin", /munich/i.test(locText) && !/berlin/i.test(locText)],
    ["ADD: new unrelated fact grows store to 2", afterTea === 2],
    ["NOOP: duplicate fact does not grow the store", afterNoop === 2],
    ["DELETE: contradicted fact removed (back to 1)", afterDelete === 1],
    ["retrieval returns the (updated) location memory", /munich/i.test(topLoc)],
  ];
  let pass = 0;
  for (const [name, ok] of checks) { console.log(`${ok ? "✓" : "✗"} ${name}`); if (ok) pass++; }
  console.log(`\n${pass}/${checks.length} checks passed\n`);
  process.exit(pass === checks.length ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
