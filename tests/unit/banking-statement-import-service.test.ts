import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import type { AuthenticatedAccount } from "@nexora/auth";
import type { BankStatementMappingSnapshot } from "@nexora/contracts";
import type { BankingActorContext } from "../../server/api/src/modules/banking/source-repository.js";
import { parseBankStatementFile } from "../../server/api/src/modules/banking/statements/file-parser.js";
import { createMinimalXlsx } from "./bank-statement-xlsx-fixture.js";
import {
  BankingStatementImportService,
  normalizeBankStatementRows,
  type BankingStatementImportRepository,
} from "../../server/api/src/modules/banking/statements/service.js";

const actor: AuthenticatedAccount = {
  tenantId: "tenant-a",
  organizationName: "Tenant A",
  userId: "user-a",
  email: "user-a@example.test",
  displayName: "User A",
  roles: [],
  permissions: [
    "banking.statement_import.read",
    "banking.statement_import.create",
    "banking.statement_import.update",
    "banking.statement_import.finalize",
    "banking.statement_mapping.read",
    "banking.statement_mapping.manage",
  ],
  sessionVersion: 1,
};
const context: BankingActorContext = { tenantId: actor.tenantId, actor };

const mapping: BankStatementMappingSnapshot = {
  file_format: "csv",
  delimiter: ",",
  encoding: "utf-8",
  worksheet: null,
  header_row: 1,
  date_format: "dd/MM/yyyy",
  amount_convention: "separate_debit_credit",
  signed_amount_direction: null,
  columns: {
    date: "Date",
    payment: "Payment",
    receipt: "Receipt",
    signed_amount: null,
    reference: "Ref No.",
    details: "Detail",
    transaction_type: null,
    account_text: null,
    payment_mode: null,
  },
};

function repository(overrides: Partial<BankingStatementImportRepository> = {}): BankingStatementImportRepository {
  return {
    options: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    listMappingProfiles: vi.fn(),
    createMappingProfile: vi.fn(),
    updateMappingProfile: vi.fn(),
    prepareUpload: vi.fn().mockResolvedValue({ currency: "GBP", mappingProfile: null }),
    createImport: vi
      .fn()
      .mockResolvedValue({ id: "import-a", state: "draft", version: 1, audit_event_id: "event-a", replayed: false }),
    prepareReparse: vi.fn(),
    delete: vi.fn(),
    replaceMapping: vi.fn(),
    updateLine: vi.fn(),
    validate: vi.fn(),
    finalize: vi.fn(),
    ...overrides,
  };
}

function storage() {
  let stored = Buffer.alloc(0);
  return {
    writeBounded: vi.fn(async (request: { objectKey: string; contentType: string }, body: Readable) => {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      stored = Buffer.concat(chunks);
      return {
        objectKey: request.objectKey,
        contentType: request.contentType,
        sizeBytes: stored.length,
        checksumSha256: createHash("sha256").update(stored).digest("hex"),
      };
    }),
    readBounded: vi.fn(async (request: { objectKey: string }) => ({
      metadata: {
        objectKey: request.objectKey,
        contentType: "text/csv",
        sizeBytes: stored.length,
        checksumSha256: createHash("sha256").update(stored).digest("hex"),
      },
      body: Readable.from([stored]),
    })),
    remove: vi.fn(async () => undefined),
  };
}

