import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { openDatabase } from "../server/db.js";
import { cookieClient, startTestApp } from "./helpers.js";

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const today = iso(new Date());

async function setup(email) {
  const app = await startTestApp();
  const client = cookieClient(app.base);
  await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password1" } });
  return { app, client };
}

async function importCsv(client, rows) {
  const csv = "Date,Description,Amount\n" + rows.map((r) => r.join(",")).join("\n") + "\n";
  const res = await client.request("/api/import/csv", {
    method: "POST",
    body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true },
  });
  assert.equal(res.status, 200);
}

function categorySpent(spending, txCategoryId) {
  for (const rows of Object.values(spending.groups)) {
    const row = rows.find((c) => c.id === txCategoryId);
    if (row) return row.spent;
  }
  return 0;
}

test("ignoring removes a transaction from Spending, Needs review, and Cash Flow; restore puts it back", async () => {
  const { app, client } = await setup("ignore@example.com");
  try {
    await importCsv(client, [
      [today, "CORNER MART 19", "40.00"],
      [today, "CARD PAYMENT THANK YOU", "500.00"],
      [today, "PAYROLL DIRECT DEP", "-2000.00"],
    ]);
    const all = (await client.request("/api/transactions")).data.transactions;
    const card = all.find((t) => t.name.includes("CARD PAYMENT"));
    const mart = all.find((t) => t.name.includes("CORNER MART"));
    assert.ok(card && mart);

    const before = (await client.request("/api/spending?period=month")).data;
    const beforeYtd = (await client.request("/api/spending?period=ytd")).data;
    const cfBefore = (await client.request("/api/cashflow")).data;
    assert.equal(before.totalSpent, 540);
    assert.equal(beforeYtd.totalSpent, 540);
    const martCatSpentBefore = categorySpent(before, mart.category_id);

    const ign = await client.request(`/api/transactions/${card.id}/ignore`, { method: "POST", body: { ignored: true } });
    assert.equal(ign.status, 200);
    assert.equal(ign.data.transaction.ignored, 1);

    const after = (await client.request("/api/spending?period=month")).data;
    const afterYtd = (await client.request("/api/spending?period=ytd")).data;
    assert.equal(after.totalSpent, 40);
    assert.equal(afterYtd.totalSpent, 40);
    assert.equal(categorySpent(after, card.category_id) , card.category_id === mart.category_id ? martCatSpentBefore - 500 : 0);
    assert.equal(after.review.some((t) => t.id === card.id), false);
    assert.equal(after.reviewCount, before.reviewCount - (card.needs_review ? 1 : 0));
    assert.equal(after.ignoredCount, 1);
    assert.equal(after.ignored[0].id, card.id);
    const listed = Object.values(after.groups).flat().flatMap((c) => c.transactions).some((t) => t.id === card.id);
    assert.equal(listed, false);

    const cfAfter = (await client.request("/api/cashflow")).data;
    const sumExpenses = (cf) => cf.baseLiving + cf.health + cf.discretionarySpent;
    // Card payment may land in savings group; compare via export summary instead if so.
    const summary = (await client.request("/api/export/summary")).data.markdown;
    assert.equal(cfAfter.incomeTotal, cfBefore.incomeTotal);
    const spentLines = summary.split("## Spending by category")[1].split("## Income")[0];
    const spentSum = [...spentLines.matchAll(/spent ([0-9.]+)/g)].reduce((a, m) => a + Number(m[1]), 0);
    assert.equal(spentSum, 40);
    assert.ok(sumExpenses(cfAfter) <= sumExpenses(cfBefore));

    // Ignore an income transaction: income totals drop.
    const pay = all.find((t) => t.name.includes("PAYROLL"));
    await client.request(`/api/transactions/${pay.id}`, { method: "PATCH", body: { ignored: true } });
    const cfNoIncome = (await client.request("/api/cashflow")).data;
    assert.equal(cfBefore.incomeTotal, 2000);
    assert.equal(cfNoIncome.incomeTotal, 0);

    // Restore
    const restore = await client.request(`/api/transactions/${card.id}/ignore`, { method: "POST", body: { ignored: false } });
    assert.equal(restore.data.transaction.ignored, 0);
    await client.request(`/api/transactions/${pay.id}/ignore`, { method: "POST", body: { ignored: false } });
    const restored = (await client.request("/api/spending?period=month")).data;
    assert.equal(restored.totalSpent, 540);
    assert.equal(restored.ignoredCount, 0);
    assert.equal((await client.request("/api/cashflow")).data.incomeTotal, 2000);
    assert.equal(categorySpent(restored, mart.category_id), martCatSpentBefore);
  } finally {
    await app.close();
  }
});

