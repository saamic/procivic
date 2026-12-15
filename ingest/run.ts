// The ingest entrypoint: `npm run ingest`.
//
// Refreshes every entity in ingest/registry.ts from its public source, recomputes the derived
// numbers, validates the result, and only then writes it to /data. An entity that fails a
// check is left untouched and the run exits non-zero, so a bad fetch can never publish.
//
//   --require-keys            fail (instead of skipping) when an API key is missing
//   --allow-large-change=ID   accept a guarded change for one entity, e.g. measure:prop-b-term-limits
//                             (only after confirming the new figure against the source)

import fs from "node:fs";
import path from "node:path";
import { CANDIDATES, FEC_CYCLE, MEASURES, RACES, type CandidateSpec, type MeasureSpec } from "./registry";
import * as fec from "./sources/fec";
import * as openstates from "./sources/openstates";
import * as sfethics from "./sources/sfethics";
import { DATA_DIR, readFreshness, readJson, stamp, writeFreshness, writeJson, type Freshness } from "./store";
import {
  aggregateDonors,
  attendance,
  buildVote,
  committeeTotals,
  deriveStances,
  filingTimeliness,
  topContributors,
} from "./transform";
import {
  guardCandidate,
  guardMeasure,
  guardRace,
  validateCandidate,
  validateMeasure,
  validateRace,
  type Json,
} from "./validate";

const args = process.argv.slice(2);
const requireKeys = args.includes("--require-keys");
const allowed = new Set(
  args.filter((a) => a.startsWith("--allow-large-change=")).map((a) => a.split("=")[1]),
);

interface EntityReport {
  entity: string;
  changed: boolean;
  errors: string[];
  warnings: string[];
}
const reports: EntityReport[] = [];
const freshness: Freshness = readFreshness();

const ratio = (a: number, b: number) => (b === 0 ? 0 : Math.round((a / b) * 10000) / 10000);
const candidateUrl = (id: string) => `https://www.fec.gov/data/candidate/${id}/?cycle=${FEC_CYCLE}`;

/** Validate, guard against the previous version, and write. Returns the entity's report. */
function publish(
  entity: string,
  file: string,
  before: Json,
  after: Json,
  validate: (j: Json) => string[],
  guard: (a: Json, b: Json) => string[],
  warnings: string[],
): EntityReport {
  const errors = validate(after);
  const guarded = guard(before, after);
  if (allowed.has(entity)) warnings.push(...guarded.map((g) => `accepted by --allow-large-change: ${g}`));
  else errors.push(...guarded.map((g) => `${g} (confirm against the source, then rerun with --allow-large-change=${entity})`));
  const changed = errors.length === 0 && writeJson(file, after);
  return { entity, changed, errors, warnings };
}

async function ingestRace(id: string): Promise<EntityReport> {
  const entity = `race:${id}`;
  const file = path.join(DATA_DIR, "races", `${id}.json`);
  const before = readJson(file);
  const after: Json = structuredClone(before);
  const warnings: string[] = [];

  const ids = (after.candidates as Json[]).map((c) => c.fecCandidateId).filter(Boolean);
  const totals = new Map((await fec.getCandidateTotals(ids, FEC_CYCLE)).map((t) => [t.candidate_id, t]));
  let asOf: string | null = null;
  for (const c of after.candidates as Json[]) {
    if (!c.fecCandidateId) continue;
    const t = totals.get(c.fecCandidateId);
    if (!t) {
      // No totals on file. Never show that as "$0 raised", and never keep an old figure
      // we could not re-check: guardRace blocks the run if a real figure vanished.
      delete c.funding;
      continue;
    }
    c.funding = { total: t.receipts, sourceUrl: candidateUrl(c.fecCandidateId) };
    const end = t.coverage_end_date?.slice(0, 10) ?? null;
    if (end && (!asOf || end > asOf)) asOf = end;
  }

  const report = publish(entity, file, before, after, validateRace, guardRace, warnings);
  if (report.errors.length === 0) stamp(freshness, entity, "fec", asOf);
  return report;
}

