// OpenFEC client (https://api.open.fec.gov/developers/). FEC_API_KEY is an api.data.gov key;
// without it we fall back to DEMO_KEY, which is rate-limited to a few dozen calls per hour and
// is only enough for candidate totals, not for paging a committee's itemized receipts.

import { fetchJson } from "../http";

const BASE = "https://api.open.fec.gov/v1";

export function hasFecKey(): boolean {
  return Boolean(process.env.FEC_API_KEY);
}

function url(pathname: string, params: Record<string, string | string[]>): string {
  const u = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(params)) {
    for (const item of Array.isArray(v) ? v : [v]) u.searchParams.append(k, item);
  }
  u.searchParams.set("api_key", process.env.FEC_API_KEY || "DEMO_KEY");
  return u.toString();
}

interface Page<T> {
  results: T[];
  pagination: {
    count?: number;
    pages?: number;
    last_indexes?: Record<string, string> | null;
  };
}

export interface CandidateTotals {
  candidate_id: string;
  name: string;
  cycle: number;
  receipts: number;
  coverage_end_date: string | null;
}

/** Cycle totals for many candidates in one call. Candidates with no filings are absent. */
export async function getCandidateTotals(
  candidateIds: string[],
  cycle: number,
): Promise<CandidateTotals[]> {
  const page = await fetchJson<Page<CandidateTotals>>(
    url("/candidates/totals/", {
      candidate_id: candidateIds,
      cycle: String(cycle),
      election_full: "false",
      per_page: "100",
    }),
  );
  return page.results;
}

export interface ScheduleARow {
  sub_id: string;
  contributor_name: string | null;
  contributor_employer: string | null;
  contributor_occupation: string | null;
  contribution_receipt_amount: number | null;
}

/** Every itemized individual contribution to a committee in a cycle (keyset pagination). */
export async function getIndividualContributions(
  committeeId: string,
  cycle: number,
): Promise<{ rows: ScheduleARow[]; expectedCount: number }> {
  const rows: ScheduleARow[] = [];
  let expectedCount = 0;
  let cursor: Record<string, string> = {};
  for (;;) {
    const page = await fetchJson<Page<ScheduleARow>>(
      url("/schedules/schedule_a/", {
        committee_id: committeeId,
        two_year_transaction_period: String(cycle),
        is_individual: "true",
        per_page: "100",
        sort: "-contribution_receipt_amount",
        ...cursor,
      }),
      { minIntervalMs: 150 },
    );
    expectedCount = page.pagination.count ?? expectedCount;
    if (page.results.length === 0) break;
    rows.push(...page.results);
    const last = page.pagination.last_indexes;
    if (!last?.last_index) break;
    cursor = last;
  }
  return { rows, expectedCount };
}

export interface FecFiling {
  form_type: string;
  report_type: string;
  report_year: number;
  amendment_indicator: string;
  receipt_date: string;
  coverage_end_date: string | null;
}

export async function getCommitteeReports(committeeId: string): Promise<FecFiling[]> {
  const page = await fetchJson<Page<FecFiling>>(
    url(`/committee/${committeeId}/filings/`, { form_type: "F3", per_page: "100" }),
  );
  return page.results;
}
