import { NextResponse } from "next/server";
import { getAgent, getProvider, ensureSeeded, serializeScored, answer } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/recall { agentId, query, answer? } — recall from ONE agent's private memory,
// then answer grounded in only what that agent retrieved.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const agentId = String(body.agentId ?? "").trim();
    const query = String(body.query ?? "").trim();
    if (!agentId) return NextResponse.json({ error: "missing agentId" }, { status: 400 });
    if (!query) return NextResponse.json({ error: "empty query" }, { status: 400 });

    await ensureSeeded(agentId);
    const agent = getAgent(agentId);
    const withAnswer = body.answer !== false;

    const now = Date.now();
    const t0 = Date.now();
    const rec = await agent.recall(query);
    const recallMs = Date.now() - t0;

    const selected = rec.selected.map((s) => serializeScored(s, now));
    const ranked = rec.ranked.slice(0, 12).map((s) => serializeScored(s, now));

    let generated: string | null = null;
    let answerMs = 0;
    if (withAnswer) {
      const ctx = rec.selected.map((s) => `- ${s.memory.text}`).join("\n") || "(none)";
      const ta = Date.now();
      generated = await answer(getProvider(), query, ctx);
      answerMs = Date.now() - ta;
    }

    return NextResponse.json({
      agentId,
      query,
      answer: generated,
      routerKind: rec.kind,
      reranked: rec.reranked,
      graphExpanded: rec.graphExpanded,
      tokensUsed: rec.tokensUsed,
      recallMs,
      answerMs,
      selected,
      ranked,
    });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
