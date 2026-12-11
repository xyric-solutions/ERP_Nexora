import { describe, expect, it, vi } from "vitest";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { answerAssetQuestion, isAssetQuestion } from "../../server/api/src/modules/assistant/asset-questions.js";
import type { AssistantSources } from "../../server/api/src/modules/assistant/records.js";
import { readAssistantReport } from "../../server/api/src/modules/assistant/report-answers.js";

/**
 * Phase FA (FA1): fixed-asset questions. One asset's value, schedule and history (D8: NBV and
 * assignment); the register of assets in service only, by group (D8); what is due; depreciation
 * runs and a month's depreciation; lifecycle events with a disposal's gain or loss; what waits for
 * approval; register vs ledger; categories and policies; leases not live. Rule-based: no Gemini.
 */
const company = "company-a";
const actor = (permissions = ["assets.asset.read"]) =>
  ({
    tenantId: "tenant-a",
    actor: { tenantId: "tenant-a", userId: "user-a", displayName: "User A", permissions },
  }) as unknown as BankingActorContext;

const category = {
  id: "cat-veh",
  code: "FAC-003",
  name: "Delivery Vehicles",
  active: true,
  method: "straight_line",
  useful_life_months: 48,
  annual_rate_percent: 0,
  residual_percent: 0,
  convention: "full_month",
  numbering_prefix: "FA",
  capitalization_threshold: "0",
  asset_account_id: "acc-veh",
};
const asset = (code: string, status: string, overrides: Record<string, unknown> = {}) => ({
  id: `id-${code}`,
  code,
  status,
  category_id: "cat-veh",
  category_name: "Delivery Vehicles",
  category,
  base_currency: "PKR",
  decimal_places: 2,
  cost: "264000.00",
  residual_value: "0.00",
  accumulated_depreciation: "55000.00",
  impairment: "0.00",
  net_book_value: "209000.00",
  useful_life_months: 48,
  method: "straight_line",
  annual_rate_percent: 0,
  in_service_date: "2026-01-01",
  depreciation_start: "2026-02-01",
  last_depreciation_end: "2026-11-30",
  acquisition_date: "2026-01-01",
  assignment: { custodian_id: "emp-1", department_id: null, branch_id: null, location_id: "loc-1", project_id: null },
  details: { name: "Loader Rickshaw", verification_due: null, warranty_end: null },
  supplier_name: "Falcon Motors",
  purchase_reference: null,
  version: 3,
  ...overrides,
});
const event = (code: string, type: string, state: string, overrides: Record<string, unknown> = {}) => ({
  id: `ev-${code}`,
  code,
  asset_id: "id-FA-056",
  asset_code: "FA-056",
  type,
  date: "2026-11-30",
  state,
  input: { type, reason: "End of service.", kind: "scrap", proceeds: "0" },
  preview: {
    cost: "0",
    accumulated_depreciation: "0",
    impairment: "0",
    carrying: "19200.00",
    amount: "0",
    gain: "-19200.00",
    lines: [],
  },
  journal_reference: state === "posted" ? "JE-1" : null,
  ...overrides,
});
const run = (code: string, start: string, end: string, state: string, total: string) => ({
  id: `run-${code}`,
  code,
  start,
  end,
  state,
  total,
  journal_reference: state === "posted" ? `JE-${code}` : null,
  reversal_journal_reference: null,
  details: [
    { code: "FA-001", amount: total, opening_carrying: "214500", closing_carrying: "209000", skip_reason: null },
    { code: "FA-121", amount: "0", opening_carrying: "0", closing_carrying: "0", skip_reason: "Not in service." },
  ],
});

