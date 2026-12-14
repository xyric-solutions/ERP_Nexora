import { z } from "zod";
import { budgetDimensionsSchema, budgetReferenceOptionsSchema } from "../budget/index.js";
import { unitSnapshotSchema } from "../inventory/units.js";
import { taxSnapshotSchema } from "../finance/taxes.js";
import { supplierProfileSchema } from "./supplier-profile.js";
import { billPaymentTermSchema } from "./bill-payment-terms.js";
import { purchaseAssetRegistrationSchema } from "../fixed-assets/index.js";
export {
  billPaymentTermSchema,
  billPaymentTerms,
  billPaymentSchedule,
  financialPaymentSchedule,
} from "./bill-payment-terms.js";
export type { BillPaymentTerm } from "./bill-payment-terms.js";
export {
  supplierProfileSchema,
  supplierBankAccountSchema,
  supplierAddressSchema,
  supplierMailingAddress,
} from "./supplier-profile.js";
export type { SupplierProfile, SupplierBankAccount } from "./supplier-profile.js";
export {
  scaled,
  money,
  lineTotal,
  documentTotal,
  purchaseTotals,
  allocatePurchaseAmount,
  formatPurchaseMoney,
  inheritPurchaseAdjustments,
  purchaseAvailableAmount,
} from "./amounts.js";
export { paymentTotals } from "./payment-amounts.js";

const identity = z.string().trim().min(1).max(128);
const date = z.iso.date();
const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/);
const quantity = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,4})?$/)
  .refine((value) => Number(value) > 0, "Quantity must be positive");
