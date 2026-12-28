import assert from "node:assert/strict";
import test from "node:test";
import { cookieClient, startTestApp } from "./helpers.js";

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function importCsv(client, rows) {
  const csv = "Date,Description,Amount\n" + rows.map((r) => r.join(",")).join("\n") + "\n";
  const res = await client.request("/api/import/csv", { method: "POST", body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true } });
  assert.equal(res.status, 200);
}

const close = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

test("variance: 1-month and 3-month ranges, targets, variances, savings, share %, ignored excluded, user isolation", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "var@example.com", password: "password1" } });
    const cats = (await client.request("/api/categories")).data.categories;
    const groceries = cats.find((c) => c.name === "Groceries");
    const dining = cats.find((c) => c.kind === "expense" && c.name !== "Groceries");
    const incomeCats = cats.filter((c) => c.kind === "income");
    const pay1 = incomeCats[0];
    const pay2 = incomeCats[1];
    await client.request(`/api/categories/${groceries.id}`, { method: "PATCH", body: { monthly_budget: 400 } });
    await client.request(`/api/categories/${dining.id}`, { method: "PATCH", body: { monthly_budget: 100 } });
    // Income budget targets are editable too.
    const t1 = await client.request(`/api/categories/${pay1.id}`, { method: "PATCH", body: { monthly_budget: 3000 } });
    assert.equal(t1.data.category.monthly_budget, 3000);
    await client.request(`/api/categories/${pay2.id}`, { method: "PATCH", body: { monthly_budget: 1000 } });

    await importCsv(client, [
      ["2026-10-05", "KROGER", "100.00"],
      ["2026-11-05", "KROGER", "150.00"],
      ["2026-12-05", "KROGER", "250.00"],
      ["2026-12-06", "DINING PLACE", "50.00"],
      ["2026-12-07", "IGNORE ME TRANSFER", "999.00"],
      ["2026-10-01", "PAYCHECK ONE", "-3000.00"],
      ["2026-11-01", "PAYCHECK ONE", "-3000.00"],
      ["2026-12-01", "PAYCHECK ONE", "-3200.00"],
      ["2026-12-15", "PAYCHECK TWO", "-800.00"],
    ]);
    const all = (await client.request("/api/transactions")).data.transactions;
    const setCat = async (tx, cat) => client.request(`/api/transactions/${tx.id}/category`, { method: "POST", body: { category_id: cat.id, remember: false } });
    for (const tx of all) {
      if (tx.name === "KROGER") await setCat(tx, groceries);
      else if (tx.name === "DINING PLACE") await setCat(tx, dining);
      else if (tx.name === "PAYCHECK ONE") await setCat(tx, pay1);
      else if (tx.name === "PAYCHECK TWO") await setCat(tx, pay2);
    }
    const ignoredTx = all.find((t) => t.name === "IGNORE ME TRANSFER");
    await setCat(ignoredTx, dining);
    await client.request(`/api/transactions/${ignoredTx.id}/ignore`, { method: "POST", body: { ignored: true } });

    // One full calendar month
    const dec = (await client.request("/api/variance?start=2026-12-01&end=2026-12-31")).data;
    assert.equal(dec.impliedMonths, 1);
    const g = dec.expenses.find((c) => c.id === groceries.id);
    assert.equal(g.actual, 250);
    assert.equal(g.target, 400);
    assert.equal(g.varianceDollar, -150);
    assert.ok(close(g.variancePct, 62.5));
    assert.equal(g.count, 1);
    assert.equal(g.transactions.length, 1);
    const d = dec.expenses.find((c) => c.id === dining.id);
    assert.equal(d.actual, 50, "ignored transaction excluded");
    assert.equal(dec.summary.totalExpenses.actual, 300);
    const expenseTarget = dec.expenses.reduce((s, c) => s + c.target, 0);
    assert.equal(dec.summary.totalExpenses.target, expenseTarget);
    assert.equal(dec.summary.totalExpenses.varianceDollar, 300 - expenseTarget);

    const p1 = dec.income.find((c) => c.id === pay1.id);
    assert.equal(p1.actual, 3200);
    assert.equal(p1.target, 3000);
    assert.equal(p1.varianceDollar, 200);
    const p2 = dec.income.find((c) => c.id === pay2.id);
    assert.equal(p2.actual, 800);
    assert.equal(p2.target, 1000);
    assert.equal(p2.varianceDollar, -200);
    assert.equal(dec.summary.totalIncome.actual, 4000);
    assert.equal(dec.summary.totalIncome.target, 4000);
    assert.equal(dec.summary.impliedSavings.actual, 3700);
    assert.equal(dec.summary.impliedSavings.target, 4000 - expenseTarget);
    assert.ok(close(dec.summary.savingsRate.actual, (3700 / 4000) * 100));
    assert.ok(close(dec.summary.savingsRate.target, ((4000 - expenseTarget) / 4000) * 100));

    assert.ok(close(g.sharePct, (250 / 300) * 100));
    assert.ok(close(p1.sharePct, 80));
    assert.ok(close(p2.sharePct, 20));
    assert.ok(close(dec.expenses.reduce((s, c) => s + c.sharePct, 0), 100, 0.001), "expense share sums to 100");
    assert.ok(close(dec.income.reduce((s, c) => s + c.sharePct, 0), 100, 0.001), "income share sums to 100");

    // Three full calendar months: targets scale x3
    const q = (await client.request("/api/variance?start=2026-10-01&end=2026-12-31")).data;
    assert.equal(q.impliedMonths, 3);
    const gq = q.expenses.find((c) => c.id === groceries.id);
    assert.equal(gq.actual, 500);
    assert.equal(gq.target, 1200);
    assert.equal(q.income.find((c) => c.id === pay1.id).target, 9000);
    assert.equal(q.summary.totalIncome.actual, 10000);
    assert.equal(q.summary.totalExpenses.actual, 550);
    assert.ok(close(q.expenses.reduce((s, c) => s + c.sharePct, 0), 100, 0.001));
    assert.ok(close(q.income.reduce((s, c) => s + c.sharePct, 0), 100, 0.001));

    // Partial range uses days / 30.4375
    const partial = (await client.request("/api/variance?start=2026-12-01&end=2026-12-15")).data;
    assert.ok(close(partial.impliedMonths, 15 / 30.4375, 0.011));

    // Defaults to current month
    const def = (await client.request("/api/variance")).data;
    const now = new Date();
    assert.equal(def.start, iso(new Date(now.getFullYear(), now.getMonth(), 1)));

    // Isolation
    const b = cookieClient(app.base);
    await b.request("/api/auth/signup", { method: "POST", body: { email: "var-b@example.com", password: "password1" } });
    const other = (await b.request("/api/variance?start=2026-10-01&end=2026-12-31")).data;
    assert.equal(other.summary.totalIncome.actual, 0);
    assert.equal(other.summary.totalExpenses.actual, 0);
    const unauth = await fetch(`${app.base}/api/variance`);
    assert.equal(unauth.status, 401);
  } finally {
    await app.close();
  }
});