async function ingestCandidate(spec: CandidateSpec): Promise<EntityReport> {
  const entity = `candidate:${spec.slug}`;
  const file = path.join(DATA_DIR, "candidates", `${spec.slug}.json`);
  const before = readJson(file);
  const after: Json = structuredClone(before);
  const warnings: string[] = [];
  const errors: string[] = [];
  const stamps: (() => void)[] = [];

  // --- FEC cycle total ---
  const [totals] = await fec.getCandidateTotals([spec.fecCandidateId], FEC_CYCLE);
  if (!totals) throw new Error(`FEC returned no ${FEC_CYCLE} totals for ${spec.fecCandidateId}`);
  after.funding.total = totals.receipts;
  after.funding.sourceUrl = candidateUrl(spec.fecCandidateId);
  stamps.push(() => stamp(freshness, entity, "fec", totals.coverage_end_date?.slice(0, 10) ?? null));

  // --- FEC itemized donors + filing timeliness (needs a real key: ~100 paged calls) ---
  const components: Json[] = [];
  if (fec.hasFecKey()) {
    const { rows, expectedCount } = await fec.getIndividualContributions(spec.fecCommitteeId, FEC_CYCLE);
    if (rows.length !== expectedCount)
      errors.push(`FEC Schedule A paging incomplete: got ${rows.length} of ${expectedCount} rows`);
    const donors = aggregateDonors(rows);
    after.funding.itemizedIndividualTotal = donors.itemizedIndividualTotal;
    after.funding.itemizedIndividualTxns = donors.itemizedIndividualTxns;
    after.funding.topDonors = donors.topDonors;

    const timely = filingTimeliness(await fec.getCommitteeReports(spec.fecCommitteeId));
    if (timely.total === 0) errors.push("no quarterly FEC reports found to assess filing timeliness");
    after.transparency.filingTimeliness = ratio(timely.onTime, timely.total);
    after.transparency.disclosure = ratio(donors.disclosure.bothEmployerAndOccupation, donors.disclosure.total);
    components.push(
      {
        label: "FEC filing timeliness",
        value: after.transparency.filingTimeliness,
        basis: `${timely.onTime} of ${timely.total} original quarterly and year-end FEC reports from committee ${spec.fecCommitteeId} were received by the statutory deadline. Amendments and election-specific reports are not counted.`,
        count: timely,
      },
      {
        label: "Donor disclosure completeness",
        value: after.transparency.disclosure,
        basis: `${donors.disclosure.bothEmployerAndOccupation} of ${donors.disclosure.total} itemized individual contributions to committee ${spec.fecCommitteeId} (${FEC_CYCLE} cycle) list both the donor's employer and occupation.`,
        count: donors.disclosure,
      },
    );
    stamps.push(() => stamp(freshness, entity, "fec-itemized"));
  } else {
    const msg = "FEC_API_KEY is not set: top donors, disclosure and filing timeliness were not refreshed";
    (requireKeys ? errors : warnings).push(msg);
    components.push(...(before.transparency.components as Json[]).filter((c) => c.label !== "Key-vote attendance"));
  }

  // --- OpenStates votes -> stances ---
  try {
    const os = spec.openStates;
    const votes = [];
    for (const b of os.bills) {
      const bill = await openstates.getBill(os.jurisdiction, b.session, b.identifier, os.closedSessions.includes(b.session));
      const vote = buildVote(b, bill, os.personId);
      if (vote.position === "NotVoting") warnings.push(`${b.identifier}: no Yea/Nay recorded for this member`);
      votes.push(vote);
    }
    const att = attendance(votes);
    after.votes = votes;
    after.stances = deriveStances(votes);
    after.transparency.attendance = ratio(att.cast, att.total);
    components.unshift({
      label: "Key-vote attendance",
      value: after.transparency.attendance,
      basis: `A Yea or Nay was recorded on ${att.cast} of the ${att.total} key votes listed on this page.`,
      count: att,
    });
    stamps.push(() => stamp(freshness, entity, "openstates"));
  } catch (err) {
    if (!(err instanceof openstates.MissingKeyError)) throw err;
    (requireKeys ? errors : warnings).push(`${(err as Error).message}: votes were not refreshed`);
    components.unshift(...(before.transparency.components as Json[]).filter((c) => c.label === "Key-vote attendance"));
  }
  after.transparency.components = components;
  delete after.meta?.generatedAt;

  const report = publish(entity, file, before, after, validateCandidate, guardCandidate, warnings);
  report.errors.unshift(...errors);
  if (errors.length > 0 && report.changed) {
    // A source-level error surfaced after the shape checks passed: put the old file back.
    writeJson(file, before);
    report.changed = false;
  }
  if (report.errors.length === 0) stamps.forEach((s) => s());
  return report;
}

