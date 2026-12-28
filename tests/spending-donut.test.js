import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startTestApp, cookieClient } from "./helpers.js";
import { buildDonutBuckets, donutView, defaultDonutMode, DONUT_BUCKETS, DONUT_MODES } from "../client/src/spendingDonut.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("donut buckets: planned, spent, remaining and income-target fallback", () => {
  const rows = buildDonutBuckets({
    income: { actual: 5000, target: 0 },
    essentials: { planned: 2000, spent: 1500 },
    discretionary: { planned: 1000, spent: 1200 },
    savings: { planned: 800, spent: 300, categoryCount: 4 },
  });
  assert.deepEqual(rows.map((r) => r.key), ["income", "savings", "essentials", "discretionary"]);
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(by.income.planned, 5000, "no income targets -> planned income falls back to actual income");
  assert.equal(by.income.remaining, 0);
  assert.equal(by.savings.remaining, 500);
  assert.equal(by.discretionary.remaining, -200);

  const planned = donutView(rows, "planned");
  assert.equal(planned.center, 5000);
  assert.deepEqual(planned.items.map((i) => i.pct), [100, 16, 40, 20]);
  assert.equal(planned.slices.length, 4);

  const spent = donutView(rows, "spent");
  assert.equal(spent.center, 3000, "spent center = savings + essentials + discretionary spent");
  assert.deepEqual(spent.items.map((i) => i.value), [5000, 300, 1500, 1200]);

  const remaining = donutView(rows, "remaining");
  assert.equal(remaining.center, 2000);
  assert.deepEqual(remaining.items.map((i) => i.value), [0, 500, 500, -200]);
  assert.ok(!remaining.slices.some((s) => s.key === "income" || s.key === "discretionary"), "zero/negative rows are not drawn");

  const targeted = buildDonutBuckets({ income: { actual: 4000, target: 6000 }, savings: { categoryCount: 1 } });
  assert.equal(targeted[0].planned, 6000);
  assert.equal(targeted[0].remaining, 2000);
});

test("donut buckets: savings surplus fallback and zero-safe percentages", () => {
  const rows = buildDonutBuckets({
    income: { actual: 3000, target: 0 },
    essentials: { planned: 1000, spent: 900 },
    discretionary: { planned: 500, spent: 700 },
    savings: { planned: 0, spent: 0, categoryCount: 0 },
  });
  const savings = rows.find((r) => r.key === "savings");
  assert.equal(savings.planned, 1500);
  assert.equal(savings.spent, 1400);

  for (const mode of ["planned", "spent", "remaining"]) {
    const view = donutView(buildDonutBuckets(null), mode);
    assert.equal(view.center, 0);
    assert.equal(view.slices.length, 0);
    for (const item of view.items) assert.ok(Number.isFinite(item.pct), mode + " pct finite");
  }
  const noIncome = donutView(buildDonutBuckets({ discretionary: { planned: 0, spent: 50 }, savings: { categoryCount: 2 } }), "spent");
  assert.equal(noIncome.items.find((i) => i.key === "discretionary").pct, 100);
});

test("donut colors match the requested buckets", () => {
  assert.deepEqual(DONUT_BUCKETS.map((b) => [b.label, b.color]), [
    ["Income", "#86efac"],
    ["Savings", "#7dd3fc"],
    ["Essentials", "#c4b5fd"],
    ["Discretionary", "#fdba74"],
  ]);
  const app = fs.readFileSync(path.join(root, "client/src/App.jsx"), "utf8");
  assert.match(app, /<SpendingDonut donut=\{data\.donut\}/);
  assert.match(fs.readFileSync(path.join(root, "client/public/sw.js"), "utf8"), /ledger-shell-v25/);
});

test("spending API returns donut data for month and YTD with scaled targets", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    const demo = await client.request("/api/auth/demo", { method: "POST", body: {} });
    assert.equal(demo.status, 200);
    const month = await client.request("/api/spending?period=month");
    const ytd = await client.request("/api/spending?period=ytd");
    assert.equal(month.status, 200);
    const m = month.data.donut;
    const y = ytd.data.donut;
    assert.ok(m && y);
    const factor = new Date().getMonth() + 1;
    assert.equal(m.monthFactor, 1);
    assert.equal(y.monthFactor, factor);
    assert.ok(m.income.actual > 0, "demo has income");
    assert.ok(Math.abs(y.essentials.planned - m.essentials.planned * factor) < 0.01);
    assert.ok(Math.abs(y.savings.planned - m.savings.planned * factor) < 0.01);
    assert.equal(m.savings.categoryCount, 4);
    const groupSpent = (data, g) => data.groups[g].reduce((s, r) => s + r.spent, 0);
    assert.ok(Math.abs(m.essentials.spent - groupSpent(month.data, "essential")) < 0.01);
    assert.ok(Math.abs(m.savings.spent - groupSpent(month.data, "savings")) < 0.01);
    const rows = buildDonutBuckets(m);
    assert.equal(rows.length, 4);
  } finally {
    await app.close();
  }
});

