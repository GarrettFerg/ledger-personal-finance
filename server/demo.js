import { categorizeTransaction } from "./categorize.js";

function isoDate(daysAgo) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

function monthDate(monthOffset, day) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(1);
  date.setMonth(date.getMonth() + monthOffset);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.toISOString().slice(0, 10);
}

const DEMO_BUDGETS = {
  "Housing / Mortgage": 2150,
  Utilities: 285,
  Groceries: 650,
  "Gas & Fuel": 160,
  "Auto Maintenance": 80,
  Phone: 110,
  Internet: 75,
  "Health & Medical": 100,
  "Auto Insurance": 145,
  "Life Insurance": 42,
  Taxes: 50,
  "Debt Payments": 180,
  "Dining Out": 220,
  "Shopping & Clothing": 120,
  Subscriptions: 55,
  Entertainment: 60,
  "Gym & Fitness": 45,
  "Personal Care": 40,
  "Travel & Vacations": 150,
  "Gifts & Giving": 200,
  "Fun Money": 150,
  Miscellaneous: 75,
  "Emergency Fund": 300,
  "Retirement (IRA / 401k)": 500,
  Investing: 300,
  "Savings Goals": 250,
};

export function seedDemoWorkspace(db, userId) {
  const categories = db.prepare("SELECT * FROM categories WHERE user_id = ?").all(userId);
  const byName = Object.fromEntries(categories.map((category) => [category.name, category]));
  const updateBudget = db.prepare("UPDATE categories SET monthly_budget = ? WHERE id = ? AND user_id = ?");
  for (const [name, budget] of Object.entries(DEMO_BUDGETS)) {
    if (byName[name]) updateBudget.run(budget, byName[name].id, userId);
  }

  const insertAccount = db.prepare(`
    INSERT INTO accounts (user_id, name, official_name, type, subtype, mask, current_balance, available_balance, asset_class, is_manual, is_business)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const checking = insertAccount.run(userId, "Everyday Checking", "Household Checking", "depository", "checking", "1842", 8420.55, 8420.55, "cash", 0).lastInsertRowid;
  insertAccount.run(userId, "Emergency Savings", "High-yield savings", "depository", "savings", "2291", 18450, 18450, "cash", 0);
  insertAccount.run(userId, "Schwab Brokerage", "Individual brokerage", "investment", "brokerage", "4410", 146200, 146200, "investment", 0);
  insertAccount.run(userId, "Roth IRA", "Roth IRA", "investment", "roth", "7781", 68400, 68400, "investment", 0);
  insertAccount.run(userId, "Primary Home", "Residence", "other", "real estate", null, 415000, null, "real_estate", 0);
  insertAccount.run(userId, "Rental Property", "Rental property", "other", "real estate", null, 128000, null, "real_estate", 0);
  insertAccount.run(userId, "Vacation Rental", "Rental property", "other", "real estate", null, 96000, null, "real_estate", 0);
  insertAccount.run(userId, "Rocket Mortgage", "Home loan", "loan", "mortgage", "9033", 308400, null, "liability", 0);
  insertAccount.run(userId, "Auto Loan", "Car loan", "loan", "auto", "5520", 7400, null, "liability", 0);
  insertAccount.run(userId, "Studio Checking", "Business checking", "depository", "checking", "6601", 12640, 12640, "cash", 1);

  db.prepare(`
    UPDATE settings SET
      filing_status = 'mfj',
      state_tax_rate = 0.0425,
      current_age = 34,
      expected_return = 0.10,
      inflation_rate = 0.03,
      retirement_tax_rate = 0.12,
      lifestyle_multiplier = 1,
      mortgage_payoff_year = ?,
      annual_savings = 10000,
      property_appreciation_rate = 0.03,
      rental_return_rate = 0.065,
      mortgage_monthly_payment = 2150,
      show_business = 1,
      business_cash = 12640,
      business_revenue = 4200,
      business_expense = 1650,
      real_estate_value = 639000,
      sync_interval = 'daily'
    WHERE user_id = ?
  `).run(new Date().getFullYear() + 18, userId);

  const samples = [];
  const push = (date, amount, merchant, categoryName, extra = {}) => {
    samples.push({ date, amount, merchant, categoryName, ...extra });
  };

  for (let month = -2; month <= 0; month += 1) {
    push(monthDate(month, 1), 6420.18, "ACME PAYROLL", "Primary Paycheck");
    push(monthDate(month, 1), 4188.4, "NORTHWIND PAYROLL", "Secondary Paycheck");
    push(monthDate(month, 3), -1450, "TENANT RENT PAYMENT", "Side / Rental Income");
    push(monthDate(month, 4), -980, "RENTAL INCOME DEPOSIT", "Side / Rental Income");
    push(monthDate(month, 2), 600, "COMMUNITY CHURCH GIVING", "Gifts & Giving");
    push(monthDate(month, 2), 2150, "ROCKET MORTGAGE", "Housing / Mortgage");
    push(monthDate(month, 6), 48.2, "CITY WATER DEPT", "Utilities");
    push(monthDate(month, 8), 142.67 + month, "DUKE ENERGY", "Utilities");
    push(monthDate(month, 9), 61.15, "PIEDMONT NATURAL GAS", "Utilities");
    push(monthDate(month, 11), 104.33, "VERIZON WIRELESS", "Phone");
    push(monthDate(month, 11), 74.99, "SPECTRUM INTERNET", "Internet");
    push(monthDate(month, 12), 145, "GEICO AUTO", "Auto Insurance");
    push(monthDate(month, 12), 42, "HAVEN LIFE INSURANCE", "Life Insurance");
    push(monthDate(month, 14), 45, "PLANET FITNESS", "Gym & Fitness");
    push(monthDate(month, 15), 15.49, "NETFLIX.COM", "Subscriptions");
    push(monthDate(month, 15), 11.99, "SPOTIFY", "Subscriptions");
    push(monthDate(month, 18), 250, "FAMILY SUPPORT TRANSFER", "Gifts & Giving");
    push(monthDate(month, 20), 500, "VANGUARD ROTH IRA", "Retirement (IRA / 401k)");
    push(monthDate(month, 21), 300, "SCHWAB BROKERAGE TRANSFER", "Investing");
    push(monthDate(month, 22), 150, "ALLY SAVINGS TRANSFER", "Savings Goals");
    push(monthDate(month, 5), 86.42, "HARRIS TEETER", "Groceries");
    push(monthDate(month, 7), 124.18, "COSTCO", "Groceries");
    push(monthDate(month, 13), 54.9, "TRADER JOE'S", "Groceries");
    push(monthDate(month, 19), 97.33, "FOOD LION", "Groceries");
    push(monthDate(month, 26), 71.2, "ALDI", "Groceries");
    push(monthDate(month, 8), 38.6, "CHIPOTLE", "Dining Out");
    push(monthDate(month, 16), 62.15, "LOCAL BISTRO", "Dining Out");
    push(monthDate(month, 24), 27.4, "STARBUCKS", "Dining Out");
    push(monthDate(month, 10), 41.08, "SHELL OIL", "Gas & Fuel");
    push(monthDate(month, 23), 36.5, "EXXONMOBIL", "Gas & Fuel");
    push(monthDate(month, 17), 22.18, "CVS PHARMACY", "Health & Medical");
    push(monthDate(month, 27), 48, "TARGET", "Miscellaneous");
  }

  push(isoDate(1), 18.75, "STARBUCKS STORE 1182", "Dining Out", { review: true, confidence: "medium" });
  push(isoDate(2), 64.2, "HARRIS TEETER #442", "Groceries", { review: true, confidence: "high" });
  push(isoDate(2), 129.99, "AMZN MKTP US", null, { review: true, confidence: "low" });
  push(isoDate(3), 52.4, "SQ *CORNER CAFE", "Dining Out", { review: true, confidence: "medium" });
  push(isoDate(4), 89.0, "UNKNOWN MERCHANT 9921", null, { review: true, confidence: "low" });
  push(monthDate(0, 9), -320, "CLIENT REIMBURSEMENT", "Reimbursements");
  push(monthDate(-1, 18), 210, "DELTA AIR LINES", "Travel & Vacations");
  push(monthDate(-1, 28), 75, "GREAT CLIPS", "Personal Care");
  push(monthDate(0, 6), 40, "BIRTHDAY GIFT MOM", "Gifts & Giving");
  push(monthDate(-2, 12), 180, "OLD NAVY", "Shopping & Clothing");
  push(monthDate(0, 12), 95, "AMC THEATRES", "Entertainment");
  push(monthDate(-1, 5), 250, "ZELLE PAYMENT RECEIVED", "Other Income");
  if (new Date().getMonth() === 11) {
    push(monthDate(0, 10), 160, "CHRISTMAS GIFTS TARGET", "Gifts & Giving");
    push(monthDate(0, 15), -200, "HOLIDAY GIFT CHECK", "Other Income");
  }

  const rules = db.prepare("SELECT * FROM learned_rules WHERE user_id = ?").all(userId);
  const insertTx = db.prepare(`
    INSERT INTO transactions (
      user_id, account_id, external_id, date, amount, merchant_name, name, category_id,
      pending, confidence, category_source, needs_review, reviewed, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'demo')
  `);

  samples.forEach((sample, index) => {
    const category = sample.categoryName ? byName[sample.categoryName] : null;
    const signedAmount = category?.kind === "income" || sample.amount < 0
      ? -Math.abs(sample.amount)
      : Math.abs(sample.amount);

    let categoryId = category?.id || null;
    let confidence = sample.confidence || "high";
    let source = "demo";
    let needsReview = sample.review ? 1 : 0;
    if (!categoryId) {
      const guess = categorizeTransaction({
        merchant: sample.merchant,
        description: sample.merchant,
        amount: signedAmount,
        categories,
        rules,
      });
      categoryId = guess.categoryId;
      confidence = guess.confidence;
      source = guess.source;
      needsReview = 1;
    }
    insertTx.run(
      userId,
      Number(checking),
      `demo-${userId}-${index}`,
      sample.date,
      signedAmount,
      sample.merchant,
      sample.merchant,
      categoryId,
      confidence,
      source,
      needsReview,
      needsReview ? 0 : 1,
    );
  });

  db.prepare(`
    INSERT INTO learned_rules (user_id, match_type, pattern, kind, category_id, label, created_at, updated_at)
    VALUES (?, 'exact', 'harris teeter', 'expense', ?, 'Harris Teeter', ?, ?)
  `).run(userId, byName.Groceries.id, new Date().toISOString(), new Date().toISOString());
}
