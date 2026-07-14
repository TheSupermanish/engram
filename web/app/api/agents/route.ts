import { NextResponse } from "next/server";
import { agentSummaries, seedAll, resetAll, providerName } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/agents — list agents with live memory counts + seeded state.
export async function GET() {
  return NextResponse.json({ agents: agentSummaries(), provider: providerName() });
}

// POST /api/agents { action: "seed" | "reset" } — seed all personas (real embeddings) or wipe.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "reset") {
      resetAll();
      return NextResponse.json({ ok: true, agents: agentSummaries() });
    }
    const t0 = Date.now();
    await seedAll();
    return NextResponse.json({ ok: true, ms: Date.now() - t0, agents: agentSummaries(), provider: providerName() });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
