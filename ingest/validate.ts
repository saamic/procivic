// Validation for the /data store. `validate*` check the shape and internal consistency of a
// file (run in CI on every commit). `guard*` compare a freshly ingested file to the one it
// replaces and block changes that look like a source or parsing failure, not real news.

import { ISSUES } from "../config/issues";

export type Json = Record<string, any>;

const ISSUE_IDS = new Set<string>(ISSUES.map((i) => i.id));
const isUrl = (v: unknown) => typeof v === "string" && /^https:\/\/\S+$/.test(v);
const isMoney = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export function validateCandidate(c: Json): string[] {
  const e: string[] = [];
  if (!c.slug || !c.name) e.push("missing slug/name");
  if (!isMoney(c.funding?.total)) e.push("funding.total is not a non-negative number");
  if (!isUrl(c.funding?.sourceUrl)) e.push("funding.sourceUrl is not an https URL");
  if (c.funding?.itemizedIndividualTotal > c.funding?.total + 1)
    e.push("itemized individual contributions exceed total receipts");
  const donors: Json[] = c.funding?.topDonors ?? [];
  if (donors.length === 0) e.push("funding.topDonors is empty");
  donors.forEach((d, i) => {
    if (!d.name || !isMoney(d.amount)) e.push(`topDonors[${i}] needs a name and amount`);
    if (i > 0 && d.amount > donors[i - 1].amount) e.push(`topDonors[${i}] is out of order`);
  });

  for (const v of (c.votes ?? []) as Json[]) {
    const id = `vote ${v.billId}`;
    if (!ISSUE_IDS.has(v.issue)) e.push(`${id}: unknown issue "${v.issue}"`);
    if (!["Yea", "Nay", "NotVoting"].includes(v.position)) e.push(`${id}: bad position "${v.position}"`);
    if (v.direction !== 1 && v.direction !== -1) e.push(`${id}: direction must be 1 or -1`);
    if (!isUrl(v.sourceUrl)) e.push(`${id}: sourceUrl is not an https URL`);
  }

  // Every vote-based stance must be exactly what its cited votes produce.
  for (const s of (c.stances ?? []) as Json[]) {
    const id = `stance ${s.issue}`;
    if (!ISSUE_IDS.has(s.issue)) e.push(`${id}: unknown issue`);
    if (typeof s.value !== "number" || s.value < -1 || s.value > 1) e.push(`${id}: value outside [-1, 1]`);
    if (s.basis !== "votes") continue;
    const cast = ((c.votes ?? []) as Json[]).filter(
      (v) => v.issue === s.issue && v.position !== "NotVoting",
    );
    if (cast.length === 0) {
      e.push(`${id}: no cast vote supports it`);
      continue;
    }
    const expected =
      cast.reduce((sum, v) => sum + v.direction * (v.position === "Yea" ? 1 : -1), 0) / cast.length;
    if (Math.abs(expected - s.value) > 0.0001) e.push(`${id}: value ${s.value} != ${expected} from its votes`);
    const cited = [...(s.derivedFrom ?? [])].sort().join(",");
    if (cited !== cast.map((v) => v.billId).sort().join(",")) e.push(`${id}: derivedFrom does not match its votes`);
  }

  for (const k of ["attendance", "filingTimeliness", "disclosure"]) {
    const v = c.transparency?.[k];
    if (typeof v !== "number" || v < 0 || v > 1) e.push(`transparency.${k} outside [0, 1]`);
  }
  for (const s of (c.statements ?? []) as Json[]) {
    if (!ISSUE_IDS.has(s.issue) || !s.text || !isUrl(s.sourceUrl)) e.push(`statement on "${s.issue}" is incomplete`);
  }
  return e;
}

