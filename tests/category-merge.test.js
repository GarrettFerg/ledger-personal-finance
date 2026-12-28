import assert from "node:assert/strict";
import test from "node:test";
import { cookieClient, startTestApp } from "./helpers.js";

async function signup(app, email) {
  const client = cookieClient(app.base);
  const res = await client.request("/api/auth/signup", { method: "POST", body: { email, password: "password1" } });
  assert.equal(res.status, 200);
  const userId = app.db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
  return { client, userId };
}

async function addCategory(client, name, kind = "expense", group_name = "discretionary") {
  const res = await client.request("/api/categories", { method: "POST", body: { name, kind, group_name } });
  assert.equal(res.status, 200);
  return res.data.category;
}

function addTx(db, userId, categoryId, name, extra = {}) {
  return db.prepare(`
    INSERT INTO transactions (user_id, date, amount, merchant_name, name, category_id, needs_review, reviewed, ignored, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')
  `).run(userId, extra.date || "2026-12-01", extra.amount ?? 100, name, name, categoryId, extra.needs_review ?? 0, extra.reviewed ?? 1, extra.ignored ?? 0).lastInsertRowid;
}

function addRule(db, userId, categoryId, pattern, kind = "expense") {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at) VALUES (?, 'exact', ?, ?, ?, ?, ?, ?)")
    .run(userId, pattern, kind, categoryId, pattern, now, now);
}

test("merging two same-kind categories moves transactions and learned rules, then deletes the source", async () => {
  const app = await startTestApp();
  try {
    const { client, userId } = await signup(app, "merge@example.com");
    const target = await addCategory(client, "Mortgage", "expense", "essential");
    const source = await addCategory(client, "Mortgage (with escrow)", "expense", "discretionary");
    const other = await addCategory(client, "Groceries");

    const ids = [
      addTx(app.db, userId, source.id, "Loan servicer", { amount: 1850.25, reviewed: 1, needs_review: 0 }),
      addTx(app.db, userId, source.id, "Escrow", { amount: 300, reviewed: 0, needs_review: 1 }),
      addTx(app.db, userId, source.id, "Ignored mortgage", { amount: 50, ignored: 1 }),
    ];
    const keepId = addTx(app.db, userId, target.id, "Existing mortgage", { amount: 1800 });
    const otherId = addTx(app.db, userId, other.id, "Kroger", { amount: 42 });
    const before = app.db.prepare("SELECT * FROM transactions WHERE id = ?").get(ids[1]);

    addRule(app.db, userId, source.id, "loan servicer");
    addRule(app.db, userId, source.id, "escrow");
    addRule(app.db, userId, target.id, "mortgage co");

    const res = await client.request(`/api/categories/${source.id}/merge`, { method: "POST", body: { targetCategoryId: target.id } });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.mergedFrom, "Mortgage (with escrow)");
    assert.equal(res.data.mergedInto, "Mortgage");
    assert.equal(res.data.movedTransactions, 3);
    assert.equal(res.data.movedRules, 2);
    assert.equal(res.data.targetCategory.id, target.id);
    assert.equal(res.data.targetCategory.name, "Mortgage");

    for (const id of ids) {
      assert.equal(app.db.prepare("SELECT category_id FROM transactions WHERE id = ?").get(id).category_id, target.id);
    }
    // Other fields on moved transactions are untouched.
    const after = app.db.prepare("SELECT * FROM transactions WHERE id = ?").get(ids[1]);
    assert.deepEqual({ ...after, category_id: before.category_id }, before);
    assert.equal(app.db.prepare("SELECT ignored FROM transactions WHERE id = ?").get(ids[2]).ignored, 1);
    assert.equal(app.db.prepare("SELECT category_id FROM transactions WHERE id = ?").get(keepId).category_id, target.id);
    assert.equal(app.db.prepare("SELECT category_id FROM transactions WHERE id = ?").get(otherId).category_id, other.id);

    const rules = app.db.prepare("SELECT pattern, category_id FROM learned_rules WHERE user_id = ? ORDER BY pattern").all(userId);
    assert.equal(rules.length, 3);
    for (const rule of rules) assert.equal(rule.category_id, target.id);

    const cats = (await client.request("/api/categories")).data.categories;
    assert.equal(cats.some((c) => c.id === source.id), false);
    assert.equal(cats.some((c) => c.id === target.id), true);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?").get(source.id).n, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM learned_rules WHERE category_id = ?").get(source.id).n, 0);
  } finally {
    await app.close();
  }
});

