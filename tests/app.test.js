import assert from "node:assert/strict";
import test from "node:test";
import { STOCK_EXPENSE_CATEGORIES, STOCK_INCOME_CATEGORIES } from "../server/categories.js";
import { projectRetirement, workOptionalTarget } from "../server/retirement.js";
import { estimateTaxes, requiredGrossForNetMonthly, SS_WAGE_BASE_2026 } from "../server/tax.js";
import { cookieClient, startTestApp } from "./helpers.js";

test("signup seeds the stock categories (26 expense and 6 income)", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    const signup = await client.request("/api/auth/signup", {
      method: "POST",
      body: { email: "alex@example.com", password: "password1" },
    });
    assert.equal(signup.status, 200);
    const cats = await client.request("/api/categories");
    const expenses = cats.data.categories.filter((category) => category.kind === "expense");
    const incomes = cats.data.categories.filter((category) => category.kind === "income");
    assert.equal(expenses.length, 26);
    assert.equal(incomes.length, 6);
    assert.deepEqual(expenses.map((category) => category.name), STOCK_EXPENSE_CATEGORIES.map((category) => category.name));
    assert.deepEqual(incomes.map((category) => category.name), STOCK_INCOME_CATEGORIES.map((category) => category.name));
    assert.equal(expenses.filter((category) => category.group_name === "essential").length, 12);
    assert.equal(expenses.filter((category) => category.group_name === "discretionary").length, 10);
    assert.equal(expenses.filter((category) => category.group_name === "savings").length, 4);
  } finally {
    await app.close();
  }
});

