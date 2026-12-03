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

  const cash = masters.banks.find((bank) => bank.kind === "cash")?.index;

  const documents: PlannedBankDocument[] = Array.from({ length: volumes.bankDocuments }, (_, index) => {
    const kind = random.chance(0.7) ? "payment" : "receipt";
    const accounts = kind === "payment" ? accountCodes.expenses : accountCodes.otherIncome;
    const narrations = kind === "payment" ? paymentNarrations : receiptNarrations;
    const bank = random.pick(baseBanks);
    // The cash account only pays petty expenses: one line of PKR 500–25,000.
    const petty = bank === cash && kind === "payment";
    return {
      index,
      kind,
      bank,
      date: random.date(first, last),
      payer: kind === "receipt" ? random.pick(["Meezan Bank", "Local scrap dealer", "Tenant — Unit 4", "Habib Bank"]) : "",
      lines: Array.from({ length: petty ? 1 : random.int(1, 3) }, () => {
        const account = random.pick(accounts);
        const amount = petty ? random.int(5, 250) * 100_00 : random.int(10, 2500) * 100_00;
        return { account, narration: narrations[account] ?? "Scale Test bank activity", amount };
      }),
    };
  });

  const transfers: PlannedTransfer[] = Array.from({ length: baseBanks.length > 1 ? volumes.bankTransfers : 0 }, (_, index) => {
    const from = random.pick(baseBanks);
    const to = random.pick(baseBanks.filter((bank) => bank !== from));
    // Cash moves in smaller amounts than bank-to-bank transfers.
    const amount = from === cash || to === cash ? random.int(5, 50) * 10_000_00 : random.int(10, 500) * 10_000_00;
    return { index, from, to, date: random.date(first, last), amount };
  });
  transfers.push(...fundingTransfers(masters, baseBanks, documents, transfers, first));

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

/**
 * Top-up transfers from the operating bank (the first base-currency bank, which
 * receives customer settlements) so that no other account pays out more than it
 * holds. Each day is checked conservatively, before that day's receipts, and a
 * top-up is dated the day before it is needed so it posts first. Accounts are
 * kept above a working floor: PKR 100,000 for cash, PKR 1,000,000 for banks.
 */
function fundingTransfers(
  masters: MasterPlan,
  baseBanks: number[],
  documents: PlannedBankDocument[],
  transfers: PlannedTransfer[],
  first: string,
): PlannedTransfer[] {
  const [operating] = baseBanks;
  if (operating === undefined) return [];
  const funded = baseBanks.filter((bank) => bank !== operating);
  const days = new Map<string, Map<number, { out: number; in: number }>>();
  const flow = (date: string, bank: number, direction: "out" | "in", cents: number) => {
    const day = days.get(date) ?? new Map<number, { out: number; in: number }>();
    const totals = day.get(bank) ?? { out: 0, in: 0 };
    totals[direction] += cents;
    day.set(bank, totals);
    days.set(date, day);
  };
  for (const document of documents)
    for (const line of document.lines) flow(document.date, document.bank, document.kind === "payment" ? "out" : "in", line.amount);
  for (const transfer of transfers) {
    flow(transfer.date, transfer.from, "out", transfer.amount);
    flow(transfer.date, transfer.to, "in", transfer.amount);
  }
  const balance = new Map(funded.map((bank) => [bank, masters.banks[bank]!.openingCapital]));
  const topUps: PlannedTransfer[] = [];
  for (const date of [...days.keys()].sort()) {
    for (const bank of funded) {
      const totals = days.get(date)!.get(bank);
      if (!totals) continue;
      const cash = masters.banks[bank]!.kind === "cash";
      const floor = cash ? 100_000_00 : 1_000_000_00;
      // Top up in round amounts: PKR 500,000 steps for cash, PKR 5,000,000 for banks.
      const step = cash ? 500_000_00 : 5_000_000_00;
      const shortfall = floor + totals.out - balance.get(bank)!;
      if (shortfall > 0) {
        const amount = Math.ceil(shortfall / step) * step;
        const previous = addDays(date, -1);
        topUps.push({ index: transfers.length + topUps.length, from: operating, to: bank, date: previous < first ? first : previous, amount });
        balance.set(bank, balance.get(bank)! + amount);
      }
      balance.set(bank, balance.get(bank)! - totals.out + totals.in);
    }
  }
  return topUps;
}
