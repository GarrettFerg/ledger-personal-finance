import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { startTestApp, cookieClient } from "./helpers.js";
import { openDatabase } from "../server/db.js";

async function signup(base, email) {
  const client = cookieClient(base);
  const res = await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password123" } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return client;
}

function addAccount(db, userId, { name, type = "depository", subtype = "checking", balance, assetClass, business = 0 }) {
  return Number(db.prepare(`
    INSERT INTO accounts (user_id, name, type, subtype, current_balance, asset_class, is_manual, is_business)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `).run(userId, name, type, subtype, balance, assetClass, business).lastInsertRowid);
}

function userIdFor(db, email) {
  return db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
}

test("removing and restoring a connected account updates net worth, investable, and cash flow", async () => {
  const app = await startTestApp();
  try {
    const client = await signup(app.base, "nw-exclude@example.com");
    const uid = userIdFor(app.db, "nw-exclude@example.com");
    const checking = addAccount(app.db, uid, { name: "Checking", balance: 5000, assetClass: "cash" });
    addAccount(app.db, uid, { name: "Schwab", type: "investment", subtype: "brokerage", balance: 20000, assetClass: "investment" });
    const card = addAccount(app.db, uid, { name: "Visa", type: "credit", subtype: "credit card", balance: 1500, assetClass: "liability" });
    addAccount(app.db, uid, { name: "Business Checking", balance: 99999, assetClass: "cash", business: 1 });

    let nw = (await client.request("/api/net-worth")).data;
    assert.equal(nw.totalAssets, 25000);
    assert.equal(nw.totalLiabilities, 1500);
    assert.equal(nw.totalNetWorth, 23500);
    assert.equal(nw.investableNetWorth, 25000);
    assert.equal(nw.includedAccounts.length, 3);
    assert.equal(nw.snapshots.length, 1);

    const removed = await client.request(`/api/accounts/${checking}/net-worth`, { method: "PATCH", body: { exclude_from_net_worth: true } });
    assert.equal(removed.status, 200);
    nw = removed.data.netWorth;
    assert.equal(nw.totalAssets, 20000);
    assert.equal(nw.totalNetWorth, 18500);
    assert.equal(nw.investableNetWorth, 20000);
    assert.equal(nw.excludedAccounts.length, 1);
    assert.equal(nw.excludedAccounts[0].id, checking);
    let cf = (await client.request("/api/cashflow")).data.netWorth;
    assert.equal(cf.total, 18500);
    assert.equal(cf.cash, 0);
    assert.equal(cf.investable, 20000);
    const retire = (await client.request("/api/retirement")).data;
    assert.equal(retire.investableNetWorth, 20000);

    const cardRemoved = await client.request(`/api/accounts/${card}/net-worth`, { method: "PATCH", body: { exclude_from_net_worth: true } });
    nw = cardRemoved.data.netWorth;
    assert.equal(nw.totalLiabilities, 0);
    assert.equal(nw.totalNetWorth, 20000);

    for (const id of [checking, card]) {
      const restored = await client.request(`/api/accounts/${id}/net-worth`, { method: "PATCH", body: { exclude_from_net_worth: false } });
      assert.equal(restored.status, 200);
    }
    nw = (await client.request("/api/net-worth")).data;
    assert.equal(nw.totalNetWorth, 23500);
    assert.equal(nw.excludedAccounts.length, 0);
    cf = (await client.request("/api/cashflow")).data.netWorth;
    assert.equal(cf.total, 23500);
    assert.equal(cf.investable, 25000);
    // Snapshot for today is upserted, not duplicated.
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM net_worth_snapshots WHERE user_id = ?").get(uid).n, 1);
    assert.equal(nw.snapshots[0].net_worth, 23500);
  } finally {
    await app.close();
  }
});

