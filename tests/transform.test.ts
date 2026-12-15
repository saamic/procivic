import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { CANDIDATES } from "../ingest/registry";
import { billCachePath, type OpenStatesBill } from "../ingest/sources/openstates";
import type { ScheduleARow, FecFiling } from "../ingest/sources/fec";
import type { SummaryRow, TransactionRow } from "../ingest/sources/sfethics";
import {
  aggregateDonors,
  buildVote,
  committeeTotals,
  deriveStances,
  filingTimeliness,
  findMemberVote,
  topContributors,
  type VoteOut,
} from "../ingest/transform";

const raw = (name: string) => JSON.parse(fs.readFileSync(`data/raw/${name}.json`, "utf8"));

describe("aggregateDonors", () => {
  // 300 recorded OpenFEC Schedule A rows from the June 2026 ingest.
  const rows: ScheduleARow[] = ["fec_sched_a_p1", "fec_sched_a_p2", "fec_sched_a_p3"].flatMap((f) => raw(f).results);

  it("totals every row and ranks donors by their combined gifts", () => {
    const out = aggregateDonors(rows);
    const sum = rows.reduce((s, r) => s + (r.contribution_receipt_amount ?? 0), 0);
    expect(out.itemizedIndividualTxns).toBe(300);
    expect(out.itemizedIndividualTotal).toBeCloseTo(sum, 2);
    expect(out.topDonors).toHaveLength(15);
    const amounts = out.topDonors.map((d) => d.amount);
    expect(amounts).toEqual([...amounts].sort((x, y) => y - x));
    expect(out.disclosure.total).toBe(300);
  });

  it("merges a donor's gifts and labels fundraising conduits", () => {
    const r = (sub_id: string, name: string, amount: number, employer: string | null = null): ScheduleARow => ({
      sub_id, contributor_name: name, contributor_employer: employer, contributor_occupation: employer && "ENGINEER",
      contribution_receipt_amount: amount,
    });
    const out = aggregateDonors([r("1", "DOE, JANE", 500, "ACME"), r("2", "Doe, Jane", 250), r("3", "ACTBLUE", 40), r("4", "ACTBLUE", 60)]);
    expect(out.topDonors).toEqual([
      { name: "DOE, JANE", amount: 750, employer: "ACME", kind: "donor" },
      { name: "ActBlue (grassroots conduit)", amount: 100, employer: "Earmarked small-dollar donations (2 contributions)", kind: "committee" },
    ]);
    expect(out.uniqueDonors).toBe(2);
    expect(out.disclosure).toEqual({ bothEmployerAndOccupation: 1, total: 4 });
  });

  it("counts a row once even if a page is served twice", () => {
    expect(aggregateDonors([...rows, ...rows.slice(0, 100)])).toEqual(aggregateDonors(rows));
  });

  it("is independent of row order", () => {
    expect(aggregateDonors([...rows].reverse()).topDonors).toEqual(aggregateDonors(rows).topDonors);
  });
});

describe("filingTimeliness", () => {
  const f = (report_type: string, report_year: number, receipt_date: string, extra: Partial<FecFiling> = {}): FecFiling => ({
    form_type: "F3", amendment_indicator: "N", coverage_end_date: null, report_type, report_year, receipt_date, ...extra,
  });

  it("applies each quarterly deadline, with year-end due the following January", () => {
    expect(
      filingTimeliness([
        f("Q1", 2026, "2026-04-15T00:00:00"),
        f("Q2", 2025, "2025-07-16T00:00:00"),
        f("YE", 2025, "2026-01-31T00:00:00"),
      ]),
    ).toEqual({ onTime: 2, total: 3 });
  });

  it("ignores amendments and election-specific reports", () => {
    expect(
      filingTimeliness([
        f("Q1", 2026, "2026-09-01T00:00:00", { amendment_indicator: "A" }),
        f("12P", 2026, "2026-09-01T00:00:00"),
      ]),
    ).toEqual({ onTime: 0, total: 0 });
  });
});

