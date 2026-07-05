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
  relevance: "var(--episodic)", recency: "var(--semantic)", importance: "var(--warm)", frequency: "var(--green)",
};

const SAMPLE_CONVO = `Alex: Hey! I just started training for the Tokyo marathon in March.
Sam: Nice! Are you following a plan?
Alex: Yeah, Hal Higdon intermediate. My longest run so far is 18km.
Sam: What shoes are you using?
Alex: I switched to the Nike Vaporfly last month, my old Pegasus gave me knee pain.
Sam: How's work at the hospital?
Alex: Actually I left the hospital in January, I'm a data scientist at a fintech now.
Sam: Whoa, big change! Congrats.
Alex: Thanks. Also my daughter Mia turned 3 last week, we had a dinosaur party.`;

export default function Page() {
  const [tab, setTab] = useState<"ask" | "internals" | "graph" | "locomo">("ask");
  const [stats, setStats] = useState<Stats | null>(null);
  const [provider, setProvider] = useState("");
  const [source, setSource] = useState("");

  const refreshStats = useCallback(async () => {
    const r = await jget("memories?limit=1");
    if (r && r.stats) { setStats(r.stats); setProvider(r.provider); setSource(r.source || ""); }
  }, []);
  useEffect(() => { refreshStats(); }, [refreshStats]);

  return (
    <div className="wrap">
      <header className="top">
        <div className="logo"><b>engram</b> · live console</div>
        <div className="tagline">real persistent-memory engine · retrieval + bi-temporal + Ebbinghaus forgetting</div>
        <div className="spacer" />
        <span className="badge dot live">{provider || "…"}</span>
        <span className="badge">memories <b>{stats?.active ?? 0}</b></span>
        <span className="badge">source <b>{source || "empty"}</b></span>
      </header>

      <nav className="tabs">
        <button className={`tab ${tab === "ask" ? "on" : ""}`} onClick={() => setTab("ask")}>Ingest &amp; Ask</button>
        <button className={`tab ${tab === "internals" ? "on" : ""}`} onClick={() => setTab("internals")}>Memory internals</button>
        <button className={`tab ${tab === "graph" ? "on" : ""}`} onClick={() => setTab("graph")}>Graph &amp; Forgetting</button>
        <button className={`tab ${tab === "locomo" ? "on" : ""}`} onClick={() => setTab("locomo")}>LOCOMO result</button>
      </nav>

      <Shared refreshStats={refreshStats} tab={tab} setTab={setTab} />
    </div>
  );
}

// Recall state is shared between the Ask tab and the Internals tab.
function Shared({ refreshStats, tab, setTab }: { refreshStats: () => void; tab: string; setTab: (t: any) => void }) {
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
    <>
      {tab === "ask" && <AskTab recall={recall} busy={busy} err={err} ask={ask} refreshStats={refreshStats} setErr={setErr} goInternals={() => setTab("internals")} />}
      {tab === "internals" && <InternalsTab recall={recall} />}
      {tab === "graph" && <GraphForgetTab refreshStats={refreshStats} />}
      {tab === "locomo" && <LocomoTab ask={ask} recall={recall} busy={busy} />}
    </>
  );
}

