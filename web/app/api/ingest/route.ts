import { NextResponse } from "next/server";
import { engine, ingestText, loadPreset } from "../../../lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const t0 = Date.now();
    if (body.preset) {
      const r = loadPreset();
      const e = engine();
      return NextResponse.json({ ...r, ms: Date.now() - t0, stats: e.agent.stats(), source: e.source, provider: e.providerName });
    }
    const text = String(body.text ?? "").trim();
    if (!text) return NextResponse.json({ error: "empty text" }, { status: 400 });
    const mode = body.mode === "extract" ? "extract" : "raw";
    const count = await ingestText(text, mode);
    const e = engine();
    return NextResponse.json({ ok: true, mode, added: count, ms: Date.now() - t0, stats: e.agent.stats(), source: e.source, provider: e.providerName });
  } catch (err) {
    return NextResponse.json({ error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}
