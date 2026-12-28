import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { startTestApp, cookieClient } from "./helpers.js";

// Modeled on the user's multi-tab "Budget Use This One.xlsx" (Expenses + Income tabs, headers on row 7).
function buildUserWorkbook({ expenseRows = 6, incomeRows = 4 } = {}) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Instructions"], ["Enter expenses on the Expenses tab."], ["Date", "Store / Vendor", "$ Amount"]]), "Instructions");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Variance to Budget Detail"], [], ["Category", "Budget", "Actual"], ["Groceries", 400, 300]]), "Variance to Budget Detail");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [], ["", "Expense Categories"], ["", 1, "Tithe"], ["", 2, "Groceries"], ["", 3, "Life Insurance"], [],
    ["", "Income Categories"], ["", 1, "Primary Paycheck"], ["", 2, "Rental Property A"],
  ]), "Expense and Income Categories");

  const expenses = [
    [],
    ["", "Expense Data"],
    [],
    ["", "Example:"],
    ["", "04-01-2021", "Amazon", "$100.00", "Electronics", "Computer monitor"],
    [],
    ["", "Date (MM-DD-YYYY)", "Store / Vendor", "$ Amount", "Expense Category", "Notes (Optional)"],
    ["", "01-01-2020", "Thrivent", "$17.94", "Life Insurance", ""],
    ["", "01-08-2020", "State Farm", 56.5, "Car Insurance", ""],
    ["", "1/15/2020", "Publix", "$1,300.00", "Groceries", ""],
    ["", "02-10-2021", "Blank row", "--", "Groceries", ""],
    ["", "03-05-2026", "Kroger", "$82.15", "Groceries", "weekly"],
    ["", "12-25-2026", "Target", 40, "Miscellaneous", ""],
  ];
  for (let i = 6; i < expenseRows; i += 1) {
    expenses.push(["", "06-15-2023", "Vendor " + i, "$10.00", "Groceries", ""]);
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(expenses), "Expenses");

  const income = [
    [],
    ["", "Income Data"],
    [],
    ["", "Example:"],
    ["", "02-20-2017", "X company", "$2,000.00", "Job", "Bonus"],
    [],
    ["", "Date (MM-DD-YYYY)", "Source", "$ Amount", "Income Category", "Notes (Optional)"],
    ["", "01-02-2020", "Acme Payroll", "$150.68", "Primary Paycheck", ""],
    ["", "01-11-2020", "Acme Payroll", "$192.55", "Primary Paycheck", ""],
    ["", "03-01-2020", "Tenant", "$900.00", "Rental Property A", ""],
    ["", "03-15-2020", "Repair", "($3,292.00)", "Rental Property A", "repairs"],
    ["", "04-01-2020", "Nothing", "--", "", ""],
  ];
  for (let i = 5; i < incomeRows; i += 1) {
    income.push(["", "07-01-2024", "Acme Payroll", "$100.00", "Primary Paycheck", ""]);
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(income), "Income");
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" });
}

async function signup(client, email) {
  const res = await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password1" } });
  assert.equal(res.status, 200);
}

test("Expenses and Income tabs with row-7 headers are detected; Example rows are skipped", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    await signup(a, "ei@example.com");
    const preview = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "Budget Use This One.xlsx", data: buildUserWorkbook() } });
    assert.equal(preview.status, 200);
    const roles = Object.fromEntries(preview.data.sheets.map((s) => [s.name, s.roles.join(",")]));
    assert.equal(roles.Expenses, "transactions");
    assert.equal(roles.Income, "transactions");
    assert.equal(roles.Instructions, "ignored");
    const txs = preview.data.transactions;
    assert.equal(txs.length, 9, JSON.stringify(txs));
    assert.equal(txs.some((t) => t.name === "Amazon" || t.name === "X company"), false, "Example rows must not import");
    assert.equal(txs.some((t) => t.name === "Blank row" || t.name === "Nothing"), false, "-- rows skipped");

    const thrivent = txs.find((t) => t.name === "Thrivent");
    assert.equal(thrivent.date, "2020-01-01");
    assert.equal(thrivent.amount, 17.94);
    assert.equal(thrivent.category, "Life Insurance");
    assert.equal(txs.find((t) => t.name === "Publix").amount, 1300);
    assert.equal(txs.find((t) => t.name === "Publix").date, "2020-01-15");
    assert.equal(txs.find((t) => t.name === "State Farm").date, "2020-01-08");

    const acme = txs.find((t) => t.name === "Acme Payroll" && t.amount === -150.68);
    assert.ok(acme, "income stored negative");
    assert.equal(acme.date, "2020-01-02");
    const repair = txs.find((t) => t.name === "Repair");
    assert.equal(repair.amount, 3292, "parenthesized income adjustment stored positive");
    assert.equal(repair.direction, "income");
    assert.deepEqual(preview.data.dateSpan, { start: "2020-01-01", end: "2026-12-25" });

    const cats = preview.data.expenseCategories.map((c) => c.name);
    assert.ok(cats.includes("Groceries"));
    assert.ok(preview.data.incomeCategories.map((c) => c.name).includes("Primary Paycheck"));
  } finally {
    await app.close();
  }
});

