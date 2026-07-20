"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";

// react-cytoscapejs renders the interactive memory graph. cytoscape touches the DOM,
// so load it client-only (no SSR).
const CytoscapeComponent = dynamic(() => import("react-cytoscapejs"), { ssr: false }) as any;

type Agent = { id: string; name: string; emoji: string; tagline: string };
type Mem = { id: string; text: string; importance: number; retention: number; accessCount: number };
type Scored = Mem & { score: number; components: { relevance: number } };
type GraphResp = { entities: { id: string; degree: number }[]; edges: { from: string; to: string }[]; relations: unknown[] };
type Recall = { answer: string; routerKind: string; reranked: boolean; recallMs: number; answerMs: number; selected: Scored[]; ranked: Scored[] };
type Digest = { digestMs: number; added: { text: string; importance: number }[]; total: number };
type Msg = { role: "user" | "agent" | "digest" | "error"; text?: string; recall?: Recall; digest?: Digest };

const STOP = new Set(("hey hi hello wow thanks thank good how well haha lol nice cool great sure right now today yeah yea oh ok okay yes yep no nope not the and for that this have has had was were will would can just really back thing things lot too very much many some any what when where who why here there him her them they you your our their about with from into out day days week weeks month year years morning night been being does did over she his " +
  "january february march april may june july august september october november december").split(" "));

const memDate = (t: string) => { const m = (t || "").match(/on (\d+ [A-Za-z]+,? \d{4})/); return m ? m[1].replace(",", "") : null; };
const tier = (i: number) => (i >= 0.7 ? "core" : "note");