function sources(options: { events?: unknown[]; runs?: unknown[]; assets?: unknown[] } = {}) {
  const assets = options.assets ?? [asset("FA-001", "active"), asset("FA-121", "draft")];
  const events = options.events ?? [
    event("FAE-001", "disposal", "posted"),
    event("FAE-011", "maintenance", "draft", {
      asset_id: "id-FA-001",
      asset_code: "FA-001",
      input: {
        type: "maintenance",
        maintenance_type: "Capital improvement",
        treatment: "capital_improvement",
        cost: "80000",
        reason: "New engine.",
      },
      preview: { carrying: "209000", amount: "80000", gain: "0", lines: [] },
    }),
  ];
  const runs = options.runs ?? [
    run("DEP-140", "2026-11-01", "2026-11-30", "posted", "5500.00"),
    run("DEP-139", "2026-11-01", "2026-11-30", "posted", "4500.00"),
    run("DEP-120", "2026-10-01", "2026-10-31", "posted", "9000.00"),
  ];
  const workspace = vi.fn(async (_context: unknown, query: Record<string, unknown>) => {
    const filtered = (assets as ReturnType<typeof asset>[]).filter(
      (entry) =>
        (!query.search || entry.code.toLowerCase().includes(String(query.search).toLowerCase())) &&
        (!query.status || entry.status === query.status),
    );
    const offset = Number(query.offset ?? 0);
    return {
      assets: { items: filtered, total: filtered.length, next_offset: null },
      events: offset
        ? []
        : (events as ReturnType<typeof event>[]).filter(
            (entry) =>
              (!query.event_type || entry.type === query.event_type) &&
              (!query.event_from || entry.date >= String(query.event_from)) &&
              (!query.event_to || entry.date <= String(query.event_to)),
          ),
      runs: offset ? [] : runs,
    };
  });
  const detail = vi.fn(async (_context: unknown, _company: string, id: string) => {
    const found = (assets as ReturnType<typeof asset>[]).find((entry) => entry.id === id)!;
    return {
      asset: found,
      valuation: {
        unposted_accrual: "1500.00",
        projected_net_book_value: "207500.00",
        remaining_life_days: 1150,
        useful_life_end: "2030-01-31",
      },
      events: (events as ReturnType<typeof event>[]).filter((entry) => entry.asset_id === id),
      schedule: {
        rows: [
          {
            start: "2026-11-01",
            end: "2026-11-30",
            amount: "5500",
            accumulated_depreciation: "55000",
            net_book_value: "209000",
            posted: true,
          },
          {
            start: "2026-12-01",
            end: "2026-12-31",
            amount: "5500",
            accumulated_depreciation: "60500",
            net_book_value: "203500",
            posted: false,
          },
          {
            start: "2027-01-01",
            end: "2027-01-31",
            amount: "5500",
            accumulated_depreciation: "66000",
            net_book_value: "198000",
            posted: false,
          },
        ],
      },
    };
  });
  const options_ = vi.fn(async () => ({
    base_currency: "PKR",
    company_policy: null,
    categories: [
      category,
      { ...category, id: "cat-fur", code: "FAC-002", name: "Furniture and Fixtures", useful_life_months: 60 },
    ],
    locations: [{ id: "loc-1", code: "LOC-1", name: "Lahore Depot" }],
    departments: [],
    branches: [],
    projects: [],
    employees: [{ id: "emp-1", code: "EMP-1", name: "Driver One" }],
  }));
  const postedLines = vi.fn(async () => ({
    items: [{ account_id: "acc-veh", reference: "BP-2026-00000322", available: "80000.00" }],
  }));
  const assistantRegister = vi.fn(async (_context: unknown, _company: string, request: Record<string, unknown>) => ({
    currencies: [
      {
        currency: "PKR",
        count: 110,
        cost: "16597200.00",
        accumulated_depreciation: "2905900.00",
        impairment: "0.00",
        net_book_value: "13691300.00",
      },
    ],
    pending: [{ currency: "PKR", status: "draft", count: 1, cost: "350000.00" }],
    groups:
      request.group === "category"
        ? [
            {
              id: "cat-fur",
              label: "Furniture and Fixtures",
              currency: "PKR",
              count: 29,
              cost: "5658000.00",
              accumulated_depreciation: "717900.00",
              impairment: "0.00",
              net_book_value: "4940100.00",
            },
            {
              id: "cat-veh",
              label: "Delivery Vehicles",
              currency: "PKR",
              count: 81,
              cost: "10939200.00",
              accumulated_depreciation: "2188000.00",
              impairment: "0.00",
              net_book_value: "8751200.00",
            },
          ]
        : request.group
          ? [
              {
                id: "unassigned",
                label: "Unassigned",
                currency: "PKR",
                count: 110,
                cost: "16597200.00",
                accumulated_depreciation: "2905900.00",
                impairment: "0.00",
                net_book_value: "13691300.00",
              },
            ]
          : [],
    top: [
      {
        id: "id-FA-066",
        code: "FA-066",
        name: "Display Rack",
        currency: "PKR",
        cost: "354000.00",
        net_book_value: "342200.00",
      },
    ],
  }));
  const assistantDue = vi.fn(async (_context: unknown, _company: string, kind: string) =>
    kind === "depreciation"
      ? {
          total: 110,
          items: [
            { id: "id-FA-001", code: "FA-001", name: "Loader Rickshaw", date: "2026-11-30", detail: "2026-02-01" },
          ],
        }
      : { total: 0, items: [] },
  );
  const dashboard = vi.fn(async () => ({
    reconciliation: [
      {
        account_id: "acc-veh",
        account_name: "Vehicles",
        role: "asset",
        register_balance: "6090800",
        gl_balance: "6170800",
        difference: "80000",
      },
      {
        account_id: "acc-acc",
        account_name: "Accumulated Depreciation Vehicles",
        role: "accumulated",
        register_balance: "-897500",
        gl_balance: "-897500",
        difference: "0",
      },
    ],
  }));
  const registerValue = vi.fn(async () => []);
  return {
    sources: {
      assets: { workspace, detail, repository: { options: options_, sources: postedLines } },
      assetReports: { registerValue, dashboard, assistantRegister, assistantDue },
      clock: { read: async () => ({ today: "2026-12-09" }) },
    } as unknown as AssistantSources,
    workspace,
    detail,
    assistantRegister,
    registerValue,
  };
}
const ask = (question: string, s = sources().sources, context = actor()) =>
  answerAssetQuestion(s, context, company, question);
