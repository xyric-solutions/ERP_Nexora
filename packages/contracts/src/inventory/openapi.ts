export function inventoryPaths() {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const response = (name: string) => ({
    description: "Company-authorized persisted product data",
    content: { "application/json": { schema: ref(name) } },
  });
  const errors = Object.fromEntries(
    [400, 401, 403, 404, 409, 412, 428, 503].map((code) => [
      String(code),
      {
        description: "Standard problem response",
        content: { "application/problem+json": { schema: ref("ProblemDetails") } },
      },
    ]),
  );
  const company = {
    in: "query",
    name: "company_id",
    required: true,
    schema: { type: "string", minLength: 1, maxLength: 128 },
  };
  const id = { in: "path", name: "id", required: true, schema: { type: "string", minLength: 1, maxLength: 128 } };
  const filter = (name: string, maxLength = 160) => ({ in: "query", name, schema: { type: "string", maxLength } });
  const limit = { in: "query", name: "limit", schema: { type: "integer", minimum: 1, maximum: 100, default: 30 } };
  const read = (operationId: string, name: string, parameters: unknown[] = []) => ({
    operationId,
    security: [{ cookieAuth: [] }],
    parameters,
    responses: { "200": response(name), ...errors },
  });
  const write = (operationId: string, input: string, create = false, output = "ProductMutation") => ({
    operationId,
    security: [{ cookieAuth: [] }],
    parameters: [
      ...(create ? [] : [id, { in: "header", name: "if-match", required: true, schema: { type: "string" } }]),
      { in: "header", name: "x-csrf-token", required: true, schema: { type: "string" } },
      { in: "header", name: "idempotency-key", required: true, schema: { type: "string", maxLength: 255 } },
    ],
    requestBody: { required: true, content: { "application/json": { schema: ref(input) } } },
    responses: { [create ? "201" : "200"]: response(output), ...errors },
  });
  return {
    "/inventory/transfers/{id}/attachments": {
      get: read("listTransferAttachments", "TransferAttachmentDirectory", [id, company]),
      post: {
        operationId: "uploadTransferAttachment",
        security: [{ cookieAuth: [] }],
        description:
          "Attach an immutable PDF, PNG or JPEG (10 MB maximum, 20 per draft). Requires inventory.item.create, inventory.stock.read and company access. Does not post stock.",
        parameters: [
          id,
          company,
          { in: "header", name: "x-csrf-token", required: true, schema: { type: "string" } },
          { in: "header", name: "idempotency-key", required: true, schema: { type: "string", maxLength: 255 } },
        ],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: { file: { type: "string", format: "binary" } },
              },
            },
          },
        },
        responses: {
          "201": response("TransferAttachment"),
          ...errors,
          "413": { description: "File exceeds 10 MB" },
          "415": { description: "Unsupported file content" },
        },
      },
    },
    "/inventory/transfers/{id}/attachments/{attachmentId}/content": {
      get: {
        operationId: "downloadTransferAttachment",
        security: [{ cookieAuth: [] }],
        parameters: [
          id,
          company,
          { in: "path", name: "attachmentId", required: true, schema: { type: "string", maxLength: 128 } },
        ],
        responses: {
          "200": {
            description: "Company-authorized supporting document",
            content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
          },
          ...errors,
        },
      },
    },
    "/inventory/transfers/availability": {
      get: read("getTransferAvailability", "TransferAvailability", [
        company,
        { in: "query", name: "warehouse_id", required: true, schema: { type: "string", minLength: 1, maxLength: 128 } },
        { in: "query", name: "as_of", required: true, schema: { type: "string", format: "date" } },
        {
          in: "query",
          name: "product_ids",
          required: true,
          style: "form",
          explode: true,
          schema: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
      ]),
    },
    "/inventory/categories": {
      get: read("listProductCategories", "ProductCategoryDirectory", [
        company,
        filter("search"),
        filter("status", 8),
        filter("after", 128),
        limit,
      ]),
      post: write("createProductCategory", "ProductCategoryInput", true, "ProductCategoryMutation"),
    },
    "/inventory/categories/{id}": {
      patch: write("updateProductCategory", "UpdateProductCategoryInput", false, "ProductCategoryMutation"),
    },
    "/inventory/units": {
      get: read("listMeasurementUnits", "UnitDirectory", [
        company,
        filter("search"),
        filter("category", 32),
        filter("status", 8),
        filter("after", 128),
        limit,
      ]),
      post: write("createMeasurementUnit", "UnitInput", true, "UnitMutation"),
    },
    "/inventory/units/product-choices": {
      get: read("getProductUnits", "ProductUnits", [
        company,
        { in: "query", name: "product_id", required: true, schema: { type: "string", maxLength: 128 } },
        {
          in: "query",
          name: "surface",
          schema: { type: "string", enum: ["products", "purchases", "transfers"], default: "products" },
        },
      ]),
    },
    "/inventory/units/conversion": {
      get: read("convertMeasurementUnits", "UnitConversion", [
        company,
        ...["from_id", "to_id", "quantity"].map((name) => ({
          in: "query",
          name,
          required: true,
          schema: { type: "string", maxLength: 128 },
        })),
        filter("product_id", 128),
      ]),
    },
    "/inventory/units/{id}": {
      get: read("getMeasurementUnit", "MeasurementUnit", [company, id]),
      patch: write("updateMeasurementUnit", "UpdateUnitInput", false, "UnitMutation"),
    },
    "/inventory/companies": {
      get: read("listInventoryCompanies", "InventoryCompanies", [
        {
          in: "query",
          name: "surface",
          schema: { type: "string", enum: ["products", "warehouses", "transfers"], default: "products" },
        },
      ]),
    },
    "/inventory/options": { get: read("getInventoryOptions", "InventoryOptions", [company]) },
    "/inventory/lookups": {
      get: read("listProductLookups", "ProductLookupDirectory", [
        company,
        {
          in: "query",
          name: "kind",
          required: true,
          schema: {
            type: "string",
            enum: [
              "category",
              "supplier",
              "stock_account",
              "income_account",
              "expense_account",
              "location",
              "warehouse",
              "product",
              "organization_location",
              "organization_project",
            ],
          },
        },
        {
          in: "query",
          name: "surface",
          schema: { type: "string", enum: ["products", "warehouses", "transfers"], default: "products" },
        },
        filter("search"),
        filter("cursor", 1024),
        filter("parent_id", 128),
        limit,
      ]),
    },
    "/inventory/products": {
      get: read("listProducts", "ProductDirectory", [
        company,
        filter("search"),
        { in: "query", name: "type", schema: { type: "string", enum: ["goods", "service"] } },
        { in: "query", name: "status", schema: { type: "string", enum: ["active", "inactive"] } },
        filter("category", 120),
        filter("category_id", 128),
        { in: "query", name: "legacy_unmapped", schema: { type: "boolean" } },
        filter("cursor", 1024),
        limit,
      ]),
      post: write("createProduct", "ProductInput", true),
    },
    "/inventory/products/{id}": {
      get: read("getProduct", "Product", [id, company]),
      patch: write("updateProduct", "UpdateProductInput"),
    },
    "/inventory/warehouses": {
      get: read("listWarehouses", "WarehouseDirectory", [
        company,
        filter("search"),
        { in: "query", name: "status", schema: { type: "string", enum: ["active", "inactive"] } },
        filter("cursor", 1024),
        limit,
      ]),
      post: write("createWarehouse", "WarehouseInput", true, "WarehouseMutation"),
    },
    "/inventory/warehouses/{id}": {
      get: read("getWarehouse", "Warehouse", [id, company]),
      patch: write("updateWarehouse", "UpdateWarehouseInput", false, "WarehouseMutation"),
    },
    "/inventory/transfers": {
      get: read("listStockTransfers", "StockTransferDirectory", [
        company,
        filter("search"),
        filter("cursor", 1024),
        limit,
      ]),
      post: write("createStockTransfer", "StockTransferInput", true, "StockTransferMutation"),
    },
    "/inventory/transfers/{id}": {
      get: read("getStockTransfer", "StockTransfer", [id, company]),
      patch: write("updateStockTransfer", "UpdateStockTransferInput", false, "StockTransferMutation"),
      delete: write("deleteDraftStockTransfer", "DeleteStockTransferInput", false, "StockTransferDeletion"),
    },
  };
}
