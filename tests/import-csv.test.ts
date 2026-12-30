import { describe, expect, it } from "vitest";
import { IMPORT_FIELDS, IMPORT_FIELD_LABELS, IMPORT_KINDS, canReviewImport, decodeCsv, importColumnMapping, importCorrectionRows, importLookupItems, importRowKey, importRowSummary, importTemplateCsv, importTemplateName, parseCsv, mapCsvRows, readyImportRowNumbers, readyImportRows, validateImportRow, validateImportRows } from "@/lib/import-csv";

it("keeps Excel's Western European letters and fractions as well as UTF-8 with or without a BOM", () => {
  const text = "name,format\r\nCafé Renée,½ bbl keg";
  const windows = Uint8Array.from(text, c => c.charCodeAt(0));
  const utf8 = new TextEncoder();
  for (const bytes of [windows, utf8.encode(text), utf8.encode(`\uFEFF${text}`)]) {
    expect(parseCsv(decodeCsv(bytes.buffer)).rows).toEqual([["Café Renée", "½ bbl keg"]]);
  }
  expect(() => parseCsv(decodeCsv(Uint8Array.of(0xe9, 0).buffer))).toThrow("This file is not a CSV");
});

it("catches spreadsheet damage without inventing lost UPC or US ZIP digits", () => {
  const sku = { product: "Porter", formatId: "Keg" };
  for (const upc of ["8.50012E+11", "12345"]) {
    expect(validateImportRow("products_skus", { ...sku, upc })).toEqual([expect.stringMatching(/^UPC: .*8, 12, 13 or 14 digits/)]);
  }
  for (const upc of ["", "01234567", "012345678901", "0123456789012", "01234567890123"]) {
    expect(validateImportRow("products_skus", { ...sku, upc })).toEqual([]);
  }
  const address = { customerId: "Corner Bar", label: "Dock", state: "MA" };
  for (const country of ["", "US"]) {
    expect(validateImportRow("ship_tos", { ...address, country, zip: "1501" })).toEqual([expect.stringMatching(/^ZIP \/ postal code: .*ZIP\+4/)]);
  }
  for (const zip of ["", "01501", "15201-1234"]) expect(validateImportRow("ship_tos", { ...address, zip })).toEqual([]);
  expect(validateImportRow("ship_tos", { ...address, country: "CA", state: "", zip: "K1A 0B1" })).toEqual([]);
});
it("parses BOM, CRLF, quoted commas/newlines and escaped quotes", () => {
  expect(parseCsv('\uFEFFname,note\r\n"A, B","one\r\ntwo ""quoted"""\r\n')).toEqual({ headers: ["name", "note"], rows: [["A, B", 'one\r\ntwo "quoted"']] });
});
it("skips blank lines, admits a bare quote inside a value, and drops Excel's sep= line (#472)", () => {
  expect(parseCsv("a,b\n1,2\n\n")).toEqual({ headers: ["a", "b"], rows: [["1", "2"]] });
  expect(parseCsv("a,b\r\n1,2\r\n\r\n3,4\r\n")).toEqual({ headers: ["a", "b"], rows: [["1", "2"], ["3", "4"]] });
  expect(parseCsv("name\nIPA\n\nPils\n")).toEqual({ headers: ["name"], rows: [["IPA"], ["Pils"]] });
  expect(parseCsv('name\n16" keg\n')).toEqual({ headers: ["name"], rows: [['16" keg']] });
  expect(parseCsv("sep=,\r\nname\r\nIPA\r\n")).toEqual({ headers: ["name"], rows: [["IPA"]] });
  expect(parseCsv('name\n""\n')).toEqual({ headers: ["name"], rows: [[""]] });
});
it("rejects malformed CSV, ambiguous headers and mismatched widths", () => {
  for (const value of ['a\n"open', 'a\n"closed"oops', 'a,a\n1,2', 'a,b\n1']) expect(() => parseCsv(value)).toThrow();
});
it("explains how to fix empty and non-CSV files (#1395)", () => {
  for (const input of ["", "\n\n", "\uFEFFsep=,\r\n\r\n"]) {
    expect(() => parseCsv(input)).toThrow("This file is empty. Add a header row and at least one data row.");
  }
  for (const input of ["\0", "name\njunk\0", 'name\n"unclosed\0']) {
    expect(() => parseCsv(input)).toThrow("This file is not a CSV. In Excel or Google Sheets, save it as CSV and choose it again.");
  }
});
it("writes header-only and bad-header errors as full sentences with a fix (#1497)", () => {
  expect(() => parseCsv("name,type\n")).toThrow("This file has column headers but no data rows. Add at least one record below the header row and choose the file again.");
  for (const input of ["a,a\n1,2", "a,\n1,2"]) {
    expect(() => parseCsv(input)).toThrow("Every column in the header row needs its own name, and no two can match. Fix the first row and choose the file again.");
  }
});
it("ignores capitals and spaces in customer type and payment terms, so the batch sends stored values (#1497)", () => {
  const [row] = mapCsvRows("customers", [["Ridgeline", " Retailer ", "NET30", "PA", "Wholesale"]], { name: 0, type: 1, paymentTerms: 2, state: 3, saleChannelId: 4 });
  expect(row).toEqual({ name: "Ridgeline", type: "retailer", paymentTerms: "net30", state: "PA", saleChannelId: "Wholesale" });
  expect(validateImportRow("customers", row)).toEqual([]);
});
it("requires a choice when two headers compete for Brand and neither is the template key", () => {
  for (const headers of [["Product", "Brand", "Format"], ["Brand", "Product", "Format"]]) {
    const mapping = importColumnMapping("products_skus", headers);
    expect(mapping.product).toBe(-1);
    expect(canReviewImport("products_skus", mapping, headers, [{}])).toBe(false);
  }
});

