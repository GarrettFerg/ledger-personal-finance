import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as XLSX from "xlsx";
import { startTestApp, cookieClient } from "./helpers.js";
import { analyzeUpload } from "../server/sheetImport.js";

// Workbook shaped like the user's budget spreadsheet: Expenses tab (Store / Vendor)
// and Income tab (Source), headers on row 7, an Example block above the headers.
function dateCell(serial) {
  return { t: "n", v: serial, z: "mm-dd-yyyy" };
}

function buildWorkbook({ fixed = true } = {}) {
  const wb = XLSX.utils.book_new();
  const expenses = [
    [],
    ["", "Expense Data"],
    [],
    ["", "Example:"],
    ["", "04-01-2021", "Amazon", "$100.00", "Electronics", "Computer monitor"],
    [],
    ["", "Date (MM-DD-YYYY)", "Store / Vendor", "$ Amount", "Expense Category", "Notes (Optional)"],
    ["", dateCell(46357), "Kroger", "$82.15", "Groceries", ""],                 // 2026-12-01
    ["", dateCell(46356.9999884259), "Publix", "$1,503.00", "Groceries", ""],   // 2026-12-01 stored with float noise
    ["", dateCell(46358), "", 102, "Life Insurance", ""],                       // blank Store / Vendor
    ["", dateCell(46359), "", "$144.00", "Miscellaneous", ""],                  // blank Store / Vendor
    ["", dateCell(46360), "", 25, "", "Birthday card"],                         // blank vendor + category -> notes
    ["", dateCell(46361), "", 9, "", ""],                                       // blank vendor, category, notes -> "Expense"
    ["", dateCell(46362), "Total Wine", 31.5, "Miscellaneous", ""],             // real merchant starting with Total
    ["", dateCell(46363), "Netflix", 15.49, "Subscriptions", ""],               // amount replaced by a formula cell below
    ["", dateCell(46364), "Refund store", -12, "Miscellaneous", ""],
    ["", "Total Expenses", "", "$1,900.00", "", ""],
    ["", "", "Grand Total", 1900, "", ""],
  ];
  if (!fixed) {
    // Simulate the OLD buggy import: blank-vendor rows missing and Dec 1 shifted to Nov 30.
    expenses[7][1] = dateCell(46356);
    expenses[8][1] = dateCell(46356);
    expenses.splice(9, 4);
  }
  const ws = XLSX.utils.aoa_to_sheet(expenses);
  ws.D15 = { t: "n", f: "10+5.49", v: 15.49 };
  XLSX.utils.book_append_sheet(wb, ws, "Expenses");

  const income = [
    [],
    ["", "Income Data"],
    [],
    ["", "Example:"],
    ["", "02-20-2017", "X company", "$2,000.00", "Job", "Bonus"],
    [],
    ["", "Date (MM-DD-YYYY)", "Source", "$ Amount", "Income Category", "Notes (Optional)"],
    ["", dateCell(46357), "", "$2,100.00", "Primary Paycheck", ""],                // blank Source
    ["", dateCell(46364), "Acme Payroll", 2050, "Primary Paycheck", ""],
    ["", dateCell(46364), "", 1800, "Secondary Paycheck", ""],                     // blank Source
    ["", "", "", "$5,950.00", "Total Income", ""],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(income), "Income");
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" });
}

async function signup(client, email) {
  const res = await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password1" } });
  assert.equal(res.status, 200);
}

