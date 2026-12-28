import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { startTestApp, cookieClient } from "./helpers.js";
import { openDatabase } from "../server/db.js";

async function checkDefaults(client, label) {
  const r = await client.request("/api/retirement");
  assert.equal(r.status, 200, label);
  const s = r.data.settings;
  assert.equal(s.expected_return, 0.10, label + " stock return");
  assert.equal(s.annual_savings, 10000, label + " annual savings");
  assert.equal(r.data.annualSavings, 10000, label + " annual savings used");
  assert.equal(s.property_appreciation_rate, 0.03, label + " property increase");
  assert.equal(s.rental_return_rate, 0.065, label + " rental return");
  assert.equal(r.data.rentalReturnRate, 0.065, label + " rental return used");
  assert.equal(s.inflation_rate, 0.03, label + " inflation");
  assert.equal(s.retirement_tax_rate, 0.12, label + " retirement tax");
  assert.equal(s.lifestyle_multiplier, 1, label + " lifestyle");
}

test("brand-new sign-ups and demo workspaces get the base Retire Early defaults", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    const signup = await client.request("/api/auth/signup", { method: "POST", body: { email: "defaults@example.com", password: "password123" } });
    assert.equal(signup.status, 200);
    await checkDefaults(client, "new signup");

    const demo = cookieClient(app.base);
    assert.equal((await demo.request("/api/auth/demo", { method: "POST", body: {} })).status, 200);
    await checkDefaults(demo, "demo");
    await demo.request("/api/settings", { method: "PATCH", body: { expected_return: 0.05 } });
    await demo.request("/api/demo/reset", { method: "POST", body: {} });
    await checkDefaults(demo, "demo after reset");
  } finally {
    await app.close();
  }
});

test("existing users keep their saved Retire Early settings when the database is reopened", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-defaults-"));
  const dbPath = path.join(dir, "old.sqlite");
  let db = openDatabase(dbPath);
  db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (1, 'existing@example.com', 'h', '2026-12-01')").run();
  db.prepare(`
    INSERT INTO settings (user_id, expected_return, annual_savings, rental_return_rate, retirement_tax_rate, target_annual_income)
    VALUES (1, 0.07, 36000, 0.06, 0.15, 80000)
  `).run();
  db.close();
  db = openDatabase(dbPath);
  const row = db.prepare("SELECT * FROM settings WHERE user_id = 1").get();
  assert.equal(row.expected_return, 0.07);
  assert.equal(row.annual_savings, 36000);
  assert.equal(row.rental_return_rate, 0.06);
  assert.equal(row.retirement_tax_rate, 0.15);
  assert.equal(row.target_annual_income, 80000);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("monthly after-tax target is stored as annual and drives the Retire Early calculation", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    await client.request("/api/auth/signup", { method: "POST", body: { email: "monthly@example.com", password: "password123" } });
    // UI sends monthly input x 12.
    const monthly = 6500;
    const saved = await client.request("/api/settings", { method: "PATCH", body: { target_annual_income: monthly * 12 } });
    assert.equal(saved.status, 200);
    const r = (await client.request("/api/retirement?swr=0.04")).data;
    assert.equal(r.targetMode, "custom");
    assert.equal(r.targetAnnualIncome, 78000);
    assert.equal(Math.round(r.targetAnnualIncome / 12), 6500);
    assert.equal(r.retireEarly.targetAnnualIncome, 78000);
    // Pre-tax needed at 12% retirement tax: 78,000 / 0.88 = 88,636.
    assert.equal(Math.round(r.retireEarly.targetAnnualIncome / (1 - r.settings.retirement_tax_rate)), 88636);
  } finally {
    await app.close();
  }
});
