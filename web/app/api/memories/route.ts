import { NextResponse } from "next/server";
import { engine, serializeMemory, MS_PER_DAY } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/memories?atDays=N&limit=M
// Returns all active memories with retention projected to (now + atDays) — powering the
// forgetting/decay slider without mutating the store.
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const atDays = Number(url.searchParams.get("atDays") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 500);
    const e = engine();
    const now = Date.now() + (Number.isFinite(atDays) ? atDays : 0) * MS_PER_DAY;
    const mems = e.agent.allMemories();
    const serialized = mems.map((m) => serializeMemory(m, now));
    // Sort by retention ascending so the most-forgotten surface first (what a sweep would drop).
    serialized.sort((a, b) => (a.retention as number) - (b.retention as number));
    return NextResponse.json({
      total: mems.length,
      atDays,
      source: e.source,
      provider: e.providerName,
      stats: e.agent.stats(),
      memories: serialized.slice(0, limit),
    });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