export const purchaseKindSchema = z.enum([
  "request",
  "rfq",
  "order",
  "receipt",
  "bill",
  "return",
  "payment",
  "multi_payment",
]);
export const purchaseStateSchema = z.enum(["draft", "submitted", "approved", "rejected", "cancelled"]);
export const purchaseLineSchema = z.strictObject({
  dimensions: budgetDimensionsSchema.optional(),
  budget_period_id: identity.optional(),
  nominal_account_id: identity.optional(),
  create_fixed_asset: z.boolean().optional(),
  asset_registration: purchaseAssetRegistrationSchema.optional(),
  asset_category_id: identity.optional(),
  tax_definition_id: identity.optional(),
  tax_snapshot: taxSnapshotSchema.optional(),
  id: identity.optional(),
  source_line_id: identity.nullable().default(null),
  item_code: z.string().trim().max(64).default(""),
  product_id: identity.nullable().optional(),
  product_name: z.string().trim().max(200).optional(),
  description: z.string().trim().min(1).max(500),
  quantity,
  uom: z.string().trim().min(1).max(32),
  unit_id: identity.optional(),
  unit_snapshot: unitSnapshotSchema.optional(),
  unit_price: amount,
  discount_amount: amount.optional(),
  allocated_discount_amount: amount
    .optional()
    .describe("Server-verified share of an approved source purchase discount on a partial receipt or bill."),
  tax_percent: z
    .string()
    .regex(/^\d{1,3}(\.\d{1,2})?$/)
    .refine((value) => Number(value) <= 100),
});
export const purchaseChargeSchema = z.strictObject({
  dimensions: budgetDimensionsSchema.optional(),
  budget_period_id: identity.optional(),
  id: identity,
  source_charge_id: identity.nullable().optional(),
  type: z.enum(["freight", "other"]),
  description: z.string().trim().min(1).max(500),
  amount,
  nominal_account_id: identity.optional(),
  tax_definition_id: identity.optional(),
  tax_snapshot: taxSnapshotSchema.optional(),
  tax_percent: z
    .string()
    .regex(/^\d{1,3}(\.\d{1,2})?$/)
    .refine((value) => Number(value) <= 100),
});
export type PurchaseCharge = z.infer<typeof purchaseChargeSchema>;
export const purchaseConsumptionSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        source_line_id: identity,
        quantity: z.string().regex(/^\d+(\.\d{1,4})?$/),
        line_discount: z.string().regex(/^\d+(\.\d{1,2})?$/),
        document_discount: z.string().regex(/^\d+(\.\d{1,2})?$/),
      }),
    )
    .max(100),
  charges: z
    .array(z.strictObject({ source_charge_id: identity, amount: z.string().regex(/^\d+(\.\d{1,2})?$/) }))
    .max(30),
});
export const purchaseAllocationSchema = z.strictObject({
  bill_id: identity,
  amount: amount.refine((value) => Number(value) > 0),
  discount: amount.optional(),
});
export const purchasePaymentEntrySchema = z.strictObject({
  supplier_id: identity,
  supplier_name: z.string().max(200).optional(),
  supplier_code: z.string().max(64).optional(),
  amount: amount.refine((value) => Number(value) > 0),
  mode: z.enum(["bank_transfer", "cheque", "cash", "online", "standing_order", "card"]),
  reference: z.string().trim().max(128).default(""),
  bank_account_id: identity
    .optional()
    .describe("Multi-vendor only: this supplier's paying bank, in the voucher currency. Defaults to the voucher bank."),
  bank_account_name: z.string().max(200).optional(),
  account_number_masked: z.string().max(128).nullable().optional(),
  payment_date: date
    .optional()
    .describe("Multi-vendor only: this supplier's payment date, not after the voucher document date."),
  wht_rate: z
    .string()
    .regex(/^\d{1,3}(\.\d{1,2})?$/)
    .refine((value) => Number(value) <= 100),
  additional_wht: amount,
  wht_tax_definition_id: identity
    .optional()
    .describe(
      "Governed purchases settlement withholding definition for this supplier. The server requires its effective rate to equal wht_rate.",
    ),
  additional_wht_tax_definition_id: identity
    .optional()
    .describe("Governed settlement withholding definition that posts this supplier's additional_wht amount."),
  mailing_address: z.string().max(1500).optional(),
});
export const purchasePaymentFxSnapshotSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  base_currency: z.string().regex(/^[A-Z]{3}$/),
  rate_id: identity.nullable(),
  rate: z.string().regex(/^\d+(\.\d{1,18})?$/),
  rate_effective_date: date.nullable(),
  gross_base: z.string().regex(/^\d+(\.\d{1,8})?$/),
  withholding_base: z.string().regex(/^\d+(\.\d{1,8})?$/),
  additional_withholding_base: z.string().regex(/^\d+(\.\d{1,8})?$/),
  net_base: z.string().regex(/^\d+(\.\d{1,8})?$/),
});
export const purchasePaymentDetailsSchema = z.strictObject({
  bank_account_id: identity,
  bank_account_name: z.string().max(200).optional(),
  account_number_masked: z.string().max(128).nullable().optional(),
  entries: z.array(purchasePaymentEntrySchema).min(1).max(100),
  fx_snapshot: purchasePaymentFxSnapshotSchema.optional(),
});
export type PurchasePaymentDetails = z.infer<typeof purchasePaymentDetailsSchema>;
export type PurchasePaymentEntry = z.infer<typeof purchasePaymentEntrySchema>;
export const purchaseTermsSchema = z.strictObject({
  company_id: identity,
  kind: purchaseKindSchema,
  supplier_id: identity.nullable().default(null),
  approver_id: identity.nullable().optional(),
  invited_supplier_ids: z.array(identity).max(50).default([]),
  source_id: identity.nullable().default(null),
  document_date: date,
  bill_date: date.nullable().optional(),
  payment_term: billPaymentTermSchema
    .nullable()
    .optional()
    .describe(
      "Bill-only term calculated from bill_date; due_date stores the final scheduled date. Omission on a new bill adopts reviewed supplier financial terms when configured. Null explicitly selects a manual due date.",
    ),
  due_date: date.nullable().default(null),
  currency: z.string().regex(/^[A-Z]{3}$/),
  reference: z.string().trim().max(128).default(""),
  notes: z.string().trim().max(2000).default(""),
  lines: z.array(purchaseLineSchema).max(100).default([]),
  discount_amount: amount.optional(),
  additional_charges: z.array(purchaseChargeSchema).max(30).optional(),
  allocations: z.array(purchaseAllocationSchema).max(100).default([]),
  payment_details: purchasePaymentDetailsSchema.nullable().optional(),
});
export const savePurchaseRequestSchema = purchaseTermsSchema.extend({
  expected_version: z.number().int().positive().optional(),
});
export const updatePurchaseRequestSchema = savePurchaseRequestSchema.required({ expected_version: true });
const purchaseInputTermsSchema = purchaseTermsSchema.partial({ currency: true });
function requireDocumentCurrency(input: z.infer<typeof purchaseInputTermsSchema>, context: z.RefinementCtx) {
  if (!input.currency && (!["payment", "multi_payment"].includes(input.kind) || !input.payment_details))
    context.addIssue({
      code: "custom",
      path: ["currency"],
      message: "A document currency or payment bank is required.",
    });
}
export const savePurchaseInputSchema = purchaseInputTermsSchema
  .extend({ expected_version: z.number().int().positive().optional() })
  .superRefine(requireDocumentCurrency);
