import path from "node:path";
import fs from "node:fs";
import express from "express";
import { fileURLToPath } from "node:url";
import { COLOR_CHOICES, EXPENSE_GROUPS, ICON_CHOICES } from "./categories.js";
import { categorizeTransaction, learnPatterns, merchantRoot, normalizeMerchant } from "./categorize.js";
import { decryptSecret, encryptSecret, hashPassword, randomToken, sha256, verifyPassword } from "./crypto.js";
import { guessMapping, parseCsv, rowsToTransactions } from "./csv.js";
import { createUserWorkspace, seedCategories } from "./db.js";
import { analyzeUpload, norm, transactionExternalId } from "./sheetImport.js";
import { seedDemoWorkspace } from "./demo.js";
import { assetClassForAccount, plaidRequest } from "./plaid.js";
import { projectRetirement, projectStockAndRentals, retireEarlyProgress } from "./retirement.js";
import { computeNetWorth, recordSnapshot, snapshotHistory, MANUAL_CATEGORIES } from "./networth.js";
import { estimateTaxes, requiredGrossForNetMonthly } from "./tax.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSION_DAYS = 90;
const SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60; // seconds
const SESSION_REFRESH_AFTER_MS = 24 * 60 * 60 * 1000; // slide expiry at most once a day
const PLAID_TRIAL_SLOTS = 10;

function nowIso() {
  return new Date().toISOString();
}

function publicUser(row) {
  return { id: row.id, email: row.email, isDemo: Boolean(row.is_demo) };
}

function parseCookies(header) {
  const out = {};
  String(header || "").split(";").forEach((part) => {
    const index = part.indexOf("=");
    if (index === -1) return;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  });
  return out;
}

