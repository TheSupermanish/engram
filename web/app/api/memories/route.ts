import { NextResponse } from "next/server";
import { getAgent, ensureSeeded, serializeMemory, MS_PER_DAY } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/memories?agent=maya&atDays=N&limit=M — one agent's memories with retention
// projected to (now + atDays), powering the forgetting/decay slider without mutating.
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const agentId = String(url.searchParams.get("agent") ?? "").trim();
    if (!agentId) return NextResponse.json({ error: "missing agent" }, { status: 400 });
    const atDays = Number(url.searchParams.get("atDays") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 500);
    await ensureSeeded(agentId);
    const agent = getAgent(agentId);
    const now = Date.now() + (Number.isFinite(atDays) ? atDays : 0) * MS_PER_DAY;
    const mems = agent.allMemories();
    const serialized = mems.map((m) => serializeMemory(m, now));
    serialized.sort((a, b) => (a.retention as number) - (b.retention as number));
    return NextResponse.json({
      total: mems.length,
      atDays,
      stats: agent.stats(),
      memories: serialized.slice(0, limit),
    });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
