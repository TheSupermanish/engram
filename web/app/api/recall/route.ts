import { NextResponse } from "next/server";
import { engine, serializeScored, answer } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const query = String(body.query ?? "").trim();
    if (!query) return NextResponse.json({ error: "empty query" }, { status: 400 });
    const withAnswer = body.answer !== false;
    const e = engine();
    if (e.agent.stats().active === 0)
      return NextResponse.json({ error: "no memories ingested yet" }, { status: 400 });

    const now = Date.now();
    const t0 = Date.now();
    const rec = await e.agent.recall(query); // router picks strategy; reinforces hits
    const recallMs = Date.now() - t0;

    const selected = rec.selected.map((s) => serializeScored(s, now));
    const ranked = rec.ranked.slice(0, 15).map((s) => serializeScored(s, now));

    let generated: string | null = null;
    let answerMs = 0;
    if (withAnswer) {
      const ctx = rec.selected.map((s) => `- ${s.memory.text}`).join("\n") || "(none)";
      const ta = Date.now();
      generated = await answer(e.provider, query, ctx);
      answerMs = Date.now() - ta;
    }

    return NextResponse.json({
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