export const updatePurchaseInputSchema = purchaseInputTermsSchema
  .extend({ expected_version: z.number().int().positive() })
  .superRefine(requireDocumentCurrency);
export type SavePurchaseInput = z.infer<typeof savePurchaseInputSchema>;
export const purchaseActionRequestSchema = z
  .strictObject({
    company_id: identity,
    expected_version: z.number().int().positive(),
    action: z.enum(["submit", "approve", "reject", "cancel", "delete"]),
    reason: z
      .string()
      .trim()
      .max(512)
      .default("")
      .describe("Optional for Purchase approval, including payment instructions; required for other actions."),
  })
  .superRefine((input, context) => {
    if (input.action !== "approve" && !input.reason)
      context.addIssue({ code: "custom", path: ["reason"], message: "A reason is required for this action." });
  });
export const purchaseDocumentSchema = purchaseTermsSchema.extend({
  source_consumption: z
    .strictObject({
      receipt: purchaseConsumptionSchema.optional(),
      bill: purchaseConsumptionSchema.optional(),
      return: purchaseConsumptionSchema.optional().describe("Quantities already returned against this bill."),
    })
    .optional(),
  id: identity,
  code: z.string(),
  state: purchaseStateSchema,
  version: z.number().int().positive(),
  total_amount: amount,
  created_by: identity,
  updated_by: identity,
  created_at: z.string(),
  updated_at: z.string(),
  supplier_name: z.string().nullable(),
  approver_name: z.string().nullable().optional(),
  request_approver_id: identity.nullable().optional(),
  request_approver_name: z.string().nullable().optional(),
  source_code: z.string().nullable(),
  reserved_amount: amount.default("0.00"),
  outstanding_amount: z
    .string()
    .regex(/^\d+(\.\d{1,8})?$/)
    .optional(),
  finance_operation_id: identity.nullable().optional(),
  finance_state: z.string().nullable().optional(),
  finance_journal_id: identity.nullable().optional(),
  events: z
    .array(z.strictObject({ action: z.string(), actor_id: identity, reason: z.string(), occurred_at: z.string() }))
    .default([]),
});
export const purchaseDirectorySchema = z.strictObject({
  items: z.array(purchaseDocumentSchema),
  next_cursor: z.string().nullable(),
});
export const purchaseFlowDocumentSchema = purchaseDocumentSchema.pick({
  id: true,
  code: true,
  kind: true,
  state: true,
  source_id: true,
  source_code: true,
  document_date: true,
  supplier_name: true,
  total_amount: true,
  currency: true,
});
export const purchaseFlowQuerySchema = z.strictObject({
  company_id: identity,
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const purchaseFlowSchema = z.strictObject({
  root_id: identity,
  root_code: z.string(),
  items: z.array(purchaseFlowDocumentSchema),
  stages: z.array(
    z.strictObject({
      kind: purchaseKindSchema,
      total: z.number().int().nonnegative(),
      draft: z.number().int().nonnegative(),
      submitted: z.number().int().nonnegative(),
      approved: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
      cancelled: z.number().int().nonnegative(),
    }),
  ),
  next_cursor: z.string().nullable(),
});
export type PurchaseFlow = z.infer<typeof purchaseFlowSchema>;
export type PurchaseFlowDocument = z.infer<typeof purchaseFlowDocumentSchema>;
export type PurchaseFlowQuery = z.infer<typeof purchaseFlowQuerySchema>;
export const purchaseQuerySchema = z.strictObject({
  company_id: identity,
  kind: purchaseKindSchema.optional(),
  supplier_id: identity.optional(),
  search: z.string().trim().max(160).default(""),
  state: purchaseStateSchema.optional(),
  /** Inclusive document date range. */
  document_date_from: date.optional(),
  document_date_to: date.optional(),
  /** Inclusive creation date range, by UTC calendar date. */
  created_from: date.optional(),
  created_to: date.optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const supplierInputSchema = z.strictObject({
  company_id: identity,
  name: z.string().trim().min(1).max(200),
  tax_id: z.string().trim().max(128).default(""),
  email: z.union([z.email(), z.literal("")]).default(""),
  phone: z.string().trim().max(64).default(""),
  address: z.string().trim().max(1000).default(""),
  profile: supplierProfileSchema.optional(),
  status: z.enum(["active", "inactive"]).default("active"),
  expected_version: z.number().int().positive().optional(),
});
export const supplierSchema = supplierInputSchema.omit({ expected_version: true }).extend({
  id: identity,
  code: z.string(),
  version: z.number().int().positive(),
  risk_status: z.enum(["normal", "watch", "blocked"]),
});
export const updateSupplierInputSchema = supplierInputSchema.required({ expected_version: true });
export const supplierSummarySchema = supplierSchema.pick({
  id: true,
  company_id: true,
  code: true,
  name: true,
  email: true,
  phone: true,
  status: true,
  risk_status: true,
});
export const supplierDirectorySchema = z.strictObject({
  items: z.array(supplierSchema),
  next_cursor: z.string().nullable(),
});
export const procurementCompaniesSchema = z.strictObject({
  items: z.array(z.strictObject({ id: identity, code: z.string(), name: z.string() })),
});
export const procurementOptionsSchema = z.strictObject({
  budget_dimensions: budgetReferenceOptionsSchema.optional(),
  nominals: z
    .array(
      z.strictObject({
        id: identity,
        code: z.string(),
        name: z.string(),
        type: z.enum(["asset", "expense"]),
        fixed_asset: z.boolean(),
      }),
    )
    .max(5000)
    .optional(),
  asset_categories: z
    .array(z.strictObject({ id: identity, code: z.string(), name: z.string() }))
    .max(5000)
    .optional(),
  currencies: z.array(z.strictObject({ code: z.string(), name: z.string() })),
  can_self_approve: z.boolean().optional(),
  bank_accounts: z
    .array(
      z.strictObject({
        id: identity,
        account_name: z.string(),
        account_number_masked: z.string().nullable(),
        currency: z.string(),
      }),
    )
    .max(200)
    .optional(),
  withholding_taxes: z
    .array(
      z.strictObject({
        id: identity,
        code: z.string(),
        name: z.string(),
        rate: z.string(),
        currency: z.string().nullable(),
      }),
    )
    .max(200)
    .optional()
    .describe("Active purchases settlement withholding definitions with their latest effective rate."),
  execution_mode: z.enum(["instruction_only", "finance_linked"]),
});
export const procurementLookupQuerySchema = z.strictObject({
  company_id: identity,
  search: z.string().trim().max(160).default(""),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const purchaseProductDirectorySchema = z.strictObject({
  items: z.array(z.strictObject({ id: identity, code: z.string(), name: z.string(), uom: z.string() })),
  next_cursor: z.string().nullable(),
});
export const purchaseApproverDirectorySchema = z.strictObject({
  items: z.array(z.strictObject({ id: identity, name: z.string() })),
  next_cursor: z.string().nullable(),
});
export type ProcurementLookupQuery = z.infer<typeof procurementLookupQuerySchema>;
export type PurchaseProductDirectory = z.infer<typeof purchaseProductDirectorySchema>;
export type PurchaseApproverDirectory = z.infer<typeof purchaseApproverDirectorySchema>;
export const purchaseMutationSchema = z.strictObject({
  record: purchaseDocumentSchema,
  audit_event_id: identity,
  budget_warnings: z.array(z.string()).optional(),
});
export const supplierMutationSchema = z.strictObject({ record: supplierSchema, audit_event_id: identity });
export type PurchaseKind = z.infer<typeof purchaseKindSchema>;
export type PurchaseLine = z.infer<typeof purchaseLineSchema>;
export type PurchaseTerms = z.infer<typeof purchaseTermsSchema>;
export type SavePurchaseRequest = z.infer<typeof savePurchaseRequestSchema>;
export type PurchaseActionRequest = z.input<typeof purchaseActionRequestSchema>;
export type PurchaseDocument = z.infer<typeof purchaseDocumentSchema>;
export type PurchaseDirectory = z.infer<typeof purchaseDirectorySchema>;
export type PurchaseQuery = z.infer<typeof purchaseQuerySchema>;
export type SupplierInput = z.infer<typeof supplierInputSchema>;
export type Supplier = z.infer<typeof supplierSchema>;
export type SupplierDirectory = z.infer<typeof supplierDirectorySchema>;
export type SupplierSummary = z.infer<typeof supplierSummarySchema>;
export type ProcurementCompanies = z.infer<typeof procurementCompaniesSchema>;
export type ProcurementOptions = z.infer<typeof procurementOptionsSchema>;
export type PurchaseMutation = z.infer<typeof purchaseMutationSchema>;
export type SupplierMutation = z.infer<typeof supplierMutationSchema>;