test("category CRUD stays scoped to the signed-in user", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await a.request("/api/auth/signup", { method: "POST", body: { email: "a@example.com", password: "password1" } });
    await b.request("/api/auth/signup", { method: "POST", body: { email: "b@example.com", password: "password1" } });

    const created = await a.request("/api/categories", {
      method: "POST",
      body: { name: "Coffee fund", kind: "expense", group_name: "discretionary", monthly_budget: 40, icon: "☕", color: "#0f766e" },
    });
    assert.equal(created.status, 200);
    const id = created.data.category.id;

    const renamed = await a.request(`/api/categories/${id}`, {
      method: "PATCH",
      body: { name: "Coffee", monthly_budget: 55, group_name: "essential" },
    });
    assert.equal(renamed.data.category.name, "Coffee");
    assert.equal(renamed.data.category.monthly_budget, 55);
    assert.equal(renamed.data.category.group_name, "essential");

    const stolen = await b.request(`/api/categories/${id}`, { method: "PATCH", body: { name: "Hacked" } });
    assert.equal(stolen.status, 404);

    const bCats = await b.request("/api/categories");
    assert.equal(bCats.data.categories.some((category) => category.name === "Coffee"), false);

    const deleted = await a.request(`/api/categories/${id}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    const after = await a.request("/api/categories");
    assert.equal(after.data.categories.some((category) => category.id === id), false);
  } finally {
    await app.close();
  }
});

test("users cannot read each other's accounts, rules, or transactions", async () => {
  const app = await startTestApp();
  try {
    const a = cookieClient(app.base);
    const b = cookieClient(app.base);
    await a.request("/api/auth/signup", { method: "POST", body: { email: "owner@example.com", password: "password1" } });
    await b.request("/api/auth/signup", { method: "POST", body: { email: "other@example.com", password: "password1" } });

    await a.request("/api/accounts", {
      method: "POST",
      body: { name: "Secret Checking", current_balance: 999, asset_class: "cash" },
    });
    const cats = await a.request("/api/categories");
    const groceries = cats.data.categories.find((category) => category.name === "Groceries");
    await a.request("/api/rules", { method: "POST", body: { pattern: "secret mart", category_id: groceries.id } });

    const csv = "Date,Description,Amount\n2026-12-02,SECRET MART,12.50\n";
    await a.request("/api/import/csv", {
      method: "POST",
      body: { csv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true },
    });

    const bAccounts = await b.request("/api/accounts");
    const bRules = await b.request("/api/rules");
    const bTx = await b.request("/api/transactions");
    assert.equal(bAccounts.data.accounts.length, 0);
    assert.equal(bRules.data.rules.length, 0);
    assert.equal(bTx.data.transactions.length, 0);

    const aAccounts = await a.request("/api/accounts");
    assert.equal(aAccounts.data.accounts[0].name, "Secret Checking");
  } finally {
    await app.close();
  }
});

test("reclassifying a merchant learns a rule, applies it later, and can update past charges", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "learn@example.com", password: "password1" } });
    const cats = await client.request("/api/categories");
    const restaurants = cats.data.categories.find((category) => category.name === "Dining Out");
    const groceries = cats.data.categories.find((category) => category.name === "Groceries");

    const firstCsv = "Date,Description,Amount\n2026-12-01,CORNER MART 19,22.10\n2026-11-18,CORNER MART 19,18.40\n";
    await client.request("/api/import/csv", {
      method: "POST",
      body: { csv: firstCsv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true },
    });
    const before = await client.request("/api/transactions");
    const target = before.data.transactions.find((tx) => tx.date === "2026-12-01");
    assert.ok(target);

    const moved = await client.request(`/api/transactions/${target.id}/category`, {
      method: "POST",
      body: { category_id: restaurants.id, remember: true, updatePast: true },
    });
    assert.equal(moved.status, 200);
    assert.ok(moved.data.updatedPast >= 1);

    const rules = await client.request("/api/rules");
    assert.ok(rules.data.rules.some((rule) => rule.category_id === restaurants.id && rule.pattern.includes("corner mart")));

    const secondCsv = "Date,Description,Amount\n2026-12-20,CORNER MART 19,9.25\n";
    await client.request("/api/import/csv", {
      method: "POST",
      body: { csv: secondCsv, mapping: { date: 0, description: 1, amount: 2 }, positiveIsExpense: true },
    });
    const after = await client.request("/api/transactions");
    const learned = after.data.transactions.find((tx) => tx.date === "2026-12-20");
    assert.equal(learned.category_id, restaurants.id);
    assert.equal(learned.category_source, "learned-exact");
    const past = after.data.transactions.find((tx) => tx.date === "2026-11-18");
    assert.equal(past.category_id, restaurants.id);
    assert.notEqual(learned.category_id, groceries.id);
  } finally {
    await app.close();
  }
});

test("2026 tax estimator and retirement math", () => {
  const mfj = estimateTaxes({ grossAnnual: 100000, filingStatus: "mfj", stateTaxRate: 0.0425 });
  assert.equal(mfj.standardDeduction, 32200);
  assert.equal(mfj.taxableIncome, 67800);
  assert.equal(Math.round(mfj.federalTax), 7640);
  assert.equal(SS_WAGE_BASE_2026, 184500);
  assert.ok(mfj.fica.socialSecurity < 100000 * 0.062 + 1);
  assert.equal(Math.round(mfj.fica.medicare), 1450);

  const single = estimateTaxes({ grossAnnual: 80000, filingStatus: "single", stateTaxRate: 0.0425 });
  assert.equal(single.standardDeduction, 16100);
  assert.ok(single.federalTax > 0);

  const capped = estimateTaxes({ grossAnnual: 250000, filingStatus: "single", stateTaxRate: 0 });
  assert.equal(Math.round(capped.fica.socialSecurity), Math.round(184500 * 0.062));
  assert.ok(capped.fica.additionalMedicare > 0);

  const grossUp = requiredGrossForNetMonthly({ netMonthly: 6000, filingStatus: "mfj", stateTaxRate: 0.0425 });
  assert.ok(Math.abs(grossUp.netMonthly - 6000) < 1);
  assert.ok(grossUp.requiredGrossAnnual > 72000);

  const target = workOptionalTarget({
    annualSpendingToday: 80000,
    lifestyleMultiplier: 1,
    retirementTaxRate: 0,
    swr: 0.04,
    currentYear: 2026,
    yearIndex: 0,
  });
  assert.equal(target.target, 2_000_000);

  const afterPayoff = workOptionalTarget({
    annualSpendingToday: 80000,
    lifestyleMultiplier: 1,
    retirementTaxRate: 0,
    swr: 0.04,
    currentYear: 2026,
    yearIndex: 10,
    mortgagePayoffYear: 2036,
    mortgageMonthlyPayment: 2000,
  });
  assert.equal(afterPayoff.lifestyle, 80000 - 24000);
  assert.equal(afterPayoff.target, (80000 - 24000) / 0.04);

  const projection = projectRetirement({
    currentAge: 40,
    currentYear: 2026,
    investableNetWorth: 500000,
    annualSavings: 40000,
    expectedNominalReturn: 0.07,
    inflationRate: 0.03,
    retirementTaxRate: 0.12,
    lifestyleMultiplier: 1,
    annualSpendingToday: 70000,
    swr: 0.04,
    mortgagePayoffYear: 2040,
    mortgageMonthlyPayment: 1800,
    horizonYears: 40,
  });
  assert.equal(projection.scenarios.length, 4);
  assert.deepEqual(projection.scenarios.map((row) => row.swr), [0.03, 0.035, 0.04, 0.045]);
  assert.ok(projection.realReturn < 0.07);
  assert.ok(projection.points.length > 10);
  const later = projection.points.find((point) => point.year === 2040);
  const earlier = projection.points.find((point) => point.year === 2039);
  assert.ok(later.target < earlier.target);
});

test("Plaid link token, update mode, and slot counter", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (url.endsWith("/link/token/create")) {
      return jsonResponse({ link_token: body.access_token ? "link-update" : "link-new" });
    }
    if (url.endsWith("/item/public_token/exchange")) {
      return jsonResponse({ access_token: "access-sandbox-1", item_id: "item-1" });
    }
    if (url.endsWith("/accounts/get")) {
      return jsonResponse({
        accounts: [{
          account_id: "acc-1",
          name: "Checking",
          official_name: "Plaid Checking",
          type: "depository",
          subtype: "checking",
          mask: "0000",
          balances: { current: 1200, available: 1100 },
        }],
      });
    }
    if (url.endsWith("/transactions/sync")) {
      return jsonResponse({
        added: [{
          transaction_id: "tx-1",
          account_id: "acc-1",
          date: "2026-12-12",
          amount: 42.5,
          name: "HARRIS TEETER",
          merchant_name: "Harris Teeter",
          pending: false,
          personal_finance_category: { primary: "FOOD_AND_DRINK", detailed: "FOOD_AND_DRINK_GROCERIES" },
        }],
        modified: [],
        removed: [],
        has_more: false,
        next_cursor: "cursor-1",
      });
    }
    if (url.endsWith("/investments/holdings/get") || url.endsWith("/liabilities/get")) {
      return jsonResponse({ error_message: "PRODUCT_NOT_READY" }, 400);
    }
    if (url.endsWith("/item/remove")) return jsonResponse({ removed: true });
    return jsonResponse({ error_message: `unexpected ${url}` }, 400);
  };

  const app = await startTestApp(fetchImpl);
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "plaid@example.com", password: "password1" } });
    const saved = await client.request("/api/plaid/credentials", {
      method: "POST",
      body: { client_id: "cid", secret: "sec", environment: "sandbox" },
    });
    assert.equal(saved.status, 200);

    const link = await client.request("/api/plaid/link-token", { method: "POST", body: {} });
    assert.equal(link.data.link_token, "link-new");
    const createCall = calls.find((call) => call.url.endsWith("/link/token/create"));
    assert.deepEqual(createCall.body.products, ["transactions"]);
    assert.deepEqual(createCall.body.required_if_supported_products, ["investments", "liabilities"]);
    assert.equal(createCall.body.access_token, undefined);

    const exchanged = await client.request("/api/plaid/exchange", {
      method: "POST",
      body: { public_token: "public-1", institution_name: "First Bank" },
    });
    assert.equal(exchanged.status, 200);
    assert.equal(exchanged.data.slotsUsed, 1);

    const accounts = await client.request("/api/accounts");
    assert.equal(accounts.data.slotsUsed, 1);
    assert.equal(accounts.data.slotsTotal, 10);
    assert.equal(accounts.data.items[0].institution_name, "First Bank");
    assert.equal(accounts.data.accounts[0].name, "Checking");

    const txs = await client.request("/api/transactions");
    assert.equal(txs.data.transactions.length, 1);
    assert.equal(txs.data.transactions[0].category_name, "Groceries");

    const itemId = accounts.data.items[0].id;
    const update = await client.request("/api/plaid/link-token", { method: "POST", body: { item_id: itemId } });
    assert.equal(update.data.link_token, "link-update");
    assert.equal(update.data.updateMode, true);
    const updateCall = calls.filter((call) => call.url.endsWith("/link/token/create")).at(-1);
    assert.ok(updateCall.body.access_token);
    assert.equal(updateCall.body.products, undefined);

    const removed = await client.request(`/api/plaid/items/${itemId}/remove`, { method: "POST", body: {} });
    assert.equal(removed.data.slotsUsed, 1);
    const after = await client.request("/api/accounts");
    assert.equal(after.data.slotsUsed, 1);
    assert.equal(after.data.items.length, 0);

    const stored = app.db.prepare("SELECT client_id_enc, secret_enc FROM plaid_credentials").get();
    assert.equal(stored.client_id_enc.includes("cid"), false);
    assert.equal(stored.secret_enc.includes("sec"), false);
  } finally {
    await app.close();
  }
});

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}
