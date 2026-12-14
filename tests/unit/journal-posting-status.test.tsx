// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalPostingEligibility } from "@nexora/contracts";
import { ApiError } from "../../app/lib/api/generated";

const setup = vi.hoisted(() => ({
  api: { initializeFiscalYear: vi.fn() },
  permissions: [
    "platform.approval.override",
    "platform.fiscal_calendar.create",
    "finance.period.reopen",
    "platform.fiscal_calendar.read",
    "platform.accounting_period.read",
  ],
  impersonation: undefined as { request_id: string } | undefined,
}));
const setupPermissions = [...setup.permissions];
vi.mock("@/lib/session/session-provider", () => ({
  useSession: () => ({
    api: setup.api,
    csrfToken: () => "csrf",
    session: {
      user: { roles: ["super_administrator"], permissions: setup.permissions },
      impersonation: setup.impersonation,
    },
  }),
}));
import {
  JournalPostingStatus,
  useJournalPostingEligibility,
} from "../../app/features/finance/components/journal-posting-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const open: JournalPostingEligibility = {
  company_id: "company",
  journal_date: "2026-11-17",
  eligible: true,
  blocker: null,
  period: null,
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  setup.permissions = [...setupPermissions];
  setup.impersonation = undefined;
  setup.api.initializeFiscalYear.mockReset();
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("Journal posting status", () => {
  const missing: JournalPostingEligibility = {
    ...open,
    eligible: false,
    blocker: { code: "FINANCE_PERIOD_UNAVAILABLE", message: "No Finance period covers the posting date." },
  };
  it("initializes periods within the journal and refreshes eligibility without posting", async () => {
    setup.api.initializeFiscalYear.mockResolvedValue({});
    const refresh = vi.fn(async () => undefined);
    act(() => root.render(<JournalPostingStatus state="draft" eligibility={missing} onPeriodsInitialized={refresh} />));
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Initialize first-year periods");
    await act(async () => {
      button?.click();
      button?.click();
    });
    expect(setup.api.initializeFiscalYear).toHaveBeenCalledExactlyOnceWith(
      "company",
      "2026-11-17",
      "csrf",
      expect.stringMatching(/^initial-fiscal-year-/),
    );
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("retains the same request identity on an uncertain failure and shows the setup error", async () => {
    setup.api.initializeFiscalYear.mockRejectedValue(new ApiError(409, "Saved year needs review"));
    const refresh = vi.fn(async () => undefined);
    act(() => root.render(<JournalPostingStatus state="draft" eligibility={missing} onPeriodsInitialized={refresh} />));
    await act(async () => container.querySelector("button")?.click());
    expect(container.textContent).toContain("Saved year needs review");
    await act(async () => container.querySelector("button")?.click());
    expect(setup.api.initializeFiscalYear.mock.calls[0]).toEqual(setup.api.initializeFiscalYear.mock.calls[1]);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("hides initialization for missing setup grants, impersonation and already closed periods", () => {
    setup.permissions = [];
    act(() =>
      root.render(
        <JournalPostingStatus state="draft" eligibility={missing} onPeriodsInitialized={async () => undefined} />,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
    setup.permissions = [...setupPermissions];
    setup.impersonation = { request_id: "impersonated" };
    act(() =>
      root.render(
        <JournalPostingStatus state="draft" eligibility={missing} onPeriodsInitialized={async () => undefined} />,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
    setup.impersonation = undefined;
    act(() =>
      root.render(
        <JournalPostingStatus
          state="draft"
          eligibility={{
            ...missing,
            blocker: { code: "FINANCE_PERIOD_CLOSED_POST_BLOCKED", message: "December is Locked." },
          }}
          onPeriodsInitialized={async () => undefined}
        />,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
  });
  it("makes submitted cash effects explicit and hides unposted guidance after posting", () => {
    act(() => root.render(<JournalPostingStatus state="submitted" eligibility={open} />));
    expect(container.textContent).toContain("Awaiting approval");
    expect(container.textContent).toContain("balances will update after approval and posting");
    act(() => root.render(<JournalPostingStatus state="posted" />));
    expect(container.textContent).toBe("");
  });

  it("shows the server's period blocker", () => {
    act(() =>
      root.render(
        <JournalPostingStatus
          state="draft"
          eligibility={{ ...open, eligible: false, blocker: { code: "closed", message: "November is Soft Closed." } }}
        />,
      ),
    );
    expect(container.textContent).toContain("November is Soft Closed.");
  });

  it("ignores a late response for a different company or date", async () => {
    let finishOld: (value: JournalPostingEligibility) => void = () => {
      throw new Error("Not initialized");
    };
    const client = {
      postingEligibility: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<JournalPostingEligibility>((resolve) => {
              finishOld = resolve;
            }),
        )
        .mockResolvedValue({
          ...open,
          company_id: "other",
          journal_date: "2026-12-01",
          eligible: false,
          blocker: { code: "closed", message: "December is Locked." },
        }),
    };
    function Probe({ company, date }: { company: string; date: string }) {
      const result = useJournalPostingEligibility(client, company, date, true);
      return <JournalPostingStatus state="draft" {...result} />;
    }
    act(() => root.render(<Probe company="company" date="2026-11-17" />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(151);
    });
    act(() => root.render(<Probe company="other" date="2026-12-01" />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(151);
    });
    await act(async () => finishOld(open));
    expect(container.textContent).toContain("December is Locked.");
    expect(container.textContent).not.toContain("Checking");
  });

  it("does not present a failed read as posting eligibility", async () => {
    const client = { postingEligibility: vi.fn().mockRejectedValue(new Error("Unavailable")) };
    function Probe() {
      return (
        <JournalPostingStatus state="draft" {...useJournalPostingEligibility(client, "company", "2026-11-17", true)} />
      );
    }
    act(() => root.render(<Probe />));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(151);
    });
    expect(container.textContent).toContain("posting period could not be checked");
    expect(container.textContent).not.toContain("Checking");
  });
});