test("blank Store / Vendor and blank Source rows import using category / notes fallback", () => {
  const a = analyzeUpload({ filename: "b.xlsx", data: buildWorkbook() });
  const txs = a.transactions;
  const blankLife = txs.find((t) => t.category === "Life Insurance");
  assert.ok(blankLife, "blank-vendor Life Insurance row kept");
  assert.equal(blankLife.name, "Life Insurance");
  assert.equal(blankLife.amount, 102);
  const misc = txs.find((t) => t.category === "Miscellaneous" && t.amount === 144);
  assert.ok(misc, "blank-vendor Miscellaneous row kept");
  assert.equal(misc.name, "Miscellaneous");
  assert.equal(txs.find((t) => t.notes === "Birthday card")?.name, "Birthday card", "falls back to notes");
  assert.equal(txs.find((t) => t.amount === 9)?.name, "Expense", "falls back to Expense");
  const primary = txs.find((t) => t.category === "Primary Paycheck" && Math.abs(t.amount) === 2100);
  assert.ok(primary, "blank-Source income row kept");
  assert.equal(primary.name, "Primary Paycheck");
  assert.equal(primary.amount, -2100, "income stored negative");
  assert.equal(txs.find((t) => t.category === "Secondary Paycheck")?.name, "Secondary Paycheck");
  assert.equal(txs.some((t) => t.name === "Amazon" || t.name === "X company"), false, "Example rows skipped");
  assert.equal(txs.some((t) => /^(total expenses|grand total|expense)$/i.test(t.name) && t.amount === 1900), false, "summary rows skipped");
  assert.equal(txs.some((t) => t.category === "Total Income"), false, "Total Income summary skipped");
  assert.ok(txs.find((t) => t.name === "Total Wine"), "merchant 'Total Wine' kept");
  assert.equal(txs.find((t) => t.name === "Publix")?.amount, 1503, "$1,503.00 parsed");
  assert.equal(txs.find((t) => t.name === "Netflix")?.amount, 15.49, "formula amount parsed");
  assert.equal(txs.find((t) => t.name === "Refund store")?.amount, 12, "negative amount kept on Expenses tab");
  assert.equal(txs.length, 12, JSON.stringify(txs.map((t) => [t.date, t.name, t.amount])));
});

test("Excel serial dates for 2026-12-01 (including float noise) import as 2026-12-01 under TZ=UTC and TZ=America/New_York", () => {
  const data = buildWorkbook();
  const moduleUrl = new URL("../server/sheetImport.js", import.meta.url).href;
  for (const tz of ["UTC", "America/New_York", "Asia/Tokyo", "Pacific/Honolulu"]) {
    const script = "import { analyzeUpload } from " + JSON.stringify(moduleUrl) + ";\n"
      + "const a = analyzeUpload({ filename: 'b.xlsx', data: " + JSON.stringify(data) + " });\n"
      + "console.log(JSON.stringify(a.transactions.filter((t) => t.name === 'Kroger' || t.name === 'Publix' || (t.name === 'Primary Paycheck' && Math.abs(t.amount) === 2100)).map((t) => t.name + '@' + t.date)));";
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TZ: tz }, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    const got = JSON.parse(child.stdout.trim());
    assert.deepEqual(got, ["Kroger@2026-12-01", "Publix@2026-12-01", "Primary Paycheck@2026-12-01"], "TZ=" + tz);
  }
});

test("refresh previous spreadsheet entries replaces old sheet rows, keeps plaid/manual/csv, no duplicates", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    await signup(a, "refresh@example.com");
    const userId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("refresh@example.com").id;
    const oldData = buildWorkbook({ fixed: false });
    const newData = buildWorkbook();

    const first = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "old.xlsx", data: oldData, mode: "merge" } });
    assert.equal(first.status, 200);
    assert.equal(first.data.transactionsImported, 8, "old buggy import: 4 blank rows dropped, 2 shifted to Nov 30");

    const ins = app.db.prepare("INSERT INTO transactions (user_id, external_id, date, amount, merchant_name, name, source) VALUES (?, ?, ?, ?, ?, ?, ?)");
    ins.run(userId, "plaid-1", "2026-12-05", 44.1, "Shell", "Shell", "plaid");
    ins.run(userId, "manual-1", "2026-12-06", 20, "Cash", "Cash", "manual");
    ins.run(userId, "csv-1", "2026-12-07", 11, "CSV Shop", "CSV Shop", "csv");
    // A bank-synced copy of a sheet row must still be treated as a duplicate in refresh mode.
    ins.run(userId, "plaid-2", "2026-12-02", 102, "Life Insurance", "Life Insurance", "plaid");
    const catsBefore = app.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?").get(userId).n;

    const normal = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "new.xlsx", data: newData } });
    assert.equal(normal.data.counts.transactions, 12);
    assert.ok(normal.data.counts.duplicateTransactions >= 3, "without refresh, earlier sheet rows count as duplicates");
    assert.equal(normal.data.replacingSheetTransactions, 0);

    const refresh = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "new.xlsx", data: newData, replaceSheetTransactions: true } });
    assert.equal(refresh.data.replacingSheetTransactions, 8);
    assert.equal(refresh.data.counts.replacingSheetTransactions, 8);
    assert.equal(refresh.data.counts.duplicateTransactions, 1, "only the Plaid Life Insurance copy is a duplicate");
    assert.equal(refresh.data.counts.newTransactions, 11);

    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "new.xlsx", data: newData, mode: "merge", replaceSheetTransactions: true } });
    assert.equal(commit.status, 200);
    assert.equal(commit.data.replacedSheetTransactions, 8);
    assert.equal(commit.data.transactionsImported, 11);
    assert.equal(commit.data.duplicatesSkipped, 1);

    const rows = app.db.prepare("SELECT date, name, amount, source FROM transactions WHERE user_id = ? ORDER BY date, name").all(userId);
    const sheetRows = rows.filter((r) => r.source === "sheet");
    assert.equal(sheetRows.some((r) => r.date === "2026-11-30"), false, "shifted Nov 30 rows removed");
    assert.equal(sheetRows.filter((r) => r.date === "2026-12-01").length, 3, "Dec 1 Kroger, Publix, Primary Paycheck");
    assert.equal(sheetRows.filter((r) => r.name === "Life Insurance").length, 0, "blank-vendor Life Insurance matched the Plaid copy, not doubled");
    assert.equal(sheetRows.filter((r) => r.name === "Miscellaneous" && r.amount === 144).length, 1);
    assert.equal(sheetRows.filter((r) => r.name === "Secondary Paycheck").length, 1);
    for (const src of ["plaid", "manual", "csv"]) {
      assert.equal(rows.filter((r) => r.source === src).length, src === "plaid" ? 2 : 1, src + " rows preserved");
    }
    const keys = rows.map((r) => r.date + "|" + r.name + "|" + r.amount + "|" + r.source);
    assert.equal(new Set(keys).size, keys.length, "no duplicate rows: " + JSON.stringify(keys));
    assert.ok(app.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?").get(userId).n >= catsBefore, "categories kept");

    const again = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "new.xlsx", data: newData, mode: "merge", replaceSheetTransactions: true } });
    assert.equal(again.data.replacedSheetTransactions, 11);
    assert.equal(again.data.transactionsImported, 11);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(userId).n, rows.length);
  } finally {
    await app.close();
  }
});