test("manual assets and debts update net worth, allocation, and home equity", async () => {
  const app = await startTestApp();
  try {
    const client = await signup(app.base, "nw-manual@example.com");
    const uid = userIdFor(app.db, "nw-manual@example.com");
    addAccount(app.db, uid, { name: "Checking", balance: 10000, assetClass: "cash" });
    addAccount(app.db, uid, { name: "Rocket Mortgage", type: "loan", subtype: "mortgage", balance: 200000, assetClass: "liability" });

    let nw = (await client.request("/api/net-worth")).data;
    assert.equal(nw.homeEquity, -200000);
    assert.equal(nw.mortgageDebt, 200000);

    const home = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Primary Home", category: "real_estate", value: 350000 } });
    assert.equal(home.status, 200);
    assert.equal(home.data.item.kind, "asset");
    nw = home.data.netWorth;
    assert.equal(nw.totalAssets, 360000);
    assert.equal(nw.totalNetWorth, 160000);
    assert.equal(nw.homeEquity, 150000);
    assert.equal(nw.investableNetWorth, 10000);
    assert.equal(nw.illiquidAssets, 350000);
    const re = nw.allocation.find((g) => g.key === "real_estate");
    assert.equal(re.value, 350000);
    assert.equal(Math.round(re.percent), 97);

    const car = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "2022 Ford F-150", category: "vehicle", value: 40000, notes: "KBB" } });
    nw = car.data.netWorth;
    assert.equal(nw.totalNetWorth, 200000);
    assert.equal(nw.allocation.find((g) => g.key === "vehicles").value, 40000);
    assert.equal(nw.manualItems.find((i) => i.name === "2022 Ford F-150").notes, "KBB");

    const carId = car.data.item.id;
    const edited = await client.request(`/api/net-worth/manual/${carId}`, { method: "PATCH", body: { value: 38000 } });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.item.name, "2022 Ford F-150");
    nw = edited.data.netWorth;
    assert.equal(nw.totalNetWorth, 198000);

    const heloc = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Second mortgage", category: "mortgage", value: 25000 } });
    nw = heloc.data.netWorth;
    assert.equal(heloc.data.item.kind, "liability");
    assert.equal(nw.totalLiabilities, 225000);
    assert.equal(nw.homeEquity, 125000);
    assert.equal(nw.totalNetWorth, 173000);

    const cf = (await client.request("/api/cashflow")).data.netWorth;
    assert.equal(cf.total, 173000);
    assert.equal(cf.realEstate, 350000);
    assert.equal(cf.vehicles, 38000);

    const bad = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "", category: "vehicle", value: 1 } });
    assert.equal(bad.status, 400);
    const badCat = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "X", category: "nope", value: 1 } });
    assert.equal(badCat.status, 400);

    const deleted = await client.request(`/api/net-worth/manual/${carId}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    nw = deleted.data.netWorth;
    assert.equal(nw.manualItems.length, 2);
    assert.equal(nw.totalNetWorth, 135000);
    assert.equal(nw.allocation.find((g) => g.key === "vehicles").value, 0);

    const manualSnap = await client.request("/api/net-worth/snapshot", { method: "POST", body: {} });
    assert.equal(manualSnap.status, 200);
    assert.equal(manualSnap.data.snapshots.length, 1);
    assert.equal(manualSnap.data.change, null);

    // Change vs previous snapshot
    app.db.prepare(`
      INSERT INTO net_worth_snapshots (user_id, snapshot_date, total_assets, total_liabilities, net_worth, investable_net_worth, created_at)
      VALUES (?, '2020-01-01', 0, 0, 130000, 0, '2020-01-01T00:00:00Z')
    `).run(uid);
    nw = (await client.request("/api/net-worth")).data;
    assert.equal(nw.snapshots.length, 2);
    assert.equal(nw.change.amount, 5000);
    assert.equal(nw.change.since, "2020-01-01");
  } finally {
    await app.close();
  }
});

test("net worth data is isolated per user", async () => {
  const app = await startTestApp();
  try {
    const a = await signup(app.base, "nw-a@example.com");
    const b = await signup(app.base, "nw-b@example.com");
    const uidA = userIdFor(app.db, "nw-a@example.com");
    const acctA = addAccount(app.db, uidA, { name: "A Checking", balance: 1000, assetClass: "cash" });
    const itemA = (await a.request("/api/net-worth/manual", { method: "POST", body: { name: "A Home", category: "real_estate", value: 100000 } })).data.item;

    assert.equal((await b.request(`/api/accounts/${acctA}/net-worth`, { method: "PATCH", body: { exclude_from_net_worth: true } })).status, 404);
    assert.equal((await b.request(`/api/net-worth/manual/${itemA.id}`, { method: "PATCH", body: { value: 1 } })).status, 404);
    assert.equal((await b.request(`/api/net-worth/manual/${itemA.id}`, { method: "DELETE" })).status, 404);
    await b.request("/api/net-worth/manual", { method: "POST", body: { name: "B Car", category: "vehicle", value: 5000 } });

    const nwA = (await a.request("/api/net-worth")).data;
    assert.equal(nwA.totalNetWorth, 101000);
    assert.equal(nwA.excludedAccounts.length, 0);
    assert.deepEqual(nwA.manualItems.map((i) => i.name), ["A Home"]);
    const nwB = (await b.request("/api/net-worth")).data;
    assert.equal(nwB.totalNetWorth, 5000);
    assert.deepEqual(nwB.manualItems.map((i) => i.name), ["B Car"]);
    assert.equal(nwB.includedAccounts.length, 0);

    const anon = cookieClient(app.base);
    assert.equal((await anon.request("/api/net-worth")).status, 401);
  } finally {
    await app.close();
  }
});

test("additive migration on an older database preserves users, accounts, categories, and transactions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-migrate-"));
  const dbPath = path.join(dir, "old.sqlite");
  const old = new Database(dbPath);
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE settings (user_id INTEGER PRIMARY KEY, real_estate_value REAL NOT NULL DEFAULT 0);
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, plaid_item_id INTEGER, plaid_account_id TEXT,
      name TEXT NOT NULL, official_name TEXT, type TEXT NOT NULL DEFAULT 'depository', subtype TEXT, mask TEXT,
      current_balance REAL NOT NULL DEFAULT 0, available_balance REAL, asset_class TEXT NOT NULL DEFAULT 'cash',
      is_manual INTEGER NOT NULL DEFAULT 0, is_business INTEGER NOT NULL DEFAULT 0, UNIQUE (user_id, plaid_account_id)
    );
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, group_name TEXT NOT NULL, monthly_budget REAL NOT NULL DEFAULT 0, icon TEXT NOT NULL DEFAULT '•', color TEXT NOT NULL DEFAULT '#475569', sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, account_id INTEGER, external_id TEXT, date TEXT NOT NULL, amount REAL NOT NULL, merchant_name TEXT, name TEXT NOT NULL, category_id INTEGER, pending INTEGER NOT NULL DEFAULT 0, ignored INTEGER NOT NULL DEFAULT 0, UNIQUE (user_id, external_id));
    INSERT INTO users (id, email, password_hash, created_at) VALUES (1, 'real@example.com', 'hash', '2026-12-01');
    INSERT INTO settings (user_id, real_estate_value) VALUES (1, 0);
    INSERT INTO accounts (id, user_id, plaid_account_id, name, current_balance, asset_class) VALUES (7, 1, 'plaid-7', 'My Bank', 4321.09, 'cash');
    INSERT INTO categories (id, user_id, name, kind, group_name) VALUES (3, 1, 'Custom Cat', 'expense', 'essential');
    INSERT INTO transactions (id, user_id, account_id, date, amount, name) VALUES (9, 1, 7, '2026-12-20', 12.5, 'Coffee');
  `);
  old.close();

  const db = openDatabase(dbPath);
  const cols = db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
  assert.ok(cols.includes("exclude_from_net_worth"));
  const acct = db.prepare("SELECT * FROM accounts WHERE id = 7").get();
  assert.equal(acct.name, "My Bank");
  assert.equal(acct.current_balance, 4321.09);
  assert.equal(acct.exclude_from_net_worth, 0);
  assert.equal(db.prepare("SELECT email FROM users WHERE id = 1").get().email, "real@example.com");
  assert.equal(db.prepare("SELECT name FROM categories WHERE id = 3").get().name, "Custom Cat");
  assert.equal(db.prepare("SELECT name FROM transactions WHERE id = 9").get().name, "Coffee");
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(tables.includes("manual_net_worth_items"));
  assert.ok(tables.includes("net_worth_snapshots"));
  db.close();
  // Re-opening is idempotent.
  const again = openDatabase(dbPath);
  assert.equal(again.prepare("SELECT COUNT(*) AS n FROM accounts").get().n, 1);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("manual rental_property counts in allocation and totals but NOT in home equity and land", async () => {
  const app = await startTestApp();
  try {
    const client = await signup(app.base, "nw-rental@example.com");
    const uid = userIdFor(app.db, "nw-rental@example.com");
    addAccount(app.db, uid, { name: "Checking", balance: 10000, assetClass: "cash" });
    addAccount(app.db, uid, { name: "Rocket Mortgage", type: "loan", subtype: "mortgage", balance: 100000, assetClass: "liability" });

    const rental = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Duplex on Main St", category: "rental_property", value: 240000 } });
    assert.equal(rental.status, 200, JSON.stringify(rental.data));
    assert.equal(rental.data.item.kind, "asset");
    assert.equal(rental.data.item.category, "rental_property");
    let nw = rental.data.netWorth;
    assert.equal(nw.manualItems[0].category, "rental_property");
    assert.equal(nw.manualItems[0].group, "rental_properties");
    assert.equal(nw.totalAssets, 250000);
    assert.equal(nw.totalNetWorth, 150000);
    assert.equal(nw.breakdown.realEstate, 240000);
    assert.equal(nw.allocation.find((g) => g.key === "rental_properties").value, 240000);
    assert.equal(nw.allocation.find((g) => g.key === "real_estate").value, 0);
    // Rental only + mortgage: home equity and land = 0 - 100,000 mortgage (rental excluded).
    assert.equal(nw.homeEquity, -100000);
    assert.equal(nw.illiquidAssets, 240000);
    assert.equal(nw.investableNetWorth, 10000);

    const home = await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Primary Home", category: "real_estate", value: 300000 } });
    nw = home.data.netWorth;
    assert.equal(nw.breakdown.realEstate, 540000);
    assert.equal(nw.homeEquity, 200000);
    assert.equal(nw.totalNetWorth, 450000);

    const edited = await client.request("/api/net-worth/manual/" + rental.data.item.id, { method: "PATCH", body: { value: 250000 } });
    assert.equal(edited.data.item.category, "rental_property");
    nw = edited.data.netWorth;
    assert.equal(nw.totalNetWorth, 460000);
    // Editing the rental value does not change home equity and land.
    assert.equal(nw.homeEquity, 200000);

    const cf = (await client.request("/api/cashflow")).data.netWorth;
    assert.equal(cf.realEstate, 550000);
    assert.equal(cf.total, 460000);

    const deleted = await client.request("/api/net-worth/manual/" + rental.data.item.id, { method: "DELETE" });
    nw = deleted.data.netWorth;
    assert.equal(nw.breakdown.realEstate, 300000);
    assert.equal(nw.totalNetWorth, 210000);
  } finally {
    await app.close();
  }
});

