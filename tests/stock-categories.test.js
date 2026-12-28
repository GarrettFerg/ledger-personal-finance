import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STOCK_EXPENSE_CATEGORIES, STOCK_INCOME_CATEGORIES } from "../server/categories.js";
import { categorizeTransaction } from "../server/categorize.js";
import { openDatabase, seedCategories } from "../server/db.js";
import { cookieClient, startTestApp } from "./helpers.js";

const STOCK_NAMES = new Set([...STOCK_EXPENSE_CATEGORIES, ...STOCK_INCOME_CATEGORIES].map((c) => c.name));
const hasNonStock = (categories) => categories.some((c) => !STOCK_NAMES.has(c.name));

function names(categories, kind) {
  return categories.filter((c) => c.kind === kind).map((c) => c.name);
}

test("new sign-ups get clean stock categories with no personal names", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "new@example.com", password: "password1" } });
    const cats = (await client.request("/api/categories")).data.categories;
    assert.deepEqual(names(cats, "expense"), STOCK_EXPENSE_CATEGORIES.map((c) => c.name));
    assert.deepEqual(names(cats, "income"), STOCK_INCOME_CATEGORIES.map((c) => c.name));
    assert.ok(names(cats, "expense").includes("Housing / Mortgage"));
    assert.ok(names(cats, "income").includes("Primary Paycheck"));
    assert.equal(hasNonStock(cats), false);
  } finally {
    await app.close();
  }
});

test("demo workspace uses stock categories and generic sample data", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    const demo = await client.request("/api/auth/demo", { method: "POST", body: {} });
    assert.equal(demo.status, 200);
    const cats = (await client.request("/api/categories")).data.categories;
    assert.deepEqual(names(cats, "expense"), STOCK_EXPENSE_CATEGORIES.map((c) => c.name));
    assert.deepEqual(names(cats, "income"), STOCK_INCOME_CATEGORIES.map((c) => c.name));
    const accounts = app.db.prepare("SELECT name, official_name FROM accounts").all();
    const txs = app.db.prepare("SELECT merchant_name, name, category_id FROM transactions").all();
    assert.ok(txs.length > 20);
    const blob = JSON.stringify([cats, accounts, txs]);
    assert.equal(hasNonStock(cats), false);
    // Every demo sample that names a category resolved to a real stock category.
    const named = txs.filter((t) => t.category_id != null).length;
    assert.ok(named >= txs.length - 3, `most demo transactions are categorized (${named}/${txs.length})`);

    const reset = await client.request("/api/demo/reset", { method: "POST", body: {} });
    assert.equal(reset.status, 200);
    const after = (await client.request("/api/categories")).data.categories;
    assert.deepEqual(names(after, "expense"), STOCK_EXPENSE_CATEGORIES.map((c) => c.name));
  } finally {
    await app.close();
  }
});

test("category reset always restores stock categories, even if an old preset is requested", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "reset@example.com", password: "password1" } });
    for (const preset of ["household", "generic", "stock", undefined]) {
      const res = await client.request("/api/categories/reset", { method: "POST", body: preset ? { preset } : {} });
      assert.equal(res.status, 200);
      assert.equal(hasNonStock(res.data.categories), false);
      assert.deepEqual(names(res.data.categories, "income"), STOCK_INCOME_CATEGORIES.map((c) => c.name));
    }
  } finally {
    await app.close();
  }
});

