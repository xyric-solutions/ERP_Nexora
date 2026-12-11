import type { ActionDefinition, ActionField } from "./fields.js";

/**
 * Test report 2026-12-10, issues 10 and 12: every value written in one long "create …" sentence is read
 * into its own field, line details included ("pay 1000 PKR from Operating Bank, payee X, description Y,
 * date today"). Rule-based, so it also serves records whose details may never be sent to Gemini. A value
 * goes only to a field the definition has, is checked by that field's own parser, and is shown on the
 * confirm step; words that fit nowhere are returned so the reply can say they weren't used.
 */
export interface Details {
  /** In the order the definition asks them; a line's detail is keyed "lines.0.amount". */
  fields: Record<string, string>;
  unused: string[];
  /** "…, and confirm it". */
  confirm?: boolean;
}

/** "…, and confirm it", at the end of a request. */
const alsoConfirm =
  /[,;.]?\s*(?:and|then)\s+(?:then\s+)?confirm(?:\s+(?:it|this|the (?:sales )?(?:order|invoice)))?[.!]*$/i;

/** A request for the saved record's code at the end: every reply gives it, so it is not a detail. */
const closing =
  /(?:^|[.,;!?]|\s+and|\s+then)\s*(?:please |then |and )*(?:give|tell|show|send|return|provide|confirm|share|let) (?:me |us )?(?:back |know )?(?:with )?(?:the |its |what |which )?(?:exact |final |new |created )*[^.,;]*\b(?:id|code|number|no|reference|ref|created|saved)\b[^.;]*[.!?]*$/i;

const dateText = String.raw`\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}(?:st|nd|rd|th)? [a-z]{3,9} \d{4}|[a-z]{3,9} \d{1,2}(?:st|nd|rd|th)? \d{4}|today|tomorrow|yesterday`;
const currencyCode = String.raw`PKR|USD|EUR|GBP|AED|SAR|CNY|QAR`;
const numberText = String.raw`\d[\d,]*(?:\.\d+)?`;
const countries =
  /^(?:pakistan|india|china|bangladesh|uae|united arab emirates|saudi arabia|qatar|oman|uk|united kingdom|usa|united states)$/i;
const filler =
  /^(?:test|qa|qa test|audit|qa audit|for qa audit|for (?:a )?test(?:ing)?|new|and|with|please|draft|same|details?|as follows|the following|following|now)$/i;

