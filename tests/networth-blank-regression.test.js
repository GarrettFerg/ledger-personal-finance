import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/app.js";
import { resolveEncryptionKey } from "../server/crypto.js";
import { openDatabase } from "../server/db.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readSrc = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function functionBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `missing ${signature}`);
  const next = source.indexOf("\nfunction ", start + signature.length);
  return source.slice(start, next === -1 ? source.length : next);
}

test("Retire Early view receives showTargets (blank Net Worth tab regression)", () => {
  const app = readSrc("client/src/App.jsx");
  const retire = functionBody(app, "function RetireView(");
  const params = retire.slice(retire.indexOf("(") + 1, retire.indexOf(")"));
  if (/\bshowTargets\b/.test(retire)) {
    assert.match(params, /\bshowTargets\b/, "RetireView uses showTargets but does not declare it as a prop");
  }
  const netWorthView = functionBody(app, "function NetWorthView(");
  assert.match(netWorthView, /<RetireView[^>]*showTargets=\{showTargets\}/, "NetWorthView must pass showTargets to RetireView");
});

test("tab content is wrapped in an error boundary and sw cache is v19", () => {
  const app = readSrc("client/src/App.jsx");
  assert.match(app, /class TabErrorBoundary extends React\.Component/);
  assert.match(app, /<TabErrorBoundary resetKey=\{tab\}>[\s\S]*tab === "networth"[\s\S]*<\/TabErrorBoundary>/);
  assert.match(readSrc("client/public/sw.js"), /ledger-shell-v21/);
});

const chromePath = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => fs.existsSync(p));
const puppeteerPath = "/workspace/lv-rotate/pp/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js";
const canBrowse = Boolean(chromePath) && fs.existsSync(puppeteerPath) && fs.existsSync(path.join(root, "dist", "index.html"));

test("Net Worth tab renders with no console/page errors across settings states", { skip: canBrowse ? false : "headless Chrome unavailable" }, async () => {
  const puppeteer = await import(puppeteerPath);
  const db = openDatabase(":memory:");
  const server = await new Promise((resolve) => {
    const listener = createApp({ db, encryptionKey: resolveEncryptionKey("11".repeat(32)), serveStatic: true }).listen(0, "127.0.0.1", () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath: chromePath, headless: true, args: ["--no-sandbox"] });
  const scenarios = [
    ["demo default", true, async () => {}],
    ["budget targets off", true, (c) => c("/api/settings", "PATCH", { show_budget_targets: false })],
    ["plaid start 2027-01-01", true, (c) => c("/api/plaid/start-date", "POST", { startDate: "2027-01-01" })],
    ["custom monthly target", true, (c) => c("/api/settings", "PATCH", { target_annual_income: 60000 })],
    ["new user, no data", false, async () => {}],
    ["manual rentals + targets off + plaid start + custom target", false, async (c) => {
      await c("/api/net-worth/manual", "POST", { name: "Rental A", category: "rental_property", value: 250000 });
      await c("/api/net-worth/manual", "POST", { name: "Home", category: "real_estate", value: 300000 });
      await c("/api/net-worth/manual", "POST", { name: "Mortgage", category: "mortgage", value: 150000 });
      await c("/api/settings", "PATCH", { show_budget_targets: false, target_annual_income: 48000 });
      await c("/api/plaid/start-date", "POST", { startDate: "2027-01-01" });
    }],
  ];
  try {
    for (const [name, demo, setup] of scenarios) {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.setViewport({ width: 390, height: 844 });
      const errors = [];
      page.on("console", (m) => { if (m.type() === "error" && !/401 \(Unauthorized\)/.test(m.text())) errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
      await page.goto(base + "/", { waitUntil: "networkidle0" });
      if (demo) {
        await page.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /demo/i.test(x.textContent))?.click(); });
      } else {
        await page.evaluate(async (email) => {
          await fetch("/api/auth/signup", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
        }, `nw-${Date.now()}-${Math.random().toString(36).slice(2)}@example.local`);
      }
      await page.reload({ waitUntil: "networkidle0" });
      await page.waitForSelector(".bottom-nav", { timeout: 15000 });
      const cookie = (await page.cookies()).map((c) => c.name + "=" + c.value).join("; ");
      await setup(async (p, method, body) => {
        const r = await fetch(base + p, { method, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined });
        assert.equal(r.status, 200, `${name}: ${method} ${p}`);
        return r;
      });
      await page.reload({ waitUntil: "networkidle0" });
      await page.waitForSelector(".bottom-nav", { timeout: 15000 });
      await page.evaluate(() => { [...document.querySelectorAll(".bottom-nav button")].find((x) => x.textContent.includes("Net Worth")).click(); });
      await page.waitForFunction(() => /Retire Early progress/.test(document.body.innerText), { timeout: 10000 }).catch(() => {});
      const info = await page.evaluate(() => ({
        hasNav: Boolean(document.querySelector(".bottom-nav")),
        hasTotal: /Total net worth/i.test(document.body.innerText),
        hasRetire: /Retire Early progress/.test(document.body.innerText),
        budgetButton: [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "From my budget"),
      }));
      assert.ok(info.hasNav, `${name}: app shell disappeared (blank page)`);
      assert.ok(info.hasTotal, `${name}: net worth summary missing`);
      assert.ok(info.hasRetire, `${name}: Retire Early progress missing`);
      if (/targets off/.test(name)) assert.equal(info.budgetButton, false, `${name}: From my budget should be hidden`);
      assert.deepEqual(errors, [], `${name}: browser errors`);
      await ctx.close();
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
