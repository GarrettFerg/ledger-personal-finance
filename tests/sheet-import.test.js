import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { startTestApp, cookieClient } from "./helpers.js";
// Fixture modeled on a user's own budget spreadsheet (kept only to test sheet import).
const SHEET_EXPENSE_CATEGORIES = [
  { name: "Tithe", group: "essential", icon: "🙏", color: "#0f766e", budget: 0 },
  { name: "Mortgage (with escrow)", group: "essential", icon: "🏠", color: "#1d4ed8", budget: 0 },
  { name: "Water", group: "essential", icon: "💧", color: "#0284c7", budget: 0 },
  { name: "Electricity", group: "essential", icon: "⚡", color: "#ca8a04", budget: 0 },
  { name: "Gas", group: "essential", icon: "🔥", color: "#ea580c", budget: 0 },
  { name: "Car Maintenance", group: "essential", icon: "🔧", color: "#475569", budget: 0 },
  { name: "Groceries", group: "essential", icon: "🛒", color: "#059669", budget: 0 },
  { name: "Phone", group: "essential", icon: "📱", color: "#4f46e5", budget: 0 },
  { name: "Medicine", group: "essential", icon: "💊", color: "#db2777", budget: 0 },
  { name: "Doctor visits", group: "essential", icon: "🩺", color: "#e11d48", budget: 0 },
  { name: "Life Insurance", group: "essential", icon: "🛡️", color: "#334155", budget: 0 },
  { name: "Car Insurance", group: "essential", icon: "🚗", color: "#0369a1", budget: 0 },
  { name: "Internet", group: "essential", icon: "📶", color: "#4338ca", budget: 0 },
  { name: "Taxes from previous year", group: "essential", icon: "🧾", color: "#7c3aed", budget: 0 },
  { name: "Family Support", group: "essential", icon: "💌", color: "#be185d", budget: 0 },
  { name: "Giving", group: "discretionary", icon: "🎁", color: "#0d9488", budget: 0 },
  { name: "Gym", group: "discretionary", icon: "🏋️", color: "#16a34a", budget: 0 },
  { name: "baby room", group: "discretionary", icon: "🍼", color: "#f472b6", budget: 0 },
  { name: "Restaurants", group: "discretionary", icon: "🍽️", color: "#f97316", budget: 0 },
  { name: "Clothing", group: "discretionary", icon: "👕", color: "#8b5cf6", budget: 0 },
  { name: "Fun Money Sam", group: "discretionary", icon: "✨", color: "#ec4899", budget: 0 },
  { name: "Fun Money Alex", group: "discretionary", icon: "🎯", color: "#6366f1", budget: 0 },
  { name: "Hair/Cosmetics", group: "discretionary", icon: "💇", color: "#d946ef", budget: 0 },
  { name: "Subscriptions", group: "discretionary", icon: "📺", color: "#7c3aed", budget: 0 },
  { name: "Entertainment", group: "discretionary", icon: "🎬", color: "#2563eb", budget: 0 },
  { name: "Vacations", group: "discretionary", icon: "✈️", color: "#0891b2", budget: 0 },
  { name: "Family Visits", group: "discretionary", icon: "👨‍👩‍👧", color: "#0f766e", budget: 0 },
  { name: "Miscellaneous", group: "discretionary", icon: "📦", color: "#64748b", budget: 0 },
  { name: "Christmas gifts", group: "discretionary", icon: "🎄", color: "#15803d", budget: 0 },
  { name: "Birthday gifts for family", group: "discretionary", icon: "🎂", color: "#c026d3", budget: 0 },
  { name: "Other", group: "discretionary", icon: "•", color: "#94a3b8", budget: 0 },
  { name: "Roth IRA", group: "savings", icon: "🌱", color: "#047857", budget: 0 },
  { name: "Investing", group: "savings", icon: "📈", color: "#065f46", budget: 0 },
  { name: "Car Savings", group: "savings", icon: "🚙", color: "#0e7490", budget: 0 },
  { name: "House savings", group: "savings", icon: "🏡", color: "#1e40af", budget: 0 },
];