/** Labels written before a value, and the fields each may fill, the first the definition has being used. */
const labels: readonly { words: string; keys: readonly string[]; as?: "date" }[] = [
  { words: "e-?mail(?: address| id)?", keys: ["email", "work_email"] },
  {
    words: "(?:phone|telephone|tel|contact)(?: (?:number|no\\.?|#))?",
    keys: ["phone", "mobile"],
  },
  { words: "(?:mobile|cell)(?: (?:number|no\\.?))?", keys: ["mobile", "phone"] },
  { words: "contact (?:person|name)", keys: ["contact_name"] },
  { words: "(?:billing )?city", keys: ["billing_city"] },
  { words: "province|state", keys: ["billing_province"] },
  { words: "(?:billing )?country", keys: ["billing_country"] },
  { words: "post(?:al)? ?code|zip(?: code)?", keys: ["billing_postal_code"] },
  { words: "address", keys: ["address"] },
  { words: "website", keys: ["website"] },
  { words: "trading name", keys: ["trading_name"] },
  { words: "ntn|tax (?:id|number)", keys: ["tax_id"] },
  { words: "credit days", keys: ["credit_days"] },
  {
    words: "(?:registration|reg\\.?|number plate|plate)(?: (?:number|no\\.?|#))?",
    keys: ["registration_no", "registration_number"],
  },
  { words: "make and model|make\\/model|model", keys: ["make_model", "model"] },
  { words: "ownership", keys: ["ownership"] },
  { words: "fuel(?: type)?", keys: ["fuel_type"] },
  { words: "(?:opening )?odometer(?: reading)?", keys: ["opening_odometer", "odometer"] },
  { words: "lit(?:re|er)s?", keys: ["litres"] },
  { words: "status", keys: ["status"] },
  { words: "type", keys: ["type", "account_type"] },
  { words: "category", keys: ["category_id", "category"] },
  { words: "unit", keys: ["unit", "uom"] },
  { words: "(?:quantity|qty)", keys: ["quantity", "planned_quantity"] },
  { words: "(?:sale|sales|selling) price", keys: ["sale_price", "price"] },
  { words: "(?:unit )?price|rate", keys: ["price", "sale_price", "rate"] },
  { words: "(?:cost|purchase) price|unit cost|cost", keys: ["cost", "price"] },
  { words: "(?:low[- ]stock|re-?order) level", keys: ["low_stock_level"] },
  { words: "opening balance", keys: ["opening_balance"] },
  { words: "opening quantity|opening stock", keys: ["opening_quantity"] },
  { words: "barcode", keys: ["barcode"] },
  { words: "brand", keys: ["brand"] },
  { words: "serial(?: (?:number|no\\.?))?", keys: ["serial_number"] },
  { words: "manufacturer", keys: ["manufacturer"] },
  { words: "condition", keys: ["condition"] },
  { words: "(?:(?:monthly|basic|gross|net|base|starting) )?(?:salary|pay)", keys: ["proposed_salary"] },
  { words: "amount|total|value|worth", keys: ["amount", "payment_amount", "cost"] },
  { words: "discount", keys: ["discount", "discount_amount"] },
  { words: "tax", keys: ["tax"] },
  { words: "currency", keys: ["currency", "default_currency"] },
  { words: "(?:payment |receipt )?method|paid by|received by", keys: ["method", "mode"] },
  { words: "payer|received from", keys: ["payer"] },
  { words: "payee|paid to|beneficiary", keys: ["_payee"] },
  { words: "bank account|account", keys: ["bank_account_id", "account"] },
  { words: "(?:expense|nominal|gl|ledger|income|revenue) account|nominal", keys: ["account", "nominal"] },
  { words: "bank charges?|charges?|bank fee|fee", keys: ["charge", "bank_fee"] },
  { words: "customers?|client", keys: ["customer_id", "customers"] },
  { words: "(?:supplier|vendor)", keys: ["supplier_id", "preferred_supplier_id"] },
  { words: "product|item", keys: ["product", "product_id"] },
  { words: "warehouse", keys: ["warehouse_id"] },
  { words: "project", keys: ["project_id"] },
  { words: "location", keys: ["location_id"] },
  { words: "department", keys: ["department_id"] },
  { words: "branch", keys: ["branch_id", "branch"] },
  { words: "invoices?", keys: ["invoices"] },
  { words: "first name", keys: ["first_name"] },
  { words: "last name|surname", keys: ["last_name"] },
  {
    words: "(?:ref(?:erence)?|po)(?: (?:number|no\\.?|#))?",
    keys: ["reference", "reference_number", "payment_reference"],
  },
  {
    words: "(?:description|narration|purpose|memo|details)",
    keys: ["narration", "details", "work_description", "description", "sales_description", "notes", "reason"],
  },
  { words: "notes?|remarks?|comments?", keys: ["notes", "details", "narration", "reason"] },
  { words: "reason", keys: ["reason"] },
  { words: "frequency", keys: ["frequency"] },
  { words: "(?:payment )?due(?: date)?(?: on)?|needed by|required by", keys: ["due_date"], as: "date" },
  { words: "valid (?:until|till|to)|expiry(?: date)?", keys: ["valid_until"], as: "date" },
  { words: "value date", keys: ["value_date"], as: "date" },
  { words: "(?:joining date|joined(?: on)?|joins(?: on)?)", keys: ["joined_on"], as: "date" },
  { words: "(?:start(?:s|ing)?(?: date)?|beginning|from)(?: on| from)?", keys: ["start_date"], as: "date" },
  { words: "(?:end(?:s|ing)?(?: date)?|until|till)(?: on)?", keys: ["end_date"], as: "date" },
  {
    words:
      "(?:(?:posting|document|order|invoice|bill|journal|payment|receipt|transfer|request|entry|in-service) )?dated?(?: on)?|on",
    keys: [
      "document_date",
      "posting_date",
      "order_date",
      "journal_date",
      "entry_date",
      "bill_date",
      "date",
      "in_service_date",
      "joined_on",
    ],
    as: "date",
  },
  { words: "(?:full )?name", keys: ["name", "account_name"] },
];
const documentDates = labels.find((entry) => entry.words.startsWith("(?:(?:posting"))!.keys;

