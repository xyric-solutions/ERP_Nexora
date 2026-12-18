import { describe, expect, it } from "vitest";
import { bankAccountLabel } from "../../app/features/banking/model/bank-account-label";

describe("Bank account labels", () => {
  it("shows the account name and currency without a generated reference", () => {
    const account = {
      account_name: "Cash on hand",
      currency: "PKR",
      account_number_masked: null,
      reference: "bank-fce07795-a341-4f99-86e2-c3f840ff5df8",
    };
    expect(bankAccountLabel(account)).toBe("Cash on hand · PKR");
  });

  it("retains a masked bank number to distinguish accounts", () => {
    expect(
      bankAccountLabel({ account_name: "Operating account", currency: "USD", account_number_masked: "**** 1001" }),
    ).toBe("Operating account · USD · **** 1001");
  });

  it("omits blank masked numbers without leaving a trailing separator", () => {
    expect(bankAccountLabel({ account_name: "Petty cash", currency: "PKR", account_number_masked: "  " })).toBe(
      "Petty cash · PKR",
    );
  });
});
