import { NextResponse } from "next/server";
import { getAgent, ensureSeeded } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/graph?agent=maya&entities=60&memories=200 — entity/memory graph for one agent.
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const agentId = String(url.searchParams.get("agent") ?? "").trim();
    if (!agentId) return NextResponse.json({ error: "missing agent" }, { status: 400 });
    const eCap = Number(url.searchParams.get("entities") ?? 50);
    const mCap = Number(url.searchParams.get("memories") ?? 120);
    await ensureSeeded(agentId);
    const agent = getAgent(agentId);
    const snap = agent.graphSnapshot(eCap, mCap);
    return NextResponse.json({ ...snap, stats: agent.stats().graph });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