export function validateMeasure(m: Json): string[] {
  const e: string[] = [];
  if (!m.slug || !m.code || !m.title) e.push("missing slug/code/title");
  if (!m.plainSummary) e.push("missing plainSummary");
  if (!Array.isArray(m.sourceUrls) || m.sourceUrls.length === 0 || !m.sourceUrls.every(isUrl))
    e.push("sourceUrls must be a non-empty list of https URLs");
  if (!isUrl(m.funding?.sourceUrl)) e.push("funding.sourceUrl is not an https URL");
  if (m.funding?.asOf != null && !isDate(m.funding.asOf)) e.push("funding.asOf is not YYYY-MM-DD");
  for (const side of ["support", "oppose"]) {
    const list = m.funding?.[side];
    if (!Array.isArray(list)) {
      e.push(`funding.${side} is not a list`);
      continue;
    }
    for (const c of list as Json[]) {
      const id = `${side} committee "${String(c.committee).slice(0, 30)}"`;
      if (!c.committee || !isMoney(c.amount)) e.push(`${id}: needs a name and amount`);
      if (!c.filerNid) e.push(`${id}: missing filerNid`);
      if (!isUrl(c.sourceUrl)) e.push(`${id}: sourceUrl is not an https URL`);
      const itemized = ((c.topDonors ?? []) as Json[]).reduce((s, d) => s + d.amount, 0);
      if (itemized > c.amount + 1) e.push(`${id}: top donors sum to more than the committee total`);
    }
  }
  if (m.result) {
    if (!m.result.outcome || !isUrl(m.result.sourceUrl)) e.push("result needs an outcome and an https sourceUrl");
    const { yesPct, noPct } = m.result;
    if ((yesPct != null || noPct != null) && Math.abs(yesPct + noPct - 100) > 0.5)
      e.push("result.yesPct and result.noPct must both be present and sum to 100");
  }
  return e;
}

export function validateRace(r: Json): string[] {
  const e: string[] = [];
  if (!r.id || !r.office) e.push("missing id/office");
  const slugs = new Set<string>();
  for (const c of (r.candidates ?? []) as Json[]) {
    if (slugs.has(c.slug)) e.push(`duplicate candidate ${c.slug}`);
    slugs.add(c.slug);
    if (c.funding && (!isMoney(c.funding.total) || !isUrl(c.funding.sourceUrl)))
      e.push(`${c.slug}: funding needs a total and an https sourceUrl`);
  }
  if (slugs.size === 0) e.push("no candidates");
  return e;
}

/** Cumulative totals only go up, barring small corrections from amended filings. */
const MAX_DROP = 0.01;
const MAX_GROWTH = 3;

function guardTotal(label: string, before: unknown, after: unknown, out: string[]): void {
  if (typeof before !== "number" || typeof after !== "number" || before <= 0) return;
  if (after < before * (1 - MAX_DROP)) out.push(`${label} fell from ${before} to ${after}`);
  if (after > before * MAX_GROWTH) out.push(`${label} jumped from ${before} to ${after}`);
}

export function guardCandidate(before: Json, after: Json): string[] {
  const out: string[] = [];
  guardTotal("funding.total", before.funding?.total, after.funding?.total, out);
  guardTotal("itemized individual total", before.funding?.itemizedIndividualTotal, after.funding?.itemizedIndividualTotal, out);
  if ((after.votes?.length ?? 0) < (before.votes?.length ?? 0)) out.push("votes were lost");
  return out;
}

export function guardMeasure(before: Json, after: Json): string[] {
  const out: string[] = [];
  for (const side of ["support", "oppose"]) {
    const prev = new Map<string, number>(
      ((before.funding?.[side] ?? []) as Json[]).map((c) => [c.filerNid, c.amount]),
    );
    for (const c of (after.funding?.[side] ?? []) as Json[]) {
      guardTotal(`${side} committee ${c.filerNid}`, prev.get(c.filerNid), c.amount, out);
    }
  }
  if (before.funding?.asOf && after.funding?.asOf < before.funding.asOf) out.push("funding.asOf moved backwards");
  return out;
}

export function guardRace(before: Json, after: Json): string[] {
  const out: string[] = [];
  const prev = new Map<string, number>(
    ((before.candidates ?? []) as Json[]).map((c) => [c.slug, c.funding?.total]),
  );
  for (const c of (after.candidates ?? []) as Json[]) {
    if (prev.get(c.slug)! > 0 && !c.funding) out.push(`${c.slug} had FEC totals before and has none now`);
    guardTotal(`${c.slug} funding.total`, prev.get(c.slug), c.funding?.total, out);
  }
  if ((after.candidates?.length ?? 0) < (before.candidates?.length ?? 0)) out.push("candidates were lost");
  return out;
}
