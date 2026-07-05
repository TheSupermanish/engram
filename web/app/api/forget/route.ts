import { NextResponse } from "next/server";
import { engine } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/forget {atDays?} — run a real Ebbinghaus sweep, optionally projected atDays into the
// future; memories whose retention has fallen below threshold at that time are archived.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const atDays = Number(body.atDays ?? 0);
    const e = engine();
    const before = e.agent.stats().active;
    const atMs = Date.now() + (Number.isFinite(atDays) ? atDays : 0) * 24 * 60 * 60 * 1000;
    const { archived } = e.agent.forget(atMs);
    return NextResponse.json({ archived, before, after: e.agent.stats().active, atDays });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
