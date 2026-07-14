import { NextResponse } from "next/server";
import { getAgent, ensureSeeded } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/forget { agent, atDays? } — real Ebbinghaus sweep for one agent, optionally
// projected atDays into the future; sub-threshold memories are archived.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const agentId = String(body.agent ?? "").trim();
    if (!agentId) return NextResponse.json({ error: "missing agent" }, { status: 400 });
    const atDays = Number(body.atDays ?? 0);
    await ensureSeeded(agentId);
    const agent = getAgent(agentId);
    const before = agent.stats().active;
    const atMs = Date.now() + (Number.isFinite(atDays) ? atDays : 0) * 24 * 60 * 60 * 1000;
    const { archived } = agent.forget(atMs);
    return NextResponse.json({ archived, before, after: agent.stats().active, atDays });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
