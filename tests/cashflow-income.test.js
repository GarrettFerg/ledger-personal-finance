import assert from "node:assert/strict";
import test from "node:test";
import { cookieClient, startTestApp } from "./helpers.js";

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

test("cash flow returns per-category income transactions, excludes ignored, and updates on reclassify/ignore", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "income@example.com", password: "password1" } });
    const now = new Date();
    const d1 = iso(new Date(now.getFullYear(), now.getMonth(), 1));
    const d2 = iso(now);
    const csv = `Date,Description,Amount\n${d1},PAYROLL ACME,-1500.00\n${d2},PAYROLL ACME,-1600.00\n${d2},INTEREST PAID,-4.25\n${d2},KROGER,40.00\n`;
    const imp = await client.request("/api/import/csv", {
      method: "POST",
      body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true },
    });
    assert.equal(imp.status, 200);
    const cats = (await client.request("/api/categories")).data.categories;
    const incomeCats = cats.filter((c) => c.kind === "income");
    const paycheck = incomeCats[0];
    const other = incomeCats[1];
    const all = (await client.request("/api/transactions")).data.transactions;
    for (const tx of all.filter((t) => t.name.includes("PAYROLL"))) {
      const r = await client.request(`/api/transactions/${tx.id}/category`, { method: "POST", body: { category_id: paycheck.id, remember: false } });
      assert.equal(r.status, 200);
    }
    const interest = all.find((t) => t.name.includes("INTEREST"));
    await client.request(`/api/transactions/${interest.id}/category`, { method: "POST", body: { category_id: other.id, remember: false } });

    let cf = (await client.request("/api/cashflow")).data;
    let row = cf.incomeCategories.find((c) => c.id === paycheck.id);
    assert.equal(row.count, 2);
    assert.equal(row.transactions.length, 2);
    assert.equal(row.amount, 3100);
    assert.ok(row.transactions.every((t) => t.amount < 0 && t.category_id === paycheck.id && t.merchant && t.date));
    assert.ok(row.transactions[0].date >= row.transactions[1].date);
    assert.equal(cf.incomeCategories.find((c) => c.id === other.id).count, 1);
    assert.equal(cf.incomeTotal, 3104.25);
    // Expense rows never appear in income drilldowns.
    assert.equal(cf.incomeCategories.flatMap((c) => c.transactions).some((t) => t.amount > 0), false);

    // Ignore one paycheck deposit.
    const deposit = row.transactions[0];
    await client.request(`/api/transactions/${deposit.id}/ignore`, { method: "POST", body: { ignored: true } });
    cf = (await client.request("/api/cashflow")).data;
    row = cf.incomeCategories.find((c) => c.id === paycheck.id);
    assert.equal(row.count, 1);
    assert.equal(row.transactions.some((t) => t.id === deposit.id), false);
    assert.equal(row.amount, 3100 - Math.abs(deposit.amount));

    // Restore, then reclassify it to the other income category.
    await client.request(`/api/transactions/${deposit.id}/ignore`, { method: "POST", body: { ignored: false } });
    await client.request(`/api/transactions/${deposit.id}/category`, { method: "POST", body: { category_id: other.id, remember: false } });
    cf = (await client.request("/api/cashflow")).data;
    assert.equal(cf.incomeCategories.find((c) => c.id === paycheck.id).count, 1);
    const otherRow = cf.incomeCategories.find((c) => c.id === other.id);
    assert.equal(otherRow.count, 2);
    assert.ok(otherRow.transactions.some((t) => t.id === deposit.id));
    assert.equal(cf.incomeTotal, 3104.25);

    // Another user sees none of these transactions.
    const b = cookieClient(app.base);
    await b.request("/api/auth/signup", { method: "POST", body: { email: "income-b@example.com", password: "password1" } });
    const cfB = (await b.request("/api/cashflow")).data;
    assert.equal(cfB.incomeCategories.flatMap((c) => c.transactions).length, 0);
  } finally {
    await app.close();
  }
});
