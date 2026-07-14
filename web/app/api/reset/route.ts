import { NextResponse } from "next/server";
import { resetAll, agentSummaries } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/reset — wipe every agent back to empty.
export async function POST() {
  resetAll();
  return NextResponse.json({ ok: true, agents: agentSummaries() });
}
