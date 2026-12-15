// SF Ethics Commission campaign-finance data on DataSF (Socrata SODA, no key needed).
// Datasets: Filers 4c8t-ngau · Form 460 Summary Totals 9ggq-m8hp · Transactions pitq-e56w.

import { fetchJson } from "../http";

export const DATASF_BASE = "https://data.sf.gov/resource";
const FILERS = "4c8t-ngau";
const SUMMARY = "9ggq-m8hp";
const TRANSACTIONS = "pitq-e56w";
const PAGE_SIZE = 5000;

function url(dataset: string, params: Record<string, string>): string {
  const u = new URL(`${DATASF_BASE}/${dataset}.json`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

/** A public link to the Form 460 summaries of one committee, or of several at once. */
export function summarySourceUrl(...filerNids: string[]): string {
  return filerNids.length === 1
    ? url(SUMMARY, { filer_nid: filerNids[0], form_type: "FPPC460" })
    : url(SUMMARY, {
        $where: `form_type = 'FPPC460' AND filer_nid in (${filerNids.map((n) => `'${n}'`).join(", ")})`,
      });
}

async function getAll<T>(dataset: string, params: Record<string, string>): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const rows = await fetchJson<T[]>(
      url(dataset, { ...params, $limit: String(PAGE_SIZE), $offset: String(offset), $order: ":id" }),
    );
    all.push(...rows);
    if (rows.length < PAGE_SIZE) return all;
  }
}

export interface Filer {
  filer_nid: string;
  fppc_id: string;
  filer_name: string;
  status: string;
}

export async function getFiler(filerNid: string): Promise<Filer | null> {
  const rows = await getAll<Filer>(FILERS, { filer_nid: filerNid });
  return rows[0] ?? null;
}

/** One Form 460 summary page. Column A = this period; column B = calendar year to date. */
export interface SummaryRow {
  form_type: string;
  filing_date: string;
  start_date: string;
  end_date: string;
  line_1_col_a?: string;
  line_1_col_b?: string;
  line_5_col_a?: string;
  line_5_col_b?: string;
}

export async function getForm460Summaries(filerNid: string): Promise<SummaryRow[]> {
  return getAll<SummaryRow>(SUMMARY, { filer_nid: filerNid, form_type: "FPPC460" });
}

export interface TransactionRow {
  form_type: string;
  transaction_id?: string;
  calculated_amount?: string;
  transaction_first_name?: string;
  transaction_last_name?: string;
}

/** Itemized contributions: Schedule A (monetary) and Schedule C (non-monetary). */
export async function getContributions(filerNid: string): Promise<TransactionRow[]> {
  return getAll<TransactionRow>(TRANSACTIONS, {
    filer_nid: filerNid,
    $where: "form_type in ('A','C')",
  });
}
