/**
 * Loads LongMemEval data. Defaults to the bundled sample so the harness runs immediately;
 * point LONGMEMEVAL_PATH at the official longmemeval_s.json / longmemeval_m.json to run the
 * real benchmark (same schema — no code changes needed).
 *
 * Download the official data from https://xiaowu0162.github.io/long-mem-eval/
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { LongMemInstance } from "./types.js";

export function loadDataset(path?: string): { instances: LongMemInstance[]; source: string } {
  const p = path ?? process.env.LONGMEMEVAL_PATH;
  if (p) {
    const instances = JSON.parse(readFileSync(p, "utf8")) as LongMemInstance[];
    return { instances, source: p };
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const samplePath = join(here, "data", "sample.json");
  const instances = JSON.parse(readFileSync(samplePath, "utf8")) as LongMemInstance[];
  return { instances, source: "bundled sample" };
}
