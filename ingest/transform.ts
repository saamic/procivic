// Pure transforms from raw source rows to the numbers the app shows. No I/O here, so every
// function is unit-tested against recorded source responses (tests/transform.test.ts).

import type { IssueId } from "../config/issues";
import type { BillSpec } from "./registry";
import type { FecFiling, ScheduleARow } from "./sources/fec";
import type { OpenStatesBill } from "./sources/openstates";
import type { SummaryRow, TransactionRow } from "./sources/sfethics";

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

// ---------- FEC: candidate donors ----------

export interface DonorOut {
  name: string;
  amount: number;
  employer: string;
  kind: "donor" | "committee";
}

export interface DonorAggregate {
  itemizedIndividualTotal: number;
  itemizedIndividualTxns: number;
  uniqueDonors: number;
  topDonors: DonorOut[];
  disclosure: { bothEmployerAndOccupation: number; total: number };
}

/** Fundraising platforms that forward many small earmarked gifts under their own name. */
const CONDUITS: Record<string, string> = { ACTBLUE: "ActBlue", WINRED: "WinRed" };

export function aggregateDonors(rows: ScheduleARow[], topN = 15): DonorAggregate {
  const seen = new Set<string>();
  const byDonor = new Map<string, { name: string; amount: number; txns: number; employer: string }>();
  let total = 0;
  let both = 0;

  for (const r of rows) {
    if (seen.has(r.sub_id)) continue;
    seen.add(r.sub_id);
    const amount = Number(r.contribution_receipt_amount) || 0;
    total += amount;
    if (r.contributor_employer?.trim() && r.contributor_occupation?.trim()) both++;

    const name = (r.contributor_name ?? "UNKNOWN").trim();
    const key = name.toUpperCase();
    const d = byDonor.get(key) ?? { name, amount: 0, txns: 0, employer: "" };
    d.amount += amount;
    d.txns++;
    if (!d.employer && r.contributor_employer) d.employer = r.contributor_employer.trim();
    byDonor.set(key, d);
  }

  const topDonors = [...byDonor.entries()]
    .sort(([ka, a], [kb, b]) => b.amount - a.amount || ka.localeCompare(kb))
    .slice(0, topN)
    .map(([key, d]): DonorOut => {
      const conduit = CONDUITS[key];
      return conduit
        ? {
            name: `${conduit} (grassroots conduit)`,
            amount: round2(d.amount),
            employer: `Earmarked small-dollar donations (${d.txns} contributions)`,
            kind: "committee",
          }
        : { name: d.name, amount: round2(d.amount), employer: d.employer || "N/A", kind: "donor" };
    });

  return {
    itemizedIndividualTotal: round2(total),
    itemizedIndividualTxns: seen.size,
    uniqueDonors: byDonor.size,
    topDonors,
    disclosure: { bothEmployerAndOccupation: both, total: seen.size },
  };
}

// ---------- FEC: filing timeliness ----------

/** Statutory due dates for quarterly reports (11 CFR 104.5): month is 1-based. */
const QUARTERLY_DEADLINES: Record<string, { month: number; day: number; nextYear: boolean }> = {
  Q1: { month: 4, day: 15, nextYear: false },
  Q2: { month: 7, day: 15, nextYear: false },
  Q3: { month: 10, day: 15, nextYear: false },
  YE: { month: 1, day: 31, nextYear: true },
};

/**
 * On-time share of a committee's original quarterly / year-end F3 reports. Amendments and
 * pre/post-election reports are excluded (their due dates depend on the election calendar).
 */
export function filingTimeliness(filings: FecFiling[]): { onTime: number; total: number } {
  let onTime = 0;
  let total = 0;
  for (const f of filings) {
    const rule = QUARTERLY_DEADLINES[f.report_type];
    if (f.form_type !== "F3" || f.amendment_indicator !== "N" || !rule) continue;
    const year = f.report_year + (rule.nextYear ? 1 : 0);
    const deadline = `${year}-${String(rule.month).padStart(2, "0")}-${String(rule.day).padStart(2, "0")}`;
    total++;
    if (f.receipt_date.slice(0, 10) <= deadline) onTime++;
  }
  return { onTime, total };
}

// ---------- OpenStates: votes and stances ----------

export interface VoteOut {
  issue: IssueId;
  billId: string;
  title: string;
  date?: string;
  position: "Yea" | "Nay" | "NotVoting";
  direction: 1 | -1;
  sourceUrl: string;
}

const POSITION: Record<string, VoteOut["position"]> = { yes: "Yea", no: "Nay" };

/**
 * The member's vote on a bill: prefer their own chamber's passage vote, and among equals the
 * most recent one (a bill can come back for a concurrence vote after amendments).
 */
export function findMemberVote(
  bill: OpenStatesBill,
  personId: string,
  chamber: "upper" | "lower",
): { option: string; date: string } | null {
  let best: { option: string; date: string; rank: number } | null = null;
  for (const v of bill.votes ?? []) {
    const cast = v.votes.find((c) => c.voter?.id === personId);
    if (!cast) continue;
    const rank =
      (v.organization?.classification === chamber ? 2 : 0) +
      (v.motion_classification?.includes("passage") ? 1 : 0);
    if (!best || rank > best.rank || (rank === best.rank && v.start_date > best.date)) {
      best = { option: cast.option, date: v.start_date, rank };
    }
  }
  return best ? { option: best.option, date: best.date } : null;
}