async function ingestMeasure(spec: MeasureSpec): Promise<EntityReport> {
  const entity = `measure:${spec.slug}`;
  const file = path.join(DATA_DIR, "measures", `${spec.slug}.json`);
  const before = readJson(file);
  const warnings: string[] = [];
  const errors: string[] = [];

  const sides: Record<"support" | "oppose", Json[]> = { support: [], oppose: [] };
  let asOf: string | null = null;
  for (const c of spec.committees) {
    const filer = await sfethics.getFiler(c.filerNid);
    if (!filer) {
      errors.push(`SF Ethics has no filer ${c.filerNid}`);
      continue;
    }
    const totals = committeeTotals(await sfethics.getForm460Summaries(c.filerNid));
    if (totals.periods === 0) errors.push(`filer ${c.filerNid} has no Form 460 summaries`);
    for (const year of totals.inconsistentYears)
      warnings.push(
        `${filer.filer_name}: its ${year} period amounts do not add up to its own reported year-to-date total (usually overlapping periods); the year-to-date total is shown`,
      );
    if (totals.asOf && (!asOf || totals.asOf > asOf)) asOf = totals.asOf;
    sides[c.side].push({
      committee: filer.filer_name,
      amount: totals.totalContributions,
      monetaryAmount: totals.monetaryContributions,
      filerNid: c.filerNid,
      fppcId: filer.fppc_id,
      side: c.side,
      status: filer.status,
      asOf: totals.asOf,
      ...(c.note ? { note: c.note } : {}),
      topDonors: topContributors(await sfethics.getContributions(c.filerNid)),
      sourceUrl: sfethics.summarySourceUrl(c.filerNid),
    });
  }
  for (const side of ["support", "oppose"] as const) sides[side].sort((a, b) => b.amount - a.amount);

  const listed = [...sides.support, ...sides.oppose].map((c) => c.filerNid as string);
  const notes = [
    "Each total is every contribution the committee has reported on its Form 460 filings (line 5: money, loans and non-monetary), using its year-to-date figure for each calendar year.",
    spec.fundingNote,
  ]
    .filter(Boolean)
    .join(" ");

  // Rebuild the file in one canonical shape; fields not listed here are dropped.
  const after: Json = {
    slug: before.slug,
    code: before.code,
    title: before.title,
    shortTitle: before.shortTitle,
    subject: before.subject,
    ...(before.election ? { election: before.election } : {}),
    plainSummary: before.plainSummary,
    sourceUrls: before.sourceUrls,
    yesPositions: before.yesPositions,
    funding: {
      support: sides.support,
      oppose: sides.oppose,
      sourceUrl: listed.length > 0 ? sfethics.summarySourceUrl(...listed) : before.funding.sourceUrl,
      asOf,
      notes,
    },
    ...(before.result ? { result: before.result } : {}),
    dataTier: before.dataTier,
  };

  const report = publish(entity, file, before, after, validateMeasure, guardMeasure, warnings);
  report.errors.unshift(...errors);
  if (errors.length > 0 && report.changed) {
    writeJson(file, before);
    report.changed = false;
  }
  if (report.errors.length === 0) stamp(freshness, entity, "sfethics", asOf);
  return report;
}

async function attempt(entity: string, fn: () => Promise<EntityReport>): Promise<void> {
  try {
    reports.push(await fn());
  } catch (err) {
    reports.push({ entity, changed: false, errors: [(err as Error).message], warnings: [] });
  }
}

async function main(): Promise<void> {
  for (const r of RACES) await attempt(`race:${r.id}`, () => ingestRace(r.id));
  for (const c of CANDIDATES) await attempt(`candidate:${c.slug}`, () => ingestCandidate(c));
  for (const m of MEASURES) await attempt(`measure:${m.slug}`, () => ingestMeasure(m));
  writeFreshness(freshness);

  fs.writeFileSync("ingest-report.json", JSON.stringify(reports, null, 2) + "\n");
  for (const r of reports) {
    const status = r.errors.length ? "FAILED" : r.changed ? "updated" : "unchanged";
    console.log(`${status.padEnd(9)} ${r.entity}`);
    for (const e of r.errors) console.log(`    error: ${e}`);
    for (const w of r.warnings) console.log(`    warning: ${w}`);
  }
  const failed = reports.filter((r) => r.errors.length > 0).length;
  if (failed > 0) {
    console.error(`\n${failed} of ${reports.length} entities failed and were left unchanged.`);
    process.exit(1);
  }
}

main();
