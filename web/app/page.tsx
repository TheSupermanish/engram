"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";

type Comp = { relevance: number; recency: number; importance: number; frequency: number };
type Mem = {
  id: string; text: string; entities: string[]; importance: number; strength: number;
  accessCount: number; retention: number; validFrom: number | null; valid: boolean; source: string | null;
  score?: number; components?: Comp;
};
type RecallResp = {
  query: string; answer: string | null; routerKind: string; reranked: boolean; graphExpanded: number;
  tokensUsed: number; recallMs: number; answerMs: number; selected: Mem[]; ranked: Mem[]; error?: string;
};
type Stats = { active: number; archived: number; graph: { entities: number; linked: number; relations: number } };

const API = (p: string) => `/api/${p}`;
async function jpost(p: string, body: unknown) {
  const r = await fetch(API(p), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}
async function jget(p: string) { return (await fetch(API(p))).json(); }

const COMP_COLOR: Record<keyof Comp, string> = {
  relevance: "var(--c-relevance)", recency: "var(--c-recency)", importance: "var(--c-importance)", frequency: "var(--c-frequency)",
};

// QA count in a RUNS.md scope string ("10 conv / 1540 QA") — used to pick the MOST COMPLETE
// ENGRAM row as the headline (honest full-benchmark number, not the highest-scoring subset).
const qaOf = (r: any) => parseInt((String(r?.scope ?? "").match(/(\d+)\s*QA/) ?? [])[1] ?? "0", 10);
const headlineEngram = (rows: any[]) => (rows ?? []).filter((r) => r.isEngram).sort((a, b) => qaOf(b) - qaOf(a))[0];

const SAMPLE_CONVO = `Alex: Hey! I just started training for the Tokyo marathon in March.
Sam: Nice! Are you following a plan?
Alex: Yeah, Hal Higdon intermediate. My longest run so far is 18km.
Sam: What shoes are you using?
Alex: I switched to the Nike Vaporfly last month, my old Pegasus gave me knee pain.
Sam: How's work at the hospital?
Alex: Actually I left the hospital in January, I'm a data scientist at a fintech now.
Sam: Whoa, big change! Congrats.
Alex: Thanks. Also my daughter Mia turned 3 last week, we had a dinosaur party.`;

type Meta = { provider: string; active: number; source: string; bench?: { overall: string; p50: string; scope: string } };

export default function Page() {
  const [tab, setTab] = useState<"ask" | "internals" | "graph" | "locomo">("ask");
  const [meta, setMeta] = useState<Meta>({ provider: "", active: 0, source: "" });

  const refresh = useCallback(async () => {
    const [m, l] = await Promise.all([jget("memories?limit=1"), jget("locomo")]);
    const engram = headlineEngram(l?.rows ?? []);
    setMeta({
      provider: m?.provider ?? "", active: m?.stats?.active ?? 0, source: m?.source || "",
      bench: engram ? { overall: engram.overall, p50: engram.p50, scope: engram.scope } : undefined,
    });
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  return (
    <div className="wrap">
      <header className="top">
        <div className="mark">◈</div>
        <div className="brand">
          <div className="name">engram <span>· live console</span></div>
          <div className="sub">persistent-memory engine — retrieval · bi-temporal · Ebbinghaus forgetting</div>
        </div>
        <div className="spacer" />
        <span className="pill"><span className="led" />{meta.provider || "connecting…"}</span>
        <span className="pill">source&nbsp;<b>{meta.source || "empty"}</b></span>
      </header>

      <section className="kpis">
        <div className="kpi good">
          <div className="k">LOCOMO J-accuracy</div>
          <div className="v tnum">{meta.bench?.overall ?? "—"}</div>
          <div className="d">{meta.bench ? meta.bench.scope : "run the eval"} · vs Mem0 66.9%</div>
        </div>
        <div className="kpi">
          <div className="k">Active memories</div>
          <div className="v tnum">{meta.active.toLocaleString()}</div>
          <div className="d">{meta.source || "nothing ingested yet"}</div>
        </div>
        <div className="kpi">
          <div className="k">Recall latency p50</div>
          <div className="v tnum">{meta.bench?.p50 ?? "—"}</div>
          <div className="d">multi-signal · BM25 + vector</div>
        </div>
        <div className="kpi">
          <div className="k">Ingest cost</div>
          <div className="v">100<small>× cheaper</small></div>
          <div className="d">embed-only vs Mem0 extraction</div>
        </div>
      </section>

      <nav className="tabs">
        {([["ask", "Ingest & Ask"], ["internals", "Memory internals"], ["graph", "Graph & Forgetting"], ["locomo", "LOCOMO result"]] as const).map(([k, label]) => (
          <button key={k} className={`tab ${tab === k ? "on" : ""}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>

      <Shared refresh={refresh} tab={tab} setTab={setTab} />
    </div>
  );
}

function Shared({ refresh, tab, setTab }: { refresh: () => void; tab: string; setTab: (t: any) => void }) {
  const [recall, setRecall] = useState<RecallResp | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const ask = useCallback(async (query: string) => {
    setBusy(true); setErr("");
    try {
      const r: RecallResp = await jpost("recall", { query });
      if (r.error) { setErr(r.error); setRecall(null); } else { setRecall(r); }
    } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  }, []);

  return (
    <div className="fade" key={tab}>
      {tab === "ask" && <AskTab recall={recall} busy={busy} err={err} ask={ask} refresh={refresh} setErr={setErr} goInternals={() => setTab("internals")} />}
      {tab === "internals" && <InternalsTab recall={recall} />}
      {tab === "graph" && <GraphForgetTab refresh={refresh} />}
      {tab === "locomo" && <LocomoTab ask={ask} recall={recall} busy={busy} />}
    </div>
  );
}

/* ───────────────────────── Ingest & Ask ───────────────────────── */
function AskTab({ recall, busy, err, ask, refresh, setErr, goInternals }: any) {
  const [text, setText] = useState(SAMPLE_CONVO);
  const [mode, setMode] = useState<"raw" | "extract">("raw");
  const [ingBusy, setIngBusy] = useState(false);
  const [ingMsg, setIngMsg] = useState("");
  const [q, setQ] = useState("What shoes does Alex run in and why?");

  const doIngest = async (preset = false) => {
    setIngBusy(true); setIngMsg(""); setErr("");
    try {
      const r = preset ? await jpost("ingest", { preset: true }) : await jpost("ingest", { text, mode });
      if (r.error) setErr(r.error);
      else setIngMsg(preset
        ? `Loaded ${r.count} real pre-embedded memories (${r.ms}ms).`
        : `${mode === "raw" ? "Indexed" : "Extracted"} ${r.added} memories in ${r.ms}ms — store now ${r.stats.active}.`);
      refresh();
    } catch (e) { setErr(String(e)); } finally { setIngBusy(false); }
  };

  return (
    <div className="grid">
      <div className="card">
        <h3><span className="n">1</span> Ingest a conversation</h3>
        <div className="sub">Real embeddings through the engram write path — nothing here is canned.</div>
        <textarea rows={9} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row" style={{ marginTop: 13 }}>
          <div className="seg">
            <button className={mode === "raw" ? "on" : ""} onClick={() => setMode("raw")}>raw episodic</button>
            <button className={mode === "extract" ? "on" : ""} onClick={() => setMode("extract")}>LLM extract</button>
          </div>
          <button className="btn" disabled={ingBusy} onClick={() => doIngest(false)}>{ingBusy ? <><span className="spinner" />ingesting</> : "Ingest"}</button>
          <button className="btn ghost" disabled={ingBusy} onClick={() => doIngest(true)}>Load LOCOMO conv-1</button>
        </div>
        <div className="hint" style={{ marginTop: 11 }}>
          <b>raw</b> stores turns verbatim (fast, ENGRAM). <b>extract</b> distills facts + ADD/UPDATE/DELETE + graph triples (slower).
        </div>
        {ingMsg && <div className="ok">{ingMsg}</div>}
      </div>

      <div className="card">
        <h3><span className="n">2</span> Ask the memory</h3>
        <div className="sub">The router picks a retrieval strategy, packs to a token budget, then answers from only what it recalled.</div>
        <input type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && ask(q)} placeholder="Ask a question…" />
        <div className="row" style={{ marginTop: 13 }}>
          <button className="btn" disabled={busy} onClick={() => ask(q)}>{busy ? <><span className="spinner" />recalling</> : "Ask"}</button>
          {recall && <button className="btn ghost" onClick={goInternals}>See why →</button>}
        </div>
        {err && <div className="err">{err}</div>}
        {recall && (
          <div className="fade">
            <div className="answer" style={{ marginTop: 16 }}>
              <div className="lbl">Answer</div>
              {recall.answer}
            </div>
            <div className="chips">
              <span className="chip">route <b>{recall.routerKind}</b></span>
              <span className="chip">reranked <b>{recall.reranked ? "yes" : "no"}</b></span>
              <span className="chip">graph +<b>{recall.graphExpanded}</b></span>
              <span className="chip">recall <b className="tnum">{recall.recallMs}ms</b></span>
              <span className="chip">answer <b className="tnum">{recall.answerMs}ms</b></span>
            </div>
            <h3 style={{ marginTop: 6, marginBottom: 12 }}>Grounded in {recall.selected.length} memories</h3>
            {recall.selected.slice(0, 4).map((m: Mem) => (
              <div className="mem" key={m.id}>
                <div className="txt">{m.text}</div>
                <div className="meta"><span className="scorepill tnum">{m.score?.toFixed(2)}</span><span>{m.source}</span></div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Memory internals ───────────────────────── */
function InternalsTab({ recall }: { recall: RecallResp | null }) {
  if (!recall) return <div className="card"><div className="empty">Ask a question on the first tab — the ranked candidates and their score breakdown appear here.</div></div>;
  return (
    <div className="card">
      <h3>Ranking glass box</h3>
      <div className="sub">Query: “{recall.query}”. Final score = 6·relevance + 0.5·recency + 1·importance + 0.3·frequency — relevance-dominant, by design.</div>
      <div className="chips">
        <span className="chip">router <b>{recall.routerKind}</b></span>
        <span className="chip">reranked <b>{recall.reranked ? "yes" : "no"}</b></span>
        <span className="chip">graph-expanded <b>{recall.graphExpanded}</b></span>
        <span className="chip">tokens packed <b className="tnum">{recall.tokensUsed}</b></span>
        <span className="chip">candidates <b className="tnum">{recall.ranked.length}</b></span>
      </div>
      <div className="legend">
        {(["relevance", "recency", "importance", "frequency"] as (keyof Comp)[]).map((k) => (
          <span className="item" key={k}><span className="dot" style={{ background: COMP_COLOR[k] }} />{k}</span>
        ))}
      </div>
      <div style={{ marginTop: 14 }}>
        {recall.ranked.map((m, i) => (
          <div className="mem" key={m.id}>
            <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
              <div className="txt" style={{ flex: 1 }}><span className="rank">#{i + 1}</span>{m.text}</div>
              <span className="scorepill tnum">{m.score?.toFixed(3)}</span>
            </div>
            {m.components && (
              <div className="bars">
                {(Object.keys(m.components) as (keyof Comp)[]).map((k) => (
                  <Fragment key={k}>
                    <div className="k">{k}</div>
                    <div className="track"><div className="fill" style={{ width: `${Math.min(100, m.components![k] * 100)}%`, background: COMP_COLOR[k] }} /></div>
                    <div className="v">{m.components![k].toFixed(3)}</div>
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────── Graph & Forgetting ───────────────────────── */
function GraphForgetTab({ refresh }: { refresh: () => void }) {
  return <div className="grid"><EntityGraph /><Forgetting refresh={refresh} /></div>;
}

function EntityGraph() {
  const [data, setData] = useState<{ entities: { id: string; degree: number }[]; edges: { from: string; to: string }[]; stats?: any } | null>(null);
  useEffect(() => { jget("graph?entities=22&memories=400").then(setData); }, []);

  const layout = useMemo(() => {
    if (!data) return null;
    const ents = data.entities.slice(0, 22);
    const idx = new Map(ents.map((e, i) => [e.id, i]));
    const memEnts = new Map<string, string[]>();
    for (const e of data.edges) {
      if (!idx.has(e.to)) continue;
      const arr = memEnts.get(e.from) ?? []; arr.push(e.to); memEnts.set(e.from, arr);
    }
    const pairW = new Map<string, number>();
    for (const arr of memEnts.values())
      for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
        const k = [arr[i], arr[j]].sort().join("|"); pairW.set(k, (pairW.get(k) ?? 0) + 1);
      }
    const W = 520, H = 410, cx = W / 2, cy = H / 2;
    const nodes = ents.map((e, i) => {
      const a = (i / ents.length) * Math.PI * 2, r = 60 + (ents.length - i) * 6;
      return { id: e.id, degree: e.degree, x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, vx: 0, vy: 0 };
    });
    const nmap = new Map(nodes.map((n) => [n.id, n]));
    const edges = [...pairW.entries()].map(([k, w]) => { const [a, b] = k.split("|"); return { a, b, w }; }).sort((x, y) => y.w - x.w).slice(0, 60);
    for (let it = 0; it < 130; it++) {
      for (const n of nodes) { n.vx *= 0.85; n.vy *= 0.85; }
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j]; const dx = a.x - b.x, dy = a.y - b.y; const d = Math.hypot(dx, dy) || 1;
        const rep = 2700 / (d * d); a.vx += (dx / d) * rep; a.vy += (dy / d) * rep; b.vx -= (dx / d) * rep; b.vy -= (dy / d) * rep;
      }
      for (const e of edges) {
        const a = nmap.get(e.a)!, b = nmap.get(e.b)!; const dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1;
        const f = (d - 92) * 0.02; a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        n.x += Math.max(-6, Math.min(6, n.vx)); n.y += Math.max(-6, Math.min(6, n.vy));
        n.x = Math.max(34, Math.min(W - 34, n.x)); n.y = Math.max(26, Math.min(H - 22, n.y));
      }
    }
    const maxDeg = Math.max(...nodes.map((n) => n.degree), 1), maxW = Math.max(...edges.map((e) => e.w), 1);
    return { W, H, nodes, edges, nmap, maxDeg, maxW };
  }, [data]);

  return (
    <div className="card">
      <h3>Entity graph</h3>
      <div className="sub">Entities co-occurring in memories; node size ∝ how many memories mention it.{data?.stats && <> {data.stats.entities} entities · {data.stats.linked} linked.</>}</div>
      {!layout ? <div className="empty">Load a conversation first (Ingest &amp; Ask).</div> :
        layout.nodes.length === 0 ? <div className="empty">No entities yet.</div> : (
          <div className="svgwrap">
            <svg viewBox={`0 0 ${layout.W} ${layout.H}`} style={{ width: "100%", height: "auto", display: "block" }}>
              <defs>
                <radialGradient id="node" cx="35%" cy="30%"><stop offset="0%" stopColor="#5b9eec" /><stop offset="100%" stopColor="#2a6fce" /></radialGradient>
              </defs>
              {layout.edges.map((e, i) => {
                const a = layout.nmap.get(e.a)!, b = layout.nmap.get(e.b)!;
                return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#3987e5" strokeOpacity={0.1 + 0.35 * (e.w / layout.maxW)} strokeWidth={0.6 + 2 * (e.w / layout.maxW)} />;
              })}
              {layout.nodes.map((n) => {
                const rad = 6 + (n.degree / layout.maxDeg) * 18;
                return (
                  <g key={n.id}>
                    <circle cx={n.x} cy={n.y} r={rad + 4} fill="#3987e5" opacity={0.12} />
                    <circle cx={n.x} cy={n.y} r={rad} fill="url(#node)" stroke="#7fb2f2" strokeWidth={1} />
                    <text x={n.x} y={n.y - rad - 5} fill="#e7ebf2" fontSize={11} fontWeight={500} textAnchor="middle">{n.id}</text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}
    </div>
  );
}

function Forgetting({ refresh }: { refresh: () => void }) {
  const [days, setDays] = useState(0);
  const [mems, setMems] = useState<Mem[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (d: number) => {
    const r = await jget(`memories?atDays=${d}&limit=400`);
    setMems(r.memories || []); setTotal(r.total || 0);
  }, []);
  useEffect(() => { load(days); }, [days, load]);

  const THRESH = 0.15;
  const belowN = mems.filter((m) => m.retention < THRESH).length;
  const show = mems.slice(0, 40);
  const sweep = async () => {
    setBusy(true);
    try {
      const r = await jpost("forget", { atDays: days });
      await load(days); refresh();
      alert(`Ebbinghaus sweep projected +${days} days: archived ${r.archived} of ${r.before} (retention < ${THRESH}).`);
    } finally { setBusy(false); }
  };
  const color = (r: number) => r < THRESH ? "var(--critical)" : r < 0.5 ? "var(--warning)" : "var(--good)";

  return (
    <div className="card">
      <h3>Ebbinghaus forgetting</h3>
      <div className="sub">R = exp(−Δt / S). Strength S grows with importance + recall reinforcement, so trivia fades while reinforced facts persist. Slide to project retention forward.</div>
      <div className="row" style={{ margin: "4px 0 4px" }}>
        <span className="hint">now</span>
        <input type="range" min={0} max={120} value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ flex: 1 }} />
        <span className="chip">+<b className="tnum">{days}</b>d</span>
      </div>
      <div className="chips">
        <span className="chip">memories <b className="tnum">{total}</b></span>
        <span className={`chip ${belowN ? "hot" : ""}`}>below threshold <b className="tnum">{belowN}</b></span>
        <button className="btn ghost" disabled={busy || total === 0} onClick={sweep} style={{ padding: "6px 12px", fontSize: 12.5 }}>Run sweep (+{days}d)</button>
      </div>
      <div className="legend">
        <span className="item"><span className="dot" style={{ background: "var(--good)" }} />retained</span>
        <span className="item"><span className="dot" style={{ background: "var(--warning)" }} />fading</span>
        <span className="item"><span className="dot" style={{ background: "var(--critical)" }} />forgotten (&lt;0.15)</span>
      </div>
      {show.length === 0 ? <div className="empty">Load a conversation first.</div> : (
        <div className="decaywrap">
          {show.map((m) => (
            <div className="decayrow" key={m.id}>
              <div className="t" title={m.text}>{m.text.replace(/^\[[^\]]+\]\s*/, "")}</div>
              <div className="decaytrack"><div className="decayfill" style={{ width: `${Math.max(2, m.retention * 100)}%`, background: color(m.retention) }} /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── LOCOMO result ───────────────────────── */
function LocomoTab({ ask, recall, busy }: { ask: (q: string) => void; recall: RecallResp | null; busy: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const paper = 66.9;
  useEffect(() => { jget("locomo").then((r) => setRows(r.rows || [])); }, []);
  const engram = headlineEngram(rows);
  const eVal = engram ? parseFloat(engram.overall) : 0;
  const SAMPLES = ["What did Caroline research about adoption?", "What kind of party did they discuss?", "When did Melanie mention being swamped?"];

  return (
    <div className="grid">
      <div className="card">
        <h3>ENGRAM vs Mem0 paper</h3>
        <div className="sub">LLM-as-judge accuracy on LOCOMO, category 5 (adversarial) excluded — the paper's protocol. Parsed live from the committed RUNS.md.</div>
        {engram && (
          <div className="hero">
            <div><div className="fig g tnum">{engram.overall}</div><div className="cap">ENGRAM · {engram.scope}</div></div>
            <div><div className="fig tnum" style={{ color: "var(--muted)" }}>{paper}%</div><div className="cap">Mem0 (paper)</div></div>
          </div>
        )}
        {engram && (
          <>
            <div className="cmp">
              <div className="lab"><span className="name">ENGRAM</span><span className="val tnum">{eVal}%</span></div>
              <div className="track"><div className="fill" style={{ width: `${eVal}%`, background: "linear-gradient(90deg,#3987e5,#6a4de6)" }} /></div>
            </div>
            <div className="cmp">
              <div className="lab"><span className="name">Mem0 (paper)</span><span className="val tnum">{paper}%</span></div>
              <div className="track"><div className="fill" style={{ width: `${paper}%`, background: "var(--surface-3)" }} /></div>
            </div>
          </>
        )}
        <table style={{ marginTop: 16 }}>
          <thead><tr><th>provider</th><th>scope</th><th>J-acc</th><th>p50</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={r.isEngram ? "engram" : ""}>
                <td className="mono" style={{ fontSize: 11.5 }}>{r.isEngram ? "ENGRAM" : r.provider}</td>
                <td>{r.scope}</td><td className="scorepill tnum" style={{ display: "inline-block", marginTop: 4 }}>{r.overall}</td><td className="hint tnum">{r.p50}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="hint" style={{ marginTop: 12 }}>Raw-episodic path only — semantic / graph / temporal layers not yet engaged, so this is a floor.</div>
      </div>

      <div className="card">
        <h3>Run a LOCOMO question live</h3>
        <div className="sub">Load LOCOMO conv-1 on the first tab, then fire a real question at the engine — not a recording.</div>
        {SAMPLES.map((q) => (
          <button key={q} className="btn ghost" disabled={busy} onClick={() => ask(q)}
            style={{ display: "block", width: "100%", textAlign: "left", margin: "9px 0", fontWeight: 400 }}>
            {busy ? "…" : `→ ${q}`}
          </button>
        ))}
        {recall && (
          <div className="answer fade" style={{ marginTop: 14 }}>
            <div className="lbl">Answer · <span className="tnum">{recall.recallMs + recall.answerMs}ms</span></div>
            {recall.answer}
          </div>
        )}
      </div>
    </div>
  );
}
