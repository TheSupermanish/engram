# How to fix agentic memory: remember less, forget on purpose, measure everything

*Building Engram, a Qwen-native memory agent — and what we learned killing our own best ideas.*

---

Everyone is teaching AI agents to **remember**. We spent most of our time teaching ours to
**forget** — and that turned out to be the more interesting problem.

Here's the thing about "memory" in most agent stacks today: it's hoarding. Every turn gets stored,
every query does a similarity search, and the top-k blobs get stuffed into the context window. When
that doesn't work, the answer is always the same — a bigger window. A 200K window. A 1M window.

That's not memory. That's a filing cabinet with no one who ever throws anything away.

We built **Engram** for the Qwen Cloud MemoryAgent track to try a different bet: a memory agent
should behave less like a database and more like a mind. It should retrieve a small, *right* handful
— not a big, *relevant-ish* pile. And it should **forget**, on purpose, the way people do.

## The problem, concretely

We started by replicating the field: Mem0's extract-on-write pipeline, A-Mem, the graph-RAG
approaches. They work. But two things bugged us.

1. **They're expensive.** Extract-on-write runs an LLM call on *every turn* — hundreds of calls to
   ingest one conversation. For a memory that mostly gets *read*, that's a lot to pay at write time.
2. **They never forget.** Stale facts pile up next to fresh ones with equal standing. "I live in
   Berlin" and "I moved to Munich" both sit in the store, and retrieval has to guess.

So we built the fix as three moves.

## Fix 1 — Retrieve the right handful, into a budget

Engram's recall path doesn't chase a bigger window. It fuses vector similarity with BM25 keyword
overlap (so content-free filler like "thanks!" stops out-ranking real facts), scores each candidate
by relevance + recency + importance + frequency, and then **packs into a hard token budget**.

The guiding rule we kept coming back to: *long context is not memory.* You win by selecting the
right five memories, not by paying for a million-token window to hold five thousand wrong ones.

The payoff is speed. Ingest is **embed-only** — seconds per conversation, not hundreds of LLM calls.
Recall is **sub-second** (p50 ~684 ms). And on the LOCOMO benchmark it stays competitive: **60.6%
across the full benchmark, 64.5% with the reranker on** — running on Qwen (`qwen-plus` chat, Qwen
`text-embedding-v3`, `qwen3-rerank`), within striking distance of Mem0's cited ~66.9%, at a fraction
of the ingest cost.

## Fix 2 — Forget on purpose (the part we're proud of)

This is the piece almost no one builds. Engram runs an **Ebbinghaus forgetting curve** over its
memories:

```
retention  R = e^(−Δt / S)
```

where `S` (memory strength) grows with a memory's *importance* and every time it gets *recalled*
(reinforcement). Trivial, untouched memories decay fast; important or frequently-used ones persist.
A periodic sweep archives anything that falls below a retention threshold.

The behavior, measured (our deterministic test, no API needed):

| memory | 1 hour | 1 day | 7 days | 30 days |
|---|---|---|---|---|
| trivial, unused | 0.98 | 0.61 | **0.03** | 0.00 |
| critical / reinforced | 0.996 | 0.91 | **0.51** | 0.057 |

A week later the throwaway memory is gone; the important one is still half-strength. That's the
difference between an agent that drowns in its own history and one whose store stays *lean* — which,
not coincidentally, is also what keeps recall fast and on-budget. Forgetting isn't a cleanup job.
It's what makes the memory usable at all.

## Fix 3 — Measure everything, and kill what doesn't work

Here's the part that cost us the most pride, and that we'd argue matters most.

Most memory benchmarks are self-reported and unfalsifiable. We decided every number in this project
had to be able to *kill our own claim*. Bootstrap confidence intervals on every result — if the
interval spans zero, we call it noise, not a win. A 30-agent adversarial audit that re-derived every
headline from the raw logs. Integrity guards that fail loud (when our reranker silently degraded to
cosine under a quota error, the run got flagged *contaminated* instead of banked as a fake win).

Two things died on contact with that discipline:

- **The cross-encoder reranker.** We *believed* it was worth ~5 points. A clean, single-variable A/B
  over 1,540 questions said otherwise: **−1.0pt, 95% CI [−2.5, +0.5] — no effect.** So we cut it from
  the hot path. The cheap path *is* the product.
- **Our favorite research idea.** We built "Associative Constraint Activation" to attack *cognitive*
  memory (honoring a user's state, goals, and values — where, remarkably, specialized memory systems
  score *below* a bare LLM). We got the mechanism to fire 65% of the time. Then a fair, powered test
  said it **doesn't improve the answers.** We reported it as a negative.

That stings. But a metric that can't prove you wrong isn't measuring anything — and "we measured
carefully enough to know which layers to keep" is a better engineering story than any cherry-picked
number.

## What it adds up to

Engram is a **Qwen-native, zero-dependency TypeScript memory agent** that:

- stores and retrieves efficiently (embed-only ingest, sub-second recall),
- **forgets** stale information on a real forgetting curve, and
- recalls the right memories inside a limited context window —

the exact three things the MemoryAgent brief asks for, each one measured rather than asserted.

We didn't crack cognitive memory — nobody has yet, and we can prove that too. What we built is the
*leanest honest memory agent we could*, on Qwen Cloud, with every number falsifiable and the code
open source (MIT).

Sometimes the way you fix memory is to build something that knows what to let go.

---

*Engram is open source: [github.com/TheSupermanish/engram](https://github.com/TheSupermanish/engram).
Built on Qwen Cloud (DashScope) for the Global AI Hackathon — MemoryAgent track.*