it("matches display headers in any order, but prefers an exact key and never guesses a near match", () => {
  const headers = [" payment TERMS ", "State", "Name", "Customer type", "Sale channel", "saleChannelId", "Licence number"];
  const mapping = importColumnMapping("customers", headers);
  expect(mapping).toMatchObject({ paymentTerms: 0, state: 1, name: 2, type: 3, saleChannelId: 5, licenseNumber: -1 });
  for (const kind of IMPORT_KINDS) {
    const fields = IMPORT_FIELDS[kind];
    const labels = fields.map(f => IMPORT_FIELD_LABELS[f.name].toUpperCase()).reverse();
    const byLabel = importColumnMapping(kind, labels);
    const byKey = importColumnMapping(kind, parseCsv(importTemplateCsv(kind)).headers);
    fields.forEach(({ name }, index) => {
      expect(byLabel[name]).toBe(fields.length - index - 1);
      expect(byKey[name]).toBe(index);
    });
  }
});

it("imports payment labels and codes, but explains invalid terms in customer form words", () => {
  const terms = ["Net 30", " net 30 ", "net30", "Due on receipt", "NET 15", "Net 45"];
  const rows = mapCsvRows("customers", terms.map(term => [term]), { paymentTerms: 0 });
  expect(rows.map(row => row.paymentTerms)).toEqual(["net30", "net30", "net30", "due_on_receipt", "net15", "net 45"]);
  expect(validateImportRow("customers", rows[5])).toContain("Payment terms: choose Due on receipt, Net 15 or Net 30");
});