const CSS = `
:root{color-scheme:light}
.app{display:flex;height:100vh;min-height:600px;background:#f2efe6;color:#26251e;font:14px 'Instrument Sans',system-ui,sans-serif}
.app *{box-sizing:border-box}
@keyframes fadeUp{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes spin{to{transform:rotate(360deg)}}
.mono{font-family:'IBM Plex Mono',monospace}
.rail{width:238px;flex:none;background:#efeae0;border-right:1px solid #e2ddce;display:flex;flex-direction:column;min-height:0}
.brand{display:flex;align-items:center;gap:9px;height:52px;padding:0 16px;font-weight:600;border-bottom:1px solid #e6e0d3;flex:none}
.mark{width:23px;height:23px;border-radius:7px;background:#2f6fb0;color:#fff;display:flex;align-items:center;justify-content:center}
.sect{padding:13px 12px 6px;font:600 10px 'IBM Plex Mono',monospace;color:#a39e8c;letter-spacing:.09em;flex:none}
.agent{display:flex;align-items:center;gap:10px;padding:9px 11px;margin:0 8px;border-radius:9px;cursor:pointer;border:1px solid transparent}
.agent:hover{background:#e6e0d3}
.agent.on{background:#fdfcf8;border-color:#2f6fb0}
.agent .emoji{font-size:17px}
.agent .nm{font-size:12.5px;font-weight:600}
.agent .tg{font-size:10.5px;color:#a39e8c;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sessList{flex:1;overflow-y:auto;padding:0 8px;min-height:50px}
.sess{padding:7px 10px;margin-bottom:3px;border-radius:8px;cursor:pointer;border:1px solid transparent}
.sess:hover{background:#e6e0d3}
.sess.on{background:#fdfcf8;border-color:#2f6fb0}
.sess .d{font-size:11.5px;font-weight:600}
.sess .c{font:9.5px 'IBM Plex Mono',monospace;color:#a39e8c;margin-top:1px}
.railfoot{padding:11px 14px;border-top:1px solid #e2ddce;font:10px 'IBM Plex Mono',monospace;color:#a39e8c;flex:none}
.chat{flex:1;display:flex;flex-direction:column;min-width:0}
.topbar{display:flex;align-items:center;gap:11px;height:52px;padding:0 20px;flex:none;border-bottom:1px solid #ece8da}
.topbar .ttl{font-weight:600;font-size:13.5px;display:flex;align-items:center;gap:8px}
.star{color:#2f6fb0;font-size:16px}
.msgs{flex:1;overflow-y:auto;min-height:0}
.msgwrap{max-width:740px;margin:0 auto;padding:20px 28px 30px;display:flex;flex-direction:column;gap:18px}
.welcome{text-align:center;animation:fadeUp .4s ease both}
.welcome .big{font-size:34px;color:#2f6fb0}
.welcome h1{font-family:'Source Serif 4',Georgia,serif;font-size:23px;font-weight:600;margin:8px 0 6px}
.welcome p{color:#8a8574;max-width:460px;margin:0 auto;line-height:1.55}
.card{border:1px solid #e2ddce;border-radius:14px;background:#faf8f2;padding:16px 18px;max-width:560px;margin:16px auto 0;width:100%;text-align:left}
.card .hd{display:flex;align-items:center;gap:8px;margin-bottom:10px;font-weight:600;font-size:13px}
.card .hd .dot{width:8px;height:8px;border-radius:50%;background:#2f6fb0}
.mline{display:flex;align-items:center;gap:10px;font-size:12.5px;padding:4px 0}
.tag{padding:1px 7px;border-radius:5px;font:500 9.5px 'IBM Plex Mono',monospace;flex:none}
.tag.core{background:#e7efe7;color:#427453}.tag.note{background:#f3e7de;color:#a86a3a}
.msg{display:flex;flex-direction:column;gap:9px;animation:fadeUp .3s ease both}
.user{align-self:flex-end;max-width:78%;background:#e8e2d1;padding:11px 17px;border-radius:18px 18px 5px 18px;line-height:1.5}
.pill{align-self:flex-start;display:flex;align-items:center;gap:9px;font-size:12.5px;color:#8a8574;padding:6px 13px;border:1px solid #e2ddce;border-radius:20px;background:#faf8f2;cursor:pointer}
.pill:hover{border-color:#2f6fb0;color:#2f6fb0}
.trace{border:1px solid #e2ddce;border-radius:14px;background:#faf8f2;padding:13px 16px;display:flex;flex-direction:column;gap:8px}
.chip{font:600 10.5px 'IBM Plex Mono',monospace;padding:2px 8px;border-radius:6px;background:#e7efe7;color:#427453}
.hit{display:flex;align-items:center;gap:9px;font-size:12px}
.bar{width:54px;height:5px;border-radius:3px;background:#ece8da;overflow:hidden;flex:none}
.bar>span{display:block;height:100%;background:#427453}
.reply{display:flex;gap:12px;align-items:flex-start}
.reply .av{width:26px;height:26px;border-radius:8px;background:#2f6fb0;color:#fff;display:flex;align-items:center;justify-content:center;flex:none;margin-top:2px}
.reply .body{font-family:'Source Serif 4',Georgia,serif;font-size:15.5px;line-height:1.66;min-width:0}
.chipnew{font:10.5px 'IBM Plex Mono',monospace;color:#8a6a4f;background:#f3ede0;border:1px solid #e6dfcc;padding:4px 11px;border-radius:12px;display:inline-block}
.composer{flex:none;padding:10px 28px 20px}
.modeToggle{max-width:740px;margin:0 auto 8px;display:flex;gap:4px}
.mode{border:1px solid #ddd8c9;background:#faf8f2;color:#6e6a5b;font:600 11px 'IBM Plex Mono',monospace;padding:5px 13px;border-radius:8px;cursor:pointer}
.mode.on{background:#e6eef6;border-color:#2f6fb0;color:#2f6fb0}
.mode .hint{font-weight:400;color:#b3ae9c;margin-left:6px}
.cbox{max-width:740px;margin:0 auto;display:flex;align-items:center;gap:12px;border:1px solid #ddd8c9;border-radius:16px;background:#fdfcf8;padding:8px 10px 8px 18px}
.cbox:focus-within{border-color:#2f6fb0}
.cbox input{flex:1;border:none;outline:none;background:transparent;font:14px inherit;color:#26251e}
.cbox button{width:34px;height:34px;border:none;border-radius:11px;background:#2f6fb0;color:#fff;font-size:16px;cursor:pointer;flex:none}
.cbox button:disabled{opacity:.4;cursor:default}
.panel{width:360px;flex:none;border-left:1px solid #e2ddce;background:#faf8f2;display:flex;flex-direction:column;min-height:0}
.ptabs{display:flex;gap:2px;padding:10px 14px 0;border-bottom:1px solid #e2ddce;flex:none}
.ptab{padding:8px 12px;font-size:12px;font-weight:600;color:#a39e8c;border-bottom:2px solid transparent;cursor:pointer}
.ptab.on{color:#2f6fb0;border-bottom-color:#2f6fb0}
.plist{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.mem{border:1px solid #e2ddce;border-radius:11px;background:#fdfcf8;padding:11px 12px}
.mem.impactful{border-color:#2f6fb0;box-shadow:0 0 0 1px #c3d7ee}
.mem .top{display:flex;align-items:center;gap:6px}
.impflag{font:600 9px 'IBM Plex Mono',monospace;color:#2f6fb0;letter-spacing:.05em}
.mem .txt{font-size:12.5px;margin:7px 0;line-height:1.45}
.mem .foot{display:flex;align-items:center;gap:8px;font:10px 'IBM Plex Mono',monospace;color:#a39e8c}
.mem .foot .b{flex:1;height:4px;border-radius:2px;background:#ece8da;overflow:hidden}
.pfoot{padding:10px 15px;border-top:1px solid #e2ddce;font:10.5px 'IBM Plex Mono',monospace;color:#a39e8c;display:flex;justify-content:space-between;flex:none}
.spin{width:12px;height:12px;border:2px solid #2f6fb0;border-top-color:transparent;border-radius:50%;animation:spin .7s linear infinite;flex:none}
`;

