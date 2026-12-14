import type { BankReceiptMethod } from "@nexora/contracts";

export const receiptMethodLabels: Record<BankReceiptMethod, string> = {
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
  cash: "Cash",
  online: "Online",
  direct_debit: "Direct debit",
  card: "Card",
};

export const receiptMethodOptions = Object.entries(receiptMethodLabels).map(([value, label]) => ({ value, label }));
