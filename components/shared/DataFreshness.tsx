import { formatDay, getFreshness } from "@/lib/freshness";

/** One line under a profile: when each source behind this page was last checked. */
export function DataFreshness({ entity }: { entity: string }) {
  const sources = getFreshness(entity);
  if (sources.length === 0) return null;
  return (
    <p className="px-1 text-xs leading-relaxed text-muted-foreground">
      Data last checked:{" "}
      {sources.map(({ label, stamp }, i) => (
        <span key={label}>
          {i > 0 && " · "}
          {label} {formatDay(stamp.checkedAt)}
          {stamp.asOf ? ` (filings through ${formatDay(stamp.asOf)})` : ""}
        </span>
      ))}
    </p>
  );
}