test("donut tabs: Actual, Planned, Spent, Remaining in that order", () => {
  assert.deepEqual(DONUT_MODES.map((m) => [m.key, m.label, m.center]), [
    ["actual", "Actual", "Income"],
    ["planned", "Planned", "Income"],
    ["spent", "Spent", "Spent"],
    ["remaining", "Remaining", "Remaining"],
  ]);
  const jsx = fs.readFileSync(path.join(root, "client/src/SpendingDonut.jsx"), "utf8");
  assert.match(jsx, /DONUT_MODES\.map/);
  assert.match(fs.readFileSync(path.join(root, "client/src/styles.css"), "utf8"), /\.donut-tabs \{[^}]*repeat\(4,/);
});

test("donut default tab: Actual when budget targets are off, Planned when on", () => {
  assert.equal(defaultDonutMode(false), "actual");
  assert.equal(defaultDonutMode(true), "planned");
  const jsx = fs.readFileSync(path.join(root, "client/src/SpendingDonut.jsx"), "utf8");
  assert.match(jsx, /useState\(defaultDonutMode\(showTargets\)\)/);
  assert.match(jsx, /if \(!touched\) setMode\(defaultDonutMode\(showTargets\)\)/, "keeps the user's tapped tab");
  assert.match(jsx, /setTouched\(true\); setMode\(item\.key\)/);
});

test("donut Actual tab: center is actual income, Savings is Implied Total Savings", () => {
  const rows = buildDonutBuckets({
    income: { actual: 10513, target: 4441 },
    essentials: { planned: 2485, spent: 1501 },
    discretionary: { planned: 1261, spent: 852 },
    savings: { planned: 500, spent: 300, categoryCount: 4 },
  });
  const actual = donutView(rows, "actual");
  assert.equal(actual.center, 10513);
  // Savings categories are expense categories, so Total Expenses = 1501 + 852 + 300 and implied savings = 10513 - 2653.
  assert.deepEqual(actual.items.map((i) => i.value), [10513, 7860, 1501, 852]);
  assert.deepEqual(actual.items.map((i) => i.pct), [100, 75, 14, 8]);
  assert.equal(actual.slices.length, 4);

  // Other tabs keep their existing behavior.
  assert.equal(donutView(rows, "planned").center, 4441);
  assert.equal(donutView(rows, "spent").center, 2653);
  assert.deepEqual(donutView(rows, "spent").items.map((i) => i.value), [10513, 300, 1501, 852]);
  assert.equal(donutView(rows, "remaining").center, 4441 - 2653);

  // Overspent: negative implied savings stays negative in the row but is not drawn on the ring.
  const over = donutView(buildDonutBuckets({
    income: { actual: 1000 },
    essentials: { spent: 900 },
    discretionary: { spent: 400 },
    savings: { spent: 0, categoryCount: 2 },
  }), "actual");
  assert.equal(over.items.find((i) => i.key === "savings").value, -300);
  assert.ok(!over.slices.some((s) => s.key === "savings"));

  // No savings categories: implied savings is still income - essentials - discretionary.
  const noSav = donutView(buildDonutBuckets({
    income: { actual: 3000 },
    essentials: { spent: 900 },
    discretionary: { spent: 700 },
    savings: { spent: 0, categoryCount: 0 },
  }), "actual");
  assert.equal(noSav.items.find((i) => i.key === "savings").value, 1400);

  for (const view of [donutView(buildDonutBuckets(null), "actual"), donutView(buildDonutBuckets({ discretionary: { spent: 50 }, savings: { categoryCount: 1 } }), "actual")]) {
    assert.ok(Number.isFinite(view.center));
    for (const item of view.items) assert.ok(Number.isFinite(item.pct), "actual pct finite");
  }
});

test("donut Actual tab matches Income vs Expenses totals for month and YTD", async () => {
  const app = await startTestApp();
  try {
    const client = cookieClient(app.base);
    const demo = await client.request("/api/auth/demo", { method: "POST", body: {} });
    assert.equal(demo.status, 200);
    const now = new Date();
    const y = now.getFullYear();
    const pad = (n) => String(n).padStart(2, "0");
    const localToday = `${y}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const ranges = {
      month: { start: `${y}-${pad(now.getMonth() + 1)}-01`, end: `${y}-${pad(now.getMonth() + 1)}-${pad(new Date(y, now.getMonth() + 1, 0).getDate())}` },
      ytd: { start: `${y}-01-01`, end: localToday },
    };
    for (const period of ["month", "ytd"]) {
      const spending = await client.request(`/api/spending?period=${period}`);
      const { start, end } = ranges[period];
      const variance = await client.request(`/api/variance?start=${start}&end=${end}`);
      assert.equal(spending.status, 200);
      assert.equal(variance.status, 200);
      const summary = variance.data.summary;
      const view = donutView(buildDonutBuckets(spending.data.donut), "actual");
      const val = (key) => view.items.find((i) => i.key === key).value;
      assert.ok(summary.totalIncome.actual > 0);
      assert.ok(Math.abs(view.center - summary.totalIncome.actual) < 0.005, period + " center = Total Income");
      assert.ok(Math.abs(val("income") - summary.totalIncome.actual) < 0.005, period + " income row");
      assert.ok(Math.abs(val("savings") - summary.impliedSavings.actual) < 0.005, period + " savings = Implied Total Savings");
      const expenses = variance.data.expenses;
      const groupSum = (g) => expenses.filter((r) => r.group === g).reduce((s, r) => s + r.actual, 0);
      assert.ok(Math.abs(val("essentials") - groupSum("essential")) < 0.005, period + " essentials");
      assert.ok(Math.abs(val("discretionary") - groupSum("discretionary")) < 0.005, period + " discretionary");
      assert.ok(Math.abs(val("savings") + val("essentials") + val("discretionary") + groupSum("savings") - summary.totalIncome.actual) < 0.005);
    }
  } finally {
    await app.close();
  }
});