it("names the row cap the way the upload step writes it (#1150)", () => {
  expect(() => parseCsv(`a\n${"1\n".repeat(5001)}`)).toThrow("At most 5,000 rows per batch");
});
it("maps explicit fields and rejects blank, fractional cents and nondecimal numbers", () => {
  expect(mapCsvRows("products_skus", [["IPA", "2"]], { product: 0 })).toEqual([{ product: "IPA" }]);
  const ids = { skuId: crypto.randomUUID(), locationId: crypto.randomUUID(), binId: crypto.randomUUID() };
  for (const qty of ["", "NaN", "Infinity", "0x10", "1e3", "0", "-2"]) expect(validateImportRow("opening_balances", { ...ids, qty })).not.toEqual([]);
  expect(validateImportRow("opening_balances", { ...ids, qty: "1.25" })).toEqual([]);
  // record_inventory_movement refuses qty <> round(qty, 2); the preview must too.
  expect(validateImportRow("opening_balances", { ...ids, qty: "1.234" })).toEqual(["Quantity must be a positive number with at most two decimal places"]);
  expect(validateImportRow("opening_balances", { ...ids, qty: "1.230" })).toEqual([]);
  expect(validateImportRow("channel_prices", { saleChannelId: ids.skuId, priceGroupId: ids.skuId, formatId: ids.skuId, unitPriceCents: "1.2" })).not.toEqual([]);
  expect(validateImportRow("channel_prices", { saleChannelId: "Missing channel", priceGroupId: ids.skuId, formatId: ids.skuId, unitPriceCents: "1" }, { channels: [] })).toContain('Sale channel "Missing channel" was not found');
});

describe("product ABV (#2633)", () => {
  const product = (abv: string) => ({ product: "Pils", formatId: crypto.randomUUID(), abv });
  const range = ["ABV must be a percent from 0 to 99.99"];
  it("accepts a blank cell and the percents the brand form accepts", () => {
    for (const abv of ["", "0", "5.2", "5.555", "99.99"]) expect(validateImportRow("products_skus", product(abv)), abv).toEqual([]);
  });
  it("gives a cell the brand form refuses one ABV message", () => {
    for (const abv of ["-1", "100", "99.991"]) expect(validateImportRow("products_skus", product(abv)), abv).toEqual(range);
    for (const abv of ["strong", "5.2%", "1e1"]) expect(validateImportRow("products_skus", product(abv)), abv).toEqual(["ABV (%) must be a decimal"]);
  });
  it("leaves only the bad rows out of a mixed file, until they are fixed", () => {
    const rows = ["-1", "5.2", "100"].map(product);
    expect(readyImportRowNumbers(validateImportRows("products_skus", rows))).toEqual([2]);
    rows[0].abv = "1";
    expect(readyImportRowNumbers(validateImportRows("products_skus", rows))).toEqual([1, 2]);
  });
});