test("income categories can merge into income categories", async () => {
  const app = await startTestApp();
  try {
    const { client, userId } = await signup(app, "merge-income@example.com");
    const cats = (await client.request("/api/categories")).data.categories.filter((c) => c.kind === "income");
    const source = cats[0];
    const target = cats[1];
    const txId = addTx(app.db, userId, source.id, "Paycheck", { amount: -2500 });
    addRule(app.db, userId, source.id, "paycheck", "income");
    const res = await client.request(`/api/categories/${source.id}/merge`, { method: "POST", body: { targetCategoryId: target.id } });
    assert.equal(res.status, 200);
    assert.equal(res.data.movedTransactions, 1);
    assert.equal(res.data.movedRules, 1);
    assert.equal(app.db.prepare("SELECT category_id FROM transactions WHERE id = ?").get(txId).category_id, target.id);
  } finally {
    await app.close();
  }
});

test("merge rejects self-merge, cross-kind, missing target, unknown source, and other users' categories", async () => {
  const app = await startTestApp();
  try {
    const a = await signup(app, "merge-a@example.com");
    const b = await signup(app, "merge-b@example.com");
    const aCats = (await a.client.request("/api/categories")).data.categories;
    const bCats = (await b.client.request("/api/categories")).data.categories;
    const aExpense = aCats.find((c) => c.kind === "expense");
    const aExpense2 = aCats.filter((c) => c.kind === "expense")[1];
    const aIncome = aCats.find((c) => c.kind === "income");
    const bExpense = bCats.find((c) => c.kind === "expense");
    const txId = addTx(app.db, a.userId, aExpense.id, "Keep me");
    const bTxId = addTx(app.db, b.userId, bExpense.id, "B tx");
    addRule(app.db, a.userId, aExpense.id, "keep me");

    const merge = (client, id, body) => client.request(`/api/categories/${id}/merge`, { method: "POST", body });

    // Self-merge
    assert.equal((await merge(a.client, aExpense.id, { targetCategoryId: aExpense.id })).status, 400);
    // Expense into income
    assert.equal((await merge(a.client, aExpense.id, { targetCategoryId: aIncome.id })).status, 400);
    // Income into expense
    assert.equal((await merge(a.client, aIncome.id, { targetCategoryId: aExpense.id })).status, 400);
    // Missing target
    assert.equal((await merge(a.client, aExpense.id, {})).status, 400);
    assert.equal((await merge(a.client, aExpense.id, { targetCategoryId: null })).status, 400);
    // Target that does not exist
    assert.equal((await merge(a.client, aExpense.id, { targetCategoryId: 999999 })).status, 404);
    // Unknown source
    assert.equal((await merge(a.client, 999999, { targetCategoryId: aExpense2.id })).status, 404);
    // Another user's category as target
    assert.equal((await merge(a.client, aExpense.id, { targetCategoryId: bExpense.id })).status, 404);
    // Another user's category as source
    assert.equal((await merge(a.client, bExpense.id, { targetCategoryId: aExpense.id })).status, 404);
    // B tries to merge A's category into B's
    assert.equal((await merge(b.client, aExpense.id, { targetCategoryId: bExpense.id })).status, 404);
    // Signed out
    const anon = cookieClient(app.base);
    assert.equal((await merge(anon, aExpense.id, { targetCategoryId: aExpense2.id })).status, 401);

    // Nothing changed after all the rejected attempts.
    const afterA = (await a.client.request("/api/categories")).data.categories;
    assert.equal(afterA.length, aCats.length);
    const afterB = (await b.client.request("/api/categories")).data.categories;
    assert.equal(afterB.length, bCats.length);
    assert.equal(app.db.prepare("SELECT category_id FROM transactions WHERE id = ?").get(txId).category_id, aExpense.id);
    assert.equal(app.db.prepare("SELECT category_id FROM transactions WHERE id = ?").get(bTxId).category_id, bExpense.id);
    assert.equal(app.db.prepare("SELECT category_id FROM learned_rules WHERE user_id = ? AND pattern = 'keep me'").get(a.userId).category_id, aExpense.id);

    // A valid merge still works afterwards.
    const ok = await merge(a.client, aExpense.id, { targetCategoryId: aExpense2.id });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.movedTransactions, 1);
  } finally {
    await app.close();
  }
});
