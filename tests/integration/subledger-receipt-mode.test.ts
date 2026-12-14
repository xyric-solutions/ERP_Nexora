import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bankReceiptMethodSchema,
  subledgerQuerySchema,
  type SubledgerOperation,
} from "../../packages/contracts/src/index.js";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import { configureCustomerCreditFixture, setupSubledgerFixture, subledgerActor } from "./subledger-fixture.js";

const run = process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL ? describe : describe.skip;
run("persisted receipt payment modes", () => {
  let close: () => Promise<void>;
  let fixture: Awaited<ReturnType<typeof setupSubledgerFixture>>;
  let customer: string, invoice: SubledgerOperation;
  const maker = subledgerActor();
  beforeAll(async () => {
    const database = await createDisposableSourceDatabase(process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL!);
    close = database.close;
    fixture = await setupSubledgerFixture(database.pool);
    customer = (
      await fixture.repository.createParty(
        maker,
        { company_id: fixture.company, kind: "customer", name: "Receipt mode customer", default_currency: "USD" },
        randomUUID(),
      )
    ).id;
    await configureCustomerCreditFixture(fixture, customer);
    invoice = await fixture.repository.create(
      maker,
      {
        company_id: fixture.company,
        type: "recognition",
        side: "receivable",
        party_id: customer,
        kind: "invoice",
        currency: "USD",
        amount: "100",
        date: "2026-09-20",
        due_date: "2026-09-20",
        reason: "Receipt mode invoice",
      },
      randomUUID(),
    );
    for (const [actor, action] of [
      [maker, "submit"],
      [subledgerActor("r06.checker"), "approve"],
      [subledgerActor("r06.target"), "post"],
    ] as const) {
      invoice = await fixture.repository.action(
        actor,
        invoice.id,
        {
          company_id: fixture.company,
          expected_version: invoice.version,
          action,
          reason: "Reviewed receipt mode fixture",
        },
        randomUUID(),
      );
    }
  }, 60000);
  afterAll(async () => {
    await close?.();
  });

  it.each(bankReceiptMethodSchema.options)("saves and reloads %s without posting a receipt", async (mode) => {
    const input = {
      company_id: fixture.company,
      type: "settlement" as const,
      side: "receivable" as const,
      party_id: customer,
      bank_account_id: fixture.banks.USD!,
      receipt_method: mode,
      payment_amount: "10",
      date: "2026-09-21",
      reason: "Receipt mode draft",
      allocations: [{ item_id: invoice.id, amount: "10" }],
    };
    const key = randomUUID();
    const saved = await fixture.repository.create(maker, input, key);
    expect(saved).toMatchObject({
      state: "draft",
      journal_id: null,
      input: { receipt_method: mode, payment_currency: "USD" },
    });
    expect((await fixture.repository.create(maker, input, key)).id).toBe(saved.id);
    const reloaded = await fixture.repository.workspace(
      maker,
      subledgerQuerySchema.parse({ company_id: fixture.company, as_of: "2026-09-30", party_id: customer }),
    );
    expect(reloaded.operations.find((item) => item.id === saved.id)?.input).toMatchObject({ receipt_method: mode });
  });
});