describe("named import references (#819)", () => {
  const channel = "2dcfae24-3898-4a49-9a7a-6b699302adcc";
  const location = "405a16c9-8b19-4f21-9d5c-c48dccddcfa5";
  const bin = "65d01e96-1635-4626-a5b8-4d57f2d7fb4f";
  const sku = "c4fba617-d414-450c-9d71-28f599456169";
  const lookups = {
    channels: [{ id: channel, name: "Wholesale" }],
    skus: [{ id: sku, name: "Lager half keg" }],
    locations: [{ id: location, name: "Cooler A" }],
    bins: [{ id: bin, name: "Shelf 1", location_id: location }],
  };
  const customer = { name: "Named reference", type: "retailer", state: "PA", saleChannelId: "  wHoLeSaLe  " };
  it("accepts a trimmed exact reference name without rewriting the command payload", () => {
    expect(validateImportRow("customers", customer)).toEqual([]);
    expect(validateImportRow("customers", customer, lookups)).toEqual([]);
    expect(customer.saleChannelId).toBe("  wHoLeSaLe  ");
    expect(validateImportRow("customers", { ...customer, saleChannelId: channel.toUpperCase() }, lookups)).toEqual([]);
  });
  it("reads any hex id as an id, as the RPC does, not only RFC-variant UUIDs", () => {
    const legacy = "00000000-0000-0000-0000-000000000001";
    expect(validateImportRow("customers", { ...customer, saleChannelId: legacy }, { ...lookups, channels: [{ id: legacy, name: "Legacy" }] })).toEqual([]);
  });
  it("blocks missing and ambiguous names instead of picking the first match", () => {
    expect(validateImportRow("customers", { ...customer, saleChannelId: "Whole" }, lookups)).toEqual(['Sale channel "Whole" was not found']);
    expect(validateImportRow("customers", customer, { ...lookups, channels: [...lookups.channels, { id: crypto.randomUUID(), name: " WHOLESALE " }] })).toEqual(['Sale channel: "wHoLeSaLe" matches 2 records; use the ID']);
  });
  it("matches a bin name only within the resolved location", () => {
    const bins = [...lookups.bins, { id: crypto.randomUUID(), name: "Shelf 1", location_id: crypto.randomUUID() }];
    expect(validateImportRow("opening_balances", { skuId: sku, locationId: "Cooler A", binId: "Shelf 1", qty: "2" }, { ...lookups, bins })).toEqual([]);
    expect(importLookupItems("opening_balances", "bins", { ...lookups, bins }, { locationId: "cooler a" })).toEqual(lookups.bins);
  });
  it("matches price formats within their resolved group and products against packaged formats", () => {
    const group = "a7d14f15-d9d4-45b2-b6d9-e5d96ae654a3";
    const formats = [
      { id: bin, name: "Pint", basis: "poured", price_group_id: group },
      { id: location, name: "Pint", basis: "poured", price_group_id: channel },
    ];
    const references = { ...lookups, groups: [{ id: group, name: "House beer" }], formats };
    expect(validateImportRow("channel_prices", { saleChannelId: "Wholesale", priceGroupId: "House beer", formatId: "Pint", unitPriceCents: "600" }, references)).toEqual([]);
    expect(validateImportRow("products_skus", { product: "Lager", formatId: "Pint" }, references)).toEqual(['Format "Pint" was not found']);
    expect(importLookupItems("channel_prices", "formats", references, { priceGroupId: "House beer" })).toEqual([formats[0]]);
    expect(validateImportRow("channel_prices", { saleChannelId: "Wholesale", priceGroupId: "House beer", formatId: location, unitPriceCents: "600" }, references)).toEqual(['Format "Pint" was not found']);
    expect(importLookupItems("products_skus", "formats", references, {})).toEqual([]);
  });
  it("checks bin membership using resolved location and bin identities", () => {
    const row = { skuId: "Lager half keg", locationId: "cooler a", binId: "Shelf 1", qty: "2" };
    expect(validateImportRow("opening_balances", row, lookups)).toEqual([]);
    expect(validateImportRow("opening_balances", { ...row, binId: bin }, { ...lookups, bins: [{ ...lookups.bins[0], location_id: crypto.randomUUID() }] })).toEqual(["Bin must belong to Location"]);
  });
});

it("keeps corrections and left-out rows in file order, never resending a committed opening balance", () => {
  const rows = [{ qty: "1" }, { qty: "typo" }, { qty: "5" }, { qty: "" }];
  const batch = { rows: [rows[0], rows[2]], previewRows: [1, 3] };
  const outcomes = [{ row: 1, status: "committed" as const }, { row: 2, status: "blocked" as const }];
  expect(importCorrectionRows(rows, batch, outcomes)).toEqual([rows[1], rows[2], rows[3]]);
  expect(importCorrectionRows([], batch, outcomes)).toEqual([rows[2]]);
});
it("keeps only the rows the preview marked ready", () => {
  const rows = [{ name: "a" }, { name: "b" }, { name: "c" }];
  expect(readyImportRows(rows, [[], ["type is required"], []])).toEqual([{ name: "a" }, { name: "c" }]);
});

it("numbers each sent row by its preview row, so outcome row 2 is preview row 3 when row 2 was blocked", () => {
  const sent = readyImportRowNumbers([[], ["type is required"], []]);
  expect(sent).toEqual([1, 3]);
  expect(sent[2 - 1]).toBe(3);
});

