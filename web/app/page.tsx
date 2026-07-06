"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";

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
        {([["ask", "Ingest & Ask"], ["internals", "Memory internals"], ["graph", "Graph & Memories"], ["locomo", "LOCOMO result"]] as const).map(([k, label]) => (
          <button key={k} className={`tab ${tab === k ? "on" : ""}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>

      <Shared refresh={refresh} tab={tab} setTab={setTab} active={meta.active} />

      <footer className="footer footwrap">
        <span className="fitem"><span className="led" /> engine live</span>
        <span className="fitem">provider <b>{meta.provider || "…"}</b></span>
        <span className="fitem">memories <b>{meta.active.toLocaleString()}</b></span>
        <span className="fitem">LOCOMO <b>{meta.bench?.overall ?? "—"}</b> vs Mem0 66.9%</span>
        <span className="fspacer" />
        <span className="fitem fbrand">engram · research-grounded persistent memory</span>
      </footer>
    </div>
  );
}

function Shared({ refresh, tab, setTab, active }: { refresh: () => void; tab: string; setTab: (t: any) => void; active: number }) {
  const [recall, setRecall] = useState<RecallResp | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // returns the recall response so the chat thread can attach it; also updates the shared
  // `recall` so the Memory-internals tab reflects the latest question.
  const ask = useCallback(async (query: string): Promise<RecallResp> => {
    setBusy(true); setErr("");
    try {
      const r: RecallResp = await jpost("recall", { query });
      if (r.error) { setErr(r.error); } else { setRecall(r); }
      return r;
    } catch (e) { const er = { error: String(e) } as RecallResp; setErr(String(e)); return er; }
    finally { setBusy(false); }
  }, []);

  return (
    <div className="fade" key={tab}>
      {tab === "ask" && <AskTab ask={ask} active={active} refresh={refresh} setErr={setErr} goInternals={() => setTab("internals")} />}
      {tab === "internals" && <InternalsTab recall={recall} />}
      {tab === "graph" && <GraphForgetTab refresh={refresh} />}
      {tab === "locomo" && <LocomoTab ask={ask} recall={recall} busy={busy} />}
    </div>
  );
}

/* ───────────────────────── Ingest & Ask (agent chat) ───────────────────────── */
type Turn = { id: number; q: string; resp: RecallResp | null; error?: string; loading: boolean };
let TURN_ID = 1;

function AskTab({ ask, active, refresh, setErr }: any) {
  const [text, setText] = useState(SAMPLE_CONVO);
  const [mode, setMode] = useState<"raw" | "extract">("raw");
  const [ingBusy, setIngBusy] = useState(false);
  const [ingMsg, setIngMsg] = useState("");
  const [q, setQ] = useState("What shoes does Alex run in and why?");
  const [thread, setThread] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const chatRef = useRef<HTMLDivElement | null>(null);

  const doIngest = async (preset = false) => {
    setIngBusy(true); setIngMsg(""); setErr("");
    try {
      const r = preset ? await jpost("ingest", { preset: true }) : await jpost("ingest", { text, mode });
      if (r.error) setIngMsg(`Error: ${r.error}`);
      else setIngMsg(preset
        ? `Loaded ${r.count} real pre-embedded memories (${r.ms}ms).`
        : `${mode === "raw" ? "Indexed" : "Extracted"} ${r.added} memories in ${r.ms}ms — store now ${r.stats.active}.`);
      refresh();
    } catch (e) { setErr(String(e)); } finally { setIngBusy(false); }
  };

  const send = async () => {
    const query = q.trim(); if (!query || asking) return;
    const id = TURN_ID++;
    setThread((t) => [...t, { id, q: query, resp: null, loading: true }]);
    setQ(""); setAsking(true);
    const r = await ask(query);
    setThread((t) => t.map((m) => (m.id === id ? { ...m, resp: r?.error ? null : r, error: r?.error, loading: false } : m)));
    setAsking(false);
  };
  useEffect(() => { chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: "smooth" }); }, [thread]);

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
        <h3><span className="n">2</span> Memory agent</h3>
        <div className="sub">Each message runs the real recall pipeline — watch it search, then answer from only what it retrieved.</div>
        <div className="chat" ref={chatRef}>
          {thread.length === 0 && (
            <div className="askempty">
              <div className="ic">◈</div>
              <div className="t">Ask the agent anything about the ingested conversation. You'll see the retrieval pipeline run live, then a grounded answer.</div>
            </div>
          )}
          {thread.map((m) => <ChatTurn key={m.id} m={m} active={active} />)}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <input className="searchbox" type="text" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()} placeholder="Message the memory agent…" />
          <button className="btn" disabled={asking} onClick={send}>{asking ? <><span className="spinner" />…</> : "Send"}</button>
        </div>
      </div>
    </div>
  );
}

const STEPS = ["embed query", "search memories", "BM25 + vector", "graph expand", "pack context", "answer"];
function stepLabel(i: number, resp: RecallResp | null, active: number): string {
  if (!resp) return STEPS[i]!;
  switch (i) {
    case 0: return "embed query";
    case 1: return `search ${active.toLocaleString()}`;
    case 2: return "BM25 + vector";
    case 3: return resp.graphExpanded > 0 ? `graph +${resp.graphExpanded}` : `route ${resp.routerKind}`;
    case 4: return `pack ${resp.selected.length}`;
    case 5: return `answer ${resp.answerMs}ms`;
    default: return STEPS[i]!;
  }
}

function RecallPipeline({ live, resp, active }: { live?: boolean; resp?: RecallResp | null; active: number }) {
  const [i, setI] = useState(0);
  useEffect(() => { if (!live) return; const t = setInterval(() => setI((x) => (x + 1) % STEPS.length), 360); return () => clearInterval(t); }, [live]);
  return (
    <div className="pipe">
      {STEPS.map((s, idx) => (
        <span key={s} className={`pstep ${live ? (idx === i ? "on" : idx < i ? "done" : "") : "done"}`}>
          <span className="pdot" />{stepLabel(idx, resp ?? null, active)}
        </span>
      ))}
    </div>
  );
}

function ChatTurn({ m, active }: { m: Turn; active: number }) {
  return (
    <>
      <div className="uq">{m.q}</div>
      <div className="aturn">
        {m.loading ? <RecallPipeline live active={active} />
          : m.error ? <div className="err">{m.error}</div>
            : m.resp ? <AgentAnswer resp={m.resp} active={active} /> : null}
      </div>
    </>
  );
}

function AgentAnswer({ resp, active }: { resp: RecallResp; active: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <RecallPipeline resp={resp} active={active} />
      <div className="ans2">{resp.answer}</div>
      <Trace resp={resp} />
      <div className="grounded">
        <span className="gtoggle" onClick={() => setOpen((o) => !o)}>{open ? "▾" : "▸"} grounded in {resp.selected.length} memories · {resp.recallMs}ms recall</span>
        {open && resp.selected.slice(0, 5).map((mm) => (
          <div className="mem" key={mm.id} style={{ marginTop: 8 }}>
            <div className="txt">{mm.text}</div>
            <div className="meta"><span className="scorepill tnum">{mm.score?.toFixed(2)}</span><span>{mm.source}</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}

// animated retrieval trace: the query node pulling in the memories it hopped through
function Trace({ resp }: { resp: RecallResp }) {
  const nodes = resp.selected.slice(0, 6);
  if (!nodes.length) return null;
  const W = 540, H = 34 + nodes.length * 26, cx = 66, cy = H / 2;
  const pts = nodes.map((m, i) => {
    const t = nodes.length > 1 ? i / (nodes.length - 1) : 0.5;
    return { x: W - 150, y: 22 + t * (H - 44), m };
  });
  const multi = resp.graphExpanded > 0;
  return (
    <div className="trace" style={{ marginTop: 10 }}>
      <svg viewBox={`0 0 ${W} ${H}`}>
        <defs><radialGradient id="qn" cx="35%" cy="30%"><stop offset="0%" stopColor="#7fb2f2" /><stop offset="100%" stopColor="#2a6fce" /></radialGradient></defs>
        {pts.map((p, i) => (
          <path key={i} className="tedge" style={{ animationDelay: `${i * 0.1}s` }}
            d={`M ${cx} ${cy} C ${cx + 150} ${cy}, ${p.x - 150} ${p.y}, ${p.x} ${p.y}`}
            stroke={multi && i < 2 ? "#9085e9" : "#3987e5"} strokeOpacity={0.55} strokeWidth={1.4} />
        ))}
        <g>
          <circle cx={cx} cy={cy} r={21} fill="url(#qn)" stroke="#9cc6f7" strokeWidth={1.2} />
          <text x={cx} y={cy + 5} textAnchor="middle" fill="#fff" fontSize={15}>◎</text>
          <text x={cx} y={cy + 36} textAnchor="middle" fill="#8b93a7" fontSize={10}>query</text>
        </g>
        {pts.map((p, i) => (
          <g key={i} className="tnode" style={{ animationDelay: `${0.28 + i * 0.1}s` }}>
            <circle className="ring" cx={p.x} cy={p.y} r={8} fill={multi && i < 2 ? "#9085e9" : "#3987e5"} />
            <circle cx={p.x} cy={p.y} r={8} fill="url(#qn)" stroke="#9cc6f7" strokeWidth={1} />
            <text x={p.x + 15} y={p.y + 4} fill="#b8bcc5" fontSize={10.5}>{traceLabel(p.m)}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
function traceLabel(m: Mem): string {
  const { speaker, body } = parseMem(m);
  const snip = body.replace(/\s+/g, " ").slice(0, 30);
  return (speaker ? `${speaker}: ` : "") + snip + (body.length > 30 ? "…" : "");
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

/* ───────────────────────── Graph & Memories (interactive explorer) ───────────────────────── */
const THRESH = 0.15;
const retColor = (r: number) => (r < THRESH ? "var(--critical)" : r < 0.5 ? "var(--warning)" : "var(--good)");

// Parse a stored turn ("[1:56 pm on 8 May, 2023] Caroline: Hey Mel…") into speaker / body / date.
function parseMem(m: Mem): { speaker: string; body: string; date: string } {
  const mm = m.text.match(/^\[([^\]]*)\]\s*([^:]+):\s*([\s\S]*)$/);
  const speaker = mm ? mm[2]!.trim() : "";
  const body = mm ? mm[3]!.trim() : m.text;
  const src = m.source || (mm ? mm[1]! : "");
  const date = src.includes(" on ") ? src.split(" on ").slice(1).join(" on ").trim() : (src || "undated");
  return { speaker, body, date };
}
const SPK_COLORS = ["var(--c-relevance)", "var(--c-frequency)", "var(--c-recency)", "var(--c-importance)", "#d55181", "#d95926"];
function spkColor(name: string): string {
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SPK_COLORS[name ? h % SPK_COLORS.length : 0]!;
}

function GraphForgetTab({ refresh }: { refresh: () => void }) {
  const [graph, setGraph] = useState<{ entities: { id: string; degree: number }[]; edges: { from: string; to: string }[]; stats?: any } | null>(null);
  const [days, setDays] = useState(0);
  const [mems, setMems] = useState<Mem[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<Map<string, { x: number; y: number }>>(new Map());

  const loadMems = useCallback(async (d: number) => {
    const r = await jget(`memories?atDays=${d}&limit=500`);
    setMems(r.memories || []); setTotal(r.total || 0);
  }, []);
  useEffect(() => { jget("graph?entities=26&memories=600").then(setGraph); }, []);
  useEffect(() => { loadMems(days); }, [days, loadMems]);

  const layout = useMemo(() => {
    if (!graph) return null;
    const ents = graph.entities.slice(0, 26);
    const keep = new Set(ents.map((e) => e.id));
    const memEnts = new Map<string, string[]>();
    for (const e of graph.edges) {
      if (!keep.has(e.to)) continue;
      const arr = memEnts.get(e.from) ?? []; arr.push(e.to); memEnts.set(e.from, arr);
    }
    const pairW = new Map<string, number>();
    for (const arr of memEnts.values())
      for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
        const k = [arr[i], arr[j]].sort().join("|"); pairW.set(k, (pairW.get(k) ?? 0) + 1);
      }
    const W = 760, H = 440, cx = W / 2, cy = H / 2;
    const maxDeg = Math.max(...ents.map((e) => e.degree), 1);
    const nodes = ents.map((e, i) => {
      const a = (i / ents.length) * Math.PI * 2, r = 90 + (ents.length - i) * 6;
      return { id: e.id, degree: e.degree, x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, vx: 0, vy: 0, r: 6 + (e.degree / maxDeg) * 20 };
    });
    const nmap = new Map(nodes.map((n) => [n.id, n]));
    const edges = [...pairW.entries()].map(([k, w]) => { const [a, b] = k.split("|"); return { a, b, w }; }).sort((x, y) => y.w - x.w).slice(0, 80);
    const adj = new Map<string, Set<string>>();
    for (const e of edges) {
      (adj.get(e.a) ?? adj.set(e.a, new Set()).get(e.a)!).add(e.b);
      (adj.get(e.b) ?? adj.set(e.b, new Set()).get(e.b)!).add(e.a);
    }
    // keep a node fully inside the frame given its own radius (+ headroom for its label)
    const clampXY = (n: { x: number; y: number; r: number }) => {
      n.x = Math.max(n.r + 8, Math.min(W - n.r - 8, n.x));
      n.y = Math.max(n.r + 20, Math.min(H - n.r - 8, n.y));
    };
    const PAD = 12; // min gap between two node edges
    for (let it = 0; it < 240; it++) {
      for (const n of nodes) { n.vx *= 0.85; n.vy *= 0.85; }
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!, b = nodes[j]!; const dx = a.x - b.x, dy = a.y - b.y; const d = Math.hypot(dx, dy) || 1;
        const rep = 4200 / (d * d); a.vx += (dx / d) * rep; a.vy += (dy / d) * rep; b.vx -= (dx / d) * rep; b.vy -= (dy / d) * rep;
      }
      for (const e of edges) {
        const a = nmap.get(e.a)!, b = nmap.get(e.b)!; const dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1;
        const f = (d - 120) * 0.02; a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        n.x += Math.max(-7, Math.min(7, n.vx)); n.y += Math.max(-7, Math.min(7, n.vy));
        clampXY(n);
      }
      // collision resolution: push apart any two circles that overlap (position-based)
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!, b = nodes[j]!; const dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 0.01;
        const min = a.r + b.r + PAD;
        if (d < min) {
          const push = (min - d) / 2, ux = dx / d, uy = dy / d;
          a.x -= ux * push; a.y -= uy * push; b.x += ux * push; b.y += uy * push;
          clampXY(a); clampXY(b);
        }
      }
    }
    const maxW = Math.max(...edges.map((e) => e.w), 1);
    // fit the viewBox to the actual node cluster (+ label headroom) so there's no dead margin
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
      x0 = Math.min(x0, n.x - n.r); x1 = Math.max(x1, n.x + n.r);
      y0 = Math.min(y0, n.y - n.r - 15); y1 = Math.max(y1, n.y + n.r + 4);
    }
    const px = 26, py = 20;
    const vb = { x: x0 - px, y: y0 - py, w: x1 - x0 + px * 2, h: y1 - y0 + py * 2 };
    return { W, H, nodes, edges, nmap, adj, maxDeg, maxW, vb };
  }, [graph]);

  useEffect(() => { if (layout) setPos(new Map(layout.nodes.map((n) => [n.id, { x: n.x, y: n.y }]))); }, [layout]);

  // drag / click on nodes
  const svgRef = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ id: string; moved: boolean } | null>(null);
  const toSvg = (clientX: number, clientY: number) => {
    const svg = svgRef.current!; const p = svg.createSVGPoint(); p.x = clientX; p.y = clientY;
    const ctm = svg.getScreenCTM(); return ctm ? p.matrixTransform(ctm.inverse()) : { x: clientX, y: clientY };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current.moved = true;
    const l = toSvg(e.clientX, e.clientY);
    setPos((prev) => { const n = new Map(prev); n.set(drag.current!.id, { x: l.x, y: l.y }); return n; });
  };
  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (d && !d.moved) setSelected((s) => (s === d.id ? null : d.id));
  };
  const posOf = (id: string) => pos.get(id) ?? layout!.nmap.get(id)!;

  const focus = hovered ?? selected;
  const filtered = useMemo(() => {
    let list = mems;
    if (selected) list = list.filter((m) => (m.entities ?? []).includes(selected));
    if (search.trim()) { const q = search.toLowerCase(); list = list.filter((m) => m.text.toLowerCase().includes(q)); }
    return list;
  }, [mems, selected, search]);
  const belowN = filtered.filter((m) => m.retention < THRESH).length;

  // group the filtered memories by session date, chronologically
  const groups = useMemo(() => {
    const g = new Map<string, { date: string; sort: number; items: Mem[] }>();
    for (const m of filtered) {
      const { date } = parseMem(m);
      let e = g.get(date);
      if (!e) { e = { date, sort: Date.parse(date) || 0, items: [] }; g.set(date, e); }
      e.items.push(m);
    }
    return [...g.values()].sort((a, b) => a.sort - b.sort);
  }, [filtered]);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const seeded = useRef(false);
  useEffect(() => { if (!seeded.current && groups.length) { seeded.current = true; setOpenGroups(new Set([groups[0]!.date])); } }, [groups]);
  const filtering = !!(selected || search.trim());
  const isOpen = (k: string) => filtering || openGroups.has(k);
  const toggleGroup = (k: string) => setOpenGroups((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const sweep = async () => {
    setBusy(true);
    try {
      const r = await jpost("forget", { atDays: days });
      await loadMems(days); refresh(); setSelected(null);
      alert(`Ebbinghaus sweep projected +${days} days: archived ${r.archived} of ${r.before} (retention < ${THRESH}).`);
    } finally { setBusy(false); }
  };

  return (
    <div className="explore-grid">
      <div className="card">
        <h3>Entity graph{selected && <span style={{ color: "var(--accent)", textTransform: "none", letterSpacing: 0 }}>&nbsp;· spotlighting “{selected}”</span>}</h3>
        <div className="sub">Hover a node to spotlight its connections · click to filter the memories below · drag to rearrange.{graph?.stats && <> {graph.stats.entities} entities · {graph.stats.linked} linked.</>}</div>
        {!layout ? <div className="empty">Load a conversation first (Ingest &amp; Ask).</div> :
          layout.nodes.length === 0 ? <div className="empty">No entities yet — ingest something.</div> : (
            <div className="svgwrap big">
              <svg ref={svgRef} viewBox={`${layout.vb.x} ${layout.vb.y} ${layout.vb.w} ${layout.vb.h}`} preserveAspectRatio="xMidYMid meet"
                onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => { drag.current = null; }}>
                <defs>
                  <radialGradient id="node" cx="35%" cy="30%"><stop offset="0%" stopColor="#7fb2f2" /><stop offset="100%" stopColor="#2a6fce" /></radialGradient>
                  <radialGradient id="nodeSel" cx="35%" cy="30%"><stop offset="0%" stopColor="#8be0c0" /><stop offset="100%" stopColor="#199e70" /></radialGradient>
                </defs>
                {layout.edges.map((e, i) => {
                  const a = posOf(e.a), b = posOf(e.b);
                  const on = focus ? (e.a === focus || e.b === focus) : false;
                  const dim = focus && !on;
                  return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    stroke={on ? "#5b9eec" : "#3987e5"} strokeOpacity={dim ? 0.14 : 0.16 + 0.4 * (e.w / layout.maxW)}
                    strokeWidth={(on ? 1.4 : 0.6) + 2 * (e.w / layout.maxW)} />;
                })}
                {layout.nodes.map((n) => {
                  const p = posOf(n.id);
                  const isFocus = focus === n.id, isNbr = !!(focus && layout.adj.get(focus)?.has(n.id));
                  const dim = focus && !isFocus && !isNbr;
                  const isSel = selected === n.id;
                  const rad = (6 + (n.degree / layout.maxDeg) * 20) * (isFocus ? 1.22 : 1);
                  return (
                    <g key={n.id} className="node-c" opacity={dim ? 0.42 : 1}
                      onPointerDown={(e) => { e.preventDefault(); drag.current = { id: n.id, moved: false }; }}
                      onPointerEnter={() => setHovered(n.id)} onPointerLeave={() => setHovered((h) => (h === n.id ? null : h))}>
                      <circle cx={p.x} cy={p.y} r={rad + 5} fill={isSel ? "#199e70" : "#3987e5"} opacity={isFocus ? 0.22 : 0.1} />
                      <circle cx={p.x} cy={p.y} r={rad} fill={isSel ? "url(#nodeSel)" : "url(#node)"} stroke={isSel ? "#8be0c0" : "#9cc6f7"} strokeWidth={isSel ? 2 : 1} />
                      <text className="node-lbl" x={p.x} y={p.y - rad - 5} fill={dim ? "#8b93a7" : "#e7ebf2"} fontSize={11} fontWeight={isFocus ? 700 : 500} textAnchor="middle">{n.id}</text>
                    </g>
                  );
                })}
                {hovered && layout.nmap.get(hovered) && (() => {
                  const n = layout.nmap.get(hovered)!; const p = posOf(hovered);
                  const sub = `in ${n.degree} ${n.degree === 1 ? "memory" : "memories"}`;
                  const w = Math.max(hovered.length, sub.length) * 6.6 + 22;
                  const tx = Math.max(layout.vb.x + 4, Math.min(layout.vb.x + layout.vb.w - w - 4, p.x - w / 2));
                  // clear the node using its ENLARGED (hovered ×1.22) radius + glow ring + a gap,
                  // so the card never sits on top of the node it describes.
                  const rad = (6 + (n.degree / layout.maxDeg) * 20) * 1.22 + 5;
                  const gap = 12, th = 40;
                  const below = p.y - rad - gap - th < layout.vb.y + 4; const ty = below ? p.y + rad + gap : p.y - rad - gap - th;
                  return (
                    <g pointerEvents="none" className="fade">
                      <rect x={tx} y={ty} width={w} height={40} rx={8} fill="#0b0b0d" stroke="rgba(255,255,255,0.16)" />
                      <text x={tx + 12} y={ty + 17} fill="#f3f4f6" fontSize={12.5} fontWeight={700}>{hovered}</text>
                      <text x={tx + 12} y={ty + 31} fill="#8b93a7" fontSize={10.5}>{sub}</text>
                    </g>
                  );
                })()}
              </svg>
            </div>
          )}
      </div>

      <div className="card">
        <h3>Memories<span style={{ color: "var(--faint)", textTransform: "none", letterSpacing: 0, fontWeight: 500 }}>&nbsp;· every fact in the store, live</span></h3>
        <div className="sub">Click any card to expand it; click an entity chip (inside, or a graph node) to filter. Retention is projected to the slider position.</div>
        <div className="row" style={{ marginBottom: 12 }}>
          <input className="searchbox" type="text" placeholder="Search memories…" value={search} onChange={(e) => setSearch(e.target.value)} />
          {selected && <span className="selchip">{selected}<button title="clear filter" onClick={() => setSelected(null)}>✕</button></span>}
        </div>
        <div className="row" style={{ margin: "2px 0 2px" }}>
          <span className="hint">now</span>
          <input type="range" min={0} max={120} value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ flex: 1 }} />
          <span className="chip">+<b className="tnum">{days}</b>d</span>
          <button className="btn ghost" disabled={busy || total === 0} onClick={sweep} style={{ padding: "7px 13px", fontSize: 12.5 }}>{busy ? <><span className="spinner" />sweeping</> : `Run sweep (+${days}d)`}</button>
        </div>
        <div className="chips">
          <span className="chip">showing <b className="tnum">{filtered.length}</b>{selected || search ? ` of ${total}` : ""}</span>
          <span className={`chip ${belowN ? "hot" : ""}`}>below threshold <b className="tnum">{belowN}</b></span>
          <span className="item" style={{ fontSize: 11, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 6 }}><span className="retdot" style={{ background: "var(--good)" }} />retained</span>
          <span className="item" style={{ fontSize: 11, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 6 }}><span className="retdot" style={{ background: "var(--warning)" }} />fading</span>
          <span className="item" style={{ fontSize: 11, color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: 6 }}><span className="retdot" style={{ background: "var(--critical)" }} />forgotten</span>
        </div>
        {filtered.length === 0 ? <div className="empty">{total === 0 ? "Load a conversation first (Ingest & Ask)." : "No memories match."}</div> : (
          <div className="timeline">
            {groups.map((grp) => {
              const d = grp.items.reduce((a, m) => { const r = m.retention; if (r < THRESH) a.f++; else if (r < 0.5) a.w++; else a.g++; return a; }, { g: 0, w: 0, f: 0 });
              const tot = grp.items.length || 1;
              const open = isOpen(grp.date);
              return (
                <div className="mgroup" key={grp.date}>
                  <div className="mghead" onClick={() => toggleGroup(grp.date)}>
                    <span className="caret">{open ? "▾" : "▸"}</span>
                    <span className="gdate">{grp.date}</span>
                    <span className="gcount">· {grp.items.length} memories</span>
                    <span className="gspacer" />
                    <span className="mdist" title={`${d.g} retained · ${d.w} fading · ${d.f} forgotten`}>
                      <span style={{ width: `${(d.g / tot) * 100}%`, background: "var(--good)" }} />
                      <span style={{ width: `${(d.w / tot) * 100}%`, background: "var(--warning)" }} />
                      <span style={{ width: `${(d.f / tot) * 100}%`, background: "var(--critical)" }} />
                    </span>
                  </div>
                  {open && (
                    <div className="mgbody">
                      {grp.items.map((m) => <MemoryRow key={m.id} m={m} selectedEntity={selected} onEntity={(e) => setSelected((s) => (s === e ? null : e))} />)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function MemoryRow({ m, selectedEntity, onEntity }: { m: Mem; selectedEntity: string | null; onEntity: (e: string) => void }) {
  const [open, setOpen] = useState(false);
  const { speaker, body } = parseMem(m);
  const c = retColor(m.retention);
  const col = spkColor(speaker);
  return (
    <>
      <div className={`mrow ${open ? "open" : ""}`} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" style={{ background: `color-mix(in srgb, ${col} 20%, transparent)`, color: col }}>{(speaker[0] || "·").toUpperCase()}</span>
        <span className="mspk">{speaker || "—"}</span>
        <span className="mbody">{body}</span>
        <span className="retdot" style={{ background: c }} />
        <span className="mret">{m.retention.toFixed(2)}</span>
      </div>
      {open && (
        <div className="mdetail" style={{ borderLeftColor: c }} onClick={(e) => e.stopPropagation()}>
          <div className="full">{body}</div>
          {(m.entities ?? []).length > 0 && (
            <div className="echips">
              {(m.entities ?? []).map((e) => (
                <span key={e} className={`echip ${selectedEntity === e ? "on" : ""}`} onClick={() => onEntity(e)}>{e}</span>
              ))}
            </div>
          )}
          <div className="metagrid">
            <span>retention <b className="tnum">{(m.retention * 100).toFixed(1)}%</b></span>
            <span>strength S <b className="tnum">{m.strength.toFixed(1)}</b></span>
            <span>recalled <b className="tnum">{m.accessCount}×</b></span>
            <span>importance <b className="tnum">{m.importance}</b></span>
          </div>
        </div>
      )}
    </>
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
        {recall ? (
          <div className="answer fade" style={{ marginTop: 14 }}>
            <div className="lbl">Answer · <span className="tnum">{recall.recallMs + recall.answerMs}ms</span></div>
            {recall.answer}
          </div>
        ) : (
          <div className="askempty" style={{ marginTop: 14 }}>
            <div className="t">Pick a question to run it live against the loaded conversation — the real recall + answer show here.</div>
          </div>
        )}
      </div>
    </div>
  );
}
