import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  STOCK_EXPENSE_CATEGORIES,
  STOCK_INCOME_CATEGORIES,
} from "./categories.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  user_id INTEGER PRIMARY KEY,
  filing_status TEXT NOT NULL DEFAULT 'mfj',
  state_tax_rate REAL NOT NULL DEFAULT 0.0425,
  sync_interval TEXT NOT NULL DEFAULT 'daily',
  current_age INTEGER NOT NULL DEFAULT 35,
  annual_savings REAL DEFAULT 10000,
  expected_return REAL NOT NULL DEFAULT 0.10,
  inflation_rate REAL NOT NULL DEFAULT 0.03,
  retirement_tax_rate REAL NOT NULL DEFAULT 0.12,
  lifestyle_multiplier REAL NOT NULL DEFAULT 1,
  mortgage_payoff_year INTEGER,
  mortgage_monthly_payment REAL NOT NULL DEFAULT 0,
  show_business INTEGER NOT NULL DEFAULT 0,
  business_cash REAL NOT NULL DEFAULT 0,
  business_revenue REAL NOT NULL DEFAULT 0,
  business_expense REAL NOT NULL DEFAULT 0,
  real_estate_value REAL NOT NULL DEFAULT 0,
  plaid_lifetime_slots INTEGER NOT NULL DEFAULT 0,
  category_preset TEXT NOT NULL DEFAULT 'household',
  last_sync_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS plaid_credentials (
  user_id INTEGER PRIMARY KEY,
  client_id_enc TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'sandbox',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS plaid_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  access_token_enc TEXT NOT NULL,
  institution_name TEXT,
  institution_id TEXT,
  cursor TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  UNIQUE (user_id, item_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  plaid_item_id INTEGER,
  plaid_account_id TEXT,
  name TEXT NOT NULL,
  official_name TEXT,
  type TEXT NOT NULL DEFAULT 'depository',
  subtype TEXT,
  mask TEXT,
  current_balance REAL NOT NULL DEFAULT 0,
  available_balance REAL,
  asset_class TEXT NOT NULL DEFAULT 'cash',
  is_manual INTEGER NOT NULL DEFAULT 0,
  is_business INTEGER NOT NULL DEFAULT 0,
  exclude_from_net_worth INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, plaid_account_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  group_name TEXT NOT NULL,
  monthly_budget REAL NOT NULL DEFAULT 0,
  icon TEXT NOT NULL DEFAULT '•',
  color TEXT NOT NULL DEFAULT '#475569',
  sort_order INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  account_id INTEGER,
  external_id TEXT,
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  merchant_name TEXT,
  name TEXT NOT NULL,
  category_id INTEGER,
  pending INTEGER NOT NULL DEFAULT 0,
  pfc_primary TEXT,
  pfc_detailed TEXT,
  confidence TEXT NOT NULL DEFAULT 'low',
  category_source TEXT,
  needs_review INTEGER NOT NULL DEFAULT 1,
  reviewed INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  is_business INTEGER NOT NULL DEFAULT 0,
  ignored INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, external_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS learned_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  match_type TEXT NOT NULL,
  pattern TEXT NOT NULL,
  kind TEXT NOT NULL,
  category_id INTEGER NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ignore_tx INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, match_type, pattern, kind),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  account_id INTEGER,
  security_name TEXT,
  ticker TEXT,
  quantity REAL,
  institution_value REAL NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS manual_net_worth_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 0,
  notes TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS net_worth_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  snapshot_date TEXT NOT NULL,
  total_assets REAL NOT NULL DEFAULT 0,
  total_liabilities REAL NOT NULL DEFAULT 0,
  net_worth REAL NOT NULL DEFAULT 0,
  investable_net_worth REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, snapshot_date),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_manual_nw_user ON manual_net_worth_items(user_id);
CREATE INDEX IF NOT EXISTS idx_nw_snap_user ON net_worth_snapshots(user_id, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions(user_id, date);
CREATE INDEX IF NOT EXISTS idx_cat_user ON categories(user_id);
CREATE INDEX IF NOT EXISTS idx_rules_user ON learned_rules(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`;


// Safe, additive migrations for databases created by earlier versions.
// Only adds missing columns; never drops, rewrites, or resets existing data.
function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function runMigrations(db) {
  ensureColumn(db, "transactions", "ignored", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "learned_rules", "ignore_tx", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "accounts", "exclude_from_net_worth", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "settings", "property_appreciation_rate", "REAL NOT NULL DEFAULT 0.03");
  ensureColumn(db, "settings", "target_annual_income", "REAL");
  ensureColumn(db, "settings", "rental_return_rate", "REAL NOT NULL DEFAULT 0.065");
  ensureColumn(db, "settings", "show_budget_targets", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "transactions", "original_amount", "REAL");
  ensureColumn(db, "transactions", "amount_overridden", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "settings", "plaid_start_date", "TEXT");
}

export function openDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  runMigrations(db);
  return db;
}

// Seeds the stock categories for a newly created workspace only. The preset argument is
// accepted for compatibility but every preset resolves to the stock set. Existing users'
// categories are stored in the database and are never touched here.
export function seedCategories(db, userId, preset = "stock") {
  const expenses = STOCK_EXPENSE_CATEGORIES;
  const incomes = STOCK_INCOME_CATEGORIES;
  const insert = db.prepare(`
    INSERT INTO categories (user_id, name, kind, group_name, monthly_budget, icon, color, sort_order)
    VALUES (@user_id, @name, @kind, @group_name, @monthly_budget, @icon, @color, @sort_order)
  `);
  const run = db.transaction(() => {
    expenses.forEach((category, index) => {
      insert.run({
        user_id: userId,
        name: category.name,
        kind: "expense",
        group_name: category.group,
        monthly_budget: category.budget || 0,
        icon: category.icon,
        color: category.color,
        sort_order: index,
      });
    });
    incomes.forEach((category, index) => {
      insert.run({
        user_id: userId,
        name: category.name,
        kind: "income",
        group_name: "income",
        monthly_budget: 0,
        icon: category.icon,
        color: category.color,
        sort_order: index,
      });
    });
  });
  run();
}

export function createUserWorkspace(db, { email, passwordHash, isDemo = false, preset = "stock" }) {
  const now = new Date().toISOString();
  const info = db.prepare(
    "INSERT INTO users (email, password_hash, is_demo, created_at) VALUES (?, ?, ?, ?)",
  ).run(email, passwordHash, isDemo ? 1 : 0, now);
  const userId = Number(info.lastInsertRowid);
  db.prepare("INSERT INTO settings (user_id, category_preset, expected_return, annual_savings, property_appreciation_rate, rental_return_rate, inflation_rate, retirement_tax_rate, lifestyle_multiplier) VALUES (?, ?, 0.10, 10000, 0.03, 0.065, 0.03, 0.12, 1.0)").run(userId, preset);
  seedCategories(db, userId, preset);
  return userId;
}