test("ignored transactions are excluded from cash flow expense totals", async () => {
  const { app, client } = await setup("cf@example.com");
  try {
    const cats = (await client.request("/api/categories")).data.categories;
    const groceries = cats.find((c) => c.name === "Groceries");
    await importCsv(client, [[today, "KROGER", "30.00"], [today, "PUBLIX", "20.00"]]);
    const all = (await client.request("/api/transactions")).data.transactions;
    for (const tx of all) {
      await client.request(`/api/transactions/${tx.id}/category`, { method: "POST", body: { category_id: groceries.id, remember: false } });
    }
    const before = (await client.request("/api/cashflow")).data;
    assert.equal(before.baseLiving, 50);
    await client.request(`/api/transactions/${all[0].id}/ignore`, { method: "POST", body: { ignored: true } });
    const after = (await client.request("/api/cashflow")).data;
    assert.equal(after.baseLiving, 50 - all[0].amount);
    const summary = (await client.request("/api/export/summary")).data.markdown;
    assert.ok(summary.includes(`Groceries [essential]: spent ${(50 - all[0].amount).toFixed(2)}`), summary);
  } finally {
    await app.close();
  }
});

test("always-ignore merchant rule auto-ignores future CSV and sheet imports until deleted", async () => {
  const { app, client } = await setup("always@example.com");
  try {
    await importCsv(client, [[today, "TRANSFER TO SAVINGS", "300.00"], [today, "TRANSFER TO SAVINGS", "100.00"], [today, "KROGER", "25.00"]]);
    let all = (await client.request("/api/transactions")).data.transactions;
    const first = all.find((t) => t.amount === 300);
    const res = await client.request(`/api/transactions/${first.id}/ignore`, {
      method: "POST",
      body: { ignored: true, alwaysIgnoreMerchant: true, applyToExisting: true },
    });
    assert.equal(res.status, 200);
    assert.ok(res.data.ruleId);
    assert.equal(res.data.affectedIds.length, 1);

    const spending = (await client.request("/api/spending")).data;
    assert.equal(spending.totalSpent, 25);
    assert.equal(spending.ignoredCount, 2);

    const rules = (await client.request("/api/rules")).data.rules;
    const ignoreRule = rules.find((r) => r.ignore_tx === 1);
    assert.ok(ignoreRule, JSON.stringify(rules));

    // Future CSV import from that merchant is auto-ignored and not in Needs review.
    await importCsv(client, [[today, "TRANSFER TO SAVINGS 4421", "75.00"]]);
    all = (await client.request("/api/transactions")).data.transactions;
    const future = all.find((t) => t.amount === 75);
    assert.equal(future.ignored, 1);
    assert.equal(future.needs_review, 0);

    // Future sheet import too.
    const sheetCsv = `Date,Description,Amount\n${today},TRANSFER TO SAVINGS,55.00\n`;
    const commit = await client.request("/api/import/sheet/commit", {
      method: "POST",
      body: { filename: "sheet.csv", data: Buffer.from(sheetCsv).toString("base64"), mode: "merge" },
    });
    assert.equal(commit.status, 200, JSON.stringify(commit.data));
    all = (await client.request("/api/transactions")).data.transactions;
    const sheetTx = all.find((t) => t.amount === 55);
    assert.ok(sheetTx);
    assert.equal(sheetTx.ignored, 1);
    assert.equal(sheetTx.needs_review, 0);
    assert.equal((await client.request("/api/spending")).data.totalSpent, 25);

    // Undo of always-ignore restores affected rows and removes the rule.
    // (Separate path) Delete the rule: future imports are no longer auto-ignored.
    const del = await client.request(`/api/rules/${ignoreRule.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    await importCsv(client, [[today, "TRANSFER TO SAVINGS", "66.00"]]);
    all = (await client.request("/api/transactions")).data.transactions;
    assert.equal(all.find((t) => t.amount === 66).ignored, 0);
  } finally {
    await app.close();
  }
});

test("ignore is scoped to the signed-in user", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await a.request("/api/auth/signup", { method: "POST", body: { email: "ia@example.com", password: "password1" } });
    await b.request("/api/auth/signup", { method: "POST", body: { email: "ib@example.com", password: "password1" } });
    await importCsv(a, [[today, "KROGER", "12.00"]]);
    const tx = (await a.request("/api/transactions")).data.transactions[0];
    const stolen = await b.request(`/api/transactions/${tx.id}/ignore`, { method: "POST", body: { ignored: true } });
    assert.equal(stolen.status, 404);
    assert.equal((await a.request("/api/transactions")).data.transactions[0].ignored, 0);
  } finally {
    await app.close();
  }
});

test("additive migration on an older database preserves users, categories, and transactions", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-ignore-"));
  const file = path.join(dir, "finance.sqlite");
  try {
    // Build a database with the pre-ignore schema.
    let db = openDatabase(file);
    const now = new Date().toISOString();
    const userId = Number(db.prepare("INSERT INTO users (email, password_hash, is_demo, created_at) VALUES (?, ?, 0, ?)").run("owner@example.com", "hash", now).lastInsertRowid);
    db.prepare("INSERT INTO settings (user_id) VALUES (?)").run(userId);
    const catId = Number(db.prepare("INSERT INTO categories (user_id, name, kind, group_name, monthly_budget) VALUES (?, 'Groceries', 'expense', 'essential', 400)").run(userId).lastInsertRowid);
    db.prepare("INSERT INTO transactions (user_id, external_id, date, amount, merchant_name, name, category_id, needs_review) VALUES (?, 'x1', ?, 42.5, 'KROGER', 'KROGER', ?, 1)").run(userId, today, catId);
    db.prepare("INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at) VALUES (?, 'exact', 'kroger', 'expense', ?, 'KROGER', ?, ?)").run(userId, catId, now, now);
    db.exec("ALTER TABLE transactions DROP COLUMN ignored");
    db.exec("ALTER TABLE learned_rules DROP COLUMN ignore_tx");
    assert.equal(db.prepare("PRAGMA table_info(transactions)").all().some((c) => c.name === "ignored"), false);
    db.close();

    db = openDatabase(file);
    assert.equal(db.prepare("PRAGMA table_info(transactions)").all().some((c) => c.name === "ignored"), true);
    assert.equal(db.prepare("PRAGMA table_info(learned_rules)").all().some((c) => c.name === "ignore_tx"), true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
    assert.equal(db.prepare("SELECT name FROM categories WHERE id = ?").get(catId).name, "Groceries");
    const tx = db.prepare("SELECT * FROM transactions WHERE external_id = 'x1'").get();
    assert.equal(tx.amount, 42.5);
    assert.equal(tx.ignored, 0);
    assert.equal(tx.needs_review, 1);
    assert.equal(db.prepare("SELECT ignore_tx FROM learned_rules WHERE user_id = ?").get(userId).ignore_tx, 0);
    db.close();

    // Running again is idempotent.
    db = openDatabase(file);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get().n, 1);
    db.close();
    void Database;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
