// OpenStates v3 client. Hard limits: 500 requests/day and 1 request/second, and there is no
// per-person votes endpoint, so each curated bill is fetched once and cached in the repo
// (data/raw/openstates/). Bills from a closed session never change and are never re-fetched;
// bills from an open session are re-fetched once the cached copy is older than a week.

import fs from "node:fs";
import path from "node:path";
import { fetchJson } from "../http";

const BASE = "https://v3.openstates.org";
const CACHE_DIR = path.join("data", "raw", "openstates");
const OPEN_SESSION_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export interface OpenStatesBill {
  identifier: string;
  title: string;
  openstates_url: string;
  votes?: {
    start_date: string;
    motion_classification?: string[];
    organization?: { classification?: string };
    votes: { option: string; voter?: { id?: string } | null }[];
  }[];
}

export function billCachePath(session: string, identifier: string): string {
  return path.join(CACHE_DIR, `${session}_${identifier.replace(/\s+/g, "_")}.json`);
}

export class MissingKeyError extends Error {}

export async function getBill(
  jurisdiction: string,
  session: string,
  identifier: string,
  sessionClosed: boolean,
): Promise<OpenStatesBill> {
  const file = billCachePath(session, identifier);
  let body: { results: OpenStatesBill[]; _fetchedAt?: string } | null = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : null;
  const age = Date.now() - Date.parse(body?._fetchedAt ?? "1970-01-01");
  const fresh = body !== null && (sessionClosed || age < OPEN_SESSION_MAX_AGE_MS);

  if (!fresh) {
    const key = process.env.OPENSTATES_API_KEY;
    if (!key) {
      throw new MissingKeyError(
        `OPENSTATES_API_KEY is required to fetch ${identifier} (${session}); no usable cache at ${file}`,
      );
    }
    const u = new URL(`${BASE}/bills`);
    u.searchParams.set("jurisdiction", jurisdiction);
    u.searchParams.set("session", session);
    u.searchParams.set("identifier", identifier);
    u.searchParams.set("include", "votes");
    const live = await fetchJson<{ results: OpenStatesBill[] }>(u.toString(), {
      headers: { "X-API-KEY": key },
      minIntervalMs: 1200,
    });
    body = { ...live, _fetchedAt: new Date().toISOString() };
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body));
  }
  const bill = body!.results.find((b) => b.identifier === identifier);
  if (!bill) throw new Error(`OpenStates returned no bill ${identifier} for session ${session}`);
  return bill;
}
