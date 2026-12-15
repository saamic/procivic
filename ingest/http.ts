// Shared HTTP layer for ingest: retries, per-host spacing, optional on-disk response cache.
// API keys are never written to logs, errors, or the cache (URLs are redacted first).

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SECRET_PARAMS = ["api_key", "apikey"];
const lastCallByHost = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function redactUrl(url: string): string {
  const u = new URL(url);
  for (const p of SECRET_PARAMS) if (u.searchParams.has(p)) u.searchParams.delete(p);
  return u.toString();
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public url: string,
    body: string,
  ) {
    super(`HTTP ${status} for ${url}: ${body.slice(0, 200)}`);
  }
}

export interface FetchJsonOptions {
  headers?: Record<string, string>;
  /** Minimum spacing between calls to the same host. */
  minIntervalMs?: number;
  retries?: number;
}

/**
 * INGEST_HTTP_CACHE=<dir> turns on a read-through cache keyed by the redacted URL. The
 * scheduled workflow uses it so the maintainer agent can re-run the ingest without API keys.
 */
function cachePath(url: string): string | null {
  const dir = process.env.INGEST_HTTP_CACHE;
  if (!dir) return null;
  const key = createHash("sha256").update(redactUrl(url)).digest("hex").slice(0, 32);
  return path.join(dir, `${key}.json`);
}

export async function fetchJson<T>(url: string, opts: FetchJsonOptions = {}): Promise<T> {
  const safeUrl = redactUrl(url);
  const cached = cachePath(url);
  if (cached && fs.existsSync(cached)) return JSON.parse(fs.readFileSync(cached, "utf8")) as T;

  const host = new URL(url).host;
  const retries = opts.retries ?? 4;
  for (let attempt = 0; ; attempt++) {
    const wait = (lastCallByHost.get(host) ?? 0) + (opts.minIntervalMs ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallByHost.set(host, Date.now());

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { accept: "application/json", ...opts.headers },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      if (attempt >= retries) throw new Error(`Network error for ${safeUrl}: ${(err as Error).message}`);
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (res.ok) {
      const body = (await res.json()) as T;
      if (cached) {
        fs.mkdirSync(path.dirname(cached), { recursive: true });
        fs.writeFileSync(cached, JSON.stringify(body));
      }
      return body;
    }
    const text = await res.text();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= retries) throw new HttpError(res.status, safeUrl, text);
    const retryAfter = Number(res.headers.get("retry-after"));
    await sleep(retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 1000 * 2 ** attempt);
  }
}
