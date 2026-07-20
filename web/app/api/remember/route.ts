import { NextResponse } from "next/server";
import { getAgent, ensureSeeded } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/remember { agentId, text } — DIGEST a turn into ONE agent's private memory.
// Runs the Mem0-style extractor (ADD/UPDATE/DELETE/NOOP) so facts are deduped, typed,
// and importance-scored — not just appended. Returns what changed.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const agentId = String(body.agentId ?? "").trim();
    const text = String(body.text ?? "").trim();
    if (!agentId) return NextResponse.json({ error: "missing agentId" }, { status: 400 });
    if (!text) return NextResponse.json({ error: "empty text" }, { status: 400 });

    await ensureSeeded(agentId);
    const agent = getAgent(agentId);

    const t0 = Date.now();
    const touched = await agent.remember(text, { source: new Date().toISOString().slice(0, 10) });
    const digestMs = Date.now() - t0;

    return NextResponse.json({
      agentId,
      digestMs,
      added: touched.map((m) => ({ id: m.id, text: m.text, importance: m.importance, kind: m.kind ?? "episodic" })),
      total: agent.allMemories().length,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
