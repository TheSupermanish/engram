# Run Log

Every real benchmark run, appended automatically.

| when (UTC) | provider | dataset | scope | overall (LLM-judge) | vs paper | recall p50 |
|---|---|---|---|---|---|---|
| 2026-07-01T06:27:24.298Z | gemini | LOCOMO | 1 conv / 40 QA | 15% | ~66.9% | 646ms |
| 2026-07-01T09:10:03.347Z | hybrid(gemini-chat+qwen-embed) | LOCOMO | 1 conv / 40 QA | 7.5% | ~66.9% | 192ms |
| 2026-07-01T09:12:02.835Z | hybrid(gemini-chat+qwen-embed) | LOCOMO | 1 conv / 8 QA | 0% | ~66.9% | 193ms |
| 2026-07-01T10:46:13.118Z | engram_hybrid_gemini-chat_qwen-embed_ | LOCOMO | 1 conv / 152 QA | 61.8% | ~66.9% | 213ms |
| 2026-07-05T11:06:36.977Z | engram_qwen | LOCOMO | 1 conv / 0 QA | NaN% | ~66.9% | 0ms |
| 2026-07-05T13:37:14.790Z | engram_hybrid_gemini-chat_qwen-embed_ | LOCOMO | 10 conv / 1540 QA | 60.6% | ~66.9% | 684ms |
