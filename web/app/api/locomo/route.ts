import { NextResponse } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function root(): string {
  const cwd = process.cwd();
  if (existsSync(join(cwd, "RUNS.md"))) return cwd;
  const up = resolve(cwd, "..");
  if (existsSync(join(up, "RUNS.md"))) return up;
  return cwd;
}

// GET /api/locomo — parse the committed RUNS.md benchmark log into structured rows so the UI
// can show REAL numbers (not hardcoded). Highlights the ENGRAM row vs the Mem0 paper's 66.9%.
export async function GET() {
  try {
    const file = join(root(), "RUNS.md");
    if (!existsSync(file)) return NextResponse.json({ rows: [], paper: 66.9 });
    const lines = readFileSync(file, "utf8").split("\n");
    const rows = lines
      .filter((l) => l.trim().startsWith("|") && /\d/.test(l) && !/when \(UTC\)/.test(l) && !/^\|\s*-/.test(l))
      .map((l) => l.split("|").map((c) => c.trim()).filter(Boolean))
      .filter((c) => c.length >= 5)
      .map((c) => ({
        when: c[0],
        provider: c[1],
        dataset: c[2],
        scope: c[3],
        overall: c[4],
        vsPaper: c[5] ?? "",
        p50: c[6] ?? "",
        isEngram: /engram/i.test(c[1] ?? ""),
      }));
    return NextResponse.json({ rows, paper: 66.9 });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
