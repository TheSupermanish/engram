# Run Log

Every real benchmark run, appended automatically.

| when (UTC) | provider | dataset | scope | overall (LLM-judge) | vs paper | recall p50 |
|---|---|---|---|---|---|---|
| 2026-07-01T06:27:24.298Z | gemini | LOCOMO | 1 conv / 40 QA | 15% | ~66.9% | 646ms |
| 2026-07-01T09:10:03.347Z | hybrid(gemini-chat+qwen-embed) | LOCOMO | 1 conv / 40 QA | 7.5% | ~66.9% | 192ms |
| 2026-07-01T09:12:02.835Z | hybrid(gemini-chat+qwen-embed) | LOCOMO | 1 conv / 8 QA | 0% | ~66.9% | 193ms |
| 2026-07-01T10:46:13.118Z | engram_hybrid_gemini-chat_qwen-embed_ | LOCOMO | 1 conv / 152 QA | 61.8% | ~66.9% | 213ms |
| 2026-07-05T13:37:14.790Z | engram_hybrid_gemini-chat_qwen-embed_ | LOCOMO | 10 conv / 1540 QA | 60.6% | ~66.9% | 684ms |
| 2026-07-06T05:48:05.432Z | engram_hybrid_gemini-chat_qwen-embed___c20_t2000 | LOCOMO | 1 conv / 152 QA | 59.2% | ~66.9% | 192ms |
| 2026-07-06T06:11:24.345Z | engram_hybrid_gemini-chat_qwen-embed___c48_t4000_g | LOCOMO | 1 conv / 152 QA | 58.6% | ~66.9% | 199ms |
| 2026-07-14T02:48:40.977Z | engram_qwen__c20_t2000_tw0 | LOCOMO | 1 conv / 152 QA | 64.5% | ~66.9% | 466ms |
| 2026-07-15T05:21:36.911Z | engram_hybrid_gemini-chat_qwen-embed___c20_t2000_tw0 | LOCOMO | 1 conv / 3 QA | 100.0% | ~66.9% | 2629ms |
| 2026-07-19T16:02:06.762Z | engram_hybrid_gemini-chat_qwen-embed___c20_t2000_tw0__gemini-rerank__n10_RERANK-OFF | LOCOMO | 10 conv / 1540 QA | 61.7% | ~66.9% | - |
| 2026-07-19T16:02:06.763Z | engram_hybrid_gemini-chat_qwen-embed___c20_t2000_tw0__gemini-rerank__n10_RERANK-ON | LOCOMO | 10 conv / 1540 QA | 60.7% | ~66.9% | - |