test("net worth splits stock market and rental properties with a distinct rental allocation", async () => {
  const app = await startTestApp();
  try {
    const client = await signup(app.base, "nw-split@example.com");
    const uid = userIdFor(app.db, "nw-split@example.com");
    addAccount(app.db, uid, { name: "Checking", balance: 5000, assetClass: "cash" });
    addAccount(app.db, uid, { name: "Schwab Brokerage", type: "investment", subtype: "brokerage", balance: 100000, assetClass: "investment" });
    const roth = addAccount(app.db, uid, { name: "Roth IRA", type: "investment", subtype: "roth", balance: 50000, assetClass: "investment" });
    addAccount(app.db, uid, { name: "Primary Home", type: "other", subtype: "real estate", balance: 400000, assetClass: "real_estate" });
    addAccount(app.db, uid, { name: "Rental Property", type: "other", subtype: "real estate", balance: 120000, assetClass: "real_estate" });
    await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Duplex", category: "rental_property", value: 200000 } });
    await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Old 401k", category: "investment", value: 25000 } });

    let nw = (await client.request("/api/net-worth")).data;
    assert.equal(nw.stockMarketValue, 175000);
    assert.equal(nw.rentalPropertiesValue, 320000);
    assert.equal(nw.investableNetWorth, 180000);
    const keys = nw.allocation.map((g) => g.key);
    assert.deepEqual(keys, ["cash", "investments", "rental_properties", "real_estate", "vehicles", "other_assets"]);
    assert.equal(nw.allocation.find((g) => g.key === "investments").label, "Stock Market");
    assert.equal(nw.allocation.find((g) => g.key === "rental_properties").label, "Rental Properties");
    assert.equal(nw.allocation.find((g) => g.key === "rental_properties").value, 320000);
    assert.equal(nw.allocation.find((g) => g.key === "real_estate").value, 400000);
    assert.equal(nw.breakdown.realEstate, 720000);
    // Home equity and land excludes the $320,000 of rental properties.
    assert.equal(nw.homeEquity, 400000);
    assert.equal(nw.totalAssets, 900000);

    // Excluding a stock account removes it from Stock market.
    await client.request("/api/accounts/" + roth + "/net-worth", { method: "PATCH", body: { exclude_from_net_worth: true } });
    nw = (await client.request("/api/net-worth")).data;
    assert.equal(nw.stockMarketValue, 125000);

    const retire = (await client.request("/api/retirement")).data;
    assert.equal(retire.stockMarketValue, 125000);
    assert.equal(retire.rentalPropertiesValue, 320000);
    assert.equal(retire.liveStockMarketValue, 125000);
    assert.equal(retire.propertyIncrease, 0.03);
    assert.equal(retire.rentalReturnRate, 0.065);
    assert.ok(retire.splitProjection.points.length > 10);

    const over = (await client.request("/api/retirement?stock=1000&rentals=2000")).data;
    assert.equal(over.stockMarketValue, 1000);
    assert.equal(over.rentalPropertiesValue, 2000);

    await client.request("/api/settings", { method: "PATCH", body: { property_appreciation_rate: 0.04, rental_return_rate: 0.075 } });
    const saved = (await client.request("/api/retirement")).data;
    assert.equal(saved.propertyIncrease, 0.04);
    assert.equal(saved.rentalReturnRate, 0.075);
    assert.equal(saved.settings.rental_return_rate, 0.075);
  } finally {
    await app.close();
  }
});

