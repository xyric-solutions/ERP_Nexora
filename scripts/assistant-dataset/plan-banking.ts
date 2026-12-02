import { accountCodes } from "./accounts.js";
import type { MasterPlan } from "./plan-masters.js";
import { addDays, type Random } from "./random.js";
import { calendar, type Volumes } from "./volumes.js";

/**
 * Pure plan for bank receipts and payments (to nominal accounts), transfers
 * between base-currency banks, and manual accrual journals.
 */
export interface BankLine {
  account: string;
  narration: string;
  /** PKR cents. */
  amount: number;
}

export interface PlannedBankDocument {
  index: number;
  kind: "receipt" | "payment";
  bank: number;
  date: string;
  lines: BankLine[];
  payer: string;
}

export interface PlannedTransfer {
  index: number;
  from: number;
  to: number;
  date: string;
  amount: number;
}

export interface PlannedJournal {
  index: number;
  date: string;
  expense: string;
  amount: number;
  narration: string;
}

export interface BankingPlan {
  documents: PlannedBankDocument[];
  transfers: PlannedTransfer[];
  journals: PlannedJournal[];
}

const paymentNarrations: Record<string, string> = {
  "710302": "Monthly premises rent",
  "710402": "Electricity bill",
  "710403": "Gas bill",
  "710502": "Vehicle fuel",
  "710503": "Vehicle repair",
  "710201": "Staff welfare",
  "710203": "Training course fees",
  "710103": "Staff salaries",
};
const receiptNarrations: Record<string, string> = {
  "420102": "Bank profit credited",
  "420104": "Scrap material sale",
  "420105": "Sub-let rent received",
};

export function bankingPlan(seed: Random, volumes: Volumes, masters: MasterPlan): BankingPlan {
  const random = seed.fork("banking");
  const first = addDays(calendar.firstDate, 1);
  const last = calendar.asOf;
  const baseBanks = masters.banks.filter((bank) => bank.currency === "PKR").map((bank) => bank.index);

  const documents: PlannedBankDocument[] = Array.from({ length: volumes.bankDocuments }, (_, index) => {
    const kind = random.chance(0.7) ? "payment" : "receipt";
    const accounts = kind === "payment" ? accountCodes.expenses : accountCodes.otherIncome;
    const narrations = kind === "payment" ? paymentNarrations : receiptNarrations;
    return {
      index,
      kind,
      bank: random.pick(baseBanks),
      date: random.date(first, last),
      payer: kind === "receipt" ? random.pick(["Meezan Bank", "Local scrap dealer", "Tenant — Unit 4", "Habib Bank"]) : "",
      lines: Array.from({ length: random.int(1, 3) }, () => {
        const account = random.pick(accounts);
        return { account, narration: narrations[account] ?? "Scale Test bank activity", amount: random.int(10, 2500) * 100_00 };
      }),
    };
  });

  const transfers: PlannedTransfer[] = Array.from({ length: baseBanks.length > 1 ? volumes.bankTransfers : 0 }, (_, index) => {
    const from = random.pick(baseBanks);
    const to = random.pick(baseBanks.filter((bank) => bank !== from));
    return { index, from, to, date: random.date(first, last), amount: random.int(10, 500) * 10_000_00 };
  });

  const journals: PlannedJournal[] = Array.from({ length: volumes.manualJournals }, (_, index) => {
    const expense = random.pick(accountCodes.expenses);
    return {
      index,
      date: random.date(first, last),
      expense,
      amount: random.int(5, 400) * 1_000_00,
      narration: `Accrued ${(paymentNarrations[expense] ?? "expense").toLowerCase()}`,
    };
  });

  return { documents, transfers, journals };
}
