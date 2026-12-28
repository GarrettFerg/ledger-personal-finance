import test from "node:test";
import assert from "node:assert/strict";
import { startTestApp, cookieClient } from "./helpers.js";

function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function plaidTx(id, date, amount, name) {
  return { transaction_id: id, account_id: "acc-1", date, amount, name, merchant_name: name, pending: false };
}

function mockPlaid(state) {
  return async (url) => {
    if (url.endsWith("/link/token/create")) return jsonResponse({ link_token: "link-new" });
    if (url.endsWith("/item/public_token/exchange")) return jsonResponse({ access_token: "access-1", item_id: state.itemId || "item-1" });
    if (url.endsWith("/accounts/get")) {
      return jsonResponse({ accounts: [{ account_id: "acc-1", name: "Checking", type: "depository", subtype: "checking", mask: "0000", balances: { current: 1200, available: 1100 } }] });
    }
    if (url.endsWith("/transactions/sync")) {
      return jsonResponse({ added: state.transactions, modified: [], removed: [], has_more: false, next_cursor: "cursor-1" });
    }
    if (url.endsWith("/investments/holdings/get") || url.endsWith("/liabilities/get")) return jsonResponse({ error_message: "PRODUCT_NOT_READY" }, 400);
    return jsonResponse({ error_message: "unexpected " + url }, 400);
  };
}

async function connect(client, email) {
  assert.equal((await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password1" } })).status, 200);
  await client.request("/api/plaid/credentials", { method: "POST", body: { client_id: "cid", secret: "sec", environment: "sandbox" } });
  const ex = await client.request("/api/plaid/exchange", { method: "POST", body: { public_token: "public-1", institution_name: "First Bank" } });
  assert.equal(ex.status, 200);
}

function userId(app, email) {
  return app.db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
}

test("plaid_start_date defaults to null and validates input", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    await a.request("/api/auth/signup", { method: "POST", body: { email: "new@example.com", password: "password1" } });
    const accounts = await a.request("/api/accounts");
    assert.equal(accounts.data.plaidStartDate, null);
    const settings = await a.request("/api/settings");
    assert.equal(settings.data.settings.plaid_start_date, null);
    const demo = cookieClient(app.base);
    await demo.request("/api/auth/demo", { method: "POST", body: {} });
    assert.equal((await demo.request("/api/accounts")).data.plaidStartDate, null);

    const bad = await a.request("/api/plaid/start-date", { method: "POST", body: { startDate: "01/01/2027" } });
    assert.equal(bad.status, 400);
    const bad2 = await a.request("/api/plaid/start-date", { method: "POST", body: { startDate: "2027-02-30" } });
    assert.equal(bad2.status, 400);
    const anon = cookieClient(app.base);
    assert.equal((await anon.request("/api/plaid/start-date", { method: "POST", body: { startDate: "2027-01-01" } })).status, 401);
  } finally {
    await app.close();
  }
});

test("setting a start date removes only earlier Plaid transactions and keeps balances", async () => {
  const state = { transactions: [
    plaidTx("p-1", "2026-11-15", 20, "Old Plaid 1"),
    plaidTx("p-2", "2026-12-31", 30, "Old Plaid 2"),
    plaidTx("p-3", "2027-01-01", 40, "New Plaid 1"),
    plaidTx("p-4", "2027-01-05", 50, "New Plaid 2"),
  ] };
  const app = await startTestApp(mockPlaid(state));
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await connect(a, "cutoff-a@example.com");
    await connect(b, "cutoff-b@example.com");
    const aId = userId(app, "cutoff-a@example.com");
    const bId = userId(app, "cutoff-b@example.com");
    const insert = app.db.prepare("INSERT INTO transactions (user_id, external_id, date, amount, name, source) VALUES (?, ?, ?, ?, ?, ?)");
    insert.run(aId, "sheet-x-1", "2026-05-01", 12, "Excel groceries", "sheet");
    insert.run(aId, null, "2026-06-01", 8, "Manual coffee", "manual");
    insert.run(aId, "csv-x-1", "2026-07-01", 9, "CSV row", "csv");

    const before = app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND source = 'plaid'").get(aId).n;
    assert.equal(before, 4);
    const bBefore = app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(bId).n;

    const res = await a.request("/api/plaid/start-date", { method: "POST", body: { startDate: "2027-01-01" } });
    assert.equal(res.status, 200);
    assert.equal(res.data.plaid_start_date, "2027-01-01");
    assert.equal(res.data.removedCount, 2);

    const rows = app.db.prepare("SELECT name, source, date FROM transactions WHERE user_id = ? ORDER BY date").all(aId);
    assert.deepEqual(rows.map((r) => r.name).sort(), ["CSV row", "Excel groceries", "Manual coffee", "New Plaid 1", "New Plaid 2"]);
    const balance = app.db.prepare("SELECT current_balance FROM accounts WHERE user_id = ? AND plaid_account_id = 'acc-1'").get(aId);
    assert.equal(balance.current_balance, 1200);
    assert.equal((await a.request("/api/accounts")).data.plaidStartDate, "2027-01-01");

    // User B untouched.
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?").get(bId).n, bBefore);
    assert.equal((await b.request("/api/accounts")).data.plaidStartDate, null);

    // Future sync skips Plaid transactions before the cutoff, keeps balances live.
    state.transactions = [plaidTx("p-5", "2026-12-20", 11, "Late old Plaid"), plaidTx("p-6", "2027-02-01", 13, "Feb Plaid")];
    const sync = await a.request("/api/plaid/sync", { method: "POST", body: {} });
    assert.equal(sync.status, 200);
    const names = app.db.prepare("SELECT name FROM transactions WHERE user_id = ?").all(aId).map((r) => r.name);
    assert.equal(names.includes("Late old Plaid"), false);
    assert.equal(names.includes("Feb Plaid"), true);

    // Clearing removes the restriction.
    const cleared = await a.request("/api/plaid/start-date", { method: "POST", body: { startDate: null } });
    assert.equal(cleared.data.plaid_start_date, null);
    assert.equal(cleared.data.removedCount, 0);
  } finally {
    await app.close();
  }
});