export function buildVote(spec: BillSpec, bill: OpenStatesBill, personId: string): VoteOut {
  const found = findMemberVote(bill, personId, "upper");
  return {
    issue: spec.issue,
    billId: spec.identifier,
    title: bill.title,
    ...(found ? { date: found.date.slice(0, 10) } : {}),
    position: found ? (POSITION[found.option] ?? "NotVoting") : "NotVoting",
    direction: spec.direction,
    sourceUrl: bill.openstates_url,
  };
}

export interface StanceOut {
  issue: IssueId;
  value: number;
  basis: "votes";
  derivedFrom: string[];
}

/** stance(issue) = mean over that issue's cast votes of direction * (Yea ? +1 : -1). */
export function deriveStances(votes: VoteOut[]): StanceOut[] {
  const byIssue = new Map<IssueId, VoteOut[]>();
  for (const v of votes) {
    if (v.position === "NotVoting") continue;
    byIssue.set(v.issue, [...(byIssue.get(v.issue) ?? []), v]);
  }
  return [...byIssue.entries()].map(([issue, cast]) => ({
    issue,
    value: round4(
      cast.reduce((sum, v) => sum + v.direction * (v.position === "Yea" ? 1 : -1), 0) / cast.length,
    ),
    basis: "votes",
    derivedFrom: cast.map((v) => v.billId),
  }));
}

export function attendance(votes: VoteOut[]): { cast: number; total: number } {
  return { cast: votes.filter((v) => v.position !== "NotVoting").length, total: votes.length };
}

// ---------- SF Ethics: measure committees ----------

export interface CommitteeTotals {
  /** Form 460 line 5: monetary + loans + non-monetary contributions, all years. */
  totalContributions: number;
  /** Form 460 line 1: monetary contributions only, all years. */
  monetaryContributions: number;
  /** End of the latest reporting period covered. */
  asOf: string | null;
  periods: number;
  /** Calendar years where summed period amounts disagree with the filer's own year-to-date. */
  inconsistentYears: string[];
}

const num = (s: string | undefined) => Number(s) || 0;

/**
 * Lifetime totals for a committee from its Form 460 summaries. Column B is the filer's own
 * calendar-year-to-date figure, so the total is the latest column B of each year, added
 * across years. Summing column A (this period) instead would double-count contributions a
 * filer reports in two overlapping periods; that sum is kept only as a cross-check.
 */
export function committeeTotals(rows: SummaryRow[]): CommitteeTotals {
  // One row per reporting period: the most recently filed version wins (amendments).
  const byPeriod = new Map<string, SummaryRow>();
  for (const r of rows) {
    if (r.form_type !== "FPPC460") continue;
    const key = `${r.start_date}|${r.end_date}`;
    const prev = byPeriod.get(key);
    if (!prev || r.filing_date > prev.filing_date) byPeriod.set(key, r);
  }
  const periods = [...byPeriod.values()].sort(
    (a, b) => a.end_date.localeCompare(b.end_date) || a.start_date.localeCompare(b.start_date),
  );

  const periodSum = new Map<string, number>();
  const yearToDate = new Map<string, { total: number; monetary: number }>();
  for (const p of periods) {
    const year = p.end_date.slice(0, 4);
    periodSum.set(year, (periodSum.get(year) ?? 0) + num(p.line_5_col_a));
    // Periods are sorted, so each year ends up with its latest year-to-date.
    yearToDate.set(year, { total: num(p.line_5_col_b), monetary: num(p.line_1_col_b) });
  }
  const years = [...yearToDate.values()];

  return {
    totalContributions: round2(years.reduce((s, y) => s + y.total, 0)),
    monetaryContributions: round2(years.reduce((s, y) => s + y.monetary, 0)),
    asOf: periods.at(-1)?.end_date.slice(0, 10) ?? null,
    periods: periods.length,
    inconsistentYears: [...periodSum.keys()].filter(
      (y) => Math.abs(periodSum.get(y)! - yearToDate.get(y)!.total) > 1,
    ),
  };
}

export function topContributors(
  rows: TransactionRow[],
  topN = 10,
): { name: string; amount: number }[] {
  const byName = new Map<string, { name: string; amount: number }>();
  // A filer can report one transaction in two overlapping periods: count it once.
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.transaction_id) {
      if (seen.has(r.transaction_id)) continue;
      seen.add(r.transaction_id);
    }
    const name = [r.transaction_first_name, r.transaction_last_name]
      .map((s) => s?.trim())
      .filter(Boolean)
      .join(" ");
    if (!name) continue;
    const key = name.toUpperCase();
    const d = byName.get(key) ?? { name, amount: 0 };
    d.amount += num(r.calculated_amount);
    byName.set(key, d);
  }
  return [...byName.entries()]
    .sort(([ka, a], [kb, b]) => b.amount - a.amount || ka.localeCompare(kb))
    .slice(0, topN)
    .map(([, d]) => ({ name: d.name, amount: round2(d.amount) }));
}
