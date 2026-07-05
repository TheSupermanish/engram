import { NextResponse } from "next/server";
import { engine, resetAgent } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  resetAgent();
  return NextResponse.json({ ok: true, stats: engine().agent.stats() });
}
