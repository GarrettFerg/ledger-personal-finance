import assert from "node:assert/strict";
import test from "node:test";
import { cookieClient, startTestApp } from "./helpers.js";

function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

test("manual amount edit updates totals, keeps original, resets, and survives Plaid re-sync", async () => {
  let syncCall = 0;
  const today = iso(new Date());
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith("/item/public_token/exchange")) return jsonResponse({ access_token: "access-1", item_id: "item-1" });
    if (url.endsWith("/accounts/get")) {
      return jsonResponse({ accounts: [{ account_id: "acc-1", name: "Card", type: "credit", subtype: "credit card", mask: "1111", balances: { current: 300 } }] });
    }
    if (url.endsWith("/transactions/sync")) {
      syncCall += 1;
      const fandango = { transaction_id: "tx-fandango", account_id: "acc-1", date: today, amount: syncCall === 1 ? 270.64 : 271.0, name: "FANDANGO", merchant_name: "Fandango", pending: false };
      return jsonResponse({
        added: syncCall === 1 ? [fandango] : [],
        modified: syncCall === 1 ? [] : [fandango],
        removed: [],
        has_more: false,
        next_cursor: `cursor-${syncCall}`,
      });
    }
    if (url.endsWith("/investments/holdings/get") || url.endsWith("/liabilities/get")) return jsonResponse({ error_message: "PRODUCT_NOT_READY" }, 400);
    return jsonResponse({ error_message: `unexpected ${url}` }, 400);
  };

  const app = await startTestApp(fetchImpl);
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "amount@example.com", password: "password1" } });
    await client.request("/api/plaid/credentials", { method: "POST", body: { client_id: "cid", secret: "sec", environment: "sandbox" } });
    const exchanged = await client.request("/api/plaid/exchange", { method: "POST", body: { public_token: "public-1", institution_name: "Card Co" } });
    assert.equal(exchanged.status, 200);

    let txs = (await client.request("/api/transactions")).data.transactions;
    const tx = txs.find((t) => t.name === "FANDANGO");
    assert.ok(tx);
    assert.equal(tx.amount, 270.64);
    const before = (await client.request("/api/spending?period=month")).data.totalSpent;

    // Manual edit: 270.64 -> 34
    const edit = await client.request(`/api/transactions/${tx.id}`, { method: "PATCH", body: { amount: 34 } });
    assert.equal(edit.status, 200);
    assert.equal(edit.data.transaction.amount, 34);
    assert.equal(edit.data.transaction.original_amount, 270.64);
    assert.equal(edit.data.transaction.amount_overridden, 1);

    const spending = (await client.request("/api/spending?period=month")).data;
    assert.ok(Math.abs(spending.totalSpent - (before - 270.64 + 34)) < 0.001);
    const variance = (await client.request("/api/variance")).data;
    assert.ok(Math.abs(variance.summary.totalExpenses.actual - spending.totalSpent) < 0.001);
    const cf = (await client.request("/api/cashflow")).data;
    const cfExpenses = cf.baseLiving + cf.health + cf.actualDiscretionary;
    assert.ok(cfExpenses <= spending.totalSpent + 0.001);

    // Second manual edit keeps the first original.
    const edit2 = await client.request(`/api/transactions/${tx.id}`, { method: "PATCH", body: { amount: "40.50" } });
    assert.equal(edit2.data.transaction.amount, 40.5);
    assert.equal(edit2.data.transaction.original_amount, 270.64);

    // Plaid re-sync modifies the transaction: manual amount stays, original tracks Plaid.
    const sync = await client.request("/api/plaid/sync", { method: "POST", body: {} });
    assert.equal(sync.status, 200, JSON.stringify(sync.data));
    txs = (await client.request("/api/transactions")).data.transactions;
    const after = txs.find((t) => t.id === tx.id);
    assert.equal(after.amount, 40.5, "manual amount survives Plaid sync");
    assert.equal(after.original_amount, 271.0, "original tracks Plaid's updated amount");
    assert.equal(after.amount_overridden, 1);

    // Reset restores Plaid's latest amount.
    const reset = await client.request(`/api/transactions/${tx.id}`, { method: "PATCH", body: { resetAmount: true } });
    assert.equal(reset.data.transaction.amount, 271.0);
    assert.equal(reset.data.transaction.amount_overridden, 0);

    // Income keeps its negative sign.
    const csv = `Date,Description,Amount\n${today},PAYCHECK,-1000.00\n`;
    await client.request("/api/import/csv", { method: "POST", body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true } });
    const pay = (await client.request("/api/transactions")).data.transactions.find((t) => t.name === "PAYCHECK");
    const inc = await client.request(`/api/transactions/${pay.id}`, { method: "PATCH", body: { amount: 900 } });
    assert.equal(inc.data.transaction.amount, -900);

    // Other users cannot edit.
    const b = cookieClient(app.base);
    await b.request("/api/auth/signup", { method: "POST", body: { email: "amount-b@example.com", password: "password1" } });
    const stolen = await b.request(`/api/transactions/${tx.id}`, { method: "PATCH", body: { amount: 1 } });
    assert.equal(stolen.status, 404);
  } finally {
    await app.close();
  }
});