test("stock + rental work-optional math: higher rental return or appreciation moves crossover earlier", async () => {
  const { projectStockAndRentals } = await import("../server/retirement.js");
  const base = {
    currentAge: 40,
    currentYear: 2026,
    stockMarketValue: 300000,
    rentalPropertiesValue: 400000,
    annualSavings: 20000,
    expectedNominalReturn: 0.07,
    inflationRate: 0.03,
    propertyIncrease: 0.03,
    rentalReturnRate: 0.06,
    retirementTaxRate: 0.12,
    lifestyleMultiplier: 1,
    annualSpendingToday: 70000,
    swr: 0.04,
    horizonYears: 50,
  };
  const mid = projectStockAndRentals(base);
  assert.equal(mid.scenarios.length, 4);
  assert.ok(mid.crossover, "expected a crossover");
  const p0 = mid.points[0];
  assert.equal(p0.stock, 300000);
  assert.equal(p0.rental, 400000);
  assert.equal(p0.investable, 700000);
  assert.equal(Math.round(p0.stockIncome), 12000);
  assert.equal(Math.round(p0.rentalIncome), 24000);
  assert.ok(Math.abs(p0.afterTaxIncome - 36000 * 0.88) < 1e-6);

  // Today's dollars: rental value grows by real appreciation only.
  const realAppr = 1.03 / 1.03 - 1;
  assert.ok(Math.abs(mid.points[1].rental - 400000 * (1 + realAppr)) < 1e-6);
  const realStock = 1.07 / 1.03 - 1;
  assert.ok(Math.abs(mid.points[1].stock - (300000 * (1 + realStock) + 20000)) < 1e-6);

  // Crossover satisfies the after-tax income condition, and the prior year does not.
  const idx = mid.crossover.yearIndex;
  assert.ok(mid.points[idx].afterTaxIncome >= mid.points[idx].lifestyle);
  if (idx > 0) assert.ok(mid.points[idx - 1].afterTaxIncome < mid.points[idx - 1].lifestyle);
  assert.ok(Math.abs(mid.crossover.stockIncome + mid.crossover.rentalIncome - mid.crossover.grossIncome) < 1e-6);

  const higherYield = projectStockAndRentals({ ...base, rentalReturnRate: 0.09 });
  assert.ok(higherYield.crossover.yearIndex < idx);
  const fasterGrowth = projectStockAndRentals({ ...base, propertyIncrease: 0.06 });
  assert.ok(fasterGrowth.crossover.yearIndex < idx);
  const noRentals = projectStockAndRentals({ ...base, rentalPropertiesValue: 0 });
  assert.ok(!noRentals.crossover || noRentals.crossover.yearIndex > idx);

  // Mortgage payoff lowers required spending.
  const payoff = projectStockAndRentals({ ...base, mortgagePayoffYear: 2030, mortgageMonthlyPayment: 2000 });
  assert.ok(payoff.crossover.yearIndex <= idx);
  assert.equal(payoff.points.find((p) => p.year === 2030).lifestyle, 70000 - 24000);
});