describe("within-file customer duplicates (#1314)", () => {
  const customer = { name: "QA dup", type: "retailer", state: "PA", saleChannelId: crypto.randomUUID() };
  it("blocks an existing trimmed customer name without folding case", () => {
    const lookups = { channels: [{ id: customer.saleChannelId, name: "Wholesale" }], customers: [{ id: "existing", name: "QA dup" }] };
    expect(validateImportRows("customers", [{ ...customer, name: " QA dup " }, { ...customer, name: "qa dup" }], lookups))
      .toEqual([["A customer with this name already exists"], []]);
  });
  it("blocks later ready rows by the server's name identity, not type or alias", () => {
    const rows = [customer, { ...customer, name: " QA dup ", type: "distributor", alias: "different" }, { ...customer, name: "Other", alias: "different" }];
    const validation = validateImportRows("customers", rows);
    expect(validation).toEqual([[], ["Duplicate of row 1: customer name"], []]);
    expect(readyImportRows(rows, validation)).toEqual([rows[0], rows[2]]);
    expect(readyImportRowNumbers(validation)).toEqual([1, 3]);
    expect(rows[1].name).toBe(" QA dup ");
  });
  it("keeps case significant but shares trimmed preview and execution identity", () => {
    expect(validateImportRows("customers", [customer, { ...customer, name: "qa dup" }])).toEqual([[], []]);
    for (const whitespace of ["\t", "\r\n", "\u00a0"]) {
      const padded = { ...customer, name: `${whitespace}QA dup${whitespace}` };
      expect(importRowKey("customers", padded, 1)).toBe(importRowKey("customers", customer, 0));
      expect(validateImportRows("customers", [customer, padded])).toEqual([[], ["Duplicate of row 1: customer name"]]);
      padded.name = `${whitespace}Different${whitespace}`;
      expect(validateImportRows("customers", [customer, padded])).toEqual([[], []]);
    }
  });
  it("lets a ready row through when an earlier same-name row is blocked, and recomputes after edits", () => {
    const rows = [{ ...customer, type: "" }, customer, { ...customer }];
    expect(readyImportRowNumbers(validateImportRows("customers", rows))).toEqual([2]);
    rows[0].type = "retailer";
    expect(validateImportRows("customers", rows)).toEqual([[], ["Duplicate of row 1: customer name"], ["Duplicate of row 1: customer name"]]);
    rows[0].name = "Different";
    expect(validateImportRows("customers", rows)).toEqual([[], [], ["Duplicate of row 2: customer name"]]);
  });
  it("does not mistake serialization keys or append rows for duplicate identities", () => {
    const product = { product: "Lager", formatId: crypto.randomUUID() };
    expect(validateImportRows("products_skus", [product, { ...product, formatId: crypto.randomUUID() }])).toEqual([[], []]);
    const shipTo = { customerId: crypto.randomUUID(), label: "Main", state: "PA" };
    expect(validateImportRows("ship_tos", [shipTo, shipTo])).toEqual([[], []]);
    const opening = { skuId: crypto.randomUUID(), locationId: crypto.randomUUID(), binId: crypto.randomUUID(), qty: "1" };
    expect(validateImportRows("opening_balances", [opening, opening])).toEqual([[], []]);
    const price = { saleChannelId: customer.saleChannelId, priceGroupId: crypto.randomUUID(), formatId: product.formatId, unitPriceCents: "100" };
    expect(validateImportRows("channel_prices", [price, price])).toEqual([[], []]);
  });
});


// #758: import_csv serializes rows that share a key, so they keep file order.
describe("importRowKey", () => {
  it("groups exactly the rows that can collide in the database", () => {
    const key = (kind: Parameters<typeof importRowKey>[0], row: Record<string, string>, index = 0) => importRowKey(kind, row, index);
    expect(key("customers", { name: " Acme " })).toBe(key("customers", { name: "Acme" }, 1));
    expect(key("customers", { name: "Acme" })).not.toBe(key("customers", { name: "acme" }, 1));
    expect(key("products_skus", { product: "IPA", formatId: "a" })).toBe(key("products_skus", { product: "IPA", formatId: "b" }, 1));
    const cell = { saleChannelId: "s", priceGroupId: "g", formatId: "F" };
    expect(key("channel_prices", cell)).toBe(key("channel_prices", { ...cell, formatId: "f" }, 1));
    expect(key("ship_tos", { customerId: "c" })).not.toBe(key("ship_tos", { customerId: "c" }, 1));
    expect(key("opening_balances", { skuId: "s" })).not.toBe(key("opening_balances", { skuId: "s" }, 1));
  });
});

