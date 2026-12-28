import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDatabase } from "../server/db.js";
import { cookieClient, startTestApp } from "./helpers.js";

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

test("budget targets toggle defaults on, persists per user, and never deletes saved budgets", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await a.request("/api/auth/signup", { method: "POST", body: { email: "targets-a@example.com", password: "password1" } });
    await b.request("/api/auth/signup", { method: "POST", body: { email: "targets-b@example.com", password: "password1" } });
    assert.equal((await a.request("/api/settings")).data.settings.show_budget_targets, 1);
    assert.equal((await a.request("/api/spending")).data.showBudgetTargets, true);

    const groceries = (await a.request("/api/categories")).data.categories.find((c) => c.name === "Groceries");
    await a.request(`/api/categories/${groceries.id}`, { method: "PATCH", body: { monthly_budget: 432 } });
    const before = (await a.request("/api/categories")).data.categories.map((c) => [c.id, c.monthly_budget]);
    assert.ok(before.some(([, budget]) => budget > 0));

    const off = await a.request("/api/settings", { method: "PATCH", body: { show_budget_targets: false } });
    assert.equal(off.status, 200);
    assert.equal(off.data.settings.show_budget_targets, 0);
    assert.equal((await a.request("/api/settings")).data.settings.show_budget_targets, 0);
    assert.equal((await a.request("/api/spending")).data.showBudgetTargets, false);
    assert.equal((await a.request("/api/cashflow")).data.showBudgetTargets, false);
    assert.equal((await a.request("/api/variance")).data.showBudgetTargets, false);
    assert.equal((await b.request("/api/settings")).data.settings.show_budget_targets, 1, "other user untouched");

    const during = (await a.request("/api/categories")).data.categories.map((c) => [c.id, c.monthly_budget]);
    assert.deepEqual(during, before, "budgets preserved while hidden");

    // Other settings updates don't flip the toggle back.
    await a.request("/api/settings", { method: "PATCH", body: { sync_interval: "weekly" } });
    assert.equal((await a.request("/api/settings")).data.settings.show_budget_targets, 0);

    await a.request("/api/settings", { method: "PATCH", body: { show_budget_targets: true } });
    assert.equal((await a.request("/api/spending")).data.showBudgetTargets, true);
    const after = (await a.request("/api/categories")).data.categories.map((c) => [c.id, c.monthly_budget]);
    assert.deepEqual(after, before, "budgets intact after turning back on");
  } finally {
    await app.close();
  }
});

test("cash flow returns actualDiscretionary spending for the month", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "disc@example.com", password: "password1" } });
    const cats = (await client.request("/api/categories")).data.categories;
    const disc = cats.find((c) => c.kind === "expense" && c.group_name === "discretionary");
    const today = iso(new Date());
    const csv = `Date,Description,Amount\n${today},DISC ONE,30.00\n${today},DISC TWO,12.50\n`;
    await client.request("/api/import/csv", { method: "POST", body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true } });
    const txs = (await client.request("/api/transactions")).data.transactions;
    for (const tx of txs) await client.request(`/api/transactions/${tx.id}/category`, { method: "POST", body: { category_id: disc.id, remember: false } });
    const cf = (await client.request("/api/cashflow")).data;
    assert.equal(cf.actualDiscretionary, 42.5);
    await client.request(`/api/transactions/${txs[0].id}/ignore`, { method: "POST", body: { ignored: true } });
    const cf2 = (await client.request("/api/cashflow")).data;
    assert.equal(cf2.actualDiscretionary, 42.5 - txs[0].amount);
  } finally {
    await app.close();
  }
});

test("migration adds show_budget_targets defaulting to on for existing users", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-targets-"));
  const file = path.join(dir, "finance.sqlite");
  try {
    let db = openDatabase(file);
    const now = new Date().toISOString();
    const userId = Number(db.prepare("INSERT INTO users (email, password_hash, is_demo, created_at) VALUES (?, ?, 0, ?)").run("old@example.com", "h", now).lastInsertRowid);
    db.prepare("INSERT INTO settings (user_id) VALUES (?)").run(userId);
    db.prepare("INSERT INTO categories (user_id, name, kind, group_name, monthly_budget) VALUES (?, 'Groceries', 'expense', 'essential', 555)").run(userId);
    db.exec("ALTER TABLE settings DROP COLUMN show_budget_targets");
    db.close();
    db = openDatabase(file);
    assert.equal(db.prepare("SELECT show_budget_targets FROM settings WHERE user_id = ?").get(userId).show_budget_targets, 1);
    assert.equal(db.prepare("SELECT monthly_budget FROM categories WHERE user_id = ?").get(userId).monthly_budget, 555);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
