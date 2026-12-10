import type { DeleteFinancialDraftRequest } from "@nexora/contracts";
import type {
  BankWorkflowOptionQuery,
  ReassignBankApproverRequest,
  BankReceiptDirectoryQuery,
  BankReceiptNominalAccountDirectoryQuery,
  BankReceiptOptionsQuery,
  CreateBankReceiptRequest,
  DecideBankReceiptRequest,
  PostBankReceiptRequest,
  ReverseBankReceiptRequest,
  SubmitBankReceiptRequest,
  UpdateBankReceiptRequest,
} from "@nexora/contracts";

import type { BankingActorContext } from "../source-repository.js";
import type { SourceBankReceiptRepository } from "./source-repository.js";

export class BankingReceiptService {
  delete(
    context: BankingActorContext,
    id: string,
    input: DeleteFinancialDraftRequest,
    key: string,
    correlation: string,
  ) {
    return this.repository.delete(context, id, input, key, correlation);
  }

  constructor(
    private readonly repository: Pick<
      SourceBankReceiptRepository,
      | "delete"
      | "list"
      | "options"
      | "workflowOptions"
      | "listNominalAccounts"
      | "get"
      | "create"
      | "update"
      | "submit"
      | "decide"
      | "post"
      | "reverse"
      | "reassign"
    >,
  ) {}

  list(context: BankingActorContext, query: BankReceiptDirectoryQuery) {
    return this.repository.list(context, query);
  }
  workflowOptions(context: BankingActorContext, query: BankWorkflowOptionQuery) {
    return this.repository.workflowOptions(context, query);
  }

  options(context: BankingActorContext, query: BankReceiptOptionsQuery) {
    return this.repository.options(context, query);
  }

  listNominalAccounts(context: BankingActorContext, query: BankReceiptNominalAccountDirectoryQuery) {
    return this.repository.listNominalAccounts(context, query);
  }

  get(context: BankingActorContext, receiptId: string) {
    return this.repository.get(context, receiptId);
  }

  create(context: BankingActorContext, input: CreateBankReceiptRequest, idempotencyKey: string, correlationId: string) {
    return this.repository.create(context, input, idempotencyKey, correlationId);
  }

  update(
    context: BankingActorContext,
    receiptId: string,
    input: UpdateBankReceiptRequest,
    idempotencyKey: string,
    correlationId: string,
  ) {
    return this.repository.update(context, receiptId, input, idempotencyKey, correlationId);
  }

  submit(
    context: BankingActorContext,
    receiptId: string,
    input: SubmitBankReceiptRequest,
    idempotencyKey: string,
    correlationId: string,
  ) {
    return this.repository.submit(context, receiptId, input, idempotencyKey, correlationId);
  }

  decide(
    context: BankingActorContext,
    receiptId: string,
    input: DecideBankReceiptRequest,
    idempotencyKey: string,
    correlationId: string,
  ) {
    return this.repository.decide(context, receiptId, input, idempotencyKey, correlationId);
  }

  reassign(
    context: BankingActorContext,
    id: string,
    input: ReassignBankApproverRequest,
    key: string,
    correlation: string,
  ) {
    return this.repository.reassign(context, id, input, key, correlation);
  }

  post(
    context: BankingActorContext,
    receiptId: string,
    input: PostBankReceiptRequest,
    idempotencyKey: string,
    correlationId: string,
  ) {
    return this.repository.post(context, receiptId, input, idempotencyKey, correlationId);
  }

  reverse(
    context: BankingActorContext,
    receiptId: string,
    input: ReverseBankReceiptRequest,
    idempotencyKey: string,
    correlationId: string,
  ) {
    return this.repository.reverse(context, receiptId, input, idempotencyKey, correlationId);
  }
}
