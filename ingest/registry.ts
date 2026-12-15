// The ingest registry: every entity the pipeline refreshes, with the source IDs it needs.
// This file is the INPUT to the data engine. To cover a new candidate, bill, or committee,
// add it here and run `npm run ingest`; never edit the derived numbers in /data by hand.
//
// Race candidates and their FEC candidate IDs live in data/races/*.json (the race file is
// the curated roster); the ingest only refreshes each candidate's funding total there.

import type { IssueId } from "../config/issues";

export interface BillSpec {
  issue: IssueId;
  session: string;
  identifier: string;
  /** +1 if a YES vote moves toward the issue's positive pole (config/issues.ts), else -1. */
  direction: 1 | -1;
  /** Why this bill represents the issue. */
  note: string;
}

export interface CandidateSpec {
  slug: string;
  fecCandidateId: string;
  fecCommitteeId: string;
  openStates: {
    personId: string;
    jurisdiction: string;
    /** Sessions that have adjourned for good: their roll calls are final and cached forever. */
    closedSessions: string[];
    bills: BillSpec[];
  };
}

export interface CommitteeSpec {
  /** SF Ethics filer_nid (DataSF Filers dataset). */
  filerNid: string;
  side: "support" | "oppose";
  /** Why this committee is attributed to this side (it is matched by name, not by a field). */
  note?: string;
}

export interface MeasureSpec {
  slug: string;
  committees: CommitteeSpec[];
  /** Qualitative context shown under the funding graph. Must not contain dollar figures. */
  fundingNote?: string;
}

export const FEC_CYCLE = 2026;

export const RACES: { id: string }[] = [{ id: "us-house-ca11" }];

export const CANDIDATES: CandidateSpec[] = [
  {
    slug: "scott-wiener",
    fecCandidateId: "H8CA11116",
    fecCommitteeId: "C00909283",
    openStates: {
      personId: "ocd-person/de84277e-1c23-4036-bd64-b27c310a1c0e",
      jurisdiction: "California",
      closedSessions: ["20232024"],
      bills: [
        { issue: "housing", session: "20232024", identifier: "SB 423", direction: 1,
          note: "Streamlined/by-right multifamily housing approvals. YES = build more housing." },
        { issue: "homelessness_safety", session: "20232024", identifier: "SB 43", direction: 1,
          note: "Expands conservatorship for severe mental illness and substance use. YES = more mandated treatment." },
        { issue: "business_tax", session: "20232024", identifier: "SB 584", direction: 1,
          note: "Short-term-rental tax to fund housing. YES = higher business tax." },
        { issue: "inequality_labor", session: "20232024", identifier: "SB 799", direction: 1,
          note: "Unemployment insurance for striking workers. YES = stronger worker protections." },
        { issue: "city_fiscal", session: "20232024", identifier: "SB 867", direction: 1,
          note: "Places a $10B water/wildfire/climate bond on the ballot. YES = borrow and invest." },
        { issue: "govt_reform", session: "20232024", identifier: "SB 411", direction: 1,
          note: "Brown Act remote participation for neighborhood councils. YES = more public access." },
        { issue: "climate", session: "20232024", identifier: "SB 253", direction: 1,
          note: "Mandatory corporate greenhouse-gas disclosure. YES = aggressive climate action." },
        { issue: "healthcare", session: "20232024", identifier: "SB 770", direction: 1,
          note: "Pursues federal waivers toward unified health-care financing. YES = larger government role." },
        { issue: "immigration", session: "20232024", identifier: "SB 227", direction: 1,
          note: "Unemployment-style benefits for excluded (incl. undocumented) workers. YES = pro-immigrant." },
        { issue: "civil_democracy", session: "20232024", identifier: "SB 362", direction: 1,
          note: "Delete Act: one-stop data-broker deletion. YES = stronger privacy protections." },
      ],
    },
  },
];

export const MEASURES: MeasureSpec[] = [
  {
    slug: "prop-a-earthquake-bond",
    committees: [{ filerNid: "215726436", side: "support" }],
    fundingNote:
      "No committee registered with SF Ethics to oppose Prop A, so no opposition funding is reported. " +
      "(\"No on A, Stop the Engardio Recall\" is an unrelated measure on a different ballot.)",
  },
  {
    slug: "prop-b-term-limits",
    committees: [
      { filerNid: "215271192", side: "support" },
      { filerNid: "215900904", side: "oppose",
        note: "Registered as \"No Lifetime Ban\"; matched to the Prop B opposition by its campaign, not a literal \"No on B\" name." },
    ],
  },
  {
    slug: "prop-c-small-business-tax-cuts",
    committees: [
      { filerNid: "215118470", side: "support",
        note: "Joint \"Yes on C, No on D\" committee; the same money appears as opposition on Prop D." },
    ],
    fundingNote:
      "The supporting committee is a joint \"Yes on C, No on D\" committee, so its total also appears as the " +
      "opposition on Prop D. No committee registered specifically to oppose Prop C.",
  },
  {
    slug: "prop-d-business-tax",
    committees: [
      { filerNid: "214966146", side: "support" },
      { filerNid: "215118470", side: "oppose",
        note: "Joint \"Yes on C, No on D\" committee; the same money appears as support on Prop C." },
    ],
    fundingNote:
      "The opposing committee is a joint \"Yes on C, No on D\" committee, so its total also appears as the " +
      "support on Prop C.",
  },
];