test("custom target annual income (today's dollars) drives Retire Early target, progress, and projected date", async () => {
  const app = await startTestApp();
  try {
    const client = await signup(app.base, "re-target@example.com");
    const uid = userIdFor(app.db, "re-target@example.com");
    addAccount(app.db, uid, { name: "Schwab", type: "investment", subtype: "brokerage", balance: 400000, assetClass: "investment" });
    await client.request("/api/net-worth/manual", { method: "POST", body: { name: "Duplex", category: "rental_property", value: 300000 } });
    await client.request("/api/settings", { method: "PATCH", body: { retirement_tax_rate: 0.1, annual_savings: 20000, mortgage_payoff_year: null } });

    // Default: budget mode (NULL target).
    let r = (await client.request("/api/retirement?swr=0.04")).data;
    assert.equal(r.targetMode, "budget");
    assert.equal(r.targetAnnualIncome, null);
    assert.equal(r.settings.target_annual_income, null);
    const budgetGoal = r.retireEarly.targetAnnualIncome;
    assert.ok(budgetGoal > 0);

    // Custom target $80,000/yr.
    const saved = await client.request("/api/settings", { method: "PATCH", body: { target_annual_income: 80000 } });
    assert.equal(saved.status, 200);
    r = (await client.request("/api/retirement?swr=0.04")).data;
    assert.equal(r.targetMode, "custom");
    assert.equal(r.targetAnnualIncome, 80000);
    const p = r.retireEarly;
    assert.equal(p.targetAnnualIncome, 80000);
    assert.equal(p.current, 700000);
    const income = (400000 * 0.04 + 300000 * 0.065) * 0.9;
    assert.ok(Math.abs(p.currentIncomeAfterTax - income) < 1e-6);
    const expectedTarget = 700000 * (80000 / income);
    assert.ok(Math.abs(p.target - expectedTarget) < 1e-6);
    assert.ok(Math.abs(p.percent - (700000 / expectedTarget) * 100) < 1e-6 || Math.abs(p.percent - Math.round((700000 / expectedTarget) * 1000) / 10) < 1e-9);
    assert.ok(Math.abs(p.remaining - (expectedTarget - 700000)) < 1e-6);
    assert.equal(p.reached, false);

    // Projected date matches the simulated crossover, interpolated to a month.
    const cross = r.splitProjection.crossover;
    assert.ok(cross && cross.yearIndex > 0);
    assert.equal(p.projected.reachedNow, false);
    assert.ok(p.projected.yearsFromNow <= cross.yearIndex + 0.05 && p.projected.yearsFromNow >= cross.yearIndex - 1.05, String(p.projected.yearsFromNow) + " vs " + cross.yearIndex);
    // Label matches the returned month/year, and the date is within ~1 month of the interpolated crossover.
    const labelDate = new Date(p.projected.year, p.projected.month - 1, 1);
    assert.equal(p.projected.label, labelDate.toLocaleDateString("en-US", { month: "short", year: "numeric" }));
    const now = new Date();
    const monthsAhead = (p.projected.year - now.getFullYear()) * 12 + (p.projected.month - 1 - now.getMonth());
    assert.ok(Math.abs(monthsAhead - p.projected.yearsFromNow * 12) <= 1.5, monthsAhead + " vs " + p.projected.yearsFromNow);
    assert.match(p.projected.label, /^[A-Z][a-z]{2} \d{4}$/);

    // Lower target => higher progress and earlier (or equal) date.
    await client.request("/api/settings", { method: "PATCH", body: { target_annual_income: 50000 } });
    const lower = (await client.request("/api/retirement?swr=0.04")).data.retireEarly;
    assert.ok(lower.percent > p.percent);
    assert.ok(lower.target < p.target);
    if (lower.projected && !lower.projected.reachedNow) assert.ok(lower.projected.yearsFromNow <= p.projected.yearsFromNow);

    // Unrelated settings save keeps the custom target.
    await client.request("/api/settings", { method: "PATCH", body: { current_age: 41 } });
    assert.equal((await client.request("/api/retirement")).data.targetAnnualIncome, 50000);

    // Target already reached.
    await client.request("/api/settings", { method: "PATCH", body: { target_annual_income: 20000 } });
    const done = (await client.request("/api/retirement?swr=0.04")).data.retireEarly;
    assert.equal(done.reached, true);
    assert.equal(done.remaining, 0);
    assert.equal(done.projected.reachedNow, true);

    // Switch back to budget mode.
    await client.request("/api/settings", { method: "PATCH", body: { target_annual_income: null } });
    r = (await client.request("/api/retirement?swr=0.04")).data;
    assert.equal(r.targetMode, "budget");
    assert.equal(r.targetAnnualIncome, null);
    assert.equal(r.retireEarly.targetAnnualIncome, budgetGoal);

    // Per-user isolation.
    const other = await signup(app.base, "re-other@example.com");
    assert.equal((await other.request("/api/retirement")).data.targetAnnualIncome, null);
  } finally {
    await app.close();
  }
});

