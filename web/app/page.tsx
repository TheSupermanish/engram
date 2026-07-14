"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";

type Agent = { id: string; name: string; emoji: string; tagline: string; convo: string; seeded: boolean; memories: number };
type GraphData = {
  entities: { id: string; degree: number }[];
  relations: { src: string; dst: string; label: string }[];
  stats: { entities: number; linked: number; relations: number };
};
type MemFact = { id: string; text: string; importance: number; retention: number; entities: string[] };
type Scored = {
  id: string; text: string; score: number; retention: number;
  components: { relevance: number; recency: number; importance: number; frequency: number };
};
type Recall = {
  answer: string | null; routerKind: string; reranked: boolean; graphExpanded: number;
  tokensUsed: number; recallMs: number; answerMs: number; selected: Scored[]; ranked: Scored[];
};
type Msg = { role: "user" | "agent"; text: string; recall?: Recall };

const SUGGESTED = ["What do they do to stay active?", "What's their job?", "What changed recently in their life?"];

export default function Page() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [provider, setProvider] = useState("");
  const [seeding, setSeeding] = useState(true);
  const [mode, setMode] = useState<"chat" | "compare" | "bench">("chat");
  const [view, setView] = useState<"chat" | "memory">("chat"); // per-agent pane, shared with sidebar
  const [active, setActive] = useState("maya");
  const [chats, setChats] = useState<Record<string, Msg[]>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState("");

  useEffect(() => { boot(); }, []);

  async function boot() {
    try {
      const r = await fetch("/api/agents").then((r) => r.json());
      setAgents(r.agents); setProvider(r.provider);
      const s = await fetch("/api/agents", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "seed" }),
      }).then((r) => r.json());
      if (s.agents) setAgents(s.agents);
      if (s.provider) setProvider(s.provider);
    } catch { /* leave seeding banner; recall lazy-seeds anyway */ }
    setSeeding(false);
  }

  async function refreshCounts() {
    try { const r = await fetch("/api/agents").then((r) => r.json()); if (r.agents) setAgents(r.agents); } catch {}
  }

  async function ask(agentId: string, q: string): Promise<Recall | null> {
    setBusy((b) => ({ ...b, [agentId]: true }));
    try {
      const r: Recall & { error?: string } = await fetch("/api/recall", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, query: q }),
      }).then((r) => r.json());
      if ((r as any).error) throw new Error((r as any).error);
      return r;
    } catch (e) {
      return { answer: `⚠︎ ${String((e as Error).message)}`, routerKind: "", reranked: false, graphExpanded: 0, tokensUsed: 0, recallMs: 0, answerMs: 0, selected: [], ranked: [] };
    } finally {
      setBusy((b) => ({ ...b, [agentId]: false }));
    }
  }

  async function sendChat(q: string) {
    const query = q.trim(); if (!query || busy[active]) return;
    setInput("");
    setChats((c) => ({ ...c, [active]: [...(c[active] || []), { role: "user", text: query }] }));
    const r = await ask(active, query);
    if (r) setChats((c) => ({ ...c, [active]: [...(c[active] || []), { role: "agent", text: r.answer || "(no answer)", recall: r }] }));
    refreshCounts();
  }

  const activeAgent = agents.find((a) => a.id === active);

  return (
    <div className="flex min-h-screen">
      <Sidebar
        agents={agents} provider={provider} mode={mode} view={view} active={active} seeding={seeding}
        onMode={(m) => setMode(m)}
        onPick={(id) => { setActive(id); setMode("chat"); }}
        onMemory={() => { setMode("chat"); setView("memory"); }}
      />
      <main className="flex-1 min-w-0 flex flex-col">
        {mode === "chat" && activeAgent && (
          <ChatView
            key={active} agent={activeAgent} msgs={chats[active] || []} busy={!!busy[active]}
            input={input} setInput={setInput} onSend={sendChat} view={view} setView={setView}
          />
        )}
        {mode === "compare" && <CompareView agents={agents} ask={ask} onDone={refreshCounts} />}
        {mode === "bench" && <BenchView />}
      </main>
    </div>
  );
}