function monthBounds(period, now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  if (period === "ytd") {
    return { start: `${year}-01-01`, end: now.toISOString().slice(0, 10), label: "Calendar YTD" };
  }
  const start = `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const endDate = new Date(year, month + 1, 0);
  const end = `${year}-${String(month + 1).padStart(2, "0")}-${String(endDate.getDate()).padStart(2, "0")}`;
  return { start, end, label: "This month" };
}

function daysInMonth(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
}

export function createApp({ db, encryptionKey, fetchImpl = fetch, serveStatic = true }) {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "40mb" }));

  function isHttps(req) {
    if (req.secure) return true;
    const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    return forwarded === "https";
  }

  function setSessionCookie(req, res, token) {
    const parts = [
      `sid=${encodeURIComponent(token)}`,
      "HttpOnly",
      "Path=/",
      "SameSite=Lax",
      `Max-Age=${SESSION_MAX_AGE}`,
      `Expires=${new Date(Date.now() + SESSION_MAX_AGE * 1000).toUTCString()}`,
    ];
    if (isHttps(req)) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
  }

  function clearSessionCookie(req, res) {
    const parts = ["sid=", "HttpOnly", "Path=/", "SameSite=Lax", "Max-Age=0", "Expires=Thu, 01 Jan 1970 00:00:00 GMT"];
    if (isHttps(req)) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
  }

  function createSession(userId) {
    const token = randomToken();
    const expires = new Date(Date.now() + SESSION_MAX_AGE * 1000).toISOString();
    db.prepare("INSERT INTO sessions (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)").run(
      userId,
      sha256(token),
      expires,
      nowIso(),
    );
    return token;
  }

  function bearerToken(req) {
    const header = String(req.headers.authorization || "");
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    return match ? match[1] : "";
  }

  function lookupSession(token) {
    if (!token) return null;
    const session = db.prepare(
      "SELECT sessions.id AS session_id, sessions.user_id, sessions.expires_at, users.email, users.is_demo, users.id FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ?",
    ).get(sha256(token));
    if (!session) return null;
    if (session.expires_at < nowIso()) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
      return null;
    }
    return session;
  }

  // Sliding 90-day expiry: active devices stay signed in; write at most once per day per session.
  function slideSession(session) {
    const expiresMs = Date.parse(session.expires_at);
    const freshMs = Date.now() + SESSION_MAX_AGE * 1000;
    if (Number.isFinite(expiresMs) && freshMs - expiresMs < SESSION_REFRESH_AFTER_MS) return false;
    const expires = new Date(freshMs).toISOString();
    db.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").run(expires, session.session_id);
    session.expires_at = expires;
    return true;
  }

  // Accepts the session cookie or "Authorization: Bearer <token>" (iOS Home Screen apps can drop cookies).
  // Each device has its own sessions row, so signing in/out on one device never affects another.
  function userFromRequest(req, res) {
    const cookieToken = parseCookies(req.headers.cookie).sid || "";
    const bearer = bearerToken(req);
    let token = "";
    let session = null;
    if (bearer) {
      session = lookupSession(bearer);
      if (session) token = bearer;
    }
    if (!session && cookieToken) {
      session = lookupSession(cookieToken);
      if (session) token = cookieToken;
    }
    if (!session) return null;
    const slid = slideSession(session);
    if (res && (slid || cookieToken !== token)) {
      // Keep the cookie alive alongside the sliding expiry, and restore it if the browser dropped it.
      setSessionCookie(req, res, token);
    }
    session.sessionToken = token;
    return session;
  }

  function requireUser(req, res, next) {
    const user = userFromRequest(req, res);
    if (!user) return res.status(401).json({ error: "Sign in required" });
    req.user = user;
    next();
  }

  function categoriesFor(userId) {
    return db.prepare("SELECT * FROM categories WHERE user_id = ? ORDER BY kind, sort_order, id").all(userId);
  }

  function rulesFor(userId) {
    return db.prepare("SELECT * FROM learned_rules WHERE user_id = ?").all(userId);
  }

  function settingsFor(userId) {
    return db.prepare("SELECT * FROM settings WHERE user_id = ?").get(userId);
  }

  // True when the user taught Ledger to always ignore this merchant.
  function matchesIgnoreRule(rules, merchant, description) {
    const ignoreRules = (rules || []).filter((rule) => rule.ignore_tx && rule.pattern);
    if (!ignoreRules.length) return false;
    const candidates = new Set([
      normalizeMerchant(merchant || description),
      normalizeMerchant(description),
      normalizeMerchant(merchant),
    ].filter(Boolean));
    return ignoreRules.some((rule) => candidates.has(rule.pattern));
  }

  function merchantMatchesPattern(row, pattern) {
    if (!pattern) return false;
    return [row.merchant_name, row.name].some((value) => value && normalizeMerchant(value) === pattern);
  }

  function importTransactions(userId, rows, { source, accountId = null }) {
    const categories = categoriesFor(userId);
    const rules = rulesFor(userId);
    const insert = db.prepare(`
      INSERT OR IGNORE INTO transactions (
        user_id, account_id, external_id, date, amount, merchant_name, name, category_id,
        pending, pfc_primary, pfc_detailed, confidence, category_source, needs_review, reviewed, source, ignored
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `);
    let imported = 0;
    const run = db.transaction(() => {
      for (const row of rows) {
        const guess = categorizeTransaction({
          merchant: row.merchant_name,
          description: row.name,
          amount: row.amount,
          pfcPrimary: row.pfc_primary,
          pfcDetailed: row.pfc_detailed,
          categories,
          rules,
        });
        const autoIgnored = matchesIgnoreRule(rules, row.merchant_name, row.name);
        const info = insert.run(
          userId,
          accountId ?? row.account_id ?? null,
          row.external_id || null,
          row.date,
          row.amount,
          row.merchant_name || null,
          row.name,
          guess.categoryId,
          row.pending ? 1 : 0,
          row.pfc_primary || null,
          row.pfc_detailed || null,
          guess.confidence,
          guess.source,
          autoIgnored ? 0 : (guess.needsReview ? 1 : 0),
          source,
          autoIgnored ? 1 : 0,
        );
        if (info.changes) imported += 1;
      }
    });
    run();
    return imported;
  }

  function getPlaidCredentials(userId) {
    const row = db.prepare("SELECT * FROM plaid_credentials WHERE user_id = ?").get(userId);
    if (!row) return null;
    return {
      clientId: decryptSecret(row.client_id_enc, encryptionKey),
      secret: decryptSecret(row.secret_enc, encryptionKey),
      environment: row.environment,
    };
  }

  async function syncItem(userId, item) {
    const creds = getPlaidCredentials(userId);
    if (!creds) throw new Error("Add your Plaid keys before syncing");
    const accessToken = decryptSecret(item.access_token_enc, encryptionKey);
    const auth = { client_id: creds.clientId, secret: creds.secret, access_token: accessToken };

    const accountsData = await plaidRequest(creds.environment, "/accounts/get", auth, fetchImpl);
    const upsertAccount = db.prepare(`
      INSERT INTO accounts (user_id, plaid_item_id, plaid_account_id, name, official_name, type, subtype, mask, current_balance, available_balance, asset_class, is_manual)
      VALUES (@user_id, @plaid_item_id, @plaid_account_id, @name, @official_name, @type, @subtype, @mask, @current_balance, @available_balance, @asset_class, 0)
      ON CONFLICT(user_id, plaid_account_id) DO UPDATE SET
        name = excluded.name,
        official_name = excluded.official_name,
        type = excluded.type,
        subtype = excluded.subtype,
        mask = excluded.mask,
        current_balance = excluded.current_balance,
        available_balance = excluded.available_balance,
        asset_class = excluded.asset_class,
        plaid_item_id = excluded.plaid_item_id
    `);
    const accountIds = {};
    for (const account of accountsData.accounts || []) {
      upsertAccount.run({
        user_id: userId,
        plaid_item_id: item.id,
        plaid_account_id: account.account_id,
        name: account.name,
        official_name: account.official_name,
        type: account.type,
        subtype: account.subtype,
        mask: account.mask,
        current_balance: account.balances?.current ?? 0,
        available_balance: account.balances?.available ?? null,
        asset_class: assetClassForAccount(account),
      });
      const saved = db.prepare("SELECT id FROM accounts WHERE user_id = ? AND plaid_account_id = ?").get(userId, account.account_id);
      accountIds[account.account_id] = saved.id;
    }

    let cursor = item.cursor || null;
    let added = [];
    let modified = [];
    let removed = [];
    let hasMore = true;
    while (hasMore) {
      const page = await plaidRequest(creds.environment, "/transactions/sync", { ...auth, cursor }, fetchImpl);
      added = added.concat(page.added || []);
      modified = modified.concat(page.modified || []);
      removed = removed.concat(page.removed || []);
      hasMore = Boolean(page.has_more);
      cursor = page.next_cursor;
    }

    const txRows = [...added, ...modified].map((tx) => ({
      external_id: tx.transaction_id,
      account_id: accountIds[tx.account_id] || null,
      date: tx.date,
      amount: tx.amount,
      merchant_name: tx.merchant_name || tx.name,
      name: tx.name,
      pending: tx.pending,
      pfc_primary: tx.personal_finance_category?.primary || null,
      pfc_detailed: tx.personal_finance_category?.detailed || null,
    }));

    // Optional per-user cutoff: skip Plaid transactions dated before plaid_start_date.
    const plaidStartDate = settingsFor(userId)?.plaid_start_date || null;
    const eligibleRows = plaidStartDate ? txRows.filter((row) => String(row.date || "") >= plaidStartDate) : txRows;

    const existingIds = new Set(
      db.prepare("SELECT external_id FROM transactions WHERE user_id = ? AND external_id IS NOT NULL").all(userId).map((row) => row.external_id),
    );
    const fresh = eligibleRows.filter((row) => !existingIds.has(row.external_id));
    const updates = eligibleRows.filter((row) => existingIds.has(row.external_id));
    importTransactions(userId, fresh, { source: "plaid" });
    const updateTx = db.prepare(`
      UPDATE transactions SET date = ?, amount = ?, merchant_name = ?, name = ?, pending = ?, account_id = COALESCE(?, account_id)
      WHERE user_id = ? AND external_id = ?
    `);
    // Keep a user's manual amount when Plaid re-syncs; remember Plaid's latest amount as original_amount.
    const updateOverriddenTx = db.prepare(`
      UPDATE transactions SET date = ?, original_amount = ?, merchant_name = ?, name = ?, pending = ?, account_id = COALESCE(?, account_id)
      WHERE user_id = ? AND external_id = ?
    `);
    const overriddenIds = new Set(
      db.prepare("SELECT external_id FROM transactions WHERE user_id = ? AND amount_overridden = 1 AND external_id IS NOT NULL").all(userId).map((row) => row.external_id),
    );
    for (const row of updates) {
      const stmt = overriddenIds.has(row.external_id) ? updateOverriddenTx : updateTx;
      stmt.run(row.date, row.amount, row.merchant_name, row.name, row.pending ? 1 : 0, row.account_id, userId, row.external_id);
    }
    const removeTx = db.prepare("DELETE FROM transactions WHERE user_id = ? AND external_id = ?");
    for (const row of removed) removeTx.run(userId, row.transaction_id);

    try {
      const holdings = await plaidRequest(creds.environment, "/investments/holdings/get", auth, fetchImpl);
      db.prepare("DELETE FROM holdings WHERE user_id = ? AND account_id IN (SELECT id FROM accounts WHERE user_id = ? AND plaid_item_id = ?)").run(userId, userId, item.id);
      const insertHolding = db.prepare(`
        INSERT INTO holdings (user_id, account_id, security_name, ticker, quantity, institution_value)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const securities = Object.fromEntries((holdings.securities || []).map((security) => [security.security_id, security]));
      for (const holding of holdings.holdings || []) {
        const security = securities[holding.security_id] || {};
        insertHolding.run(
          userId,
          accountIds[holding.account_id] || null,
          security.name || holding.security_id,
          security.ticker_symbol || null,
          holding.quantity,
          holding.institution_value || 0,
        );
      }
    } catch {
      // Investments are optional on a given Item.
    }

    try {
      const liabilities = await plaidRequest(creds.environment, "/liabilities/get", auth, fetchImpl);
      const mortgage = liabilities.liabilities?.mortgage || [];
      const student = liabilities.liabilities?.student || [];
      const credit = liabilities.liabilities?.credit || [];
      for (const loan of [...mortgage, ...student, ...credit]) {
        const accountId = accountIds[loan.account_id];
        if (!accountId) continue;
        const balance = loan.last_statement_balance ?? loan.outstanding_balance ?? null;
        if (balance != null) {
          db.prepare("UPDATE accounts SET current_balance = ?, asset_class = 'liability' WHERE id = ? AND user_id = ?").run(
            Math.abs(balance),
            accountId,
            userId,
          );
        }
      }
    } catch {
      // Liabilities are optional on a given Item.
    }

    db.prepare("UPDATE plaid_items SET cursor = ?, status = 'active' WHERE id = ? AND user_id = ?").run(cursor, item.id, userId);
    db.prepare("UPDATE settings SET last_sync_at = ? WHERE user_id = ?").run(nowIso(), userId);
    return { imported: fresh.length, updated: updates.length, removed: removed.length };
  }

  async function syncUser(userId) {
    const items = db.prepare("SELECT * FROM plaid_items WHERE user_id = ? AND status != 'removed'").all(userId);
    const results = [];
    for (const item of items) {
      results.push({ itemId: item.id, ...(await syncItem(userId, item)) });
    }
    return results;
  }

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/auth/signup", (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid email" });
    if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
    const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (existing) return res.status(409).json({ error: "An account with that email already exists" });
    const userId = createUserWorkspace(db, { email, passwordHash: hashPassword(password) });
    const token = createSession(userId);
    setSessionCookie(req, res, token);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
    res.json({ user: publicUser(user), sessionToken: token });
  });

  app.post("/api/auth/signin", (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (!user || user.is_demo || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Email or password is incorrect" });
    }
    const token = createSession(user.id);
    setSessionCookie(req, res, token);
    res.json({ user: publicUser(user), sessionToken: token });
  });

  app.post("/api/auth/demo", (req, res) => {
    const email = `demo-${randomToken(6)}@example.local`;
    const userId = createUserWorkspace(db, {
      email,
      passwordHash: hashPassword(randomToken(12)),
      isDemo: true,
    });
    seedDemoWorkspace(db, userId);
    const token = createSession(userId);
    setSessionCookie(req, res, token);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
    res.json({ user: publicUser(user), sessionToken: token });
  });

  app.post("/api/auth/signout", (req, res) => {
    // Revoke only the session(s) presented by this device.
    const tokens = new Set([parseCookies(req.headers.cookie).sid, bearerToken(req)].filter(Boolean));
    for (const token of tokens) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get("/api/auth/me", (req, res) => {
    const user = userFromRequest(req, res);
    if (!user) return res.status(401).json({ error: "Sign in required" });
    res.json({ user: publicUser(user), sessionToken: user.sessionToken });
  });

  app.get("/api/meta", requireUser, (req, res) => {
    res.json({
      icons: ICON_CHOICES,
      colors: COLOR_CHOICES,
      groups: EXPENSE_GROUPS,
      plaidTrialSlots: PLAID_TRIAL_SLOTS,
    });
  });

  app.get("/api/categories", requireUser, (req, res) => {
    res.json({ categories: categoriesFor(req.user.id) });
  });

  app.post("/api/categories", requireUser, (req, res) => {
    const name = String(req.body?.name || "").trim();
    const kind = req.body?.kind === "income" ? "income" : "expense";
    const group = kind === "income" ? "income" : (EXPENSE_GROUPS.includes(req.body?.group_name) ? req.body.group_name : "discretionary");
    if (!name) return res.status(400).json({ error: "Name is required" });
    const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS n FROM categories WHERE user_id = ? AND kind = ?").get(req.user.id, kind);
    const info = db.prepare(`
      INSERT INTO categories (user_id, name, kind, group_name, monthly_budget, icon, color, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.user.id,
      name,
      kind,
      group,
      Number(req.body?.monthly_budget) || 0,
      String(req.body?.icon || "•").slice(0, 8),
      String(req.body?.color || "#475569").slice(0, 16),
      Number(max.n) + 1,
    );
    const category = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(info.lastInsertRowid, req.user.id);
    res.json({ category });
  });

  app.patch("/api/categories/:id", requireUser, (req, res) => {
    const category = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!category) return res.status(404).json({ error: "Category not found" });
    const name = req.body?.name != null ? String(req.body.name).trim() : category.name;
    if (!name) return res.status(400).json({ error: "Name is required" });
    const group = category.kind === "income"
      ? "income"
      : (EXPENSE_GROUPS.includes(req.body?.group_name) ? req.body.group_name : category.group_name);
    db.prepare(`
      UPDATE categories SET name = ?, group_name = ?, monthly_budget = ?, icon = ?, color = ?
      WHERE id = ? AND user_id = ?
    `).run(
      name,
      group,
      req.body?.monthly_budget != null ? Number(req.body.monthly_budget) || 0 : category.monthly_budget,
      req.body?.icon != null ? String(req.body.icon).slice(0, 8) : category.icon,
      req.body?.color != null ? String(req.body.color).slice(0, 16) : category.color,
      category.id,
      req.user.id,
    );
    res.json({ category: db.prepare("SELECT * FROM categories WHERE id = ?").get(category.id) });
  });

  app.delete("/api/categories/:id", requireUser, (req, res) => {
    const category = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!category) return res.status(404).json({ error: "Category not found" });
    const fallback = db.prepare(`
      SELECT id FROM categories WHERE user_id = ? AND kind = ? AND id != ? ORDER BY CASE WHEN name IN ('Other', 'Miscellaneous', 'Other income') THEN 0 ELSE 1 END, id LIMIT 1
    `).get(req.user.id, category.kind, category.id);
    db.prepare("UPDATE transactions SET category_id = ? WHERE user_id = ? AND category_id = ?").run(fallback?.id || null, req.user.id, category.id);
    db.prepare("DELETE FROM learned_rules WHERE user_id = ? AND category_id = ?").run(req.user.id, category.id);
    db.prepare("DELETE FROM categories WHERE id = ? AND user_id = ?").run(category.id, req.user.id);
    res.json({ ok: true });
  });

  // Merge one category into another of the same kind: moves every transaction and
  // learned rule from the source to the target, then removes the source category.
  app.post("/api/categories/:id/merge", requireUser, (req, res) => {
    const sourceId = Number(req.params.id);
    const targetId = Number(req.body?.targetCategoryId);
    if (!Number.isInteger(sourceId) || sourceId <= 0) return res.status(404).json({ error: "Category not found" });
    if (req.body?.targetCategoryId == null || req.body?.targetCategoryId === "" || !Number.isInteger(targetId) || targetId <= 0) {
      return res.status(400).json({ error: "Choose a category to merge into" });
    }
    const source = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(sourceId, req.user.id);
    if (!source) return res.status(404).json({ error: "Category not found" });
    const target = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(targetId, req.user.id);
    if (!target) return res.status(404).json({ error: "Target category not found" });
    if (source.id === target.id) return res.status(400).json({ error: "Choose a different category to merge into" });
    if (source.kind !== target.kind) {
      return res.status(400).json({ error: "Expense categories can only merge into expense categories, and income into income" });
    }
    const run = db.transaction(() => {
      const movedTransactions = db.prepare(
        "UPDATE transactions SET category_id = ? WHERE user_id = ? AND category_id = ?",
      ).run(target.id, req.user.id, source.id).changes;
      const movedRules = db.prepare(
        "UPDATE learned_rules SET category_id = ?, updated_at = ? WHERE user_id = ? AND category_id = ?",
      ).run(target.id, nowIso(), req.user.id, source.id).changes;
      db.prepare("DELETE FROM categories WHERE id = ? AND user_id = ?").run(source.id, req.user.id);
      return { movedTransactions, movedRules };
    });
    const { movedTransactions, movedRules } = run();
    const targetCategory = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(target.id, req.user.id);
    res.json({ ok: true, mergedFrom: source.name, mergedInto: target.name, movedTransactions, movedRules, targetCategory });
  });

  app.post("/api/categories/reset", requireUser, (req, res) => {
    const preset = "stock";
    const run = db.transaction(() => {
      db.prepare("UPDATE transactions SET category_id = NULL WHERE user_id = ?").run(req.user.id);
      db.prepare("DELETE FROM learned_rules WHERE user_id = ?").run(req.user.id);
      db.prepare("DELETE FROM categories WHERE user_id = ?").run(req.user.id);
      seedCategories(db, req.user.id, preset);
      db.prepare("UPDATE settings SET category_preset = ? WHERE user_id = ?").run(preset, req.user.id);
    });
    run();
    res.json({ categories: categoriesFor(req.user.id), preset });
  });

  app.get("/api/spending", requireUser, (req, res) => {
    const period = req.query.period === "ytd" ? "ytd" : "month";
    const bounds = monthBounds(period);
    const categories = categoriesFor(req.user.id).filter((category) => category.kind === "expense");
    const txs = db.prepare(`
      SELECT transactions.*, categories.name AS category_name, categories.group_name, categories.icon, categories.color
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.user_id = ? AND transactions.is_business = 0 AND transactions.ignored = 0 AND transactions.amount > 0
        AND transactions.date >= ? AND transactions.date <= ?
      ORDER BY transactions.date DESC, transactions.id DESC
    `).all(req.user.id, bounds.start, bounds.end);

    const now = new Date();
    const day = now.getDate();
    const dim = daysInMonth(now);
    const monthsElapsed = period === "ytd" ? now.getMonth() + day / dim : day / dim;

    const spentByCategory = {};
    for (const tx of txs) {
      const key = tx.category_id || 0;
      spentByCategory[key] = (spentByCategory[key] || 0) + tx.amount;
    }

    const groups = { essential: [], discretionary: [], savings: [] };
    let totalSpent = 0;
    let totalBudget = 0;
    for (const category of categories) {
      const spent = spentByCategory[category.id] || 0;
      const budget = period === "ytd" ? category.monthly_budget * (now.getMonth() + 1) : category.monthly_budget;
      const paceBudget = category.monthly_budget * monthsElapsed;
      // A category is only red when it is strictly over its budget for the period.
      // At or under budget is always calm/green, regardless of day-of-month pace.
      let pace = "on_pace";
      if (budget > 0 && spent > budget) pace = "over";
      else if (budget > 0 && spent >= budget * 0.995) pace = "on_budget";
      const row = {
        ...category,
        spent,
        budget,
        monthly_budget: category.monthly_budget,
        pace,
        transactions: txs.filter((tx) => tx.category_id === category.id),
      };
      totalSpent += spent;
      totalBudget += budget;
      if (groups[category.group_name]) groups[category.group_name].push(row);
    }

    const uncategorized = txs.filter((tx) => !tx.category_id);
    const groupTotals = Object.fromEntries(
      Object.entries(groups).map(([key, rows]) => [key, rows.reduce((sum, row) => sum + row.spent, 0)]),
    );
    const projected = monthsElapsed > 0 ? totalSpent / monthsElapsed : totalSpent;
    const review = db.prepare(`
      SELECT transactions.*, categories.name AS category_name, categories.icon, categories.color, categories.kind
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.user_id = ? AND transactions.needs_review = 1 AND transactions.is_business = 0 AND transactions.ignored = 0
      ORDER BY transactions.date DESC, transactions.id DESC
      LIMIT 40
    `).all(req.user.id);

    // Donut summary for the Spending screen: Income / Savings / Essentials / Discretionary.
    const donutFactor = period === "ytd" ? now.getMonth() + 1 : 1;
    const allCategories = categoriesFor(req.user.id);
    const incomeTxs = db.prepare(`
      SELECT transactions.amount, transactions.category_id, categories.kind AS category_kind
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.user_id = ? AND transactions.is_business = 0 AND transactions.ignored = 0
        AND transactions.date >= ? AND transactions.date <= ?
        AND (categories.kind = 'income' OR (transactions.category_id IS NULL AND transactions.amount < 0))
    `).all(req.user.id, bounds.start, bounds.end);
    const incomeActual = incomeTxs.reduce((sum, tx) => sum + -tx.amount, 0);
    const incomeTarget = allCategories
      .filter((category) => category.kind === "income")
      .reduce((sum, category) => sum + (Number(category.monthly_budget) || 0), 0) * donutFactor;
    const bucket = (group) => {
      const rows = groups[group] || [];
      return {
        planned: rows.reduce((sum, row) => sum + (Number(row.budget) || 0), 0),
        spent: rows.reduce((sum, row) => sum + (Number(row.spent) || 0), 0),
      };
    };
    const uncategorizedSpent = uncategorized.reduce((sum, tx) => sum + tx.amount, 0);
    const essentialBucket = bucket("essential");
    const discretionaryBucket = bucket("discretionary");
    discretionaryBucket.spent += uncategorizedSpent;
    const savingsBucket = bucket("savings");
    const savingsCategories = allCategories.filter((category) => category.kind === "expense" && category.group_name === "savings");
    const donut = {
      monthFactor: donutFactor,
      income: { actual: incomeActual, target: incomeTarget },
      essentials: essentialBucket,
      discretionary: discretionaryBucket,
      savings: { ...savingsBucket, categoryCount: savingsCategories.length },
    };

    res.json({
      period,
      bounds,
      donut,
      totalSpent,
      totalBudget,
      projected,
      pace: totalBudget > 0 && projected > totalBudget * 1.05 ? "over" : totalBudget > 0 && projected > totalBudget * 0.95 ? "watch" : "on_pace",
      groupTotals,
      groups,
      uncategorized,
      review,
      reviewCount: db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND needs_review = 1 AND ignored = 0").get(req.user.id).n,
      showBudgetTargets: (settingsFor(req.user.id).show_budget_targets ?? 1) !== 0,
      ignored: db.prepare(`
        SELECT transactions.*, categories.name AS category_name, categories.icon, categories.color, categories.kind
        FROM transactions
        LEFT JOIN categories ON categories.id = transactions.category_id
        WHERE transactions.user_id = ? AND transactions.ignored = 1
        ORDER BY transactions.date DESC, transactions.id DESC
        LIMIT 300
      `).all(req.user.id),
      ignoredCount: db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND ignored = 1").get(req.user.id).n,
    });
  });

  app.get("/api/transactions", requireUser, (req, res) => {
    const rows = db.prepare(`
      SELECT transactions.*, categories.name AS category_name
      FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.user_id = ?
      ORDER BY transactions.date DESC, transactions.id DESC
      LIMIT 500
    `).all(req.user.id);
    res.json({ transactions: rows });
  });

  app.post("/api/transactions/:id/review", requireUser, (req, res) => {
    const tx = db.prepare("SELECT * FROM transactions WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!tx) return res.status(404).json({ error: "Transaction not found" });
    db.prepare("UPDATE transactions SET needs_review = 0, reviewed = 1 WHERE id = ? AND user_id = ?").run(tx.id, req.user.id);
    res.json({ ok: true });
  });

  app.post("/api/transactions/:id/category", requireUser, (req, res) => {
    const tx = db.prepare("SELECT * FROM transactions WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!tx) return res.status(404).json({ error: "Transaction not found" });
    const category = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(req.body?.category_id, req.user.id);
    if (!category) return res.status(400).json({ error: "Choose one of your categories" });
    const currentCategory = tx.category_id ? db.prepare("SELECT kind FROM categories WHERE id = ? AND user_id = ?").get(tx.category_id, req.user.id) : null;
    const expectedKind = tx.amount < 0 || currentCategory?.kind === "income" ? "income" : "expense";
    if (category.kind !== expectedKind) return res.status(400).json({ error: "That category does not match this transaction" });

    db.prepare(`
      UPDATE transactions SET category_id = ?, confidence = 'high', category_source = 'user', needs_review = 0, reviewed = 1
      WHERE id = ? AND user_id = ?
    `).run(category.id, tx.id, req.user.id);

    const remember = req.body?.remember !== false;
    const patterns = learnPatterns(tx.merchant_name, tx.name);
    let learned = null;
    if (patterns.exact) {
      db.prepare("DELETE FROM learned_rules WHERE user_id = ? AND ignore_tx = 1 AND pattern = ?").run(req.user.id, patterns.exact);
    }
    if (remember && patterns.exact) {
      const stamp = nowIso();
      db.prepare(`
        INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at)
        VALUES (?, 'exact', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, match_type, pattern, kind) DO UPDATE SET category_id = excluded.category_id, label = excluded.label, updated_at = excluded.updated_at
      `).run(req.user.id, patterns.exact, category.kind, category.id, patterns.label, stamp, stamp);
      if (patterns.root && patterns.root !== patterns.exact) {
        db.prepare(`
          INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at)
          VALUES (?, 'root', ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, match_type, pattern, kind) DO UPDATE SET category_id = excluded.category_id, updated_at = excluded.updated_at
        `).run(req.user.id, patterns.root, category.kind, category.id, patterns.label, stamp, stamp);
      }
      learned = { exact: patterns.exact, root: patterns.root, label: patterns.label };
    }

    let updatedPast = 0;
    if (req.body?.updatePast && patterns.exact) {
      const past = db.prepare(`
        SELECT id, merchant_name, name FROM transactions
        WHERE user_id = ? AND id != ? AND ((amount < 0 AND ? = 'income') OR (amount > 0 AND ? = 'expense'))
      `).all(req.user.id, tx.id, category.kind, category.kind);
      const update = db.prepare(`
        UPDATE transactions SET category_id = ?, confidence = 'high', category_source = 'learned-exact', needs_review = 0, reviewed = 1
        WHERE id = ? AND user_id = ?
      `);
      for (const row of past) {
        const normalized = normalizeMerchant(row.merchant_name || row.name);
        const root = merchantRoot(row.merchant_name || row.name);
        if (normalized === patterns.exact || (patterns.root && root === patterns.root)) {
          update.run(category.id, row.id, req.user.id);
          updatedPast += 1;
        }
      }
    }

    const similarPast = db.prepare(`
      SELECT id, merchant_name, name FROM transactions
      WHERE user_id = ? AND id != ?
    `).all(req.user.id, tx.id).filter((row) => normalizeMerchant(row.merchant_name || row.name) === patterns.exact).length;

    res.json({
      ok: true,
      learned,
      updatedPast,
      similarPast,
      transaction: db.prepare("SELECT * FROM transactions WHERE id = ?").get(tx.id),
    });
  });

  function setIgnored(req, res) {
    const tx = db.prepare("SELECT * FROM transactions WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!tx) return res.status(404).json({ error: "Transaction not found" });
    const body = req.body || {};
    const ignored = body.ignored === undefined ? true : Boolean(body.ignored);
    const patterns = learnPatterns(tx.merchant_name, tx.name);
    const merchant = tx.merchant_name || tx.name;
    let ruleId = null;
    let affectedIds = [];

    const run = db.transaction(() => {
      db.prepare("UPDATE transactions SET ignored = ? WHERE id = ? AND user_id = ?").run(ignored ? 1 : 0, tx.id, req.user.id);
      if (!ignored) return;
      if (body.alwaysIgnoreMerchant && patterns.exact) {
        const stamp = nowIso();
        db.prepare(`
          INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at, ignore_tx)
          VALUES (?, 'ignore', ?, 'any', 0, ?, ?, ?, 1)
          ON CONFLICT(user_id, match_type, pattern, kind) DO UPDATE SET ignore_tx = 1, label = excluded.label, updated_at = excluded.updated_at
        `).run(req.user.id, patterns.exact, merchant, stamp, stamp);
        ruleId = db.prepare("SELECT id FROM learned_rules WHERE user_id = ? AND match_type = 'ignore' AND pattern = ? AND kind = 'any'").get(req.user.id, patterns.exact)?.id || null;
        if (body.applyToExisting !== false) {
          const others = db.prepare("SELECT id, merchant_name, name FROM transactions WHERE user_id = ? AND id != ? AND ignored = 0").all(req.user.id, tx.id);
          const mark = db.prepare("UPDATE transactions SET ignored = 1 WHERE id = ? AND user_id = ?");
          for (const row of others) {
            if (merchantMatchesPattern(row, patterns.exact)) {
              mark.run(row.id, req.user.id);
              affectedIds.push(row.id);
            }
          }
        }
      }
    });
    run();
    res.json({
      ok: true,
      ignored,
      merchant,
      ruleId,
      affectedIds,
      transaction: db.prepare("SELECT * FROM transactions WHERE id = ?").get(tx.id),
    });
  }

  app.post("/api/transactions/:id/ignore", requireUser, setIgnored);
  app.patch("/api/transactions/:id", requireUser, (req, res) => {
    const body = req.body || {};
    if (body.amount !== undefined || body.resetAmount) {
      const tx = db.prepare("SELECT * FROM transactions WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
      if (!tx) return res.status(404).json({ error: "Transaction not found" });
      if (body.resetAmount) {
        if (tx.original_amount != null) {
          db.prepare("UPDATE transactions SET amount = original_amount, amount_overridden = 0 WHERE id = ? AND user_id = ?").run(tx.id, req.user.id);
        }
        return res.json({ ok: true, transaction: db.prepare("SELECT * FROM transactions WHERE id = ?").get(tx.id) });
      }
      const value = Number(String(body.amount).replace(/[$,\s]/g, ""));
      if (!Number.isFinite(value) || value < 0) return res.status(400).json({ error: "Enter an amount of $0 or more" });
      const magnitude = Math.round(value * 100) / 100;
      // Ledger stores expenses as positive amounts and income as negative amounts; keep the sign.
      const signed = tx.amount < 0 ? -magnitude : magnitude;
      const original = tx.amount_overridden ? tx.original_amount : tx.amount;
      db.prepare("UPDATE transactions SET amount = ?, original_amount = ?, amount_overridden = 1 WHERE id = ? AND user_id = ?")
        .run(signed, original, tx.id, req.user.id);
      return res.json({ ok: true, transaction: db.prepare("SELECT * FROM transactions WHERE id = ?").get(tx.id) });
    }
    if (body.ignored === undefined) return res.status(400).json({ error: "Nothing to update" });
    return setIgnored(req, res);
  });

  // Undo for the "Always ignore" follow-up: restores the listed transactions and removes the auto-ignore rule.
  app.post("/api/transactions/ignore/undo", requireUser, (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
    const ruleId = req.body?.ruleId ? Number(req.body.ruleId) : null;
    const run = db.transaction(() => {
      const restore = db.prepare("UPDATE transactions SET ignored = 0 WHERE id = ? AND user_id = ?");
      for (const id of ids) restore.run(id, req.user.id);
      if (ruleId) db.prepare("DELETE FROM learned_rules WHERE id = ? AND user_id = ? AND ignore_tx = 1").run(ruleId, req.user.id);
    });
    run();
    res.json({ ok: true });
  });

  app.get("/api/transactions/ignored", requireUser, (req, res) => {
    const rows = db.prepare(`
      SELECT transactions.*, categories.name AS category_name
      FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.user_id = ? AND transactions.ignored = 1
      ORDER BY transactions.date DESC, transactions.id DESC
      LIMIT 300
    `).all(req.user.id);
    res.json({ transactions: rows });
  });

  app.get("/api/rules", requireUser, (req, res) => {
    const rules = db.prepare(`
      SELECT learned_rules.*, categories.name AS category_name, categories.icon, categories.color
      FROM learned_rules LEFT JOIN categories ON categories.id = learned_rules.category_id
      WHERE learned_rules.user_id = ?
      ORDER BY learned_rules.updated_at DESC
    `).all(req.user.id);
    res.json({ rules });
  });

  app.post("/api/rules", requireUser, (req, res) => {
    const pattern = normalizeMerchant(req.body?.pattern || req.body?.keyword || "");
    const category = db.prepare("SELECT * FROM categories WHERE id = ? AND user_id = ?").get(req.body?.category_id, req.user.id);
    if (!pattern || !category) return res.status(400).json({ error: "Keyword and category are required" });
    const stamp = nowIso();
    db.prepare(`
      INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at)
      VALUES (?, 'keyword', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, match_type, pattern, kind) DO UPDATE SET category_id = excluded.category_id, updated_at = excluded.updated_at
    `).run(req.user.id, pattern, category.kind, category.id, req.body?.pattern || pattern, stamp, stamp);
    res.json({ ok: true });
  });

  app.delete("/api/rules/:id", requireUser, (req, res) => {
    const info = db.prepare("DELETE FROM learned_rules WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
    if (!info.changes) return res.status(404).json({ error: "Rule not found" });
    res.json({ ok: true });
  });

  // ---- Net Worth ----
  function netWorthPayload(userId, { snapshot = true } = {}) {
    const summary = computeNetWorth(db, userId);
    if (snapshot) recordSnapshot(db, userId, summary);
    return { ...summary, ...snapshotHistory(db, userId) };
  }

  function parseManualItem(body, existing = {}) {
    const name = body?.name != null ? String(body.name).trim().slice(0, 120) : existing.name;
    if (!name) return { error: "Name is required" };
    let category = body?.category != null ? String(body.category) : existing.category;
    let kind = body?.kind != null ? String(body.kind) : existing.kind;
    if (!category) category = kind === "liability" ? "other_debt" : "other_asset";
    if (!(category in MANUAL_CATEGORIES)) return { error: "Unknown category" };
    kind = MANUAL_CATEGORIES[category];
    const rawValue = body?.value != null ? Number(body.value) : Number(existing.value);
    if (!Number.isFinite(rawValue)) return { error: "Value must be a number" };
    const notes = body?.notes !== undefined ? (body.notes == null ? null : String(body.notes).trim().slice(0, 500) || null) : (existing.notes ?? null);
    return { name, kind, category, value: Math.abs(rawValue), notes };
  }

  app.get("/api/net-worth", requireUser, (req, res) => {
    res.json(netWorthPayload(req.user.id));
  });

  app.post("/api/net-worth/snapshot", requireUser, (req, res) => {
    res.json(netWorthPayload(req.user.id));
  });

  app.patch("/api/accounts/:id/net-worth", requireUser, (req, res) => {
    const account = db.prepare("SELECT * FROM accounts WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!account) return res.status(404).json({ error: "Account not found" });
    const raw = req.body?.exclude_from_net_worth;
    if (raw == null) return res.status(400).json({ error: "exclude_from_net_worth is required" });
    const exclude = raw === true || raw === 1 || raw === "1" || raw === "true" ? 1 : 0;
    db.prepare("UPDATE accounts SET exclude_from_net_worth = ? WHERE id = ? AND user_id = ?").run(exclude, account.id, req.user.id);
    res.json({
      account: db.prepare("SELECT * FROM accounts WHERE id = ?").get(account.id),
      netWorth: netWorthPayload(req.user.id),
    });
  });

  app.post("/api/net-worth/manual", requireUser, (req, res) => {
    const parsed = parseManualItem(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const info = db.prepare(`
      INSERT INTO manual_net_worth_items (user_id, name, kind, category, value, notes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(req.user.id, parsed.name, parsed.kind, parsed.category, parsed.value, parsed.notes, nowIso());
    res.json({
      item: db.prepare("SELECT * FROM manual_net_worth_items WHERE id = ? AND user_id = ?").get(info.lastInsertRowid, req.user.id),
      netWorth: netWorthPayload(req.user.id),
    });
  });

  app.patch("/api/net-worth/manual/:id", requireUser, (req, res) => {
    const existing = db.prepare("SELECT * FROM manual_net_worth_items WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!existing) return res.status(404).json({ error: "Item not found" });
    const parsed = parseManualItem(req.body || {}, existing);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    db.prepare(`
      UPDATE manual_net_worth_items SET name = ?, kind = ?, category = ?, value = ?, notes = ?, updated_at = ?
      WHERE id = ? AND user_id = ?
    `).run(parsed.name, parsed.kind, parsed.category, parsed.value, parsed.notes, nowIso(), existing.id, req.user.id);
    res.json({
      item: db.prepare("SELECT * FROM manual_net_worth_items WHERE id = ? AND user_id = ?").get(existing.id, req.user.id),
      netWorth: netWorthPayload(req.user.id),
    });
  });

  app.delete("/api/net-worth/manual/:id", requireUser, (req, res) => {
    const existing = db.prepare("SELECT * FROM manual_net_worth_items WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!existing) return res.status(404).json({ error: "Item not found" });
    db.prepare("DELETE FROM manual_net_worth_items WHERE id = ? AND user_id = ?").run(existing.id, req.user.id);
    res.json({ ok: true, netWorth: netWorthPayload(req.user.id) });
  });

  function parseIsoDate(value) {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const [y, m, d] = text.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return { y, m, d, text };
  }

  function daysInCalendarMonth(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  // Whole calendar months (1st through month-end) count as whole months; otherwise days / 30.4375.
  function impliedMonthsBetween(start, end) {
    if (start.d === 1 && end.d === daysInCalendarMonth(end.y, end.m)) {
      return (end.y - start.y) * 12 + (end.m - start.m) + 1;
    }
    const days = Math.round((Date.UTC(end.y, end.m - 1, end.d) - Date.UTC(start.y, start.m - 1, start.d)) / 86400000) + 1;
    return Math.round((days / 30.4375) * 100) / 100;
  }

  function varianceBlock(actual, target) {
    return {
      actual,
      target,
      varianceDollar: actual - target,
      variancePct: target > 0 ? (actual / target) * 100 : null,
    };
  }

  app.get("/api/variance", requireUser, (req, res) => {
    const defaults = monthBounds("month");
    let start = parseIsoDate(req.query.start) || parseIsoDate(defaults.start);
    let end = parseIsoDate(req.query.end) || parseIsoDate(defaults.end);
    if (start.text > end.text) [start, end] = [end, start];
    const impliedMonths = impliedMonthsBetween(start, end);
    const categories = categoriesFor(req.user.id);
    const txs = db.prepare(`
      SELECT * FROM transactions
      WHERE user_id = ? AND is_business = 0 AND ignored = 0 AND date >= ? AND date <= ?
      ORDER BY date DESC, id DESC
    `).all(req.user.id, start.text, end.text);

    const build = (category, kind) => {
      // Income categories net out adjustments (positive amounts stored against an income category, e.g. rental repairs).
      const rows = txs
        .filter((tx) => tx.category_id === category.id && (kind === "income" ? true : tx.amount > 0))
        .map((tx) => ({ ...tx, merchant: tx.merchant_name || tx.name, description: tx.name, category_name: category.name, category_kind: category.kind }));
      const actual = kind === "income"
        ? rows.reduce((sum, tx) => sum + -tx.amount, 0)
        : rows.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
      const target = (Number(category.monthly_budget) || 0) * impliedMonths;
      return {
        id: category.id,
        name: category.name,
        icon: category.icon,
        color: category.color,
        group: category.group_name,
        monthlyTarget: Number(category.monthly_budget) || 0,
        ...varianceBlock(actual, target),
        count: rows.length,
        transactions: rows,
      };
    };

    const expenses = categories.filter((c) => c.kind === "expense").map((c) => build(c, "expense"));
    const income = categories.filter((c) => c.kind === "income").map((c) => build(c, "income"));
    const uncategorizedExpenses = txs.filter((tx) => !tx.category_id && tx.amount > 0);
    if (uncategorizedExpenses.length) {
      const actual = uncategorizedExpenses.reduce((sum, tx) => sum + tx.amount, 0);
      expenses.push({ id: 0, name: "Uncategorized", icon: "•", color: "#475569", group: "discretionary", monthlyTarget: 0, ...varianceBlock(actual, 0), count: uncategorizedExpenses.length, transactions: uncategorizedExpenses });
    }
    const uncategorizedIncome = txs.filter((tx) => !tx.category_id && tx.amount < 0);
    if (uncategorizedIncome.length) {
      const actual = uncategorizedIncome.reduce((sum, tx) => sum + Math.abs(tx.amount), 0);
      income.push({ id: 0, name: "Uncategorized", icon: "•", color: "#475569", group: "income", monthlyTarget: 0, ...varianceBlock(actual, 0), count: uncategorizedIncome.length, transactions: uncategorizedIncome });
    }

    const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
    const totalIncome = varianceBlock(sum(income, "actual"), sum(income, "target"));
    const totalExpenses = varianceBlock(sum(expenses, "actual"), sum(expenses, "target"));
    for (const row of expenses) row.sharePct = totalExpenses.actual > 0 ? (row.actual / totalExpenses.actual) * 100 : 0;
    for (const row of income) row.sharePct = totalIncome.actual > 0 ? (row.actual / totalIncome.actual) * 100 : 0;
    const impliedSavings = varianceBlock(totalIncome.actual - totalExpenses.actual, totalIncome.target - totalExpenses.target);
    const savingsRate = {
      actual: totalIncome.actual > 0 ? (impliedSavings.actual / totalIncome.actual) * 100 : null,
      target: totalIncome.target > 0 ? (impliedSavings.target / totalIncome.target) * 100 : null,
    };

    res.json({
      start: start.text,
      end: end.text,
      impliedMonths,
      showBudgetTargets: (settingsFor(req.user.id).show_budget_targets ?? 1) !== 0,
      expenses,
      income,
      summary: { totalIncome, totalExpenses, impliedSavings, savingsRate },
    });
  });

  app.get("/api/cashflow", requireUser, (req, res) => {
    const settings = settingsFor(req.user.id);
    const bounds = monthBounds("month");
    const categories = categoriesFor(req.user.id);
    const txs = db.prepare(`
      SELECT * FROM transactions
      WHERE user_id = ? AND is_business = 0 AND ignored = 0 AND date >= ? AND date <= ?
    `).all(req.user.id, bounds.start, bounds.end);

    const incomeCategories = categories.filter((category) => category.kind === "income").map((category) => {
      const categoryTxs = txs
        .filter((tx) => tx.category_id === category.id)
        .sort((a, b) => (a.date === b.date ? b.id - a.id : (a.date < b.date ? 1 : -1)))
        .map((tx) => ({ ...tx, merchant: tx.merchant_name || tx.name, description: tx.name, category_name: category.name, category_kind: category.kind }));
      return {
        ...category,
        amount: categoryTxs.reduce((sum, tx) => sum + -tx.amount, 0),
        transactions: categoryTxs,
        count: categoryTxs.length,
      };
    });
    const incomeTotal = incomeCategories.reduce((sum, category) => sum + category.amount, 0);

    const healthNames = new Set(["medicine", "doctor visits", "healthcare"]);
    const expenseCategories = categories.filter((category) => category.kind === "expense");
    const spent = (category) => txs.filter((tx) => tx.category_id === category.id && tx.amount > 0).reduce((sum, tx) => sum + tx.amount, 0);

    const health = expenseCategories.filter((category) => healthNames.has(category.name.toLowerCase())).reduce((sum, category) => sum + spent(category), 0);
    const baseLiving = expenseCategories
      .filter((category) => category.group_name === "essential" && !healthNames.has(category.name.toLowerCase()))
      .reduce((sum, category) => sum + spent(category), 0);
    const discretionaryBudget = expenseCategories
      .filter((category) => category.group_name === "discretionary")
      .reduce((sum, category) => sum + category.monthly_budget, 0);
    const discretionarySpent = expenseCategories
      .filter((category) => category.group_name === "discretionary")
      .reduce((sum, category) => sum + spent(category), 0);
    const savingsBudget = expenseCategories
      .filter((category) => category.group_name === "savings")
      .reduce((sum, category) => sum + category.monthly_budget, 0);
    const surplus = incomeTotal - baseLiving - health - discretionaryBudget;

    const nw = computeNetWorth(db, req.user.id);
    const cash = nw.breakdown.cash;
    const investments = nw.breakdown.investments;
    const realEstate = nw.breakdown.realEstate;
    const liabilities = nw.totalLiabilities;
    const totalNetWorth = nw.totalNetWorth;
    const investable = nw.investableNetWorth;
    const accounts = nw.includedAccounts;

    const annualSpending = (baseLiving + health + discretionarySpent) * 12;

    res.json({
      bounds,
      incomeCategories,
      incomeTotal,
      baseLiving,
      health,
      discretionaryBudget,
      discretionarySpent,
      actualDiscretionary: discretionarySpent,
      showBudgetTargets: (settings.show_budget_targets ?? 1) !== 0,
      savingsBudget,
      surplus,
      annualSpending,
      settings: {
        filing_status: settings.filing_status,
        state_tax_rate: settings.state_tax_rate,
        show_business: Boolean(settings.show_business),
        business_cash: settings.business_cash,
        business_revenue: settings.business_revenue,
        business_expense: settings.business_expense,
      },
      netWorth: {
        cash,
        investments,
        realEstate,
        liabilities,
        vehicles: nw.breakdown.vehicles,
        otherAssets: nw.breakdown.otherAssets,
        totalAssets: nw.totalAssets,
        total: totalNetWorth,
        investable,
        accounts,
      },
    });
  });

  app.post("/api/tax/estimate", requireUser, (req, res) => {
    const settings = settingsFor(req.user.id);
    const filingStatus = req.body?.filingStatus || settings.filing_status;
    const stateTaxRate = req.body?.stateTaxRate ?? settings.state_tax_rate;
    if (req.body?.netMonthly != null) {
      return res.json(requiredGrossForNetMonthly({
        netMonthly: req.body.netMonthly,
        filingStatus,
        stateTaxRate,
      }));
    }
    res.json(estimateTaxes({
      grossAnnual: req.body?.grossAnnual,
      filingStatus,
      stateTaxRate,
    }));
  });

  app.get("/api/retirement", requireUser, (req, res) => {
    const settings = settingsFor(req.user.id);
    const liveNw = computeNetWorth(db, req.user.id);
    const liveInvestable = liveNw.investableNetWorth;
    const override = req.query.investable != null && req.query.investable !== "" ? Number(req.query.investable) : NaN;
    const investable = Number.isFinite(override) ? override : liveInvestable;
    const liveStock = liveNw.stockMarketValue;
    const liveRentals = liveNw.rentalPropertiesValue;
    const stockOverride = req.query.stock != null && req.query.stock !== "" ? Number(req.query.stock) : NaN;
    const rentalOverride = req.query.rentals != null && req.query.rentals !== "" ? Number(req.query.rentals) : NaN;
    const stockMarketValue = Number.isFinite(stockOverride) ? Math.max(0, stockOverride) : liveStock;
    const rentalPropertiesValue = Number.isFinite(rentalOverride) ? Math.max(0, rentalOverride) : liveRentals;
    const numOr = (value, fallback) => (value != null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : fallback);
    const propertyIncrease = numOr(req.query.propertyIncrease, settings.property_appreciation_rate ?? 0.03);
    const rentalReturnRate = numOr(req.query.rentalReturn, settings.rental_return_rate ?? 0.065);
    const bounds = monthBounds("month");
    const spent = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
      WHERE user_id = ? AND is_business = 0 AND ignored = 0 AND amount > 0 AND date >= ? AND date <= ?
        AND category_id IN (SELECT id FROM categories WHERE user_id = ? AND kind = 'expense' AND group_name != 'savings')
    `).get(req.user.id, bounds.start, bounds.end, req.user.id).total;
    const annualSpendingToday = spent > 0 ? spent * 12 : 60000;
    const income = db.prepare(`
      SELECT COALESCE(SUM(-amount), 0) AS total FROM transactions
      WHERE user_id = ? AND is_business = 0 AND ignored = 0 AND date >= ? AND date <= ?
        AND (amount < 0 OR category_id IN (SELECT id FROM categories WHERE user_id = ? AND kind = 'income'))
    `).get(req.user.id, bounds.start, bounds.end, req.user.id).total;
    const inferredSavings = Math.max(0, (income - spent) * 12);
    const annualSavings = settings.annual_savings ?? inferredSavings;
    const customTarget = settings.target_annual_income != null && Number(settings.target_annual_income) > 0 ? Number(settings.target_annual_income) : null;
    const targetMode = customTarget != null ? "custom" : "budget";
    // Custom target: exact annual amount in today's dollars (no lifestyle multiplier), still drops after mortgage payoff.
    const targetSpending = customTarget != null ? customTarget : annualSpendingToday;
    const targetMultiplier = customTarget != null ? 1 : settings.lifestyle_multiplier;
    const projection = projectRetirement({
      currentAge: settings.current_age,
      currentYear: new Date().getFullYear(),
      investableNetWorth: investable,
      annualSavings,
      expectedNominalReturn: settings.expected_return,
      inflationRate: settings.inflation_rate,
      retirementTaxRate: settings.retirement_tax_rate,
      lifestyleMultiplier: settings.lifestyle_multiplier,
      mortgagePayoffYear: settings.mortgage_payoff_year,
      mortgageMonthlyPayment: settings.mortgage_monthly_payment,
      annualSpendingToday,
      swr: Number(req.query.swr) || 0.04,
      horizonYears: 50,
    });
    const splitProjection = projectStockAndRentals({
      currentAge: settings.current_age,
      currentYear: new Date().getFullYear(),
      stockMarketValue,
      rentalPropertiesValue,
      annualSavings,
      expectedNominalReturn: settings.expected_return,
      inflationRate: settings.inflation_rate,
      propertyIncrease,
      rentalReturnRate,
      retirementTaxRate: settings.retirement_tax_rate,
      lifestyleMultiplier: targetMultiplier,
      mortgagePayoffYear: settings.mortgage_payoff_year,
      mortgageMonthlyPayment: settings.mortgage_monthly_payment,
      annualSpendingToday: targetSpending,
      swr: Number(req.query.swr) || 0.04,
      horizonYears: 50,
    });
    const retireEarly = retireEarlyProgress(splitProjection, { now: new Date(), horizonYears: 50 });
    res.json({
      targetMode,
      targetAnnualIncome: customTarget,
      budgetAnnualSpending: annualSpendingToday,
      retireEarly,
      settings: {
        current_age: settings.current_age,
        annual_savings: settings.annual_savings,
        expected_return: settings.expected_return,
        inflation_rate: settings.inflation_rate,
        retirement_tax_rate: settings.retirement_tax_rate,
        lifestyle_multiplier: settings.lifestyle_multiplier,
        mortgage_payoff_year: settings.mortgage_payoff_year,
        mortgage_monthly_payment: settings.mortgage_monthly_payment,
        property_appreciation_rate: settings.property_appreciation_rate ?? 0.03,
        rental_return_rate: settings.rental_return_rate ?? 0.065,
        target_annual_income: settings.target_annual_income ?? null,
      },
      investableNetWorth: investable,
      liveInvestableNetWorth: liveInvestable,
      stockMarketValue,
      rentalPropertiesValue,
      liveStockMarketValue: liveStock,
      liveRentalPropertiesValue: liveRentals,
      propertyIncrease,
      rentalReturnRate,
      splitProjection,
      annualSpendingToday,
      annualSavings,
      projection,
    });
  });

  app.patch("/api/settings", requireUser, (req, res) => {
    const current = settingsFor(req.user.id);
    const next = {
      filing_status: req.body?.filing_status === "single" ? "single" : (req.body?.filing_status === "mfj" ? "mfj" : current.filing_status),
      state_tax_rate: req.body?.state_tax_rate != null ? Number(req.body.state_tax_rate) : current.state_tax_rate,
      sync_interval: ["daily", "weekly", "manual"].includes(req.body?.sync_interval) ? req.body.sync_interval : current.sync_interval,
      current_age: req.body?.current_age != null ? Number(req.body.current_age) : current.current_age,
      annual_savings: req.body?.annual_savings != null ? Number(req.body.annual_savings) : current.annual_savings,
      expected_return: req.body?.expected_return != null ? Number(req.body.expected_return) : current.expected_return,
      inflation_rate: req.body?.inflation_rate != null ? Number(req.body.inflation_rate) : current.inflation_rate,
      retirement_tax_rate: req.body?.retirement_tax_rate != null ? Number(req.body.retirement_tax_rate) : current.retirement_tax_rate,
      lifestyle_multiplier: req.body?.lifestyle_multiplier != null ? Number(req.body.lifestyle_multiplier) : current.lifestyle_multiplier,
      mortgage_payoff_year: req.body?.mortgage_payoff_year != null ? Number(req.body.mortgage_payoff_year) : current.mortgage_payoff_year,
      mortgage_monthly_payment: req.body?.mortgage_monthly_payment != null ? Number(req.body.mortgage_monthly_payment) : current.mortgage_monthly_payment,
      show_business: req.body?.show_business != null ? (req.body.show_business ? 1 : 0) : current.show_business,
      business_cash: req.body?.business_cash != null ? Number(req.body.business_cash) : current.business_cash,
      business_revenue: req.body?.business_revenue != null ? Number(req.body.business_revenue) : current.business_revenue,
      business_expense: req.body?.business_expense != null ? Number(req.body.business_expense) : current.business_expense,
      real_estate_value: req.body?.real_estate_value != null ? Number(req.body.real_estate_value) : current.real_estate_value,
      property_appreciation_rate: req.body?.property_appreciation_rate != null && Number.isFinite(Number(req.body.property_appreciation_rate)) ? Number(req.body.property_appreciation_rate) : (current.property_appreciation_rate ?? 0.03),
      rental_return_rate: req.body?.rental_return_rate != null && Number.isFinite(Number(req.body.rental_return_rate)) ? Number(req.body.rental_return_rate) : (current.rental_return_rate ?? 0.065),
      show_budget_targets: req.body?.show_budget_targets != null ? (req.body.show_budget_targets ? 1 : 0) : (current.show_budget_targets ?? 1),
      target_annual_income: req.body && Object.prototype.hasOwnProperty.call(req.body, "target_annual_income")
        ? (req.body.target_annual_income == null || req.body.target_annual_income === "" || !(Number(req.body.target_annual_income) > 0) ? null : Math.min(1e9, Number(req.body.target_annual_income)))
        : (current.target_annual_income ?? null),
    };
    db.prepare(`
      UPDATE settings SET filing_status = @filing_status, state_tax_rate = @state_tax_rate, sync_interval = @sync_interval,
        current_age = @current_age, annual_savings = @annual_savings, expected_return = @expected_return,
        inflation_rate = @inflation_rate, retirement_tax_rate = @retirement_tax_rate, lifestyle_multiplier = @lifestyle_multiplier,
        mortgage_payoff_year = @mortgage_payoff_year, mortgage_monthly_payment = @mortgage_monthly_payment,
        show_business = @show_business, business_cash = @business_cash, business_revenue = @business_revenue,
        business_expense = @business_expense, real_estate_value = @real_estate_value,
        property_appreciation_rate = @property_appreciation_rate, rental_return_rate = @rental_return_rate,
        target_annual_income = @target_annual_income,
        show_budget_targets = @show_budget_targets
      WHERE user_id = @user_id
    `).run({ ...next, user_id: req.user.id });
    res.json({ settings: settingsFor(req.user.id) });
  });

  app.get("/api/settings", requireUser, (req, res) => {
    const settings = settingsFor(req.user.id);
    const creds = db.prepare("SELECT environment, updated_at FROM plaid_credentials WHERE user_id = ?").get(req.user.id);
    res.json({
      settings,
      plaid: {
        configured: Boolean(creds),
        environment: creds?.environment || null,
        slotsUsed: settings.plaid_lifetime_slots,
        slotsTotal: PLAID_TRIAL_SLOTS,
      },
    });
  });

  app.get("/api/accounts", requireUser, (req, res) => {
    const accounts = db.prepare("SELECT * FROM accounts WHERE user_id = ? ORDER BY is_business, asset_class, name").all(req.user.id);
    const items = db.prepare(`
      SELECT id, item_id, institution_name, institution_id, status, created_at
      FROM plaid_items WHERE user_id = ? AND status != 'removed' ORDER BY id
    `).all(req.user.id);
    const settings = settingsFor(req.user.id);
    res.json({
      accounts,
      items,
      slotsUsed: settings.plaid_lifetime_slots,
      slotsTotal: PLAID_TRIAL_SLOTS,
      lastSyncAt: settings.last_sync_at,
      syncInterval: settings.sync_interval,
      plaidStartDate: settings.plaid_start_date || null,
    });
  });

  app.post("/api/accounts", requireUser, (req, res) => {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "Account name is required" });
    const assetClass = ["cash", "investment", "real_estate", "liability"].includes(req.body?.asset_class) ? req.body.asset_class : "cash";
    const info = db.prepare(`
      INSERT INTO accounts (user_id, name, type, subtype, current_balance, asset_class, is_manual, is_business)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      req.user.id,
      name,
      req.body?.type || "depository",
      req.body?.subtype || null,
      Number(req.body?.current_balance) || 0,
      assetClass,
      req.body?.is_business ? 1 : 0,
    );
    res.json({ account: db.prepare("SELECT * FROM accounts WHERE id = ?").get(info.lastInsertRowid) });
  });

  app.patch("/api/accounts/:id", requireUser, (req, res) => {
    const account = db.prepare("SELECT * FROM accounts WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!account) return res.status(404).json({ error: "Account not found" });
    db.prepare(`
      UPDATE accounts SET name = ?, current_balance = ?, asset_class = ?, is_business = ?
      WHERE id = ? AND user_id = ?
    `).run(
      req.body?.name != null ? String(req.body.name).trim() : account.name,
      req.body?.current_balance != null ? Number(req.body.current_balance) : account.current_balance,
      req.body?.asset_class || account.asset_class,
      req.body?.is_business != null ? (req.body.is_business ? 1 : 0) : account.is_business,
      account.id,
      req.user.id,
    );
    res.json({ account: db.prepare("SELECT * FROM accounts WHERE id = ?").get(account.id) });
  });

  app.post("/api/plaid/credentials", requireUser, (req, res) => {
    const clientId = String(req.body?.client_id || "").trim();
    const secret = String(req.body?.secret || "").trim();
    const environment = req.body?.environment === "production" ? "production" : "sandbox";
    if (!clientId || !secret) return res.status(400).json({ error: "Client ID and secret are required" });
    db.prepare(`
      INSERT INTO plaid_credentials (user_id, client_id_enc, secret_enc, environment, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET client_id_enc = excluded.client_id_enc, secret_enc = excluded.secret_enc,
        environment = excluded.environment, updated_at = excluded.updated_at
    `).run(req.user.id, encryptSecret(clientId, encryptionKey), encryptSecret(secret, encryptionKey), environment, nowIso());
    res.json({ ok: true, environment });
  });

  app.post("/api/plaid/link-token", requireUser, async (req, res) => {
    try {
      const creds = getPlaidCredentials(req.user.id);
      if (!creds) return res.status(400).json({ error: "Save your Plaid Trial keys first" });
      const body = {
        client_id: creds.clientId,
        secret: creds.secret,
        client_name: "Personal Finance",
        language: "en",
        country_codes: ["US"],
        user: { client_user_id: String(req.user.id) },
      };
      if (req.body?.item_id) {
        const item = db.prepare("SELECT * FROM plaid_items WHERE id = ? AND user_id = ? AND status != 'removed'").get(req.body.item_id, req.user.id);
        if (!item) return res.status(404).json({ error: "Connection not found" });
        body.access_token = decryptSecret(item.access_token_enc, encryptionKey);
      } else {
        const settings = settingsFor(req.user.id);
        if (settings.plaid_lifetime_slots >= PLAID_TRIAL_SLOTS && creds.environment === "production") {
          return res.status(400).json({ error: "All 10 Plaid Trial connections have been used" });
        }
        body.products = ["transactions"];
        body.required_if_supported_products = ["investments", "liabilities"];
      }
      const data = await plaidRequest(creds.environment, "/link/token/create", body, fetchImpl);
      res.json({ link_token: data.link_token, updateMode: Boolean(req.body?.item_id) });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post("/api/plaid/exchange", requireUser, async (req, res) => {
    try {
      const creds = getPlaidCredentials(req.user.id);
      if (!creds) return res.status(400).json({ error: "Save your Plaid Trial keys first" });
      const publicToken = String(req.body?.public_token || "");
      if (!publicToken) return res.status(400).json({ error: "Missing public token" });
      const exchanged = await plaidRequest(creds.environment, "/item/public_token/exchange", {
        client_id: creds.clientId,
        secret: creds.secret,
        public_token: publicToken,
      }, fetchImpl);

      const existing = db.prepare("SELECT * FROM plaid_items WHERE user_id = ? AND item_id = ?").get(req.user.id, exchanged.item_id);
      let item;
      if (existing) {
        db.prepare("UPDATE plaid_items SET access_token_enc = ?, status = 'active', institution_name = COALESCE(?, institution_name) WHERE id = ? AND user_id = ?").run(
          encryptSecret(exchanged.access_token, encryptionKey),
          req.body?.institution_name || null,
          existing.id,
          req.user.id,
        );
        item = db.prepare("SELECT * FROM plaid_items WHERE id = ?").get(existing.id);
      } else {
        const info = db.prepare(`
          INSERT INTO plaid_items (user_id, item_id, access_token_enc, institution_name, institution_id, status, created_at)
          VALUES (?, ?, ?, ?, ?, 'active', ?)
        `).run(
          req.user.id,
          exchanged.item_id,
          encryptSecret(exchanged.access_token, encryptionKey),
          req.body?.institution_name || "Linked institution",
          req.body?.institution_id || null,
          nowIso(),
        );
        db.prepare("UPDATE settings SET plaid_lifetime_slots = plaid_lifetime_slots + 1 WHERE user_id = ?").run(req.user.id);
        item = db.prepare("SELECT * FROM plaid_items WHERE id = ?").get(info.lastInsertRowid);
      }
      const sync = await syncItem(req.user.id, item);
      const settings = settingsFor(req.user.id);
      res.json({ ok: true, itemId: item.id, sync, slotsUsed: settings.plaid_lifetime_slots, slotsTotal: PLAID_TRIAL_SLOTS });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post("/api/plaid/sync", requireUser, async (req, res) => {
    try {
      const results = await syncUser(req.user.id);
      res.json({ ok: true, results, lastSyncAt: settingsFor(req.user.id).last_sync_at });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post("/api/plaid/items/:id/remove", requireUser, async (req, res) => {
    const item = db.prepare("SELECT * FROM plaid_items WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
    if (!item) return res.status(404).json({ error: "Connection not found" });
    try {
      const creds = getPlaidCredentials(req.user.id);
      if (creds) {
        await plaidRequest(creds.environment, "/item/remove", {
          client_id: creds.clientId,
          secret: creds.secret,
          access_token: decryptSecret(item.access_token_enc, encryptionKey),
        }, fetchImpl);
      }
    } catch {
      // Still mark removed locally. Trial slots are not reclaimed.
    }
    db.prepare("UPDATE plaid_items SET status = 'removed' WHERE id = ? AND user_id = ?").run(item.id, req.user.id);
    const settings = settingsFor(req.user.id);
    res.json({
      ok: true,
      warning: "Plaid Trial does not give this connection slot back. Lifetime slots used stay the same.",
      slotsUsed: settings.plaid_lifetime_slots,
      slotsTotal: PLAID_TRIAL_SLOTS,
    });
  });

  app.post("/api/import/preview", requireUser, (req, res) => {
    const rows = parseCsv(req.body?.csv || "");
    if (!rows.length) return res.status(400).json({ error: "No rows found in that CSV" });
    res.json({ headers: rows[0], sample: rows.slice(1, 6), mapping: guessMapping(rows[0]), rowCount: rows.length - 1 });
  });

  app.post("/api/import/csv", requireUser, (req, res) => {
    const rows = parseCsv(req.body?.csv || "");
    const mapping = req.body?.mapping || guessMapping(rows[0] || []);
    const parsed = rowsToTransactions(rows, mapping, { positiveIsExpense: req.body?.positiveIsExpense !== false });
    const stamp = Date.now();
    const imported = importTransactions(
      req.user.id,
      parsed.map((row, index) => ({ ...row, external_id: `csv-${req.user.id}-${stamp}-${index}` })),
      { source: "csv", accountId: req.body?.account_id || null },
    );
    res.json({ imported, parsed: parsed.length });
  });


  function sheetPreviewFor(userId, body) {
    const existing = categoriesFor(userId);
    const analysis = analyzeUpload({ filename: body?.filename, data: body?.data ?? body?.file }, existing);
    const replaceSheet = body?.replaceSheetTransactions === true || body?.replaceSheetTransactions === "true";
    const isoDayEarly = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? String(value) : null);
    let scopeStart = isoDayEarly(body?.startDate);
    let scopeEnd = isoDayEarly(body?.endDate);
    if (scopeStart && scopeEnd && scopeStart > scopeEnd) [scopeStart, scopeEnd] = [scopeEnd, scopeStart];
    const existingTx = db.prepare("SELECT date, amount, name, merchant_name, source FROM transactions WHERE user_id = ?").all(userId);
    const existingCounts = new Map();
    let replacingSheetTransactions = 0;
    for (const tx of existingTx) {
      // Refresh mode: previous spreadsheet rows in scope will be deleted on commit,
      // so they don't count as duplicates. Bank-synced, manual and CSV rows still do.
      if (replaceSheet && tx.source === "sheet" && (!scopeStart || tx.date >= scopeStart) && (!scopeEnd || tx.date <= scopeEnd)) {
        replacingSheetTransactions += 1;
        continue;
      }
      const key = tx.date + "|" + norm(tx.name || tx.merchant_name) + "|" + Number(tx.amount).toFixed(2);
      existingCounts.set(key, (existingCounts.get(key) || 0) + 1);
    }
    const seen = new Map();
    const transactions = analysis.transactions.map((tx) => {
      const key = tx.date + "|" + norm(tx.name) + "|" + Number(tx.amount).toFixed(2);
      const occurrence = (seen.get(key) || 0) + 1;
      seen.set(key, occurrence);
      return { ...tx, occurrence, duplicate: occurrence <= (existingCounts.get(key) || 0) };
    });
    const startDate = scopeStart;
    const endDate = scopeEnd;
    const inRange = (tx) => (!startDate || tx.date >= startDate) && (!endDate || tx.date <= endDate);
    const outsideRange = transactions.filter((tx) => !inRange(tx)).length;
    const ranged = transactions.filter(inRange);
    const detected = analysis.expenseCategories.length + analysis.incomeCategories.length + transactions.length;
    return {
      filename: analysis.filename,
      sheets: analysis.sheets,
      expenseCategories: analysis.expenseCategories,
      incomeCategories: analysis.incomeCategories,
      budgets: analysis.budgets,
      // keepAllDates lets the UI re-check duplicate counts for a date range while still
      // receiving every row (it filters the list by date on its own).
      transactions: body?.keepAllDates === true ? transactions : ranged,
      dateSpan: analysis.dateSpan || null,
      dateFilter: { startDate, endDate, outsideRange, totalTransactions: transactions.length },
      replaceSheetTransactions: replaceSheet,
      replacingSheetTransactions: replaceSheet ? replacingSheetTransactions : 0,
      signConvention: analysis.signConvention,
      counts: {
        expenseCategories: analysis.expenseCategories.length,
        newExpenseCategories: analysis.expenseCategories.filter((c) => !c.existing).length,
        incomeCategories: analysis.incomeCategories.length,
        newIncomeCategories: analysis.incomeCategories.filter((c) => !c.existing).length,
        monthlyBudgets: analysis.budgets.length,
        transactions: ranged.length,
        newTransactions: ranged.filter((tx) => !tx.duplicate).length,
        duplicateTransactions: ranged.filter((tx) => tx.duplicate).length,
        outsideDateRange: outsideRange,
        replacingSheetTransactions: replaceSheet ? replacingSheetTransactions : 0,
      },
      recognized: detected > 0,
    };
  }

  app.post("/api/import/sheet/preview", requireUser, (req, res) => {
    try {
      const preview = sheetPreviewFor(req.user.id, req.body || {});
      const out = { ...preview, transactions: preview.transactions.map(({ occurrence, ...tx }) => tx) };
      if (!out.recognized) {
        out.message = "No categories, budgets, or transactions were found in that file. Make sure it has an 'Expense Categories' / 'Income Categories' list, a Budget column, or Date + Description + Amount columns.";
      }
      res.json(out);
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      throw error;
    }
  });

  app.post("/api/import/sheet/commit", requireUser, (req, res) => {
    const userId = req.user.id;
    const mode = req.body?.mode === "replace" ? "replace" : "merge";
    let preview;
    try {
      preview = sheetPreviewFor(userId, req.body || {});
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    const sheetCategories = [...preview.expenseCategories, ...preview.incomeCategories];
    const transactions = preview.transactions;
    if (!sheetCategories.length && !transactions.length) {
      return res.status(400).json({ error: "Nothing to import from that file." });
    }

    const replaceSheet = preview.replaceSheetTransactions === true;
    const result = { mode, categoriesAdded: 0, categoriesUpdated: 0, categoriesRemoved: 0, budgetsUpdated: 0, transactionsImported: 0, duplicatesSkipped: 0, needsReview: 0, replacedSheetTransactions: 0 };
    const palette = COLOR_CHOICES.length ? COLOR_CHOICES : ["#475569"];

    const run = db.transaction(() => {
      if (replaceSheet) {
        // Only rows that came from earlier spreadsheet uploads, only for this user,
        // and only inside the chosen date range. Never touches plaid/manual/csv rows,
        // categories, or learned rules.
        const clauses = ["user_id = ?", "source = 'sheet'"];
        const params = [userId];
        const rangeStart = preview.dateFilter?.startDate || null;
        const rangeEnd = preview.dateFilter?.endDate || null;
        if (rangeStart) { clauses.push("date >= ?"); params.push(rangeStart); }
        if (rangeEnd) { clauses.push("date <= ?"); params.push(rangeEnd); }
        result.replacedSheetTransactions = db.prepare("DELETE FROM transactions WHERE " + clauses.join(" AND ")).run(...params).changes;
      }
      const findSame = (name, kind) => db.prepare("SELECT * FROM categories WHERE user_id = ? AND kind = ? AND LOWER(TRIM(name)) = ?").get(userId, kind, norm(name));
      const keptIds = new Set();

      for (const item of sheetCategories) {
        const existing = findSame(item.name, item.kind);
        if (existing) {
          keptIds.add(existing.id);
          const nextBudget = item.budget != null ? item.budget : existing.monthly_budget;
          const nextGroup = item.kind === "expense" && item.group ? item.group : existing.group_name;
          if (nextBudget !== existing.monthly_budget || nextGroup !== existing.group_name) {
            db.prepare("UPDATE categories SET monthly_budget = ?, group_name = ? WHERE id = ? AND user_id = ?").run(nextBudget, nextGroup, existing.id, userId);
            result.categoriesUpdated += 1;
            if (item.budget != null && nextBudget !== existing.monthly_budget) result.budgetsUpdated += 1;
          }
          continue;
        }
        const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS n FROM categories WHERE user_id = ? AND kind = ?").get(userId, item.kind);
        const info = db.prepare(
          "INSERT INTO categories (user_id, name, kind, group_name, monthly_budget, icon, color, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          userId,
          item.name,
          item.kind,
          item.kind === "income" ? "income" : (EXPENSE_GROUPS.includes(item.group) ? item.group : "discretionary"),
          item.budget != null ? item.budget : 0,
          item.kind === "income" ? "💵" : "•",
          palette[(Number(max.n) + 1) % palette.length],
          Number(max.n) + 1,
        );
        keptIds.add(Number(info.lastInsertRowid));
        result.categoriesAdded += 1;
        if (item.budget != null) result.budgetsUpdated += 1;
      }

      const ensureCategory = (name, kind) => {
        const existing = findSame(name, kind);
        if (existing) return existing;
        const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS n FROM categories WHERE user_id = ? AND kind = ?").get(userId, kind);
        const info = db.prepare(
          "INSERT INTO categories (user_id, name, kind, group_name, monthly_budget, icon, color, sort_order) VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
        ).run(userId, name, kind, kind === "income" ? "income" : "discretionary", kind === "income" ? "💵" : "•", "#475569", Number(max.n) + 1);
        result.categoriesAdded += 1;
        return db.prepare("SELECT * FROM categories WHERE id = ?").get(info.lastInsertRowid);
      };

      if (mode === "replace" && sheetCategories.length) {
        const keptList = [...keptIds];
        const placeholders = keptList.length ? keptList.map(() => "?").join(",") : "NULL";
        for (const category of categoriesFor(userId)) {
          if (keptIds.has(category.id)) continue;
          const fallback = db.prepare(
            "SELECT id FROM categories WHERE user_id = ? AND kind = ? AND id != ? AND id IN (" + placeholders + ") ORDER BY CASE WHEN name IN ('Other', 'Miscellaneous', 'Other income') THEN 0 ELSE 1 END, id LIMIT 1",
          ).get(userId, category.kind, category.id, ...keptList);
          db.prepare("UPDATE transactions SET category_id = ?, needs_review = 1 WHERE user_id = ? AND category_id = ?").run(fallback?.id || null, userId, category.id);
          db.prepare("DELETE FROM learned_rules WHERE user_id = ? AND category_id = ?").run(userId, category.id);
          db.prepare("DELETE FROM categories WHERE id = ? AND user_id = ?").run(category.id, userId);
          result.categoriesRemoved += 1;
        }
        const order = { expense: 0, income: 0 };
        for (const item of sheetCategories) {
          const row = findSame(item.name, item.kind);
          if (row) db.prepare("UPDATE categories SET sort_order = ? WHERE id = ? AND user_id = ?").run(order[item.kind]++, row.id, userId);
        }
      }

      const categories = categoriesFor(userId);
      const rules = rulesFor(userId);
      const insert = db.prepare(
        "INSERT OR IGNORE INTO transactions (user_id, account_id, external_id, date, amount, merchant_name, name, category_id, pending, confidence, category_source, needs_review, reviewed, source, ignored) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'sheet', ?)",
      );
      for (const tx of transactions) {
        if (tx.duplicate) { result.duplicatesSkipped += 1; continue; }
        const kind = tx.direction === "income" || tx.direction === "expense" ? tx.direction : (tx.amount < 0 ? "income" : "expense");
        let categoryId = null;
        let confidence = "low";
        let source = "fallback";
        let needsReview = 1;
        const sheetCategory = tx.category ? String(tx.category).trim() : "";
        const matched = sheetCategory
          ? categories.find((c) => c.kind === kind && norm(c.name) === norm(sheetCategory))
            || categories.find((c) => norm(c.name) === norm(sheetCategory))
          : null;
        if (matched) {
          categoryId = matched.id;
          confidence = "high";
          source = "sheet";
          needsReview = 0;
        } else if (sheetCategory && sheetCategory.length <= 80 && !/^(uncategorized|none|n\/a)$/i.test(sheetCategory)) {
          const created = ensureCategory(sheetCategory, kind);
          categories.push(created);
          categoryId = created.id;
          confidence = "high";
          source = "sheet";
          needsReview = 0;
        } else {
          const guess = categorizeTransaction({
            merchant: tx.name,
            description: tx.name,
            amount: tx.amount,
            categories,
            rules,
          });
          categoryId = guess.categoryId;
          confidence = guess.confidence;
          source = guess.source;
          needsReview = guess.needsReview ? 1 : 0;
        }
        const autoIgnored = matchesIgnoreRule(rules, tx.name, tx.name);
        if (autoIgnored) needsReview = 0;
        const info = insert.run(
          userId,
          transactionExternalId(userId, tx, tx.occurrence),
          tx.date,
          tx.amount,
          tx.name,
          tx.name,
          categoryId,
          confidence,
          source,
          needsReview,
          needsReview ? 0 : 1,
          autoIgnored ? 1 : 0,
        );
        if (info.changes) {
          result.transactionsImported += 1;
          if (needsReview) result.needsReview += 1;
        } else {
          result.duplicatesSkipped += 1;
        }
      }
    });
    run();
    res.json({ ok: true, ...result, categories: categoriesFor(userId) });
  });

  app.post("/api/plaid/start-date", requireUser, (req, res) => {
    const userId = req.user.id;
    const raw = req.body?.startDate;
    let startDate = null;
    if (raw != null && String(raw).trim() !== "") {
      startDate = String(raw).trim();
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(startDate) && !Number.isNaN(Date.parse(startDate + "T00:00:00Z"))
        && new Date(startDate + "T00:00:00Z").toISOString().slice(0, 10) === startDate;
      if (!valid) return res.status(400).json({ error: "Enter a valid date (YYYY-MM-DD)." });
    }
    let removedCount = 0;
    const run = db.transaction(() => {
      db.prepare("UPDATE settings SET plaid_start_date = ? WHERE user_id = ?").run(startDate, userId);
      if (startDate) {
        // Only Plaid-synced transactions of this user, dated before the cutoff.
        const info = db.prepare("DELETE FROM transactions WHERE user_id = ? AND source = 'plaid' AND date < ?").run(userId, startDate);
        removedCount = info.changes;
      } else {
        // Cleared: let the next sync replay history so earlier Plaid transactions can come back.
        db.prepare("UPDATE plaid_items SET cursor = NULL WHERE user_id = ?").run(userId);
      }
    });
    run();
    res.json({ ok: true, plaid_start_date: startDate, removedCount });
  });

  app.get("/api/export/summary", requireUser, (req, res) => {
    const bounds = monthBounds("month");
    const categories = categoriesFor(req.user.id);
    const txs = db.prepare(`
      SELECT transactions.*, categories.name AS category_name, categories.group_name, categories.kind
      FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.user_id = ? AND transactions.is_business = 0 AND transactions.ignored = 0 AND transactions.date >= ? AND transactions.date <= ?
    `).all(req.user.id, bounds.start, bounds.end);
    const accounts = db.prepare("SELECT name, asset_class, current_balance, is_business FROM accounts WHERE user_id = ?").all(req.user.id);
    const lines = [];
    lines.push(`# Private financial snapshot`);
    lines.push(`Generated ${new Date().toISOString().slice(0, 10)} for ${bounds.label}.`);
    lines.push("");
    lines.push("## Accounts");
    for (const account of accounts.filter((item) => !item.is_business)) {
      lines.push(`- ${account.name} (${account.asset_class}): ${Number(account.current_balance).toFixed(2)}`);
    }
    lines.push("");
    lines.push("## Spending by category");
    for (const category of categories.filter((item) => item.kind === "expense")) {
      const spent = txs.filter((tx) => tx.category_id === category.id && tx.amount > 0).reduce((sum, tx) => sum + tx.amount, 0);
      lines.push(`- ${category.name} [${category.group_name}]: spent ${spent.toFixed(2)} / budget ${Number(category.monthly_budget).toFixed(2)}`);
    }
    lines.push("");
    lines.push("## Income by category");
    for (const category of categories.filter((item) => item.kind === "income")) {
      const amount = txs.filter((tx) => tx.category_id === category.id).reduce((sum, tx) => sum + -tx.amount, 0);
      lines.push(`- ${category.name}: ${amount.toFixed(2)}`);
    }
    lines.push("");
    lines.push("Credentials, account numbers, and Plaid tokens are omitted.");
    res.json({ markdown: lines.join("\n") });
  });

  app.post("/api/demo/reset", requireUser, (req, res) => {
    if (!req.user.is_demo) return res.status(403).json({ error: "Only the example workspace can be reset this way" });
    const userId = req.user.id;
    const run = db.transaction(() => {
      db.prepare("DELETE FROM transactions WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM learned_rules WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM holdings WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM accounts WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM categories WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM manual_net_worth_items WHERE user_id = ?").run(userId);
      db.prepare("DELETE FROM net_worth_snapshots WHERE user_id = ?").run(userId);
      seedCategories(db, userId, "stock");
      seedDemoWorkspace(db, userId);
    });
    run();
    res.json({ ok: true });
  });

  if (serveStatic) {
    const dist = path.join(__dirname, "..", "dist");
    if (fs.existsSync(dist)) {
      app.use(express.static(dist));
      app.get("*", (req, res, next) => {
        if (req.path.startsWith("/api/")) return next();
        res.sendFile(path.join(dist, "index.html"));
      });
    }
  }

  app.use((error, _req, res, _next) => {
    if (error?.type === "entity.too.large" || error?.status === 413) {
      return res.status(413).json({ error: "That file is too large to upload (25 MB max). Try downloading just the tabs you need as CSV." });
    }
    console.error(error);
    res.status(500).json({ error: "Something went wrong" });
  });

  app.locals.syncUser = syncUser;
  app.locals.importTransactions = importTransactions;
  return app;
}

export function startScheduler(db, app) {
  const hour = 60 * 60 * 1000;
  setInterval(() => {
    const users = db.prepare("SELECT users.id, settings.sync_interval, settings.last_sync_at FROM users JOIN settings ON settings.user_id = users.id").all();
    const now = Date.now();
    for (const user of users) {
      if (user.sync_interval === "manual") continue;
      const creds = db.prepare("SELECT user_id FROM plaid_credentials WHERE user_id = ?").get(user.id);
      if (!creds) continue;
      const last = user.last_sync_at ? Date.parse(user.last_sync_at) : 0;
      const wait = user.sync_interval === "weekly" ? 7 * 24 * hour : 24 * hour;
      if (now - last < wait) continue;
      app.locals.syncUser(user.id).catch((error) => {
        console.error("Scheduled sync failed", user.id, error.message);
      });
    }
  }, hour).unref();
}