test("refresh respects the date range and never touches other users", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await signup(a, "range-a@example.com");
    await signup(b, "range-b@example.com");
    const newData = buildWorkbook();
    await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "n.xlsx", data: newData, mode: "merge" } });
    await b.request("/api/import/sheet/commit", { method: "POST", body: { filename: "n.xlsx", data: newData, mode: "merge" } });
    const aId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("range-a@example.com").id;
    const bId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("range-b@example.com").id;
    const ins = app.db.prepare("INSERT INTO transactions (user_id, external_id, date, amount, merchant_name, name, source) VALUES (?, ?, ?, ?, ?, ?, 'sheet')");
    ins.run(aId, "sheet-old-nov", "2026-11-15", 50, "November shop", "November shop");
    ins.run(aId, "sheet-old-jan", "2027-01-03", 60, "January shop", "January shop");
    ins.run(aId, "manual-dec", "2026-12-03", 5, "Manual Dec", "Manual Dec");
    app.db.prepare("UPDATE transactions SET source = 'manual' WHERE external_id = 'manual-dec'").run();

    const preview = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "n.xlsx", data: newData, replaceSheetTransactions: true, startDate: "2026-12-01", endDate: "2026-12-31", keepAllDates: true } });
    assert.equal(preview.data.transactions.length, 12, "keepAllDates returns every row");
    assert.equal(preview.data.replacingSheetTransactions, 12, "only December sheet rows counted");

    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "n.xlsx", data: newData, mode: "merge", replaceSheetTransactions: true, startDate: "2026-12-01", endDate: "2026-12-31" } });
    assert.equal(commit.status, 200);
    assert.equal(commit.data.replacedSheetTransactions, 12);
    assert.equal(commit.data.transactionsImported, 12);
    const aRows = app.db.prepare("SELECT date, name, source FROM transactions WHERE user_id = ?").all(aId);
    assert.ok(aRows.find((r) => r.name === "November shop"), "November sheet row outside range kept");
    assert.ok(aRows.find((r) => r.name === "January shop"), "January sheet row outside range kept");
    assert.ok(aRows.find((r) => r.name === "Manual Dec" && r.source === "manual"), "manual row inside range kept");
    assert.equal(aRows.filter((r) => r.source === "sheet" && r.date >= "2026-12-01" && r.date <= "2026-12-31").length, 12);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(bId).n, 12, "other user's sheet rows untouched");
  } finally {
    await app.close();
  }
});