test("adding target_annual_income to an older database preserves existing settings and data", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { default: Database } = await import("better-sqlite3");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-target-"));
  const dbPath = path.join(dir, "old.sqlite");
  const old = new Database(dbPath);
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE settings (user_id INTEGER PRIMARY KEY, current_age INTEGER NOT NULL DEFAULT 35, expected_return REAL NOT NULL DEFAULT 0.07, real_estate_value REAL NOT NULL DEFAULT 0);
    INSERT INTO users (id, email, password_hash, created_at) VALUES (1, 'keep@example.com', 'hash', '2026-12-01');
    INSERT INTO settings (user_id, current_age, expected_return, real_estate_value) VALUES (1, 44, 0.065, 123456);
  `);
  old.close();
  const db = openDatabase(dbPath);
  const cols = db.prepare("PRAGMA table_info(settings)").all().map((c) => c.name);
  assert.ok(cols.includes("target_annual_income"));
  const row = db.prepare("SELECT * FROM settings WHERE user_id = 1").get();
  assert.equal(row.current_age, 44);
  assert.equal(row.expected_return, 0.065);
  assert.equal(row.real_estate_value, 123456);
  assert.equal(row.target_annual_income, null);
  assert.equal(db.prepare("SELECT email FROM users WHERE id = 1").get().email, "keep@example.com");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