const codes: readonly (readonly [RegExp, readonly string[]])[] = [
  [/\b(CUS-\d+)\b/i, ["customer_id", "customers"]],
  [/\b(SUP-\d+)\b/i, ["supplier_id"]],
  [/\b(PRD-\d+)\b/i, ["product", "product_id"]],
  [/\b(WH-\d+)\b/i, ["warehouse_id"]],
  [/\b(PRJ-\d+)\b/i, ["project_id"]],
  [/\b(LOC-\d+)\b/i, ["location_id"]],
];
const methods: readonly (readonly [RegExp, string])[] = [
  [/\b(?:in|by|via|as|with) cash\b/i, "Cash"],
  [/\b(?:by|via|with) (?:a )?cheque\b/i, "Cheque"],
  [/\b(?:by|via|with) (?:a )?(?:bank|wire|online) transfer\b/i, "Bank transfer"],
];
const frequencies: readonly (readonly [RegExp, string])[] = [
  [/\b(?:every|each|per) (?:1st of the )?month\b|\bmonthly\b/i, "monthly"],
  [/\b(?:every|each|per) quarter\b|\bquarterly\b/i, "quarterly"],
  [/\b(?:every|each|per) year\b|\b(?:yearly|annually)\b/i, "yearly"],
  [/\b(?:every|each|per) week\b|\bweekly\b/i, "weekly"],
];