const said = (answer: Awaited<ReturnType<typeof ask>>) =>
  answer && "summary" in answer ? answer.summary : answer && "message" in answer ? answer.message : "";

describe("asset questions: what is recognised", () => {
  it("claims fixed-asset questions and leaves the rest to other modules", () => {
    for (const question of [
      "FA-001",
      "net book value of FA-001",
      "depreciation schedule of FA-001",
      "fixed asset register",
      "fixed assets by category",
      "net book value by location",
      "value of our fixed assets",
      "top 5 assets by value",
      "assets due for verification",
      "warranties expiring",
      "assets not depreciated yet",
      "depreciation runs",
      "latest depreciation run",
      "DEP-140",
      "depreciation for November 2026",
      "was November 2026 depreciated",
      "asset disposals",
      "assets disposed this year",
      "gain or loss on asset disposals",
      "pending asset events",
      "FAE-011",
      "what's waiting for approval in fixed assets",
      "does the asset register agree with the general ledger",
      "asset categories",
      "useful life of furniture",
      "lease register",
    ])
      expect(isAssetQuestion(question), question).toBe(true);
    for (const question of [
      "stock transfers",
      "bank transfers this month",
      "fleet maintenance",
      "balance of accumulated depreciation",
      "how many fixed assets",
      "list fixed assets",
      "asset returns",
      "refunds owed for returned assets",
      "submit asset FA-121",
      "dispose of FA-001",
      "transfer FA-001 to Lahore",
      "run depreciation for December 2026",
      "please list my payments",
      "bank payment BP-2026-00000322",
    ])
      expect(isAssetQuestion(question), question).toBe(false);
  });
});

