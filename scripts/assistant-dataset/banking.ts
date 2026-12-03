import assert from "node:assert/strict";
import * as contract from "@nexora/contracts";
import { SourceBankPaymentRepository } from "../../server/api/src/modules/banking/payments/source-repository.js";
import { SourceBankReceiptRepository } from "../../server/api/src/modules/banking/receipts/source-repository.js";
import { SourceBankTransferRepository } from "../../server/api/src/modules/banking/transfers/source-repository.js";
import { accountCodes, type AccountLookup } from "./accounts.js";
import { corr, type Actors } from "./actors.js";
import { scaleKey, type Checkpoint } from "./checkpoint.js";
import { pool } from "./guard.js";
import type { MasterIds, Repositories } from "./masters.js";
import type { BankingPlan } from "./plan-banking.js";
import { toMoney } from "./random.js";
import { stage, type Timeline } from "./timeline.js";

interface Context {
  progress: Checkpoint;
  actors: Actors;
  company_id: string;
  ids: MasterIds;
  repos: Repositories;
  account: AccountLookup;
}

/**
 * Bank receipts and payments (maker creates and submits with the checker as
 * approver; the checker approves; the poster posts), transfers between
 * base-currency banks, and manual accrual journals (Dr expense, Cr accruals).
 */
export function scheduleBanking(timeline: Timeline, plan: BankingPlan, ctx: Context) {
  const { maker, checker, poster } = ctx.actors;
  const company_id = ctx.company_id;
  const receipts = new SourceBankReceiptRepository(pool);
  const payments = new SourceBankPaymentRepository(pool);
  const transfers = new SourceBankTransferRepository(pool);
  const dimensions = { project_id: ctx.ids.projects[0]!, location_id: ctx.ids.locations[0]! };
  const approver_user_id = ctx.actors.userIds.checker;

  for (const document of plan.documents)
    timeline.add({
      date: document.date,
      stage: stage.document,
      key: `bank:${document.kind}:${document.index}`,
      run: async () => {
        const key = (step: string) => scaleKey(`bank-${document.kind}-${document.index}`, step);
        const bank_account_id = ctx.ids.banks[document.bank]!.bankAccountId;
        const reference = `SCALE-${document.kind === "payment" ? "BP" : "BR"}-${document.index + 1}`;
        if (document.kind === "payment") {
          let payment = await payments.create(
            maker,
            contract.createBankPaymentRequestSchema.parse({
              company_id,
              bank_account_id,
              approver_user_id,
              posting_date: document.date,
              lines: document.lines.map((line, index) => ({
                line_order: index + 1,
                document_date: document.date,
                payment_method: "bank_transfer",
                external_reference: `${reference}-${index + 1}`,
                nominal_account_id: ctx.account(line.account).id,
                narration: line.narration,
                amount: toMoney(line.amount),
                dimensions,
              })),
            }),
            key("create"),
            corr(),
          );
          payment = await payments.submit(maker, payment.id, { expected_version: payment.version }, key("submit"), corr());
          payment = await payments.decide(checker, payment.id, { action: "approve", expected_version: payment.version }, key("approve"), corr());
          payment = await payments.post(poster, payment.id, { expected_version: payment.version }, key("post"), corr());
          assert.equal(payment.state, "posted");
          return payment.id;
        }
        let receipt = await receipts.create(
          maker,
          contract.createBankReceiptRequestSchema.parse({
            company_id,
            bank_account_id,
            approver_user_id,
            posting_date: document.date,
            lines: document.lines.map((line, index) => ({
              line_order: index + 1,
              document_date: document.date,
              receipt_method: "bank_transfer",
              external_reference: `${reference}-${index + 1}`,
              payer_name: document.payer,
              nominal_account_id: ctx.account(line.account).id,
              narration: line.narration,
              amount: toMoney(line.amount),
              dimensions,
            })),
          }),
          key("create"),
          corr(),
        );
        receipt = await receipts.submit(maker, receipt.id, { expected_version: receipt.version }, key("submit"), corr());
        receipt = await receipts.decide(checker, receipt.id, { action: "approve", expected_version: receipt.version }, key("approve"), corr());
        receipt = await receipts.post(poster, receipt.id, { expected_version: receipt.version }, key("post"), corr());
        assert.equal(receipt.state, "posted");
        return receipt.id;
      },
    });

  for (const transfer of plan.transfers)
    timeline.add({
      date: transfer.date,
      stage: stage.document,
      key: `bank:transfer:${transfer.index}`,
      run: async () => {
        const key = (step: string) => scaleKey(`bank-transfer-${transfer.index}`, step);
        let document = await transfers.create(
          maker,
          contract.createBankTransferRequestSchema.parse({
            company_id,
            approver_user_id,
            posting_date: transfer.date,
            lines: [
              {
                line_order: 1,
                document_date: transfer.date,
                from_bank_account_id: ctx.ids.banks[transfer.from]!.bankAccountId,
                to_bank_account_id: ctx.ids.banks[transfer.to]!.bankAccountId,
                external_reference: `SCALE-BT-${transfer.index + 1}`,
                transfer_mode: "internal",
                details: "Funds moved between company bank accounts",
                source_amount: toMoney(transfer.amount),
                bank_charge_amount: "0",
              },
            ],
          }),
          key("create"),
          corr(),
        );
        document = await transfers.submit(maker, document.id, { expected_version: document.version }, key("submit"), corr());
        document = await transfers.decide(checker, document.id, { action: "approve", expected_version: document.version }, key("approve"), corr());
        document = await transfers.post(poster, document.id, { expected_version: document.version }, key("post"), corr());
        assert.equal(document.state, "posted");
        return document.id;
      },
    });

  for (const journal of plan.journals)
    timeline.add({
      date: journal.date,
      stage: stage.adjustment,
      key: `journal:${journal.index}`,
      run: async () => {
        const key = (step: string) => scaleKey(`journal-${journal.index}`, step);
        const created = await ctx.repos.journals.create(
          maker,
          contract.createJournalRequestSchema.parse({
            company_id,
            journal_date: journal.date,
            reference_number: `SCALE-MJ-${journal.index + 1}`,
            lines: [
              { account_id: ctx.account(journal.expense).id, description: journal.narration, debit: toMoney(journal.amount) },
              { account_id: ctx.account(accountCodes.accruals).id, description: journal.narration, credit: toMoney(journal.amount) },
            ],
          }),
          key("create"),
          corr(),
        );
        const submitted = await ctx.repos.journals.submit(maker, created.id, { expected_version: created.version }, key("submit"), corr());
        const posted = await ctx.repos.journals.decide(
          checker,
          created.id,
          contract.decideJournalRequestSchema.parse({ expected_version: submitted.version, action: "post", confirmed: true }),
          key("post"),
          corr(),
        );
        assert.equal(posted.state, "posted");
        return created.id;
      },
    });
}