/* ───────────────────────── Ingest & Ask ───────────────────────── */
function AskTab({ recall, busy, err, ask, refreshStats, setErr, goInternals }: any) {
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
        ? `Loaded ${r.count} real memories from ${r.detail} in ${r.ms}ms.`
        : `${mode === "raw" ? "Indexed" : "Extracted"} ${r.added} memories in ${r.ms}ms · store now ${r.stats.active}.`);
      refreshStats();
    } catch (e) { setErr(String(e)); } finally { setIngBusy(false); }
  };

  return (
    <div className="grid">
      <div className="card">
        <h3>1 · Ingest a conversation</h3>
        <div className="sub">Real embeddings + indexing through the engram write path. Nothing here is canned.</div>
        <textarea rows={9} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row" style={{ marginTop: 12 }}>
          <div className="seg">
            <button className={mode === "raw" ? "on" : ""} onClick={() => setMode("raw")}>raw episodic</button>
            <button className={mode === "extract" ? "on" : ""} onClick={() => setMode("extract")}>LLM extract</button>
          </div>
          <button className="btn" disabled={ingBusy} onClick={() => doIngest(false)}>{ingBusy ? "ingesting…" : "Ingest"}</button>
          <button className="ghost btn" disabled={ingBusy} onClick={() => doIngest(true)}>Load LOCOMO conv-1</button>
        </div>
        <div className="hint" style={{ marginTop: 8 }}>
          <b>raw</b> = store turns verbatim (fast, ENGRAM). <b>extract</b> = LLM distills facts + ADD/UPDATE/DELETE + graph triples (slower).
        </div>
        {ingMsg && <div className="spin" style={{ marginTop: 10 }}>{ingMsg}</div>}
      </div>

      <div className="card">
        <h3>2 · Ask the memory</h3>
        <div className="sub">Router picks the retrieval strategy, packs to a token budget, then answers from ONLY what it recalled.</div>
        <input type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && ask(q)} placeholder="Ask a question…" />
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" disabled={busy} onClick={() => ask(q)}>{busy ? "recalling…" : "Ask"}</button>
          {recall && <button className="ghost btn" onClick={goInternals}>See why →</button>}
        </div>
        {err && <div className="err">{err}</div>}
        {recall && (
          <>
            <div className="answer" style={{ marginTop: 16 }}>
              <div className="lbl">Answer</div>
              {recall.answer}
            </div>
            <div className="chips">
              <span className="chip">route <b>{recall.routerKind}</b></span>
              <span className="chip">reranked <b>{recall.reranked ? "yes" : "no"}</b></span>
              <span className="chip">graph +<b>{recall.graphExpanded}</b></span>
              <span className="chip">recall <b>{recall.recallMs}ms</b></span>
              <span className="chip">answer <b>{recall.answerMs}ms</b></span>
            </div>
            <h3 style={{ marginTop: 8 }}>Grounded in {recall.selected.length} memories</h3>
            {recall.selected.slice(0, 4).map((m: Mem) => (
              <div className="mem" key={m.id}>
                <div className="txt">{m.text}</div>
                <div className="meta"><span className="score">{m.score?.toFixed(2)}</span><span>{m.source}</span></div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Memory internals (glass box) ───────────────────────── */
function InternalsTab({ recall }: { recall: RecallResp | null }) {
  if (!recall) return <div className="card"><div className="empty">Ask a question on the first tab — the ranked candidates and their score breakdown appear here.</div></div>;
  return (
    <div className="card">
      <h3>Ranking glass box — query: “{recall.query}”</h3>
      <div className="sub">Every candidate the retriever scored. Final score = 6·relevance + 0.5·recency + 1·importance + 0.3·frequency (relevance-dominant, by design).</div>
      <div className="chips">
        <span className="chip">router <b>{recall.routerKind}</b></span>
        <span className="chip">reranked <b>{recall.reranked ? "yes" : "no"}</b></span>
        <span className="chip">graph-expanded <b>{recall.graphExpanded}</b></span>
        <span className="chip">tokens packed <b>{recall.tokensUsed}</b></span>
        <span className="chip">candidates <b>{recall.ranked.length}</b></span>
      </div>
      {recall.ranked.map((m, i) => (
        <div className="mem" key={m.id}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
            <div className="txt" style={{ flex: 1 }}><span style={{ color: "var(--faint)" }}>#{i + 1}</span> {m.text}</div>
            <span className="score" style={{ marginLeft: 10 }}>{m.score?.toFixed(3)}</span>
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
  );
}

/* ───────────────────────── Graph & Forgetting ───────────────────────── */
function GraphForgetTab({ refreshStats }: { refreshStats: () => void }) {
  return (
    <div className="grid">
      <EntityGraph />
      <Forgetting refreshStats={refreshStats} />
    </div>
  );
}

function EntityGraph() {
  const [data, setData] = useState<{ entities: { id: string; degree: number }[]; edges: { from: string; to: string }[]; memories: { id: string; text: string }[]; stats?: any } | null>(null);
  useEffect(() => { jget("graph?entities=22&memories=400").then(setData); }, []);

  // Build an entity co-occurrence graph: two entities linked if they share a memory. Node size ∝ degree.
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
    for (const arr of memEnts.values()) {
      for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
        const k = [arr[i], arr[j]].sort().join("|"); pairW.set(k, (pairW.get(k) ?? 0) + 1);
      }
    }
    const W = 520, H = 400, cx = W / 2, cy = H / 2;
    // deterministic radial seed by degree rank, then a few force-relaxation passes
    const nodes = ents.map((e, i) => {
      const a = (i / ents.length) * Math.PI * 2;
      const r = 60 + (ents.length - i) * 6;
      return { id: e.id, degree: e.degree, x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, vx: 0, vy: 0 };
    });
    const nmap = new Map(nodes.map((n) => [n.id, n]));
    const edges = [...pairW.entries()].map(([k, w]) => { const [a, b] = k.split("|"); return { a, b, w }; })
      .sort((x, y) => y.w - x.w).slice(0, 60);
    for (let it = 0; it < 120; it++) {
      for (const n of nodes) { n.vx *= 0.85; n.vy *= 0.85; }
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j]; let dx = a.x - b.x, dy = a.y - b.y; let d = Math.hypot(dx, dy) || 1;
        const rep = 2600 / (d * d); a.vx += (dx / d) * rep; a.vy += (dy / d) * rep; b.vx -= (dx / d) * rep; b.vy -= (dy / d) * rep;
      }
      for (const e of edges) {
        const a = nmap.get(e.a)!, b = nmap.get(e.b)!; let dx = b.x - a.x, dy = b.y - a.y; let d = Math.hypot(dx, dy) || 1;
        const f = (d - 90) * 0.02; a.vx += (dx / d) * f; a.vy += (dy / d) * f; b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        n.x += Math.max(-6, Math.min(6, n.vx)); n.y += Math.max(-6, Math.min(6, n.vy));
        n.x = Math.max(30, Math.min(W - 30, n.x)); n.y = Math.max(24, Math.min(H - 20, n.y));
      }
    }
    const maxDeg = Math.max(...nodes.map((n) => n.degree), 1);
    return { W, H, nodes, edges, nmap, maxDeg };
  }, [data]);

  return (
    <div className="card">
      <h3>Entity graph</h3>
      <div className="sub">Entities co-occurring in memories, linked; node size ∝ how many memories mention it. {data?.stats && <>({data.stats.entities} entities, {data.stats.linked} linked)</>}</div>
      {!layout ? <div className="empty">Load a conversation first (Ingest &amp; Ask tab).</div> :
        layout.nodes.length === 0 ? <div className="empty">No entities yet.</div> : (
          <svg viewBox={`0 0 ${layout.W} ${layout.H}`} style={{ width: "100%", height: "auto" }}>
            {layout.edges.map((e, i) => {
              const a = layout.nmap.get(e.a)!, b = layout.nmap.get(e.b)!;
              return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#2a3040" strokeWidth={Math.min(3, 0.5 + e.w / 40)} />;
            })}
            {layout.nodes.map((n) => {
              const rad = 5 + (n.degree / layout.maxDeg) * 18;
              return (
                <g key={n.id}>
                  <circle cx={n.x} cy={n.y} r={rad} fill="rgba(56,189,248,0.18)" stroke="var(--episodic)" strokeWidth={1.2} />
                  <text x={n.x} y={n.y - rad - 3} fill="var(--text)" fontSize={11} textAnchor="middle">{n.id}</text>
                </g>
              );
            })}
          </svg>
        )}
    </div>
  );
}

function Forgetting({ refreshStats }: { refreshStats: () => void }) {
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
      await load(days); refreshStats();
      alert(`Ebbinghaus sweep projected +${days} days: archived ${r.archived} of ${r.before} (retention < ${THRESH}).`);
    } finally { setBusy(false); }
  };

  const color = (r: number) => r < THRESH ? "var(--red)" : r < 0.5 ? "var(--warm)" : "var(--green)";

  return (
    <div className="card">
      <h3>Ebbinghaus forgetting</h3>
      <div className="sub">R = exp(−Δt / S). Strength S grows with importance + recall reinforcement, so trivia fades while reinforced facts persist. Slide to project retention into the future.</div>
      <div className="row">
        <span className="hint">now</span>
        <input type="range" min={0} max={120} value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ flex: 1 }} />
        <span className="chip">+<b>{days}</b> days</span>
      </div>
      <div className="chips">
        <span className="chip">memories <b>{total}</b></span>
        <span className="chip" style={{ color: belowN ? "var(--red)" : undefined }}>below threshold <b>{belowN}</b></span>
        <button className="ghost btn" disabled={busy || total === 0} onClick={sweep} style={{ padding: "6px 12px", fontSize: 12.5 }}>Run sweep (+{days}d)</button>
      </div>
      {show.length === 0 ? <div className="empty">Load a conversation first.</div> : (
        <div className="decaywrap">
          {show.map((m) => (
            <div className="decayrow" key={m.id}>
              <div className="t" title={m.text}>{m.text.replace(/^\[[^\]]+\]\s*/, "")}</div>
              <div className="decaytrack"><div className="decayfill" style={{ width: `${m.retention * 100}%`, background: color(m.retention) }} /></div>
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
  const engram = rows.filter((r) => r.isEngram).sort((a, b) => parseFloat(b.overall) - parseFloat(a.overall))[0];
  const eVal = engram ? parseFloat(engram.overall) : 0;

  const SAMPLES = [
    "What did Caroline research about adoption?",
    "What kind of party did they discuss?",
    "When did Melanie mention being swamped?",
  ];

  return (
    <div className="grid">
      <div className="card">
        <h3>ENGRAM vs Mem0 paper on LOCOMO</h3>
        <div className="sub">LLM-as-judge accuracy, category 5 (adversarial) excluded — exactly the paper's protocol. Parsed live from the committed RUNS.md.</div>
        {engram && (
          <div className="row" style={{ gap: 28, alignItems: "flex-end", margin: "10px 0 18px" }}>
            <div><div className="big g">{engram.overall}</div><div className="hint">ENGRAM ({engram.scope})</div></div>
            <div><div className="big" style={{ color: "var(--muted)" }}>{paper}%</div><div className="hint">Mem0 paper</div></div>
          </div>
        )}
        {engram && (
          <div style={{ margin: "6px 0 14px" }}>
            {[{ n: "ENGRAM", v: eVal, c: "var(--green)" }, { n: "Mem0 (paper)", v: paper, c: "var(--muted)" }].map((b) => (
              <div key={b.n} style={{ margin: "7px 0" }}>
                <div className="row" style={{ justifyContent: "space-between" }}><span className="hint">{b.n}</span><span className="score">{b.v}%</span></div>
                <div className="decaytrack" style={{ height: 14 }}><div className="decayfill" style={{ width: `${b.v}%`, background: b.c }} /></div>
              </div>
            ))}
          </div>
        )}
        <table>
          <thead><tr><th>provider</th><th>scope</th><th>J-acc</th><th>p50</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={r.isEngram ? "engram" : ""}>
                <td className="mono" style={{ fontSize: 11.5 }}>{r.isEngram ? "ENGRAM" : r.provider}</td>
                <td>{r.scope}</td><td className="score">{r.overall}</td><td className="hint">{r.p50}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="hint" style={{ marginTop: 10 }}>Full 10-conversation aggregate run may be in progress — this table updates from RUNS.md as rows land.</div>
      </div>

      <div className="card">
        <h3>Run a LOCOMO question live</h3>
        <div className="sub">Load LOCOMO conv-1 on the first tab, then fire a real question at the engine (not a recording).</div>
        {SAMPLES.map((q) => (
          <button key={q} className="ghost btn" disabled={busy} onClick={() => ask(q)} style={{ display: "block", width: "100%", textAlign: "left", margin: "8px 0", fontWeight: 400 }}>
            {busy ? "…" : `→ ${q}`}
          </button>
        ))}
        {recall && (
          <div className="answer" style={{ marginTop: 12 }}>
            <div className="lbl">Answer · {recall.recallMs + recall.answerMs}ms</div>
            {recall.answer}
          </div>
        )}
      </div>
    </div>
  );
}