describe("asset questions: answers", () => {
  it("one asset: value, accrual to today, life left, assignment and what is pending (D8)", async () => {
    const text = said(await ask("net book value of FA-001"));
    expect(text).toContain("FA-001 Loader Rickshaw (Delivery Vehicles) is in service since 1 Jan 2026");
    expect(text).toContain("net book value PKR 209,000, with depreciation posted to 30 Nov 2026");
    expect(text).toContain(
      "a further PKR 1,500 has accrued but isn't posted yet, so its book value today is PKR 207,500",
    );
    expect(text).toContain("location Lahore Depot and custodian Driver One");
    expect(text).toContain("Not posted yet: FAE-011 maintenance (draft)");
  });

  it("an asset not found, and a draft's next step", async () => {
    expect(said(await ask("asset FA-999"))).toContain("I couldn't find a fixed asset FA-999");
    expect(said(await ask("FA-121"))).toContain('ask "submit asset FA-121"');
  });

  it("an asset's schedule shows only periods still to post", async () => {
    const answer = await ask("depreciation schedule of FA-001");
    expect(said(answer)).toContain("2 periods of depreciation still to post, PKR 11,000 in all, ending on 31 Jan 2027");
    expect(answer && "table" in answer && answer.table?.rows.map((row) => row[0])).toEqual([
      "1 Dec 2026 – 31 Dec 2026",
      "1 Jan 2027 – 31 Jan 2027",
    ]);
  });

  it("the register counts assets in service only, with drafts said apart (D8)", async () => {
    const answer = await ask("fixed assets by category");
    expect(said(answer)).toContain("In service: 110 assets costing PKR 16,597,200");
    expect(said(answer)).toContain("net book value PKR 13,691,300");
    expect(said(answer)).toContain("Not in service yet, and not counted: 1 draft asset costing PKR 350,000");
    const table = answer && "table" in answer ? answer.table : undefined;
    expect(table?.rows[0]).toEqual(["Furniture and Fixtures", "29", "5,658,000", "717,900", "4,940,100"]);
    expect(table?.total).toEqual(["Total", "110", "16,597,200", "2,905,900", "13,691,300"]);
    expect(said(await ask("net book value by location"))).toContain("No asset in service has a location assigned yet");
  });

  it("the old value report reads the in-service register too (D8)", async () => {
    const { sources: s, registerValue } = sources();
    const report = await readAssistantReport(
      s,
      actor(),
      company,
      { kind: "report", report: "fixed-asset-value" } as never,
      20,
    );
    expect(report?.summary).toContain("The net book value of fixed assets in service is PKR 13691300.00 on 110 assets");
    expect(report?.summary).toContain("1 asset isn't in service yet (draft, submitted or approved) and isn't counted");
    expect(registerValue).not.toHaveBeenCalled();
  });

  it("assets due for depreciation, and nothing due", async () => {
    expect(said(await ask("assets not depreciated yet"))).toContain(
      "110 assets in service are not depreciated for Dec 2026 yet",
    );
    expect(said(await ask("assets due for verification"))).toBe(
      "No asset in service is due for physical verification.",
    );
  });

  it("depreciation runs: one by code with its skipped assets, a month, the latest", async () => {
    const one = said(await ask("DEP-140"));
    expect(one).toContain("DEP-140 depreciates Nov 2026 (1 Nov 2026 to 30 Nov 2026): PKR 5,500 for 1 asset");
    expect(one).toContain("1 asset was skipped: FA-121 (Not in service.)");
    expect(said(await ask("depreciation for November 2026"))).toContain(
      "Depreciation posted for Nov 2026: PKR 10,000 in 2 runs",
    );
    expect(said(await ask("latest depreciation run"))).toContain(
      "The latest depreciation is for Nov 2026: 2 runs, all posted",
    );
    expect(said(await ask("draft depreciation runs"))).toBe("There are no draft depreciation runs in this company.");
  });

  it("disposals with their gain or loss; one event by code", async () => {
    expect(said(await ask("asset disposals"))).toContain(
      "Posted disposals: carrying amount PKR 19,200, proceeds PKR 0, net loss PKR 19,200",
    );
    const one = said(await ask("FAE-011"));
    expect(one).toContain("FAE-011 is a maintenance of FA-001 Loader Rickshaw dated 30 Nov 2026");
    expect(one).toContain("submit asset event FAE-011");
    expect(said(await ask("pending asset events"))).toBe("There are no asset events waiting for approval.");
  });

  it("what is waiting: drafts said apart from approvals", async () => {
    const s = sources({ assets: [asset("FA-121", "draft"), asset("FA-122", "submitted")] }).sources;
    const text = said(await ask("what's waiting for approval in fixed assets", s));
    expect(text).toContain("Waiting for approval: 1 asset.");
    expect(text).toContain("the maker never approves their own");
    expect(text).toContain("Drafts not submitted yet: 1 asset and 1 event.");
  });

  it("register vs ledger names the posted amount not registered yet", async () => {
    const answer = await ask("does the asset register agree with the general ledger");
    expect(said(answer)).toContain("differ on 1 account: Vehicles (cost) by PKR 80,000");
    expect(said(answer)).toContain("PKR 80,000 posted to Vehicles on BP-2026-00000322 is not registered");
  });

  it("categories and one category's policy", async () => {
    expect(said(await ask("asset categories"))).toContain(
      "2 asset categories. There is no company-wide depreciation policy",
    );
    expect(said(await ask("useful life of furniture"))).toContain(
      "Furniture and Fixtures (FAC-002) is active: depreciated straight line over 60 months",
    );
  });

  it("leases are said to be not available; reading needs assets.asset.read", async () => {
    expect(said(await ask("lease register"))).toContain("Leases aren't available in Nexora yet");
    expect(said(await ask("fixed asset register", sources().sources, actor([])))).toContain(
      "Fixed assets are read with assets.asset.read",
    );
  });
});
