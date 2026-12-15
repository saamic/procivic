// Typed accessor over data/freshness.json, the ledger the ingest writes on every run:
// when each source was last checked, and the date that source's own data runs through.

import ledger from "@/data/freshness.json";

export interface SourceStamp {
  checkedAt: string;
  asOf?: string | null;
}

const SOURCE_LABELS: Record<string, string> = {
  fec: "FEC totals",
  "fec-itemized": "FEC donor records",
  openstates: "voting record",
  sfethics: "SF Ethics filings",
};

const ENTITIES = (ledger as { entities: Record<string, Record<string, SourceStamp>> }).entities;

export function getFreshness(entity: string): { label: string; stamp: SourceStamp }[] {
  return Object.entries(ENTITIES[entity] ?? {}).map(([source, stamp]) => ({
    label: SOURCE_LABELS[source] ?? source,
    stamp,
  }));
}

export function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}