describe("BankingStatementImportService", () => {
  it.each([
    { date1904: false, serial: "46360.5", expected: "2026-12-04" },
    { date1904: false, serial: "2026-12-04T00:00:00.000Z", expected: "2026-12-04" },
    { date1904: false, serial: "2026-12-04", expected: "2026-12-04" },
    { date1904: false, serial: "2026-02-30T00:00:00Z", expected: null },
    { date1904: false, serial: "2026-12-04T25:00:00Z", expected: null },
    { date1904: true, serial: "44898", expected: "2026-12-04" },
    { date1904: false, serial: "1", expected: "1900-01-01" },
    { date1904: false, serial: "59", expected: "1900-02-28" },
    { date1904: false, serial: "61", expected: "1900-03-01" },
    { date1904: true, serial: "0", expected: "1904-01-01" },
    { date1904: false, serial: "60", expected: null },
    { date1904: false, serial: "0", expected: null },
    { date1904: false, serial: "1E100", expected: null },
    { date1904: true, serial: "2958465", expected: null },
  ])("reads Excel native date $serial with date1904=$date1904", async ({ date1904, serial, expected }) => {
    const workbook = createMinimalXlsx({
      rows: [
        ["Date", "Payment", "Receipt", "Ref No.", "Detail"],
        ["", "10", "", "PAY-001", "Payment"],
      ],
      date1904,
      ...(serial.includes("-") ? { nativeDateCells: { A2: serial } } : { numericCells: { A2: serial } }),
    });
    const parsed = await parseBankStatementFile(Readable.from([workbook]), {
      format: "xlsx",
      worksheet: "Statement",
      headerRow: 1,
    });
    expect(parsed.dateSystem).toBe(date1904 ? "1904" : "1900");
    const [row] = normalizeBankStatementRows(
      parsed,
      { ...mapping, file_format: "xlsx", worksheet: "Statement" },
      "PKR",
    );
    expect(row?.transactionDate).toBe(expected);
    expect(row?.issues.some((issue) => issue.code === "DATE_INVALID")).toBe(expected === null);
    expect(row?.direction).toBe("money_out");
  });

  it("accepts ISO calendar dates in CSV while preserving the selected order for regional dates", () => {
    const rows = normalizeBankStatementRows(
      {
        format: "csv",
        worksheet: null,
        headers: ["Date", "Payment", "Receipt", "Ref No.", "Detail"],
        rows: ["46360", "04/12/2026", "12/04/2026", "2026-12-04", "2026-02-30", "2026-12-04T00:00:00Z"].map(
          (Date, index) => ({
            sourceRowNumber: index + 2,
            values: { Date, Payment: "10", Receipt: "", "Ref No.": `R-${index}`, Detail: "Payment" },
          }),
        ),
      },
      mapping,
      "PKR",
    );
    expect(rows.map((row) => row.transactionDate)).toEqual([
      null,
      "2026-12-04",
      "2026-04-12",
      "2026-12-04",
      null,
      null,
    ]);
  });

  it("uploads, parses and passes normalized draft evidence to one repository transaction", async () => {
    const source = repository({
      prepareUpload: vi.fn().mockResolvedValue({ currency: "GBP", mappingProfile: { id: "profile-a", mapping } }),
    });
    const objects = storage();
    const service = new BankingStatementImportService(source, objects);
    const csv = "Date,Payment,Receipt,Ref No.,Detail\n22/10/2026,,1250.00,ABC,Credit";

    await expect(
      service.upload(
        context,
        {
          company_id: "company-a",
          bank_account_id: "bank-a",
          statement_reference: "STMT-001",
          date_format: "dd/MM/yyyy",
          mapping_profile_id: "profile-a",
        },
        { originalFilename: "statement.csv", sizeBytes: Buffer.byteLength(csv), body: Readable.from([csv]) },
        "idem-a",
        "correlation-a",
      ),
    ).resolves.toMatchObject({ id: "import-a", state: "draft" });

    expect(source.createImport).toHaveBeenCalledWith(
      context,
      expect.objectContaining({
        fileFormat: "csv",
        mappingProfileId: "profile-a",
        mappingSnapshot: mapping,
        lines: [
          expect.objectContaining({
            transactionDate: "2026-10-22",
            direction: "money_in",
            amount: "1250.00000000",
            currency: "GBP",
            reference: "ABC",
            validationState: "valid",
          }),
        ],
      }),
      "idem-a",
      "correlation-a",
    );
  });

  it.each([
    ["04-12-26", "2026-12-04"],
    ["1-1-00", "2000-01-01"],
    ["31-12-99", "2099-12-31"],
    ["29-02-24", "2024-02-29"],
    ["29-02-26", null],
    ["04-12-2026", "2026-12-04"],
    ["04/12/26", null],
    ["4122026", null],
  ])("reads short-year date %s only with an explicit day-first hyphen mapping", (date, expected) => {
    const parsed = {
      format: "csv" as const,
      worksheet: null,
      headers: ["Date", "Payment", "Receipt", "Ref No.", "Detail"],
      rows: [
        { sourceRowNumber: 2, values: { Date: date, Payment: "10", Receipt: "", "Ref No.": "PAY-1", Detail: "" } },
      ],
    };
    const [row] = normalizeBankStatementRows(parsed, { ...mapping, date_format: "dd-MM-yyyy" }, "PKR");
    expect(row?.transactionDate).toBe(expected);
    expect(row?.validationState).toBe(expected ? "valid" : "error");
    expect(normalizeBankStatementRows(parsed, mapping, "PKR")[0]?.transactionDate).toBeNull();
  });

  it("normalizes exact decimals, signed directions, invalid rows and deterministic duplicates", () => {
    const signed: BankStatementMappingSnapshot = {
      ...mapping,
      amount_convention: "signed_amount",
      signed_amount_direction: "positive_money_in",
      columns: { ...mapping.columns, payment: null, receipt: null, signed_amount: "Amount" },
    };
    const parsed = {
      format: "csv" as const,
      worksheet: null,
      headers: ["Date", "Amount", "Ref No.", "Detail"],
      rows: [
        { sourceRowNumber: 2, values: { Date: "22/10/2026", Amount: "1,250.50", "Ref No.": "A", Detail: "In" } },
        { sourceRowNumber: 3, values: { Date: "22/10/2026", Amount: "1,250.50", "Ref No.": "A", Detail: "In" } },
        { sourceRowNumber: 4, values: { Date: "31/02/2026", Amount: "-10", "Ref No.": "B", Detail: "Out" } },
      ],
    };
    const rows = normalizeBankStatementRows(parsed, signed, "GBP");
    expect(rows[0]).toMatchObject({
      direction: "money_in",
      amount: "1250.50000000",
      validationState: "duplicate",
      duplicateDisposition: "unresolved",
    });
    expect(rows[1]?.rowFingerprint).toBe(rows[0]?.rowFingerprint);
    expect(rows[2]).toMatchObject({ direction: "money_out", amount: "10.00000000", validationState: "error" });
    expect(rows[2]?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "DATE_INVALID",
          message: "The transaction date is missing or invalid. Use dd/MM/yyyy, yyyy-MM-dd.",
        }),
      ]),
    );
  });

  it("reparses an existing short-year CSV draft after correcting its date format, including blank Account values", async () => {
    const source = repository();
    const objects = storage();
    const service = new BankingStatementImportService(source, objects);
    const csv = [
      "Date,Payment,Receipt,Transaction Type,Account,Payment Mode,Ref No.,Detail",
      "04-12-26,100,,Debit,ABC Supplies,Bank transfer,PAY-001,Supplier payment",
      "04-12-26,,200,Credit,,Bank transfer,REC-001,Customer receipt",
    ].join("\n");
    await service.upload(
      context,
      {
        company_id: "company-a",
        bank_account_id: "bank-a",
        statement_reference: "DEC-2026",
        date_format: "dd/MM/yyyy",
      },
      { originalFilename: "statement.csv", sizeBytes: Buffer.byteLength(csv), body: Readable.from([csv]) },
      "upload-a",
      "correlation-a",
    );
    const command = vi.mocked(source.createImport).mock.calls[0]![1];
    expect(command.lines.map((line) => line.validationState)).toEqual(["error", "error"]);
    vi.mocked(source.prepareReparse).mockResolvedValue({
      currency: "GBP",
      fileFormat: "csv",
      objectKey: command.object.objectKey,
      byteSize: command.object.sizeBytes,
      checksumSha256: command.object.checksumSha256,
    });
    const input = { expected_version: 1, mapping: { ...command.mappingSnapshot, date_format: "dd-MM-yyyy" as const } };
    await service.updateMapping(context, "import-a", input, "mapping-a", "correlation-a");
    expect(source.replaceMapping).toHaveBeenCalledWith(
      context,
      "import-a",
      input,
      [
        expect.objectContaining({
          transactionDate: "2026-12-04",
          direction: "money_out",
          accountText: "ABC Supplies",
          validationState: "valid",
          issues: [],
        }),
        expect.objectContaining({
          transactionDate: "2026-12-04",
          direction: "money_in",
          accountText: null,
          validationState: "valid",
          issues: [],
        }),
      ],
      "mapping-a",
      "correlation-a",
    );
    expect(objects.writeBounded).toHaveBeenCalledTimes(1);
  });

  it("extracts an optional signed running balance without weakening row validation", () => {
    const balanceMapping: BankStatementMappingSnapshot = {
      ...mapping,
      columns: { ...mapping.columns, running_balance: "Balance" },
    };
    const rows = normalizeBankStatementRows(
      {
        format: "csv",
        worksheet: null,
        headers: ["Date", "Payment", "Receipt", "Ref No.", "Detail", "Balance"],
        rows: [
          {
            sourceRowNumber: 2,
            values: {
              Date: "22/10/2026",
              Payment: "125.00",
              Receipt: "",
              "Ref No.": "FEE-1",
              Detail: "Charge",
              Balance: "(875.00)",
            },
          },
          {
            sourceRowNumber: 3,
            values: {
              Date: "23/10/2026",
              Payment: "",
              Receipt: "10.00",
              "Ref No.": "INT-1",
              Detail: "Interest",
              Balance: "not-money",
            },
          },
        ],
      },
      balanceMapping,
      "GBP",
    );

    expect(rows[0]).toMatchObject({ runningBalance: "-875.00000000", validationState: "valid" });
    expect(rows[1]).toMatchObject({ runningBalance: null, validationState: "error" });
    expect(rows[1]?.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: "BALANCE_INVALID" })]));
  });

  it("removes a newly written object when checksum idempotency replays an existing import", async () => {
    const source = repository({
      createImport: vi
        .fn()
        .mockResolvedValue({ id: "existing", state: "draft", version: 2, audit_event_id: "event-old", replayed: true }),
    });
    const objects = storage();
    const service = new BankingStatementImportService(source, objects);
    const csv =
      "Date,Payment,Receipt,Transaction Type,Account,Payment Mode,Ref No.,Detail\n22/10/2026,10,,Transfer,Bank,Online,A,Debit";
    await expect(
      service.upload(
        context,
        {
          company_id: "company-a",
          bank_account_id: "bank-a",
          statement_reference: "STMT-002",
          date_format: "dd/MM/yyyy",
        },
        { originalFilename: "statement.csv", sizeBytes: Buffer.byteLength(csv), body: Readable.from([csv]) },
        "idem-replay",
        "correlation-replay",
      ),
    ).resolves.toMatchObject({ id: "existing", replayed: true });
    expect(objects.remove).toHaveBeenCalledTimes(1);
  });

  it.each(["csv", "xlsx"] as const)(
    "exports a tenant-free %s template with valid debit and credit examples",
    async (format) => {
      const service = new BankingStatementImportService(repository(), storage());
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-04T00:00:00Z"));
      let template: ReturnType<BankingStatementImportService["template"]>;
      try {
        template = service.template(format);
      } finally {
        vi.useRealTimers();
      }
      expect(template.body.toString("utf8")).not.toContain(context.tenantId);
      const parsed = await parseBankStatementFile(
        Readable.from([template.body]),
        format === "csv"
          ? { format, delimiter: ",", encoding: "utf-8", headerRow: 1 }
          : { format, worksheet: "Statement", headerRow: 1 },
      );
      expect(parsed.rows).toHaveLength(2);
      const dateFormats = ["dd/MM/yyyy", "MM/dd/yyyy", "yyyy-MM-dd", "dd-MM-yyyy"] as const;
      for (const date_format of dateFormats) {
        const rows = normalizeBankStatementRows(
          parsed,
          {
            ...mapping,
            file_format: format,
            worksheet: format === "xlsx" ? "Statement" : null,
            date_format,
            columns: { ...mapping.columns, transaction_type: "Transaction Type" },
          },
          "GBP",
        );
        expect(rows).toMatchObject([
          {
            transactionDate: "2026-12-04",
            direction: "money_out",
            amount: "100.00000000",
            transactionType: "Debit",
            validationState: "valid",
            issues: [],
          },
          {
            transactionDate: "2026-12-04",
            direction: "money_in",
            amount: "200.00000000",
            transactionType: "Credit",
            validationState: "valid",
            issues: [],
          },
        ]);
        expect(rows.every((row) => row.details?.includes("replace with your transaction"))).toBe(true);
      }
    },
  );
});