// docs/plans/lolev-orders.md task 2: country and alias are optional CSV columns;
// state, and a ship-to's street, city and ZIP, are required only for US rows.
describe("country and alias columns", () => {
  const channel = crypto.randomUUID();
  it("a customer row takes country and alias; state is required only for US", () => {
    expect(validateImportRow("customers", { name: "River", type: "distributor", country: "CN", alias: "china", saleChannelId: channel })).toEqual([]);
    expect(validateImportRow("customers", { name: "Cedar Distribution", type: "distributor", saleChannelId: channel })).toEqual(["State is required"]);
    expect(validateImportRow("customers", { name: "Cedar Distribution", type: "distributor", country: "US", saleChannelId: channel })).toEqual(["State is required"]);
    expect(validateImportRow("customers", { name: "Cedar Distribution", type: "distributor", state: "PA", saleChannelId: channel })).toEqual([]);
    expect(validateImportRow("customers", { name: "River", type: "distributor", country: "XX", saleChannelId: channel }).join(" ")).toMatch(/Country/);
    expect(validateImportRow("customers", { name: "River", type: "distributor", country: "CN", state: "PA", saleChannelId: channel }).join(" ")).toMatch(/State/);
  });
  it("a foreign ship-to row needs only its customer and label", () => {
    const customerId = crypto.randomUUID();
    expect(validateImportRow("ship_tos", { customerId, label: "Main", country: "JP" })).toEqual([]);
    // A US ship-to needs only its state; street, city and ZIP are optional (user, 2026-10-15).
    expect(validateImportRow("ship_tos", { customerId, label: "Main" })).toEqual(["State is required"]);
    expect(validateImportRow("ship_tos", { customerId, label: "Main", state: "OH" })).toEqual([]);
  });
});

it("downloads friendly template filenames and stable keys with an example that cannot import (#1315)", () => {
  for (const kind of IMPORT_KINDS) {
    const fields = IMPORT_FIELDS[kind], names = fields.map(field => field.name);
    const template = importTemplateCsv(kind), parsed = parseCsv(template);
    expect(importTemplateName(kind)).toMatch(/^[a-z-]+-template\.csv$/);
    expect(template).not.toMatch(/[0-9a-f]{8}-[0-9a-f-]{27,}/i);
    expect(parsed.headers).toEqual(names);
    expect(parsed.rows).toHaveLength(1);
    const [example] = mapCsvRows(kind, parsed.rows, Object.fromEntries(names.map((name, index) => [name, index])));
    const blankRequired = fields.find(field => field.required && !example[field.name]);
    expect(blankRequired).toBeDefined();
    expect(validateImportRow(kind, example)).toContain(`${IMPORT_FIELD_LABELS[blankRequired!.name]} is required`);
    expect(readyImportRows([example], [validateImportRow(kind, example)])).toEqual([]);
  }
});

it("requires valid column matches for all kinds without requiring US-only fields on foreign rows (#1315)", () => {
  for (const kind of IMPORT_KINDS) {
    const headers = IMPORT_FIELDS[kind].map(field => field.name);
    const mapping = Object.fromEntries(headers.map((name, index) => [name, index]));
    expect(canReviewImport(kind, mapping, headers, [{}])).toBe(true);
    expect(canReviewImport(kind, mapping, headers, [])).toBe(false);
    expect(canReviewImport(kind, {}, headers, [{}])).toBe(false);
    for (const field of IMPORT_FIELDS[kind].filter(field => field.required)) {
      for (const column of [-1, headers.length, 0.5, NaN]) {
        expect(canReviewImport(kind, { ...mapping, [field.name]: column }, headers, [{}])).toBe(false);
      }
    }
  }
  const headers = ["name", "type", "saleChannelId", "country"];
  const mapping = { name: 0, type: 1, saleChannelId: 2, country: 3 };
  expect(canReviewImport("customers", mapping, headers, [{ country: "JP" }])).toBe(true);
  expect(canReviewImport("customers", mapping, headers, [{ country: "US" }])).toBe(false);
  expect(canReviewImport("customers", mapping, headers, [{ country: "JP" }, { country: "" }])).toBe(false);
});