const SHEET_INCOME_CATEGORIES = [
  { name: "Primary Paycheck", icon: "💼", color: "#047857" },
  { name: "Secondary Paycheck", icon: "💼", color: "#0f766e" },
  { name: "Tax refund", icon: "💵", color: "#059669" },
  { name: "Expense reimbursement", icon: "↩️", color: "#0d9488" },
  { name: "Rental Property A", icon: "🏘️", color: "#0369a1" },
  { name: "Rental Property B", icon: "🏕️", color: "#1d4ed8" },
  { name: "Christmas and Birthday money", icon: "🎉", color: "#7c3aed" },
  { name: "Friend Repayment", icon: "🤝", color: "#4f46e5" },
];

function buildWorkbookBase64() {
  const wb = XLSX.utils.book_new();
  const cats = [["", "", "", "Notes:"], ["", "Expense Categories"]];
  SHEET_EXPENSE_CATEGORIES.forEach((c, i) => cats.push([i + 1, c.name]));
  for (let i = SHEET_EXPENSE_CATEGORIES.length; i < 40; i += 1) cats.push([i + 1, ""]);
  cats.push([]);
  cats.push(["", "Income Categories"]);
  SHEET_INCOME_CATEGORIES.forEach((c, i) => cats.push([i + 1, c.name]));
  cats.push([9, ""], [10, ""], [11, ""]);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cats), "Expense and Income Categories");

  const budget = [["Category", "Monthly Budget", "Actual"], ["Groceries", 450, 300], ["Restaurants", "$120.00", 80], ["Mortgage (with escrow)", 1850, 1850], ["Roth IRA", 500, 500], ["Total", 2920, 0]];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(budget), "Budget");

  const tx = [
    ["Date", "Description", "Amount", "Category"],
    [new Date(2026, 10, 3), "Publix", 82.15, "Groceries"],
    [new Date(2026, 10, 5), "Chipotle", 14.2, "Restaurants"],
    [new Date(2026, 10, 7), "Employer Payroll", 2500, "Primary Paycheck"],
    [new Date(2026, 10, 9), "Netflix", 15.49, ""],
    [new Date(2026, 10, 9), "Netflix", 15.49, ""],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(tx), "Transactions");
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" });
}

async function signup(client, email) {
  const res = await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password1" } });
  assert.equal(res.status, 200);
}

test("sheet preview detects stacked categories, budgets, and transactions from a multi-sheet xlsx", async () => {
  const app = await startTestApp();
  try {
    const anon = cookieClient(app.base);
    const denied = await anon.request("/api/import/sheet/preview", { method: "POST", body: { filename: "b.xlsx", data: buildWorkbookBase64() } });
    assert.equal(denied.status, 401);

    const a = cookieClient(app.base);
    await signup(a, "sheet-a@example.com");
    const preview = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "budget.xlsx", data: buildWorkbookBase64() } });
    assert.equal(preview.status, 200);
    assert.equal(preview.data.counts.expenseCategories, 35);
    assert.equal(preview.data.counts.incomeCategories, 8);
    assert.equal(preview.data.counts.monthlyBudgets, 4);
    assert.equal(preview.data.counts.transactions, 5);
    assert.deepEqual(preview.data.expenseCategories.map((c) => c.name), SHEET_EXPENSE_CATEGORIES.map((c) => c.name));
    assert.deepEqual(preview.data.incomeCategories.map((c) => c.name), SHEET_INCOME_CATEGORIES.map((c) => c.name));
    const groceries = preview.data.expenseCategories.find((c) => c.name === "Groceries");
    assert.equal(groceries.budget, 450);
    assert.equal(groceries.existing, true);
    const payroll = preview.data.transactions.find((t) => t.name === "Employer Payroll");
    assert.ok(payroll.amount < 0, "income category rows are stored as income");
    const publix = preview.data.transactions.find((t) => t.name === "Publix");
    assert.equal(publix.amount, 82.15);
    assert.equal(publix.date, "2026-11-03");
  } finally {
    await app.close();
  }
});

