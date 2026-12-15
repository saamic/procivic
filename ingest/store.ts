// Reads and writes the /data store and its freshness ledger (data/freshness.json).

import fs from "node:fs";
import path from "node:path";
import type { Json } from "./validate";

export const DATA_DIR = "data";
const FRESHNESS_FILE = path.join(DATA_DIR, "freshness.json");

export type SourceId = "fec" | "fec-itemized" | "openstates" | "sfethics";

export interface SourceStamp {
  /** Day the source was last fetched successfully (YYYY-MM-DD, UTC). */
  checkedAt: string;
  /** The date the source's own data runs through, when it reports one. */
  asOf?: string | null;
}

export interface Freshness {
  entities: Record<string, Partial<Record<SourceId, SourceStamp>>>;
}

export const today = () => new Date().toISOString().slice(0, 10);

export function readJson(file: string): Json {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Writes only when the content changed, so untouched files produce no diff. */
export function writeJson(file: string, value: unknown): boolean {
  const next = JSON.stringify(value, null, 2) + "\n";
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === next) return false;
  fs.writeFileSync(file, next);
  return true;
}

export function readFreshness(): Freshness {
  return fs.existsSync(FRESHNESS_FILE) ? (readJson(FRESHNESS_FILE) as Freshness) : { entities: {} };
}

export function stamp(f: Freshness, entity: string, source: SourceId, asOf?: string | null): void {
  f.entities[entity] = {
    ...f.entities[entity],
    [source]: { checkedAt: today(), ...(asOf !== undefined ? { asOf } : {}) },
  };
}

export function writeFreshness(f: Freshness): void {
  const sorted: Freshness = { entities: {} };
  for (const key of Object.keys(f.entities).sort()) sorted.entities[key] = f.entities[key];
  writeJson(FRESHNESS_FILE, sorted);
}

/** Entity/source pairs whose last successful check is older than maxAgeDays. */
export function staleEntries(f: Freshness, maxAgeDays: number, now = new Date()): string[] {
  const out: string[] = [];
  for (const [entity, sources] of Object.entries(f.entities)) {
    for (const [source, s] of Object.entries(sources)) {
      const ageDays = (now.getTime() - Date.parse(s.checkedAt)) / 86_400_000;
      if (ageDays > maxAgeDays) out.push(`${entity} / ${source}: last checked ${s.checkedAt}`);
    }
  }
  return out;
}