/* ── sidebar ─────────────────────────────────────────────────────────────── */
function Sidebar(props: {
  agents: Agent[]; provider: string; mode: string; view: string; active: string; seeding: boolean;
  onMode: (m: "chat" | "compare" | "bench") => void; onPick: (id: string) => void; onMemory: () => void;
}) {
  const { agents, provider, mode, view, active, seeding, onMode, onPick, onMemory } = props;
  return (
    <aside className="w-[280px] shrink-0 border-r border-line glass flex flex-col h-screen sticky top-0">
      <div className="px-5 pt-6 pb-5">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-accent grid place-items-center text-white text-sm font-bold">◈</div>
          <div className="font-serif-display text-[22px] leading-none text-ink">engram</div>
        </div>
        <p className="text-xs text-muted mt-2 leading-relaxed">Persistent memory that makes agents remember. Each one recalls only its own past.</p>
      </div>

      <div className="px-3">
        <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint px-2 mb-2">Agents</div>
        <div className="flex flex-col gap-1">
          {agents.map((a) => {
            const on = mode === "chat" && active === a.id;
            return (
              <button key={a.id} onClick={() => onPick(a.id)}
                className={`flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors ${on ? "bg-accent-soft" : "hover:bg-surface-2"}`}>
                <span className="w-8 h-8 rounded-lg bg-surface-2 grid place-items-center text-base shrink-0">{a.emoji}</span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm font-semibold truncate ${on ? "text-accent-2" : "text-ink"}`}>{a.name}</span>
                  <span className="block text-[11px] text-muted truncate">{a.tagline}</span>
                </span>
                <span className="text-[11px] text-faint tnum shrink-0">{seeding && !a.seeded ? "…" : a.memories}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="px-3 mt-6">
        <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint px-2 mb-2">Explore</div>
        <div className="flex flex-col gap-1">
          <NavItem label="Memory graph" hint="entities & relations of the active agent" on={mode === "chat" && view === "memory"} onClick={onMemory} />
          <NavItem label="Compare all" hint="one question, every memory" on={mode === "compare"} onClick={() => onMode("compare")} />
          <NavItem label="Benchmark" hint="honest LOCOMO numbers" on={mode === "bench"} onClick={() => onMode("bench")} />
        </div>
      </div>

      <div className="mt-auto px-5 py-4 border-t border-line">
        <div className="flex items-center gap-2 text-[11px] text-muted">
          <span className={`w-1.5 h-1.5 rounded-full ${provider ? "bg-good" : "bg-warn"}`} />
          <span className="truncate">{provider || "connecting…"}</span>
        </div>
      </div>
    </aside>
  );
}

function NavItem({ label, hint, on, onClick }: { label: string; hint: string; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick}
      className={`rounded-xl px-2.5 py-2.5 text-left transition-colors ${on ? "bg-accent-soft" : "hover:bg-surface-2"}`}>
      <span className={`block text-sm font-medium ${on ? "text-accent-2" : "text-ink"}`}>{label}</span>
      <span className="block text-[11px] text-muted">{hint}</span>
    </button>
  );
}

/* ── chat view ───────────────────────────────────────────────────────────── */
function ChatView(props: {
  agent: Agent; msgs: Msg[]; busy: boolean; input: string;
  setInput: (v: string) => void; onSend: (q: string) => void;
  view: "chat" | "memory"; setView: (v: "chat" | "memory") => void;
}) {
  const { agent, msgs, busy, input, setInput, onSend, view, setView } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }); }, [msgs.length, busy]);
  const empty = msgs.length === 0;
  const lastRecall = useMemo(() => {
    for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]!; if (m.role === "agent" && m.recall) return m.recall; }
    return null;
  }, [msgs]);

  return (
    <>
      <header className="border-b border-line px-6 py-4 flex items-center gap-3">
        <span className="w-9 h-9 rounded-lg bg-surface-2 grid place-items-center text-lg">{agent.emoji}</span>
        <div className="flex-1">
          <div className="font-serif-display text-xl text-ink leading-none">{agent.name}</div>
          <div className="text-xs text-muted mt-1">{agent.tagline} · <span className="tnum">{agent.memories}</span> memories</div>
        </div>
        <div className="flex gap-1 rounded-xl bg-surface-2 p-1 border border-line">
          {(["chat", "memory"] as const).map((v) => (
            <button key={v} onClick={() => setView(v)}
              className={`px-3 py-1.5 rounded-lg text-[13px] font-medium capitalize transition-colors ${view === v ? "bg-accent text-white" : "text-muted hover:text-ink"}`}>
              {v === "memory" ? "Memory" : "Chat"}
            </button>
          ))}
        </div>
      </header>

      {view === "memory" ? <MemoryView agent={agent} /> : (
      <>
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 min-w-0 flex flex-col">
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-measure px-6 py-8">
          {empty ? (
            <div className="mt-10 text-center">
              <div className="font-serif-display text-[26px] text-ink">Ask {agent.name} anything.</div>
              <p className="text-sm text-muted mt-2 max-w-md mx-auto">
                Every answer is recalled live from {agent.name}&rsquo;s private memory — nothing is canned. Try one:
              </p>
              <div className="flex flex-col items-center gap-2 mt-6">
                {SUGGESTED.map((s) => (
                  <button key={s} onClick={() => onSend(s)}
                    className="text-sm text-ink-2 border border-line rounded-full px-4 py-2 hover:border-line-strong hover:bg-surface-2 transition-colors">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-7">
              {msgs.map((m, i) => m.role === "user"
                ? <UserBubble key={i} text={m.text} />
                : <AgentTurn key={i} text={m.text} recall={m.recall} />)}
              {busy && <Thinking />}
            </div>
          )}
        </div>
      </div>

      <Composer value={input} setValue={setInput} onSend={onSend} disabled={busy} placeholder={`Message ${agent.name}…`} />
        </div>
        <RecallRail recall={lastRecall} busy={busy} agentName={agent.name} />
      </div>
      </>
      )}
    </>
  );
}

/* ── live recall rail (cockpit) ──────────────────────────────────────────── */
function RecallRail({ recall, busy, agentName }: { recall: Recall | null; busy: boolean; agentName: string }) {
  return (
    <aside className="w-[340px] shrink-0 border-l border-line glass overflow-y-auto hidden lg:flex flex-col">
      <div className="px-5 py-4 border-b border-line">
        <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint">Live recall</div>
        <div className="text-[12px] text-muted mt-0.5">what {agentName} retrieved to answer</div>
      </div>
      <div className="p-5 flex-1">
        {busy ? <RailSearching />
          : recall ? <RailResult recall={recall} />
            : <div className="text-[13px] text-faint text-center py-12 px-4 border border-dashed border-line rounded-xl leading-relaxed">
                Ask {agentName} something — the retrieval that produced the answer shows here, live: the memories it hopped through and why each scored.
              </div>}
      </div>
    </aside>
  );
}

function RailSearching() {
  const steps = ["embed query", "search memory", "BM25 + vector", "rank + pack", "answer"];
  return (
    <div className="flex flex-col gap-2.5">
      <div className="text-[12px] text-accent-2 inline-flex items-center gap-2 mb-1">
        <span className="w-3 h-3 rounded-full border-2 border-accent-soft border-t-accent animate-spin" /> searching memory…
      </div>
      {steps.map((s, i) => (
        <motion.div key={s} initial={{ opacity: 0.2, x: -4 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.13, repeat: Infinity, repeatType: "reverse", duration: 0.7 }}
          className="text-[12px] text-muted inline-flex items-center gap-2"><span className="w-1.5 h-1.5 rounded-full bg-accent-2" />{s}</motion.div>
      ))}
    </div>
  );
}

function RailResult({ recall }: { recall: Recall }) {
  const chips = [
    `route ${recall.routerKind || "—"}`,
    recall.graphExpanded ? `graph +${recall.graphExpanded}` : null,
    recall.reranked ? "reranked" : null,
    `recall ${recall.recallMs}ms`, `${recall.tokensUsed} tok`,
  ].filter(Boolean) as string[];
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-1.5">
        {chips.map((c) => <span key={c} className="text-[10.5px] px-2 py-1 rounded-md border border-line bg-surface-2 text-muted">{c}</span>)}
      </div>
      {recall.selected?.length > 0 && <RecallTrace selected={recall.selected} />}
      <div>
        <div className="text-[10.5px] uppercase tracking-[0.12em] text-faint mb-2">retrieved · {recall.selected.length} used</div>
        <div className="flex flex-col gap-2">
          {recall.ranked.slice(0, 6).map((s, i) => <ScoreRow key={s.id} rank={i + 1} s={s} used={recall.selected.some((x) => x.id === s.id)} />)}
        </div>
      </div>
    </motion.div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="self-end max-w-[85%]">
      <div className="bg-accent text-white rounded-2xl rounded-br-md px-4 py-2.5 text-[15px] leading-snug">{text}</div>
    </motion.div>
  );
}

function AgentTurn({ text, recall }: { text: string; recall?: Recall }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="w-full">
      {recall && recall.routerKind && <Pipeline r={recall} />}
      <div className="text-[16px] leading-relaxed text-ink whitespace-pre-wrap">{text}</div>
      {recall && recall.selected?.length > 0 && (
        <div className="mt-2 text-[12px] text-faint">
          grounded in {recall.selected.length} {recall.selected.length === 1 ? "memory" : "memories"} · {recall.recallMs}ms recall
          <span className="text-muted"> — see the retrieval on the right →</span>
        </div>
      )}
    </motion.div>
  );
}

function Pipeline({ r }: { r: Recall }) {
  const steps = [
    "embed query", `search ${r.ranked.length || r.selected.length}`, "BM25 + vector",
    `route ${r.routerKind}`, r.graphExpanded ? `graph +${r.graphExpanded}` : null,
    r.reranked ? "reranked" : null, `pack ${r.selected.length}`, `answer ${r.answerMs}ms`,
  ].filter(Boolean) as string[];
  return (
    <div className="flex flex-wrap gap-1.5 mb-3">
      {steps.map((s, i) => (
        <motion.span key={s} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }}
          className="text-[10.5px] px-2 py-1 rounded-md border border-line bg-surface-2 text-muted inline-flex items-center gap-1.5">
          <span className="w-1 h-1 rounded-full bg-accent-2" />{s}
        </motion.span>
      ))}
    </div>
  );
}

function ScoreRow({ rank, s, used }: { rank: number; s: Scored; used: boolean }) {
  const bars: [string, number, string][] = [
    ["rel", s.components.relevance, "#60a5fa"],
    ["rec", s.components.recency, "#a78bfa"],
    ["imp", s.components.importance, "#f2b23e"],
    ["frq", s.components.frequency, "#34d07f"],
  ];
  return (
    <div className={`rounded-lg border px-3 py-2.5 ${used ? "border-accent/40 bg-accent-soft" : "border-line bg-surface-2"}`}>
      <div className="flex items-start gap-2">
        <span className="text-[11px] text-faint tnum mt-0.5">#{rank}</span>
        <span className="text-[13px] text-ink-2 flex-1 leading-snug">{s.text}</span>
        <span className="text-[12px] text-accent-2 tnum font-semibold">{s.score.toFixed(2)}</span>
      </div>
      <div className="grid grid-cols-4 gap-2 mt-2 pl-5">
        {bars.map(([k, v, c]) => (
          <div key={k} className="flex items-center gap-1.5">
            <span className="text-[9.5px] text-faint w-6">{k}</span>
            <span className="flex-1 h-1 rounded-full bg-bg overflow-hidden"><span className="block h-full rounded-full" style={{ width: `${Math.round(v * 100)}%`, background: c }} /></span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* animated query→memory fan */
function RecallTrace({ selected }: { selected: Scored[] }) {
  const nodes = selected.slice(0, 6);
  const W = 520, rowH = 30, H = Math.max(120, nodes.length * rowH + 20);
  const qx = 34, qy = H / 2, tx = 250;
  return (
    <div className="trace mt-4 -ml-1">
      <svg viewBox={`0 0 ${W} ${H}`}>
        {nodes.map((n, i) => {
          const ny = 20 + i * rowH + rowH / 2;
          return (
            <path key={"e" + i} className="tedge" d={`M ${qx} ${qy} C ${qx + 90} ${qy}, ${tx - 90} ${ny}, ${tx} ${ny}`}
              stroke="rgba(96,165,250,0.5)" strokeWidth={1.4} style={{ animationDelay: `${i * 0.06}s` }} />
          );
        })}
        <g className="tnode">
          <circle className="ring" cx={qx} cy={qy} r={9} fill="none" stroke="#3b82f6" strokeWidth={1.5} />
          <circle cx={qx} cy={qy} r={7} fill="#3b82f6" />
        </g>
        {nodes.map((n, i) => {
          const ny = 20 + i * rowH + rowH / 2;
          return (
            <g key={"n" + i} className="tnode" style={{ animationDelay: `${0.15 + i * 0.06}s` }}>
              <circle cx={tx} cy={ny} r={5} fill="#60a5fa" />
              <text x={tx + 12} y={ny + 4} fill="#aeb9d4" fontSize={12}>
                {n.text.length > 42 ? n.text.slice(0, 42) + "…" : n.text}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Thinking() {
  return (
    <div className="w-full">
      <div className="pstep on inline-flex items-center gap-2 text-[12px] text-accent-2 border border-accent/40 rounded-md px-3 py-1.5">
        <span className="w-3 h-3 rounded-full border-2 border-accent-soft border-t-accent animate-spin" /> recalling…
      </div>
    </div>
  );
}

function Composer({ value, setValue, onSend, disabled, placeholder }: {
  value: string; setValue: (v: string) => void; onSend: (q: string) => void; disabled: boolean; placeholder: string;
}) {
  return (
    <div className="border-t border-line px-6 py-4">
      <div className="mx-auto max-w-measure flex items-end gap-2">
        <textarea
          value={value} onChange={(e) => setValue(e.target.value)} rows={1} placeholder={placeholder}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSend(value); } }}
          className="flex-1 resize-none bg-surface-2 border border-line rounded-2xl px-4 py-3 text-[15px] text-ink placeholder:text-faint outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent-soft max-h-40" />
        <button onClick={() => onSend(value)} disabled={disabled || !value.trim()}
          className="rounded-2xl bg-accent text-white px-4 py-3 text-sm font-semibold disabled:opacity-40 hover:bg-accent-2 transition-colors">
          Send
        </button>
      </div>
    </div>
  );
}

/* ── compare view ────────────────────────────────────────────────────────── */
function CompareView({ agents, ask, onDone }: { agents: Agent[]; ask: (id: string, q: string) => Promise<Recall | null>; onDone: () => void }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, Recall | null>>({});
  const [askedQ, setAskedQ] = useState("");

  async function run(query: string) {
    const question = query.trim(); if (!question || busy) return;
    setBusy(true); setAskedQ(question); setResults({});
    const entries = await Promise.all(agents.map(async (a) => [a.id, await ask(a.id, question)] as const));
    setResults(Object.fromEntries(entries));
    setBusy(false); onDone();
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl px-6 py-8">
        <div className="text-center">
          <div className="font-serif-display text-[28px] text-ink">Same question, different memories.</div>
          <p className="text-sm text-muted mt-2 max-w-lg mx-auto">Fire one question at all three agents at once. Each answers from its own private past — watch them diverge.</p>
        </div>
        <div className="mx-auto max-w-measure mt-6 flex items-end gap-2">
          <textarea value={q} onChange={(e) => setQ(e.target.value)} rows={1} placeholder="Ask all three agents…"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); run(q); } }}
            className="flex-1 resize-none bg-surface-2 border border-line rounded-2xl px-4 py-3 text-[15px] text-ink placeholder:text-faint outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent-soft" />
          <button onClick={() => run(q)} disabled={busy || !q.trim()}
            className="rounded-2xl bg-accent text-white px-5 py-3 text-sm font-semibold disabled:opacity-40 hover:bg-accent-2 transition-colors">Ask all</button>
        </div>
        <div className="flex flex-wrap justify-center gap-2 mt-4">
          {SUGGESTED.map((s) => (
            <button key={s} onClick={() => { setQ(s); run(s); }} className="text-[13px] text-ink-2 border border-line rounded-full px-3.5 py-1.5 hover:border-line-strong hover:bg-surface-2 transition-colors">{s}</button>
          ))}
        </div>

        {askedQ && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-8">
            {agents.map((a) => {
              const r = results[a.id];
              return (
                <div key={a.id} className="rounded-2xl border border-line bg-surface p-4 flex flex-col">
                  <div className="flex items-center gap-2.5 pb-3 border-b border-line">
                    <span className="w-8 h-8 rounded-lg bg-surface-2 grid place-items-center text-base">{a.emoji}</span>
                    <div><div className="text-sm font-semibold text-ink">{a.name}</div><div className="text-[11px] text-muted">{a.tagline}</div></div>
                  </div>
                  <div className="pt-3 flex-1">
                    {!r && busy && <div className="text-[13px] text-muted inline-flex items-center gap-2"><span className="w-3 h-3 rounded-full border-2 border-accent-soft border-t-accent animate-spin" /> recalling…</div>}
                    {r && <>
                      <div className="text-[15px] leading-relaxed text-ink">{r.answer}</div>
                      {r.selected?.length > 0 && <div className="mt-3 text-[11px] text-faint">grounded in {r.selected.length} memories · {r.recallMs}ms</div>}
                    </>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── benchmark view (honest) ─────────────────────────────────────────────── */
function BenchView() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { fetch("/api/locomo").then((r) => r.json()).then((d) => setRows(d.rows || [])); }, []);
  const engram = rows.filter((r) => r.isEngram);
  const best = engram.reduce((m, r) => Math.max(m, parseFloat(r.overall) || 0), 0);

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-6 py-10">
        <div className="font-serif-display text-[30px] text-ink">Honest numbers.</div>
        <p className="text-sm text-muted mt-2 max-w-xl">LLM-as-judge accuracy on LOCOMO (category 5 adversarial excluded, the paper&rsquo;s protocol), parsed live from the committed <span className="text-ink-2">RUNS.md</span>. This is the raw-episodic path — a floor, not a ceiling.</p>

        <div className="flex items-end gap-10 mt-8">
          <div><div className="font-serif-display text-[56px] leading-none text-accent-2">{best ? best.toFixed(1) : "—"}%</div><div className="text-xs text-muted mt-2">ENGRAM · best run</div></div>
          <div><div className="font-serif-display text-[56px] leading-none text-faint">66.9%</div><div className="text-xs text-muted mt-2">Mem0 (paper)</div></div>
        </div>

        <div className="mt-4 rounded-xl border border-line bg-surface-2 px-4 py-3 text-[12.5px] text-ink-2 leading-relaxed">
          <span className="text-warn font-medium">Caveat we&rsquo;re not hiding:</span> LOCOMO scores are judge- and config-dependent and hotly contested. Independently re-run, Mem0 lands ~55% and Zep ~58–75% (unresolved). We judge with Gemini; papers use GPT-4o. Treat any single number, ours included, with salt.
        </div>

        <div className="mt-8 overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-muted">
              <th className="py-2 pr-3 font-semibold">Provider</th><th className="py-2 pr-3 font-semibold">Scope</th>
              <th className="py-2 pr-3 font-semibold">J-acc</th><th className="py-2 font-semibold">p50</th>
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className={`border-t border-line ${r.isEngram ? "bg-accent-soft" : ""}`}>
                  <td className={`py-2.5 pr-3 font-mono text-[12px] ${r.isEngram ? "text-ink" : "text-ink-2"}`}>{r.isEngram ? "ENGRAM" : r.provider}</td>
                  <td className="py-2.5 pr-3 text-muted">{r.scope}</td>
                  <td className="py-2.5 pr-3"><span className="tnum text-accent-2 font-semibold">{r.overall}</span></td>
                  <td className="py-2.5 text-muted tnum">{r.p50}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── memory view: interactive graph explorer + filterable memory panel ────── */
const nrm = (s: string) => s.trim().toLowerCase();

const AGENT_COLOR: Record<string, string> = { maya: "#3b82f6", diego: "#e0a13a", priya: "#9a8cf0" };
const AGENT_NAME: Record<string, string> = { maya: "Maya", diego: "Diego", priya: "Priya" };
type ColoredGraph = { entities: { id: string; degree: number; color: string }[]; relations: { src: string; dst: string; label: string }[]; stats: { entities: number; relations: number; linked: number } };

function MemoryView({ agent }: { agent: Agent }) {
  const [source, setSource] = useState<string>(agent.id); // agent id, or "all"
  const [rel, setRel] = useState<string>("all");          // relation-label filter
  const [graph, setGraph] = useState<ColoredGraph | null>(null);
  const [facts, setFacts] = useState<(MemFact & { agent: string })[]>([]);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [showConvo, setShowConvo] = useState(false);

  // follow the sidebar's active agent when it changes
  useEffect(() => { setSource(agent.id); }, [agent.id]);

  useEffect(() => {
    let live = true;
    setGraph(null); setHovered(null); setPinned(null); setRel("all");
    const ids = source === "all" ? ["maya", "diego", "priya"] : [source];
    Promise.all(ids.map((id) => fetch(`/api/graph?agent=${id}`).then((r) => r.json()).then((d) => ({ id, d }))))
      .then((res) => {
        if (!live) return;
        const entities: ColoredGraph["entities"] = [];
        const relations: ColoredGraph["relations"] = [];
        const seen = new Set<string>();
        for (const { id, d } of res) {
          for (const e of d.entities as { id: string; degree: number }[]) {
            if (seen.has(e.id)) continue; seen.add(e.id);
            const color = source === "all" ? AGENT_COLOR[id] : e.degree > 2 ? AGENT_COLOR[id] : "#1a2543";
            entities.push({ ...e, color });
          }
          for (const r of d.relations as ColoredGraph["relations"]) relations.push(r);
        }
        setGraph({ entities, relations, stats: { entities: entities.length, relations: relations.length, linked: 0 } });
      });
    Promise.all(ids.map((id) => fetch(`/api/memories?agent=${id}`).then((r) => r.json()).then((d) => (d.memories || []).map((m: MemFact) => ({ ...m, agent: id })))))
      .then((res) => { if (live) setFacts(res.flat()); });
    return () => { live = false; };
  }, [source]);

  const relLabels = useMemo(() => Array.from(new Set((graph?.relations || []).map((r) => r.label))).sort(), [graph]);

  // apply the relation-label filter to what the graph renders
  const shown: ColoredGraph | null = useMemo(() => {
    if (!graph) return null;
    if (rel === "all") return graph;
    const relations = graph.relations.filter((r) => r.label === rel);
    const keep = new Set<string>(); relations.forEach((r) => { keep.add(r.src); keep.add(r.dst); });
    const entities = graph.entities.filter((e) => keep.has(e.id));
    return { entities, relations, stats: { entities: entities.length, relations: relations.length, linked: 0 } };
  }, [graph, rel]);

  const convoLines = agent.convo.split("\n").map((l) => l.trim()).filter(Boolean);
  const active = hovered ?? pinned;
  const related = active ? facts.filter((f) => f.text.toLowerCase().includes(active)) : [];

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl px-6 py-6">
        {/* ingested conversation — collapsible (only for a single agent) */}
        {source !== "all" && (
          <>
            <button onClick={() => setShowConvo((s) => !s)} className="text-[12.5px] text-muted hover:text-ink-2 transition-colors mb-3">
              {showConvo ? "▾" : "▸"} ingested conversation — the raw source memory was built from
            </button>
            <AnimatePresence>
              {showConvo && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <div className="rounded-2xl border border-line bg-surface p-4 mb-5 flex flex-col gap-1.5">
                    {convoLines.map((l, i) => {
                      const [spk, ...rest] = l.split(":");
                      const isAgent = spk.trim() === agent.name;
                      return (
                        <div key={i} className="text-[13.5px] leading-relaxed">
                          <span className={isAgent ? "text-accent-2 font-semibold" : "text-muted font-medium"}>{spk}:</span>
                          <span className="text-ink-2">{rest.join(":")}</span>
                        </div>
                      );
                    })}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        )}

        {/* header + filter dropdowns */}
        <div className="flex flex-wrap items-center gap-3 mb-2">
          <span className="font-serif-display text-[20px] text-ink">Knowledge graph</span>
          <span className="text-[12px] text-muted">{graph ? `${shown?.stats.entities} entities · ${shown?.stats.relations} relations` : "building…"}</span>
          <div className="flex-1" />
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            graph
            <select value={source} onChange={(e) => setSource(e.target.value)}
              className="bg-surface-2 border border-line rounded-lg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-accent/60 cursor-pointer">
              <option value="maya">Maya</option>
              <option value="diego">Diego</option>
              <option value="priya">Priya</option>
              <option value="all">All agents</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            relation
            <select value={rel} onChange={(e) => setRel(e.target.value)}
              className="bg-surface-2 border border-line rounded-lg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-accent/60 cursor-pointer max-w-[180px]">
              <option value="all">All relations</option>
              {relLabels.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
        </div>
        <p className="text-[12px] text-faint mb-2">
          hover a node to see its memories · drag to rearrange · click to pin
          {source === "all" && <span> · <span style={{ color: AGENT_COLOR.maya }}>Maya</span> · <span style={{ color: AGENT_COLOR.diego }}>Diego</span> · <span style={{ color: AGENT_COLOR.priya }}>Priya</span></span>}
        </p>
        <div className="rounded-2xl border border-line bg-surface overflow-hidden">
          {shown
            ? <KnowledgeGraph key={source + rel} data={shown} onSelect={setPinned} onHover={setHovered} />
            : <div className="h-[480px] grid place-items-center text-muted text-sm">building graph…</div>}
        </div>

        {/* hover-driven memory readout */}
        <div className="mt-3 min-h-[92px]">
          {active ? (
            <div>
              <div className="text-[12.5px] text-muted mb-2">
                memories mentioning <span className="text-accent-2 font-semibold">{active}</span>
                <span className="text-faint"> · {related.length}</span>
              </div>
              <div className="flex flex-col gap-2">
                {related.map((f) => (
                  <div key={f.id} className="rounded-xl border border-accent/30 bg-accent-soft px-4 py-2.5 text-[13.5px] text-ink-2 leading-snug">
                    {source === "all" && <span className="text-[11px] font-semibold mr-2" style={{ color: AGENT_COLOR[f.agent] }}>{AGENT_NAME[f.agent]}</span>}
                    {f.text}
                  </div>
                ))}
                {related.length === 0 && <div className="text-[13px] text-faint">no distilled memory mentions this entity directly (it came from a relation triple).</div>}
              </div>
            </div>
          ) : (
            <div className="text-[13px] text-faint text-center py-6 border border-dashed border-line rounded-xl">
              Hover any node to see the memories it was extracted from.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* GraphRAG viz on Cytoscape.js — real force layout (cose), drag/zoom/pan/hover for free.
   Driven via the cytoscape core directly (the react wrapper is a flaky class component). */
const CY_STYLE: any[] = [
  { selector: "node", style: {
    "background-color": "data(color)", "border-color": "#60a5fa", "border-width": 1.4,
    label: "data(label)", color: "#aeb9d4", "font-size": 11, "font-family": "var(--font-sans), sans-serif",
    "text-valign": "top", "text-margin-y": -3, "text-halign": "center",
    width: "mapData(deg, 1, 8, 18, 46)", height: "mapData(deg, 1, 8, 18, 46)",
  } },
  { selector: "edge", style: {
    width: 1.2, "line-color": "rgba(150,170,225,0.32)", "curve-style": "bezier",
    "target-arrow-color": "rgba(150,170,225,0.5)", "target-arrow-shape": "triangle", "arrow-scale": 0.75,
    label: "data(label)", "font-size": 9, color: "#7d89a8", "text-rotation": "autorotate",
    "text-background-color": "#0a0f1e", "text-background-opacity": 1, "text-background-padding": 2,
  } },
  { selector: ".faded", style: { opacity: 0.1, "text-opacity": 0.05 } },
  { selector: ".hl-node", style: { "background-color": "#60a5fa", color: "#eef1fa", "border-width": 2 } },
  { selector: ".hl-edge", style: { "line-color": "#60a5fa", "target-arrow-color": "#60a5fa", width: 2, color: "#cfe0ff", "text-opacity": 1 } },
];

function KnowledgeGraph({ data, onSelect, onHover }: {
  data: ColoredGraph; onSelect: (id: string | null) => void; onHover?: (id: string | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cy: any; let cancelled = false;
    (async () => {
      const cytoscape = (await import("cytoscape")).default;
      if (cancelled || !ref.current) return;
      const elements = [
        ...data.entities.map((e) => ({ data: { id: e.id, label: e.id, deg: e.degree, color: e.color || "#1a2543" } })),
        ...data.relations.filter((r) => r.src && r.dst).map((r, i) => ({ data: { id: `e${i}`, source: r.src, target: r.dst, label: r.label } })),
      ];
      cy = cytoscape({
        container: ref.current,
        elements,
        style: CY_STYLE,
        layout: { name: "cose", animate: false, padding: 40, nodeRepulsion: 22000, idealEdgeLength: 135, nodeOverlap: 24, gravity: 0.28, componentSpacing: 120, nodeDimensionsIncludeLabels: true, numIter: 1500 },
        minZoom: 0.35, maxZoom: 2.5, wheelSensitivity: 0.2,
      });
      cy.on("mouseover", "node", (ev: any) => {
        const n = ev.target;
        onHover?.(n.id());
        cy.elements().addClass("faded");
        n.removeClass("faded").addClass("hl-node");
        n.neighborhood().removeClass("faded");
        n.connectedEdges().removeClass("faded").addClass("hl-edge");
        n.connectedEdges().connectedNodes().removeClass("faded");
      });
      cy.on("mouseout", "node", () => { onHover?.(null); cy.elements().removeClass("faded hl-node hl-edge"); });
      cy.on("tap", "node", (ev: any) => onSelect(ev.target.id()));
      cy.on("tap", (ev: any) => { if (ev.target === cy) onSelect(null); });
    })();
    return () => { cancelled = true; cy?.destroy(); };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={ref} style={{ height: 500 }} className="w-full" />;
}