const CY_STYLE = [
  { selector: "node", style: { "background-color": "#2f6fb0", label: "data(label)", width: "data(size)", height: "data(size)", "font-size": "9px", "font-family": "IBM Plex Mono, monospace", color: "#44423a", "text-valign": "bottom", "text-margin-y": 2, "min-zoomed-font-size": 5, "border-width": 1.5, "border-color": "#fff" } },
  { selector: "edge", style: { "line-color": "#c9d6e4", width: "mapData(w, 1, 8, 1, 4)", "curve-style": "haystack", opacity: 0.75 } },
];

export default function Home() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [current, setCurrent] = useState("");
  const [mem, setMem] = useState<Mem[]>([]);
  const [total, setTotal] = useState(0);
  const [graph, setGraph] = useState<GraphResp | null>(null);
  const [tab, setTab] = useState<"memory" | "graph">("memory");
  const [mode, setMode] = useState<"ask" | "teach">("ask");
  const [sessFilter, setSessFilter] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState("");
  const chatRef = useRef<HTMLDivElement>(null);

  useEffect(() => { (async () => {
    try { const d = await fetch("/api/agents").then((r) => r.json()); setAgents(d.agents || []); if (d.agents?.[0]) selectAgent(d.agents[0].id); } catch {}
  })(); }, []);
  useEffect(() => { if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight; }, [msgs, thinking]);

  async function selectAgent(id: string) {
    setCurrent(id); setMsgs([]); setSessFilter(null); setGraph(null); setMem([]);
    try {
      const d = await fetch(`/api/memories?agent=${id}&limit=999`).then((r) => r.json());
      setMem(d.memories || []); setTotal(d.total || 0);
    } catch {}
    try { const g = await fetch(`/api/graph?agent=${id}`).then((r) => r.json()); setGraph(g); } catch {}
  }

  const cur = agents.find((a) => a.id === current);

  const sessions = useMemo(() => {
    const g: Record<string, number> = {};
    for (const m of mem) { const d = memDate(m.text) || "undated"; g[d] = (g[d] || 0) + 1; }
    const keys = Object.keys(g).filter((k) => k !== "undated").sort((a, b) => +new Date(a) - +new Date(b));
    if (g.undated) keys.push("undated");
    return keys.map((k, i) => ({ key: k, label: `Session ${i + 1} — ${k}`, count: g[k] }));
  }, [mem]);

  const shownMem = useMemo(() => {
    let a = [...mem].sort((x, y) => y.importance - x.importance);
    if (sessFilter) a = a.filter((m) => memDate(m.text) === sessFilter);
    return a;
  }, [mem, sessFilter]);

  const graphEls = useMemo(() => {
    if (!graph) return [];
    const meaningful = (id: string) => id && id.length > 2 && !STOP.has(id.toLowerCase());
    const ents = (graph.entities || []).filter((e) => meaningful(e.id)).sort((a, b) => b.degree - a.degree).slice(0, 20);
    if (!ents.length) return [];
    const nodeSet = new Set(ents.map((e) => e.id));
    const byMem: Record<string, Set<string>> = {};
    for (const ed of graph.edges || []) if (nodeSet.has(ed.to)) (byMem[ed.from] = byMem[ed.from] || new Set()).add(ed.to);
    const pairW: Record<string, number> = {};
    for (const k in byMem) { const es = [...byMem[k]]; for (let a = 0; a < es.length; a++) for (let b = a + 1; b < es.length; b++) { const key = es[a] < es[b] ? es[a] + "~" + es[b] : es[b] + "~" + es[a]; pairW[key] = (pairW[key] || 0) + 1; } }
    const maxDeg = Math.max(1, ents[0].degree);
    return [
      ...ents.map((e) => ({ data: { id: e.id, label: e.id, size: 16 + Math.round((e.degree / maxDeg) * 36) } })),
      ...Object.entries(pairW).sort((a, b) => b[1] - a[1]).slice(0, 55).map(([k, w]) => { const p = k.split("~"); return { data: { id: "e_" + k, source: p[0], target: p[1], w } }; }),
    ];
  }, [graph]);

  async function send() {
    const q = input.trim();
    if (!q || busy || !current) return;
    setBusy(true); setInput("");
    setMsgs((m) => [...m, { role: "user", text: q }]);
    try {
      if (mode === "teach") {
        setThinking("Digesting · extractor ADD/UPDATE/DELETE/NOOP");
        const res: Digest = await fetch("/api/remember", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId: current, text: q }) }).then((r) => r.json());
        setMsgs((m) => [...m, { role: "digest", digest: res }]);
      } else {
        setThinking("Recalling · embedding query, searching memory");
        const res: Recall = await fetch("/api/recall", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId: current, query: q }) }).then((r) => r.json());
        setMsgs((m) => [...m, { role: "agent", recall: res }]);
      }
      const d = await fetch(`/api/memories?agent=${current}&limit=999`).then((r) => r.json());
      setMem(d.memories || []); setTotal(d.total || 0);
      const g = await fetch(`/api/graph?agent=${current}`).then((r) => r.json()); setGraph(g);
    } catch (e) {
      setMsgs((m) => [...m, { role: "error", text: e instanceof Error ? e.message : String(e) }]);
    } finally { setThinking(""); setBusy(false); }
  }

  return (
    <div className="app">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* LEFT RAIL */}
      <div className="rail">
        <div className="brand"><span className="mark">✳</span>Engram</div>
        <div className="sect">CONVERSATIONS · private memory each</div>
        <div style={{ flex: "none" }}>
          {agents.map((a) => (
            <div key={a.id} className={"agent" + (a.id === current ? " on" : "")} onClick={() => !busy && selectAgent(a.id)}>
              <span className="emoji">{a.emoji || "🧠"}</span>
              <div style={{ minWidth: 0 }}><div className="nm">{a.name}</div><div className="tg">{a.tagline}</div></div>
            </div>
          ))}
        </div>
        <div className="sect">SESSIONS · {sessions.length}</div>
        <div className="sessList">
          {sessions.map((s) => (
            <div key={s.key} className={"sess" + (sessFilter === s.key ? " on" : "")} onClick={() => setSessFilter(sessFilter === s.key ? null : s.key)}>
              <div className="d">{s.label}</div><div className="c">{s.count} memories</div>
            </div>
          ))}
        </div>
        <div className="railfoot">{agents.length} conversations · Qwen embed + Gemini chat</div>
      </div>

      {/* CHAT */}
      <div className="chat">
        <div className="topbar">
          <div className="ttl"><span className="star">✳</span>{cur ? cur.name : "Engram"}</div>
          <div className="mono" style={{ color: "#a39e8c" }}>live · Qwen Cloud</div>
        </div>
        <div className="msgs" ref={chatRef}>
          <div className="msgwrap">
            {msgs.length === 0 && (
              <div className="welcome">
                <div className="big">✳</div>
                <h1>{cur ? cur.name : "Engram"}</h1>
                <p>A persistent memory agent on Qwen Cloud with a real multi-session history. Ask it about the past, or switch to Teach to add a new fact and watch it enter memory.</p>
                <div className="card">
                  <div className="hd"><span className="dot" />Most impactful memories</div>
                  {shownMem.slice(0, 4).map((m) => (
                    <div className="mline" key={m.id}><span className={"tag " + tier(m.importance)}>{tier(m.importance)}</span><span style={{ flex: 1, lineHeight: 1.4 }}>{m.text}</span></div>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (
              <div className="msg" key={i}>
                {m.role === "user" && <div className="user">{m.text}</div>}
                {m.role === "agent" && m.recall && (
                  <>
                    <div className="pill"><span className="star">✳</span>Recalled {m.recall.selected.length} memories in {m.recall.recallMs}ms · router: {m.recall.routerKind}{m.recall.reranked ? " · reranked" : ""}</div>
                    <div className="trace">
                      <div style={{ display: "flex", gap: 10, alignItems: "baseline" }}><span className="chip">retriever</span><span style={{ fontSize: 13, color: "#44423a" }}>ranked {m.recall.selected.length} of {(m.recall.ranked || []).length} candidates</span></div>
                      {m.recall.selected.slice(0, 5).map((h) => (
                        <div className="hit" key={h.id}>
                          <span className="bar"><span style={{ width: Math.round((h.components?.relevance || 0) * 100) + "%" }} /></span>
                          <span className="mono" style={{ color: "#427453", fontWeight: 600, width: 34 }}>{(h.score || 0).toFixed(1)}</span>
                          <span className={"tag " + tier(h.importance)}>{tier(h.importance)}</span>
                          <span style={{ color: "#6e6a5b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.text}</span>
                        </div>
                      ))}
                    </div>
                    <div className="reply"><span className="av">✳</span><div className="body">{m.recall.answer}</div></div>
                  </>
                )}
                {m.role === "digest" && m.digest && (
                  <>
                    <div className="pill"><span className="star">✳</span>{m.digest.added.length ? `Digested in ${m.digest.digestMs}ms · store now ${m.digest.total}` : `Nothing new (NOOP) · store ${m.digest.total}`}</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 7, marginLeft: 6 }}>
                      {m.digest.added.map((a, k) => (<span className="chipnew" key={k}>＋ {a.text} <span style={{ color: "#b3ae9c" }}>· imp {a.importance.toFixed(2)}</span></span>))}
                    </div>
                  </>
                )}
                {m.role === "error" && <div className="reply"><span className="av" style={{ background: "#b0492a" }}>!</span><div className="body" style={{ fontFamily: "inherit", color: "#b0492a" }}>{m.text}</div></div>}
              </div>
            ))}
            {thinking && <div className="pill"><span className="spin" />{thinking}</div>}
          </div>
        </div>
        <div className="composer">
          <div className="modeToggle">
            <div className={"mode" + (mode === "ask" ? " on" : "")} onClick={() => setMode("ask")}>Ask<span className="hint">recall + answer</span></div>
            <div className={"mode" + (mode === "teach" ? " on" : "")} onClick={() => setMode("teach")}>Teach<span className="hint">digest into memory</span></div>
          </div>
          <form className="cbox" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={mode === "teach" ? "Tell it a fact to remember…" : "Ask this conversation something from its past…"} />
            <button type="submit" disabled={busy}>↑</button>
          </form>
        </div>
      </div>

      {/* RIGHT PANEL */}
      <div className="panel">
        <div className="ptabs">
          <div className={"ptab" + (tab === "memory" ? " on" : "")} onClick={() => setTab("memory")}>Memory</div>
          <div className={"ptab" + (tab === "graph" ? " on" : "")} onClick={() => setTab("graph")}>Graph</div>
        </div>
        {tab === "memory" ? (
          <>
            <div className="plist">
              {shownMem.length === 0 && <div className="mono" style={{ color: "#a39e8c" }}>no memories{sessFilter ? " in this session" : ""}</div>}
              {shownMem.map((m, i) => (
                <div className={"mem" + (i === 0 && !sessFilter ? " impactful" : "")} key={m.id}>
                  <div className="top"><span className={"tag " + tier(m.importance)}>{tier(m.importance)}</span>{i === 0 && !sessFilter && <span className="impflag">✳ MOST IMPACTFUL</span>}<div style={{ flex: 1 }} /><span className="mono" style={{ color: "#a39e8c" }}>imp {m.importance.toFixed(2)}</span></div>
                  <div className="txt">{m.text}</div>
                  <div className="foot"><span className="b"><span style={{ display: "block", height: "100%", width: Math.round((m.retention ?? 1) * 100) + "%", background: tier(m.importance) === "core" ? "#427453" : "#2f6fb0" }} /></span><span>ret {(m.retention ?? 1).toFixed(2)} · ×{m.accessCount ?? 0}</span></div>
                </div>
              ))}
            </div>
            <div className="pfoot"><span>store: {total} memories</span><span>{sessFilter ? "filtered" : sessions.length + " sessions"}</span></div>
          </>
        ) : (
          <>
            <div className="sect" style={{ padding: "10px 14px 4px" }}>MEMORY GRAPH · {(graph?.entities || []).length} entities · react-cytoscapejs</div>
            <div style={{ flex: 1, padding: "0 12px 12px", minHeight: 0 }}>
              {graphEls.length ? (
                <CytoscapeComponent
                  key={current + ":" + graphEls.length}
                  elements={graphEls as any}
                  style={{ width: "100%", height: "100%", background: "#fdfcf8", border: "1px solid #e2ddce", borderRadius: 12 }}
                  layout={{ name: "cose", animate: false, idealEdgeLength: 68, nodeRepulsion: 9000, padding: 14 } as any}
                  stylesheet={CY_STYLE as any}
                  minZoom={0.3}
                  maxZoom={2.5}
                  wheelSensitivity={0.2}
                />
              ) : (
                <div className="mono" style={{ color: "#a39e8c", padding: 6 }}>building graph…</div>
              )}
            </div>
            <div className="pfoot"><span>nodes = entities · edges = co-occurrence</span><span>drag to explore</span></div>
          </>
        )}
      </div>
    </div>
  );
}
