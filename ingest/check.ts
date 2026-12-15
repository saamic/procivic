// `npm run data:check`: validates every file in /data without touching the network.
//   --max-age-days=N   also fail if any source was last checked more than N days ago

import fs from "node:fs";
import path from "node:path";
import { CANDIDATES, MEASURES, RACES } from "./registry";
import { DATA_DIR, readFreshness, readJson, staleEntries } from "./store";
import { validateCandidate, validateMeasure, validateRace, type Json } from "./validate";

const problems: string[] = [];

function checkDir(dir: string, validate: (j: Json) => string[], registered: string[]): void {
  const files = fs.readdirSync(path.join(DATA_DIR, dir)).filter((f) => f.endsWith(".json"));
  for (const f of files) {
    const name = f.replace(/\.json$/, "");
    for (const e of validate(readJson(path.join(DATA_DIR, dir, f)))) problems.push(`${dir}/${f}: ${e}`);
    if (!registered.includes(name)) problems.push(`${dir}/${f}: not in ingest/registry.ts, so it will never refresh`);
  }
  for (const name of registered) {
    if (!files.includes(`${name}.json`)) problems.push(`${dir}/${name}.json: in the registry but missing from /data`);
  }
}

checkDir("candidates", validateCandidate, CANDIDATES.map((c) => c.slug));
checkDir("measures", validateMeasure, MEASURES.map((m) => m.slug));
checkDir("races", validateRace, RACES.map((r) => r.id));

const maxAge = process.argv.find((a) => a.startsWith("--max-age-days="))?.split("=")[1];
if (maxAge) {
  const f = readFreshness();
  for (const s of staleEntries(f, Number(maxAge))) problems.push(`stale: ${s}`);
  for (const id of [
    ...CANDIDATES.map((c) => `candidate:${c.slug}`),
    ...MEASURES.map((m) => `measure:${m.slug}`),
    ...RACES.map((r) => `race:${r.id}`),
  ]) {
    if (!f.entities[id]) problems.push(`stale: ${id} has never been refreshed`);
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("data check passed");