test("commit imports both tabs with correct signs, categories, and income adjustments net out", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    await signup(a, "ei-commit@example.com");
    const data = buildUserWorkbook();
    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "Budget Use This One.xlsx", data, mode: "merge" } });
    assert.equal(commit.status, 200);
    assert.equal(commit.data.transactionsImported, 9);

    const userId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("ei-commit@example.com").id;
    const rows = app.db.prepare("SELECT t.*, c.name AS category_name, c.kind FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.user_id = ?").all(userId);
    assert.equal(rows.length, 9);
    const repair = rows.find((r) => r.name === "Repair");
    assert.equal(repair.category_name, "Rental Property A");
    assert.equal(repair.kind, "income");
    assert.equal(rows.find((r) => r.name === "Acme Payroll").category_name, "Primary Paycheck");
    assert.equal(rows.find((r) => r.name === "Thrivent").category_name, "Life Insurance");

    const cf = await a.request("/api/cashflow");
    // cashflow is current month only; check variance over full range instead.
    assert.equal(cf.status, 200);
    const v = await a.request("/api/variance?start=2020-01-01&end=2026-12-31");
    assert.equal(v.status, 200);
    const rental = v.data.income.find((c) => c.name === "Rental Property A");
    assert.equal(Math.round(rental.actual * 100) / 100, 900 - 3292);
    const primary = v.data.income.find((c) => c.name === "Primary Paycheck");
    assert.equal(Math.round(primary.actual * 100) / 100, 343.23);
    const groceries = v.data.expenses.find((c) => c.name === "Groceries");
    assert.equal(Math.round(groceries.actual * 100) / 100, 1382.15);
    assert.equal(v.data.expenses.some((c) => c.transactions.some((t) => t.name === "Repair")), false, "adjustment is not an expense");

    const again = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "Budget Use This One.xlsx", data, mode: "merge" } });
    assert.equal(again.data.transactionsImported, 0);
    assert.equal(again.data.duplicatesSkipped, 9);
  } finally {
    await app.close();
  }
});

test("date-range filter limits which transactions are imported", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    await signup(a, "ei-range@example.com");
    const data = buildUserWorkbook();
    const preview = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "b.xlsx", data, startDate: "2026-01-01", endDate: "2026-12-31" } });
    assert.equal(preview.data.counts.transactions, 2);
    assert.equal(preview.data.counts.outsideDateRange, 7);
    assert.deepEqual(preview.data.transactions.map((t) => t.name).sort(), ["Kroger", "Target"]);

    const before = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "b.xlsx", data, endDate: "2020-12-31" } });
    assert.equal(before.data.counts.transactions, 7);

    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "b.xlsx", data, startDate: "2026-01-01", endDate: "2026-12-31" } });
    assert.equal(commit.data.transactionsImported, 2);
    const userId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("ei-range@example.com").id;
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(userId).n, 2);
  } finally {
    await app.close();
  }
});

test("large multi-year workbook (5,000 rows) imports quickly and stays user-scoped", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await signup(a, "ei-big@example.com");
    await signup(b, "ei-big-other@example.com");
    const data = buildUserWorkbook({ expenseRows: 3500, incomeRows: 1500 });
    const started = Date.now();
    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "big.xlsx", data } });
    const elapsed = Date.now() - started;
    assert.equal(commit.status, 200);
    assert.equal(commit.data.transactionsImported, 4998);
    assert.ok(elapsed < 5000, "import took " + elapsed + "ms");
    const bId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("ei-big-other@example.com").id;
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(bId).n, 0);
  } finally {
    await app.close();
  }
});