it("explains price bounds in readable cents while leaving payload values untouched (#1315)", () => {
  const row = { saleChannelId: "Wholesale", priceGroupId: "House beer", formatId: "Half keg", unitPriceCents: "1.5" };
  expect(validateImportRow("channel_prices", row)).toEqual(["Unit price (cents) must be a whole number from 0 to 2,147,483,647 (100 cents = $1)"]);
  expect(row.unitPriceCents).toBe("1.5");
});

describe("importRowSummary (#2473)", () => {
  const id = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`, unknown = id(9);
  const lookups = {
    skus: [{ id: id(1), name: "Night Ferry Stout · Sixtel keg" }], locations: [{ id: id(2), name: "Demo Warehouse" }],
    bins: [{ id: id(3), name: "Cold", location_id: id(2) }], channels: [{ id: id(4), name: "Wholesale" }],
    groups: [{ id: id(5), name: "Demo Core" }], formats: [{ id: id(6), name: "Sixtel keg" }],
    customers: [{ id: id(7), name: "Ridgeline Tavern" }],
  };
  const price = { saleChannelId: "Wholesale", priceGroupId: "Demo Core", formatId: "Sixtel keg" };

  it("reads an opening balance as its SKU, location, bin and quantity, by name or by ID", () => {
    const named = { skuId: " Night Ferry Stout · Sixtel keg ", locationId: "Demo Warehouse", binId: "Cold", qty: "500" };
    const byId = { skuId: id(1).toUpperCase(), locationId: id(2), binId: id(3), qty: "500" };
    for (const row of [named, byId]) expect(importRowSummary("opening_balances", row, lookups)).toBe("Night Ferry Stout · Sixtel keg · Demo Warehouse / Cold · 500");
  });
  it("shows an ID as typed when no record has it, and leaves blank cells out", () => {
    expect(importRowSummary("opening_balances", { skuId: unknown, locationId: id(2), binId: "", qty: "5" }, lookups)).toBe(`${unknown} · Demo Warehouse · 5`);
    expect(importRowSummary("opening_balances", {}, lookups)).toBe("");
  });
  it("reads a channel price in dollars, and as typed when it is not a whole number of cents", () => {
    const summary = (unitPriceCents: string) => importRowSummary("channel_prices", { ...price, unitPriceCents }, lookups);
    expect(summary(" 185 ")).toBe("Wholesale · Demo Core · Sixtel keg · $1.85");
    for (const typed of ["1.85", "$185", "-185", "2147483648"]) expect(summary(typed)).toBe(`Wholesale · Demo Core · Sixtel keg · ${typed}`);
    expect(importRowSummary("channel_prices", { saleChannelId: id(4), priceGroupId: id(5), formatId: id(6), unitPriceCents: "0" }, lookups)).toBe("Wholesale · Demo Core · Sixtel keg · $0.00");
  });
  it("reads a ship-to as its customer and label", () => {
    for (const customerId of ["Ridgeline Tavern", id(7)]) expect(importRowSummary("ship_tos", { customerId, label: "Loading dock", city: "Erie" }, lookups)).toBe("Ridgeline Tavern · Loading dock");
  });
  it("keeps a customer's and a product's own name, empty when it is blank", () => {
    expect(importRowSummary("customers", { name: " Al’s Bar ", type: "retailer" }, lookups)).toBe("Al’s Bar");
    expect(importRowSummary("products_skus", { product: "Pils", sku_name: "Pils half keg" }, lookups)).toBe("Pils");
    expect(importRowSummary("customers", { name: " " }, lookups)).toBe("");
  });
});
