import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { staleEntries } from "../ingest/store";
import {
  guardCandidate,
  guardMeasure,
  guardRace,
  validateCandidate,
  validateMeasure,
  validateRace,
  type Json,
} from "../ingest/validate";

const load = (dir: string): [string, Json][] =>
  fs.readdirSync(path.join("data", dir)).map((f) => [f, JSON.parse(fs.readFileSync(path.join("data", dir, f), "utf8"))]);
const wiener = (): Json => structuredClone(load("candidates").find(([f]) => f === "scott-wiener.json")![1]);

describe("published data", () => {
  it.each(load("candidates"))("candidate %s is valid", (_f, j) => expect(validateCandidate(j)).toEqual([]));
  it.each(load("measures"))("measure %s is valid", (_f, j) => expect(validateMeasure(j)).toEqual([]));
  it.each(load("races"))("race %s is valid", (_f, j) => expect(validateRace(j)).toEqual([]));
});

describe("validateCandidate", () => {
  it("rejects a stance that its cited votes do not produce", () => {
    const c = wiener();
    c.stances[0].value = -1;
    expect(validateCandidate(c).join()).toMatch(/stance housing: value -1 != 1/);
  });

  it("rejects a vote-based stance whose vote was removed", () => {
    const c = wiener();
    c.votes = c.votes.filter((v: Json) => v.issue !== "climate");
    expect(validateCandidate(c).join()).toMatch(/stance climate: no cast vote/);
  });

  it("rejects non-https sources and negative money", () => {
    const c = wiener();
    c.funding.total = -5;
    c.votes[0].sourceUrl = "http://example.com";
    const errors = validateCandidate(c).join();
    expect(errors).toMatch(/funding.total/);
    expect(errors).toMatch(/sourceUrl is not an https URL/);
  });
});

describe("guards", () => {
  it("blocks a funding total that falls or explodes, and allows normal growth", () => {
    const before = { funding: { total: 1000 } };
    expect(guardCandidate(before, { funding: { total: 1200 } })).toEqual([]);
    expect(guardCandidate(before, { funding: { total: 995 } })).toEqual([]);
    expect(guardCandidate(before, { funding: { total: 900 } })).toHaveLength(1);
    expect(guardCandidate(before, { funding: { total: 5000 } })).toHaveLength(1);
  });

  it("blocks lost votes", () => {
    expect(guardCandidate({ votes: [1, 2] }, { votes: [1] })).toEqual(["votes were lost"]);
  });

  it("compares measure committees by filer, not by position", () => {
    const m = (amount: number, asOf: string) => ({ funding: { asOf, support: [{ filerNid: "1", amount }], oppose: [] } });
    expect(guardMeasure(m(100, "2026-05-01"), m(110, "2026-06-01"))).toEqual([]);
    expect(guardMeasure(m(100, "2026-05-01"), m(50, "2026-04-01"))).toHaveLength(2);
  });

  it("blocks a race candidate whose FEC totals vanish", () => {
    const before = { candidates: [{ slug: "a", funding: { total: 10 } }, { slug: "b" }] };
    expect(guardRace(before, { candidates: [{ slug: "a" }, { slug: "b" }] })).toHaveLength(1);
    expect(guardRace(before, { candidates: [{ slug: "a", funding: { total: 12 } }] })).toEqual(["candidates were lost"]);
  });
});

describe("staleEntries", () => {
  it("reports sources not checked within the window", () => {
    const f = { entities: { "race:x": { fec: { checkedAt: "2026-12-01" } }, "race:y": { fec: { checkedAt: "2026-12-13" } } } };
    expect(staleEntries(f, 3, new Date("2026-12-14T12:00:00Z"))).toEqual(["race:x / fec: last checked 2026-12-01"]);
  });
});