describe("votes and stances", () => {
  const spec = CANDIDATES[0];
  const { personId, bills } = spec.openStates;
  const cached = (b: (typeof bills)[number]): OpenStatesBill =>
    JSON.parse(fs.readFileSync(billCachePath(b.session, b.identifier), "utf8")).results[0];

  it("finds the member's Senate floor vote on every registered bill in the cache", () => {
    for (const b of bills) {
      const vote = buildVote(b, cached(b), personId);
      expect(vote.position, b.identifier).toBe("Yea");
      expect(vote.sourceUrl).toMatch(/^https:\/\/openstates\.org\//);
    }
  });

  it("prefers the member's own chamber and a passage motion over other roll calls", () => {
    const roll = (classification: string, motion: string[], start_date: string, option: string) => ({
      motion_classification: motion,
      start_date,
      organization: { classification },
      votes: [{ option, voter: { id: "p1" } }],
    });
    const bill = {
      identifier: "SB 1", title: "t", openstates_url: "https://openstates.org/x",
      votes: [
        roll("upper", [], "2024-01-01", "no"),
        roll("upper", ["passage"], "2024-02-01", "yes"),
        roll("lower", ["passage"], "2024-03-01", "no"),
      ],
    } as unknown as OpenStatesBill;
    expect(findMemberVote(bill, "p1", "upper")).toEqual({ option: "yes", date: "2024-02-01" });
    expect(findMemberVote(bill, "nobody", "upper")).toBeNull();
  });

  it("averages direction-adjusted votes per issue and skips absences", () => {
    const v = (billId: string, position: VoteOut["position"], direction: 1 | -1): VoteOut => ({
      issue: "housing", billId, title: "", position, direction, sourceUrl: "https://x",
    });
    const [stance] = deriveStances([v("A", "Yea", 1), v("B", "Nay", 1), v("C", "Nay", -1), v("D", "NotVoting", 1)]);
    expect(stance).toEqual({ issue: "housing", value: 0.3333, basis: "votes", derivedFrom: ["A", "B", "C"] });
    expect(deriveStances([v("D", "NotVoting", 1)])).toEqual([]);
  });
});

describe("committeeTotals", () => {
  const row = (start: string, end: string, filed: string, a: number, ytd: number): SummaryRow => ({
    form_type: "FPPC460", start_date: start, end_date: end, filing_date: filed,
    line_1_col_a: String(a), line_1_col_b: String(ytd), line_5_col_a: String(a), line_5_col_b: String(ytd),
  });

  it("sums period amounts across calendar years, where year-to-date resets", () => {
    const out = committeeTotals([
      row("2025-01-01", "2025-12-31", "2026-01-20", 525000, 525000),
      row("2026-01-01", "2026-04-18", "2026-05-11", 3048228.96, 3048228.96),
      row("2026-04-19", "2026-05-27", "2026-08-17", 3026780.09, 6075009.05),
    ]);
    expect(out.totalContributions).toBe(6600009.05);
    expect(out.asOf).toBe("2026-05-27");
    expect(out.inconsistentYears).toEqual([]);
  });

  it("uses the latest filed version of an amended period", () => {
    const out = committeeTotals([
      row("2026-01-01", "2026-04-18", "2026-04-23", 100, 100),
      row("2026-01-01", "2026-04-18", "2026-05-21", 250, 250),
    ]);
    expect(out).toMatchObject({ totalContributions: 250, periods: 1 });
  });

  it("flags a year whose periods disagree with the filer's own year-to-date", () => {
    // Recorded Form 460 summaries for "No Lifetime Ban" as of June 2026: consistent then.
    expect(committeeTotals(raw("sf_ethics_propb_no_summary")).inconsistentYears).toEqual([]);
    // Since then it reported $4,000 in two overlapping periods; its year-to-date counts it once.
    const out = committeeTotals([
      row("2026-01-01", "2026-05-16", "2026-05-21", 20350, 20350),
      row("2026-05-17", "2026-05-27", "2026-05-29", 18500, 38850),
      row("2026-05-27", "2026-06-30", "2026-07-03", 4000.37, 38850.42),
    ]);
    expect(out.inconsistentYears).toEqual(["2026"]);
    expect(out.totalContributions).toBe(38850.42);
  });
});

describe("topContributors", () => {
  it("merges repeat gifts from one contributor, ignoring case", () => {
    const rows: TransactionRow[] = [
      { form_type: "A", calculated_amount: "100", transaction_last_name: "Acme PAC" },
      { form_type: "C", calculated_amount: "50.5", transaction_last_name: "ACME PAC" },
      { form_type: "A", calculated_amount: "120", transaction_first_name: "Ann", transaction_last_name: "Lee" },
      { form_type: "A", calculated_amount: "999" },
      { form_type: "C", calculated_amount: "50.5", transaction_last_name: "Acme PAC", transaction_id: "t1" },
      { form_type: "C", calculated_amount: "50.5", transaction_last_name: "Acme PAC", transaction_id: "t1" },
    ];
    expect(topContributors(rows)).toEqual([
      { name: "Acme PAC", amount: 201 },
      { name: "Ann Lee", amount: 120 },
    ]);
    // "t1" was reported in two overlapping periods and is counted once.
  });
});