const trimmed = (text: string) =>
  text
    .trim()
    .replace(/^(?:and|with|then|,|;|:|-)\s+/i, "")
    .replace(/\s+(?:and|with)$/i, "")
    .replace(/^["“'](.*)["”']$/, "$1")
    .replace(/[\s.,;:!]+$/, "")
    .trim();

/** Where an answer goes: the first of these keys the record asks for itself, else on its first line. */
function resolver(definition: ActionDefinition) {
  const group = definition.fields.find((field) => field.key === "lines" && field.lines);
  const has = (fields: readonly ActionField[], key: string) =>
    fields.some((field) => field.key === key && !field.lines);
  return (keys: readonly string[]) => {
    const top = keys.find((key) => has(definition.fields, key));
    if (top) return top;
    const inLine = group && keys.find((key) => has(group.lines!.fields, key));
    return inLine ? `lines.0.${inLine}` : undefined;
  };
}

/** The values in what was written after "create a <record>". */
export function readDetails(definition: ActionDefinition, written: string): Details {
  const place = resolver(definition);
  const found: Record<string, string> = {};
  const unused: string[] = [];
  let payee: string | undefined;
  const put = (keys: readonly string[], value: string) => {
    const key = place(keys);
    const text = trimmed(value);
    if (!key || !text) return false;
    if (found[key] === undefined) found[key] = text;
    return true;
  };
  const kind = definition.id.replace(/\.[a-z]+$/, "");
  const bank = kind === "bank-payment" || kind === "bank-receipt" || kind === "bank-transfer" || kind === "expense";

  const confirm = kind.startsWith("sales-") && alsoConfirm.test(written.trim());
  let text = written
    .trim()
    .replace(confirm ? alsoConfirm : /(?!)/, "")
    .replace(closing, "")
    // "product quantity 2": a quantity, not a product called "quantity 2".
    .replace(/\b(?:product|item) (?=(?:quantity|qty)\b)/gi, "")
    // "No payment yet.": the asset is a draft, with nothing to link (R3).
    .replace(
      kind === "asset"
        ? /[.,;]?\s*(?:with )?(?:no payment|not paid|unpaid)(?: (?:yet|made|so far|for now))*\b\.?/gi
        : /(?!)/,
      "",
    )
    // "date today 2026-12-11": the date as written.
    .replace(/\btoday,?\s+(?=\(?\d{4}-\d{1,2}-\d{1,2}\b)/gi, "")
    .replace(/\s*\([^)]*\)/g, "")
    .trim();
  // "TEST: name …", "TEST for QA audit: pay …": a heading before the details, not one of them.
  const heading = /^([^,;:@]{0,40}):\s+(?=\S)/.exec(text);
  if (
    heading &&
    !labels.some((entry) => new RegExp(`^(?:its |the )?(?:${entry.words})$`, "i").test(heading[1]!.trim()))
  )
    text = text.slice(heading[0].length);

  // A label also starts a detail after "with" or "and"; a comma inside a number does not split it.
  const anyLabel = labels.map((entry) => entry.words).join("|");
  const clauses = text
    .replace(
      new RegExp(String.raw`\s+(?:with|and|having)\s+(?:an? |the |its )?(?=(?:${anyLabel})\b(?:\s|:|=))`, "gi"),
      ", ",
    )
    .split(/\s*;\s*|\s*,(?!\d{3}\b)\s*|\.\s+(?=[A-Z0-9])/)
    .map(trimmed)
    .filter(Boolean);

  const left: string[] = [];
  for (const clause of clauses) {
    // "phone 0300…", "quantity: 10", "due date 2026-12-31": the whole clause is one labelled value.
    const labelled = labels
      .filter((entry) => entry.keys[0] === "_payee" || place(entry.keys))
      .flatMap((entry) => {
        const match = new RegExp(
          String.raw`^(?:with |and |its |the |an? |for )*(${entry.words})(?:\s*[:=]\s*|\s+(?:is|as|of|to be)\s+|\s+)(.+)$`,
          "i",
        ).exec(clause);
        if (!match) return [];
        if (entry.as === "date" && !new RegExp(`^(?:${dateText})$`, "i").test(match[2]!.trim())) return [];
        return [{ entry, label: match[1]!, value: match[2]! }];
      })
      .sort((a, b) => b.label.length - a.label.length)[0];
    if (labelled) {
      if (labelled.entry.keys[0] === "_payee") payee = trimmed(labelled.value);
      else {
        // "customer CUS-308 10 units of …": only the code is the customer's; the rest is read below.
        const code =
          /^([A-Z]{2,4}-\d+)\s+(.+)$/i.exec(labelled.value) ??
          // "quantity 2 at PKR 500 each": the number is the quantity, the price is read below.
          (labelled.entry.keys[0] === "quantity"
            ? /^([\d,]+(?:\.\d+)?)\s+((?:(?:units?|pcs|pieces|nos|each)\s+)?(?:at|@|of|x|for)\s.+)$/i.exec(
                labelled.value,
              )
            : null);
        const rest = code && /\b(?:units?|at|for|from|in(?:to)?|each)\b|\d/i.test(code[2]!) ? code[2]! : undefined;
        put(labelled.entry.keys, rest ? code![1]! : labelled.value);
        if (rest) left.push(rest);
      }
      continue;
    }
    left.push(clause);
  }

  const loose: string[] = [];
  for (const clause of left) {
    let rest = ` ${clause} `;
    /** Reads a pattern out of the clause; false leaves the words for another pattern. */
    const take = (pattern: RegExp, read: (match: RegExpExecArray) => boolean) => {
      const match = pattern.exec(rest);
      if (match && read(match)) rest = `${rest.slice(0, match.index)} ${rest.slice(match.index + match[0].length)}`;
    };
    const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
    take(email, (match) => put(["email", "work_email"], match[0]));
    for (const entry of labels.filter((label) => label.as === "date"))
      take(new RegExp(String.raw`\b(?:${entry.words})\s+(${dateText})\b`, "i"), (match) => put(entry.keys, match[1]!));
    take(new RegExp(String.raw`\b(\d{4}-\d{1,2}-\d{1,2}|today|yesterday)\b`, "i"), (match) =>
      put(documentDates, match[1]!),
    );
    for (const [pattern, value] of frequencies) take(pattern, () => put(["frequency"], value));
    for (const [pattern, value] of methods) take(pattern, () => put(["method"], value));
    // "10 units of PRD-001", "10 units", "qty 10".
    take(
      new RegExp(
        String.raw`\b(${numberText})\s*(?:units?|pcs|pieces|nos)(?:\s+of\s+(.+?)(?=\s+(?:at|@|for|from|to|in)\b|\s*$))?`,
        "i",
      ),
      (match) => {
        const placed = put(["quantity", "planned_quantity"], match[1]!.replace(/,/g, ""));
        if (placed && match[2]) put(["product", "product_id"], match[2]);
        return placed;
      },
    );
    // "at 1000 PKR each", "at PKR 500 per unit".
    take(
      new RegExp(
        String.raw`(?:\bat|@)\s*(?:(?:${currencyCode}|Rs\.?)\s*)?(${numberText})(?:\s*(${currencyCode}|rupees))?(?:\s+(?:each|per (?:unit|piece|item|litre|liter)|a unit))?(?=\s)`,
        "i",
      ),
      (match) => {
        if (match[2] && match[2].length === 3) put(["currency"], match[2].toUpperCase());
        return put(["price", "rate", "sale_price"], match[1]!.replace(/,/g, ""));
      },
    );
    // "pay 1000 PKR", "receive PKR 2,000", "10000 PKR".
    take(
      new RegExp(
        String.raw`\b(?:(?:to )?(?:pay|receive|transfer|send|move|deposit|collect|of|for|worth|amount)\s+)?(?:(?:(${currencyCode})|Rs\.?)\s*(${numberText})|(${numberText})\s*(${currencyCode}|rupees|Rs\.?)(?=\W))`,
        "i",
      ),
      (match) => {
        const currency = match[1] ?? match[4];
        const placed = put(
          ["amount", "payment_amount", "cost", "sale_price", "price"],
          (match[2] ?? match[3])!.replace(/,/g, ""),
        );
        if (placed && currency?.length === 3) put(["currency"], currency.toUpperCase());
        return placed;
      },
    );
    for (const [pattern, keys] of codes)
      take(
        new RegExp(
          String.raw`(?:\b(?:for|to|of|in|from|into)\s+)?(?:\b(?:customer|supplier|product|warehouse|project|location)\s+)?${pattern.source}`,
          "i",
        ),
        (match) => put(keys, match[1]!),
      );
    if (bank || kind === "customer-receipt") {
      const until = String.raw`(.+?)(?=\s+(?:from|into|to|by|on|for|via)\s|\s*$)`;
      const where: Record<string, readonly (readonly [string, readonly string[]])[]> = {
        "bank-transfer": [
          ["from", ["from"]],
          ["(?:into|to)", ["to"]],
        ],
        "bank-payment": [
          ["(?:from|out of)", ["bank_account_id"]],
          ["to", ["_payee"]],
        ],
        "bank-receipt": [
          ["(?:into|in|at)", ["bank_account_id"]],
          ["from", ["payer"]],
        ],
        "customer-receipt": [
          ["(?:into|in|at)", ["bank_account_id"]],
          ["from", ["customer_id"]],
        ],
      };
      for (const [word, keys] of where[kind === "expense" ? "bank-payment" : kind] ?? [])
        take(new RegExp(String.raw`\s${word}\s+(?:the |our |my )?${until}`, "i"), (match) => {
          if (keys[0] !== "_payee") return put(keys, match[1]!);
          payee ??= trimmed(match[1]!);
          return true;
        });
    }
    // "for Lahore Traders" names the customer of a sales document.
    take(/^\s*for\s+(?:customer\s+)?(.+?)\s*$/i, (match) => put(["customer_id", "customers", "vehicle"], match[1]!));
    if (countries.test(rest.trim())) take(/\S.*\S/, (match) => put(["billing_country"], match[0]));
    const words = trimmed(rest.replace(/\s+/g, " "));
    if (
      words &&
      !filler.test(words) &&
      !/^(?:for|of|at|to|from|and|each|pay|receive|transfer|item|product)$/i.test(words)
    )
      loose.push(words);
  }

  // Words with no label: a new record's name, else what the document is for.
  for (const words of loose) {
    const name = ["name", "account_name"].find((key) => definition.fields.some((field) => field.key === key));
    if (name && found[name] === undefined) put([name], words);
    else if (words === loose[0] || !name) {
      const key = place(["narration", "details", "work_description", "notes"]);
      if (key && found[key] === undefined) found[key] = words;
      else unused.push(words);
    } else unused.push(words);
  }
  // "Purchase request …, amount PKR 2,000": a request needs an item, so the amount is one item's price.
  if (kind === "purchase-request" && found["lines.0.price"] && !found["lines.0.product"]) {
    found["lines.0.description"] ??= found.notes || "Items to be specified";
    found["lines.0.uom"] ??= "Each";
    const count = Number(found["lines.0.quantity"] ?? "1");
    found["lines.0.quantity"] ??= "1";
    const price = Number(found["lines.0.price"].replace(/,/g, ""));
    // "quantity 10, amount 2,000" is 200 each, unless it was said to be each.
    if (count > 1 && !/\b(?:each|per|price|at)\b|@/i.test(text) && Number.isInteger((price / count) * 100))
      found["lines.0.price"] = String(price / count);
  }
  if (payee) {
    const key = place(["narration", "details", "notes"]);
    if (key) found[key] = found[key] ? `${found[key]} (payee: ${payee})` : `Payment to ${payee}`;
    else unused.push(payee);
  }

  // In the order the questions are asked: a later value may be read by an earlier one.
  const order = definition.fields.flatMap((field) =>
    field.lines ? field.lines.fields.map((sub) => `${field.key}.0.${sub.key}`) : [field.key],
  );
  return {
    fields: Object.fromEntries(Object.entries(found).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))),
    unused,
    ...(confirm ? { confirm } : {}),
  };
}