test("sheet commit is scoped to the signed-in user and dedupes re-uploads", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await signup(a, "sheet-owner@example.com");
    await signup(b, "sheet-other@example.com");
    const data = buildWorkbookBase64();

    const bBefore = await b.request("/api/categories");
    const bTxBefore = app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = (SELECT id FROM users WHERE email = ?)").get("sheet-other@example.com").n;

    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "budget.xlsx", data, mode: "merge" } });
    assert.equal(commit.status, 200);
    assert.equal(commit.data.transactionsImported, 5);
    assert.equal(commit.data.duplicatesSkipped, 0);

    const aCats = (await a.request("/api/categories")).data.categories;
    assert.equal(aCats.find((c) => c.name === "Groceries").monthly_budget, 450);
    assert.equal(aCats.find((c) => c.name === "Restaurants").monthly_budget, 120);
    assert.equal(aCats.find((c) => c.name === "Mortgage (with escrow)").monthly_budget, 1850);

    const ownerId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("sheet-owner@example.com").id;
    const rows = app.db.prepare("SELECT transactions.*, categories.name AS category_name FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id WHERE transactions.user_id = ?").all(ownerId);
    assert.equal(rows.length, 5);
    assert.equal(rows.find((r) => r.name === "Publix").category_name, "Groceries");
    assert.equal(rows.find((r) => r.name === "Employer Payroll").category_name, "Primary Paycheck");
    assert.equal(rows.filter((r) => r.name === "Netflix").length, 2, "two identical rows in one sheet are both kept");

    const again = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "budget.xlsx", data, mode: "merge" } });
    assert.equal(again.status, 200);
    assert.equal(again.data.transactionsImported, 0);
    assert.equal(again.data.duplicatesSkipped, 5);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(ownerId).n, 5);

    const bCats = (await b.request("/api/categories")).data.categories;
    assert.deepEqual(bCats.map((c) => [c.name, c.monthly_budget]), bBefore.data.categories.map((c) => [c.name, c.monthly_budget]));
    const bId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("sheet-other@example.com").id;
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(bId).n, bTxBefore);
  } finally {
    await app.close();
  }
});

test("replace mode swaps categories, and CSV category lists import too", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    await signup(a, "sheet-replace@example.com");
    const csv = ["", "Expense Categories", "Budget", "", "Income Categories"].join(",") + "\n"
      + ["1", "Rent", "1500", "1", "Salary"].join(",") + "\n"
      + ["2", "Food", "300", "2", "Side gig"].join(",") + "\n";
    const data = Buffer.from(csv, "utf8").toString("base64");
    const preview = await a.request("/api/import/sheet/preview", { method: "POST", body: { filename: "cats.csv", data } });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.data.expenseCategories.map((c) => [c.name, c.budget]), [["Rent", 1500], ["Food", 300]]);
    assert.deepEqual(preview.data.incomeCategories.map((c) => c.name), ["Salary", "Side gig"]);

    const commit = await a.request("/api/import/sheet/commit", { method: "POST", body: { filename: "cats.csv", data, mode: "replace" } });
    assert.equal(commit.status, 200);
    const cats = (await a.request("/api/categories")).data.categories;
    assert.deepEqual(cats.filter((c) => c.kind === "expense").map((c) => c.name), ["Rent", "Food"]);
    assert.deepEqual(cats.filter((c) => c.kind === "income").map((c) => c.name), ["Salary", "Side gig"]);
    assert.equal(cats.find((c) => c.name === "Rent").monthly_budget, 1500);
  } finally {
    await app.close();
  }
});
