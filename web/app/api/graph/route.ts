import { NextResponse } from "next/server";
import { engine } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/graph?entities=60&memories=200 — entity/memory node + edge snapshot for the viz.
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const eCap = Number(url.searchParams.get("entities") ?? 50);
    const mCap = Number(url.searchParams.get("memories") ?? 120);
    const e = engine();
    const snap = e.agent.graphSnapshot(eCap, mCap);
    return NextResponse.json({ ...snap, stats: e.agent.stats().graph, source: e.source });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