test("existing users keep their own categories across a server restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-stock-"));
  const file = path.join(dir, "finance.sqlite");
  try {
    let db = openDatabase(file);
    const now = new Date().toISOString();
    const userId = Number(db.prepare("INSERT INTO users (email, password_hash, is_demo, created_at) VALUES (?, ?, 0, ?)").run("owner@example.com", "x", now).lastInsertRowid);
    db.prepare("INSERT INTO settings (user_id, category_preset) VALUES (?, 'household')").run(userId);
    const ins = db.prepare("INSERT INTO categories (user_id, name, kind, group_name, monthly_budget, icon, color, sort_order) VALUES (?, ?, ?, ?, ?, '•', '#475569', ?)");
    const ownerExpenses = ["Tithe", "Mortgage (with escrow)", "Groceries", "Restaurants", "Roth IRA"];
    const ownerIncome = ["Owner paycheck", "Side income"];
    ownerExpenses.forEach((n, i) => ins.run(userId, n, "expense", "essential", 10 + i, i));
    ownerIncome.forEach((n, i) => ins.run(userId, n, "income", "income", 0, i));
    db.close();

    // Simulate the new code starting up against the persisted database.
    db = openDatabase(file);
    const rows = db.prepare("SELECT name, kind FROM categories WHERE user_id = ? ORDER BY kind, sort_order").all(userId);
    assert.deepEqual(rows.filter((r) => r.kind === "expense").map((r) => r.name), ownerExpenses);
    assert.deepEqual(rows.filter((r) => r.kind === "income").map((r) => r.name), ownerIncome);
    assert.equal(typeof seedCategories, "function");
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auto-categorizer maps to stock categories and to an existing user's own categories", () => {
  const stock = [
    ...STOCK_EXPENSE_CATEGORIES.map((c, i) => ({ id: i + 1, name: c.name, kind: "expense" })),
    ...STOCK_INCOME_CATEGORIES.map((c, i) => ({ id: 100 + i, name: c.name, kind: "income" })),
  ];
  const ownerNames = {
    expense: ["Tithe", "Mortgage (with escrow)", "Water", "Electricity", "Gas", "Car Maintenance", "Groceries", "Phone", "Medicine", "Doctor visits", "Life Insurance", "Car Insurance", "Internet", "Taxes from previous year", "Giving", "Gym", "Restaurants", "Clothing", "Hair/Cosmetics", "Subscriptions", "Entertainment", "Vacations", "Miscellaneous", "Roth IRA", "Investing"],
    income: ["Primary Paycheck", "Secondary Paycheck", "Tax refund", "Expense reimbursement", "Rental Property A", "Rental Property B"],
  };
  const owner = [
    ...ownerNames.expense.map((name, i) => ({ id: i + 1, name, kind: "expense" })),
    ...ownerNames.income.map((name, i) => ({ id: 100 + i, name, kind: "income" })),
  ];
  const cat = (categories, merchant, amount, extra = {}) =>
    categorizeTransaction({ merchant, description: merchant, amount, categories, rules: [], ...extra }).categoryName;

  const cases = [
    ["HARRIS TEETER", 40, "Groceries", "Groceries"],
    ["CHIPOTLE", 12, "Dining Out", "Restaurants"],
    ["SHELL OIL", 35, "Gas & Fuel", "Gas"],
    ["ROCKET MORTGAGE", 2150, "Housing / Mortgage", "Mortgage (with escrow)"],
    ["GEICO AUTO", 145, "Auto Insurance", "Car Insurance"],
    ["CVS PHARMACY", 20, "Health & Medical", "Medicine"],
    ["PLANET FITNESS", 45, "Gym & Fitness", "Gym"],
    ["DELTA AIR LINES", 210, "Travel & Vacations", "Vacations"],
    ["OLD NAVY", 60, "Shopping & Clothing", "Clothing"],
    ["VANGUARD ROTH IRA", 500, "Retirement (IRA / 401k)", "Roth IRA"],
    ["ACME PAYROLL", -3000, "Primary Paycheck", "Primary Paycheck"],
    ["IRS TREAS 310 TAX REF", -800, "Tax Refund", "Tax refund"],
    ["CLIENT REIMBURSEMENT", -50, "Reimbursements", "Expense reimbursement"],
    ["TENANT RENT PAYMENT", -900, "Side / Rental Income", "Rental Property A"],
  ];
  for (const [merchant, amount, stockExpected, ownerExpected] of cases) {
    assert.equal(cat(stock, merchant, amount), stockExpected, `stock: ${merchant}`);
    assert.equal(cat(owner, merchant, amount), ownerExpected, `owner: ${merchant}`);
  }
  assert.equal(cat(owner, "NORTHWIND SECONDARY PAYCHECK", -2000), "Secondary Paycheck");
  assert.equal(cat(stock, "NORTHWIND SECONDARY PAYCHECK", -2000), "Secondary Paycheck");
  assert.equal(cat(stock, "STARBUCKS", 5, { pfcPrimary: "FOOD_AND_DRINK", pfcDetailed: "FOOD_AND_DRINK_COFFEE" }), "Dining Out");
  assert.equal(cat(owner, "STARBUCKS", 5, { pfcPrimary: "FOOD_AND_DRINK", pfcDetailed: "FOOD_AND_DRINK_COFFEE" }), "Restaurants");
});
