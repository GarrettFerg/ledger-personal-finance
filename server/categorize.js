const NOISE = /\b(pos|debit|credit|purchase|payment|ach|withdrawal|deposit|pending|visa|mastercard|checkcard|recurring|online|transfer|tst|sq|sp)\b/gi;

export function normalizeMerchant(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(NOISE, " ")
    .replace(/\b\d{2,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function merchantRoot(value) {
  const normalized = normalizeMerchant(value);
  if (!normalized) return "";
  const tokens = normalized.split(" ").filter((token) => token.length > 1);
  if (tokens.length === 0) return normalized;
  if (tokens[0].length <= 2 && tokens[1]) return `${tokens[0]} ${tokens[1]}`;
  return tokens.slice(0, Math.min(2, tokens.length)).join(" ");
}

const PFC_MAP = [
  { test: /GROCER|SUPERMARKET/, names: ["Groceries"] },
  { test: /RESTAURANT|FAST_FOOD|COFFEE|FOOD_AND_DRINK_VENDING|FOOD_AND_DRINK_OTHER/, names: ["Restaurants", "Dining Out", "Dining"] },
  { test: /RENT_AND_UTILITIES_RENT|MORTGAGE/, names: ["Mortgage (with escrow)", "Housing / Mortgage", "Housing"] },
  { test: /RENT_AND_UTILITIES_WATER|WATER/, names: ["Water", "Utilities"] },
  { test: /RENT_AND_UTILITIES_GAS_AND_ELECTRICITY|ELECTRIC/, names: ["Electricity", "Utilities"] },
  { test: /RENT_AND_UTILITIES_INTERNET|CABLE|INTERNET/, names: ["Internet", "Phone & Internet"] },
  { test: /RENT_AND_UTILITIES_TELEPHONE|TELEPHONE/, names: ["Phone", "Phone & Internet"] },
  { test: /RENT_AND_UTILITIES_GAS(?!_AND)/, names: ["Gas", "Utilities"] },
  { test: /GAS_STATION|AUTOMOTIVE_FUEL|TRANSPORTATION_GAS/, names: ["Gas & Fuel", "Gas", "Transportation"] },
  { test: /AUTOMOTIVE|CAR_SERVICE|PARKING/, names: ["Car Maintenance", "Auto Maintenance", "Transportation"] },
  { test: /MEDICAL_PHARMAC|PHARMAC/, names: ["Medicine", "Health & Medical", "Healthcare"] },
  { test: /MEDICAL|DOCTOR|DENT|HOSPITAL/, names: ["Doctor visits", "Health & Medical", "Healthcare"] },
  { test: /INSURANCE/, names: ["Car Insurance", "Auto Insurance", "Life Insurance", "Insurance"] },
  { test: /GYM|FITNESS|SPORT/, names: ["Gym", "Gym & Fitness"] },
  { test: /CLOTHING|APPAREL|SHOE/, names: ["Clothing", "Shopping & Clothing", "Shopping"] },
  { test: /HAIR|BEAUTY|COSMETIC|PERSONAL_CARE/, names: ["Hair/Cosmetics", "Personal Care", "Personal care"] },
  { test: /SUBSCRIPTION|STREAMING|TV/, names: ["Subscriptions"] },
  { test: /ENTERTAINMENT|MUSIC|MOVIE|GAME/, names: ["Entertainment"] },
  { test: /TRAVEL|AIRLINE|HOTEL|LODGING|VACATION/, names: ["Vacations", "Travel & Vacations", "Travel"] },
  { test: /GENERAL_MERCHANDISE|ONLINE_MARKETPLACE|DEPARTMENT/, names: ["Miscellaneous", "Shopping & Clothing", "Shopping", "Other"] },
  { test: /CHARITY|DONATION|RELIGIOUS|NON_PROFIT/, names: ["Giving", "Tithe", "Gifts & Giving"] },
  { test: /TAX/, names: ["Taxes from previous year", "Taxes"] },
  { test: /INCOME_WAGES|PAYROLL|SALARY/, names: ["Primary Paycheck", "Paycheck"] },
  { test: /INCOME_TAX_REFUND|TAX_REFUND/, names: ["Tax refund", "Tax Refund", "Refunds"] },
  { test: /INCOME_RETIREMENT|DIVIDEND|INTEREST/, names: ["Interest & dividends", "Other Income"] },
  { test: /TRANSFER_IN_ACCOUNT|TRANSFER_IN_DEPOSIT/, names: ["Other income", "Other Income"] },
];

const KEYWORD_RULES = [
  { pattern: /\b(payroll|direct dep|salary|gusto|adp|paychex)\b/i, names: ["Primary Paycheck", "Paycheck"], income: true, confidence: "medium" },
  { pattern: /\b(secondary paycheck|second paycheck|spouse pay)\b/i, names: ["Secondary Paycheck", "Primary Paycheck", "Paycheck"], income: true, confidence: "high" },
  { pattern: /\b(tax refund|irs treas|treas 310)\b/i, names: ["Tax refund", "Tax Refund", "Refunds"], income: true, confidence: "high" },
  { pattern: /\b(reimburse|reimbursement)\b/i, names: ["Expense reimbursement", "Reimbursements", "Refunds"], income: true, confidence: "medium" },
  { pattern: /\b(rent payment|tenant)\b/i, names: ["Rental Property A", "Side / Rental Income", "Side income"], income: true, confidence: "low" },
  { pattern: /\b(whole foods|trader joe|kroger|publix|aldi|safeway|wegmans|food lion|harris teeter|walmart grocery|costco|sam'?s club|heb|meijer)\b/i, names: ["Groceries"], confidence: "high" },
  { pattern: /\b(starbucks|mcdonald|chipotle|doordash|uber eats|grubhub|restaurant|cafe|coffee|pizza|taco|wendy|chick-fil|dunkin|panera)\b/i, names: ["Restaurants", "Dining Out", "Dining"], confidence: "high" },
  { pattern: /\b(shell|exxon|chevron|bp |marathon|speedway|circle k|gas station|sunoco|valero)\b/i, names: ["Gas & Fuel", "Gas", "Transportation"], confidence: "medium" },
  { pattern: /\b(duke energy|dominion|electric|power company|pg&e)\b/i, names: ["Electricity", "Utilities"], confidence: "high" },
  { pattern: /\b(water dept|water utility|city water|aqua america)\b/i, names: ["Water", "Utilities"], confidence: "high" },
  { pattern: /\b(piedmont natural|gas company|atmos energy|nicor)\b/i, names: ["Gas", "Utilities"], confidence: "medium" },
  { pattern: /\b(verizon|t-mobile|at&t|att |mint mobile|visible|cricket)\b/i, names: ["Phone", "Phone & Internet"], confidence: "high" },
  { pattern: /\b(comcast|xfinity|spectrum|cox comm|google fiber|frontier)\b/i, names: ["Internet", "Phone & Internet"], confidence: "high" },
  { pattern: /\b(netflix|spotify|hulu|disney\+|disney plus|hbo|max\.com|youtube premium|apple\.com\/bill|icloud|amazon prime|paramount)\b/i, names: ["Subscriptions"], confidence: "high" },
  { pattern: /\b(planet fitness|la fitness|anytime fitness|ymca|orangetheory|equinox|gym)\b/i, names: ["Gym", "Gym & Fitness"], confidence: "high" },
  { pattern: /\b(cvs|walgreens|rite aid|pharmacy|rx )\b/i, names: ["Medicine", "Health & Medical", "Healthcare"], confidence: "high" },
  { pattern: /\b(doctor|clinic|hospital|dental|dentist|urgent care|labcorp|quest diag)\b/i, names: ["Doctor visits", "Health & Medical", "Healthcare"], confidence: "medium" },
  { pattern: /\b(geico|progressive|state farm|allstate|usaa insurance|car insurance)\b/i, names: ["Car Insurance", "Auto Insurance", "Insurance"], confidence: "high" },
  { pattern: /\b(life insurance|northwestern mutual|haven life|ethos)\b/i, names: ["Life Insurance", "Insurance"], confidence: "medium" },
  { pattern: /\b(mortgage|rocket mortgage|mr cooper|loan servicing|escrow)\b/i, names: ["Mortgage (with escrow)", "Housing / Mortgage", "Housing"], confidence: "high" },
  { pattern: /\b(tithe|church offering)\b/i, names: ["Tithe", "Giving", "Gifts & Giving"], confidence: "high" },
  { pattern: /\b(donation|charity|gofundme|red cross)\b/i, names: ["Giving", "Gifts & Giving"], confidence: "medium" },
  { pattern: /\b(great clips|supercuts|salon|sephora|ulta|barber)\b/i, names: ["Hair/Cosmetics", "Personal Care", "Personal care"], confidence: "high" },
  { pattern: /\b(old navy|nordstrom|nike|gap |h&m|zara|tj maxx|marshalls|ross dress)\b/i, names: ["Clothing", "Shopping & Clothing", "Shopping"], confidence: "medium" },
  { pattern: /\b(amc |regal|cinema|steam games|ticketmaster|concert)\b/i, names: ["Entertainment"], confidence: "medium" },
  { pattern: /\b(airbnb|marriott|hilton|delta air|united air|american airlines|southwest|expedia|hotel)\b/i, names: ["Vacations", "Travel & Vacations", "Travel"], confidence: "high" },
  { pattern: /\b(jiffy lube|firestone|autozone|o'reilly|midas|car wash|mechanic)\b/i, names: ["Car Maintenance", "Auto Maintenance", "Transportation"], confidence: "high" },
  { pattern: /\b(vanguard|fidelity|schwab|robinhood|betterment).*\b(roth|ira)\b|\broth ira\b/i, names: ["Roth IRA", "Retirement (IRA / 401k)", "Retirement"], confidence: "high" },
  { pattern: /\b(vanguard|fidelity|schwab brokerage|brokerage)\b/i, names: ["Investing"], confidence: "medium" },
  { pattern: /\b(irs |estimated tax|state tax|nc dept rev)\b/i, names: ["Taxes from previous year", "Taxes"], confidence: "medium" },
  { pattern: /\b(western union|remitly|moneygram|wire transfer)\b/i, names: ["Family Support", "Gifts & Giving"], confidence: "medium" },
];

function findCategory(categories, names, kind) {
  const pool = categories.filter((category) => category.kind === kind);
  for (const name of names) {
    const match = pool.find((category) => category.name.toLowerCase() === name.toLowerCase());
    if (match) return match;
  }
  return null;
}

function fallbackCategory(categories, kind) {
  if (kind === "income") {
    return findCategory(categories, ["Other income", "Other Income", "Primary Paycheck", "Primary Paycheck", "Paycheck"], "income") || categories.find((c) => c.kind === "income") || null;
  }
  return findCategory(categories, ["Other", "Miscellaneous"], "expense") || categories.find((c) => c.kind === "expense") || null;
}

export function categorizeTransaction({ merchant, description, amount, pfcPrimary, pfcDetailed, categories, rules }) {
  const kind = Number(amount) < 0 ? "income" : "expense";
  const haystack = `${merchant || ""} ${description || ""}`.trim();
  const normalized = normalizeMerchant(merchant || description);
  const root = merchantRoot(merchant || description);

  const activeRules = (rules || []).filter((rule) => rule.kind === kind || !rule.kind);
  const exact = activeRules.find((rule) => rule.match_type === "exact" && rule.pattern === normalized && normalized);
  if (exact) {
    const category = categories.find((item) => item.id === exact.category_id && item.kind === kind);
    if (category) return result(category, "high", "learned-exact", false);
  }
  const rootRule = activeRules.find((rule) => rule.match_type === "root" && rule.pattern === root && root);
  if (rootRule) {
    const category = categories.find((item) => item.id === rootRule.category_id && item.kind === kind);
    if (category) return result(category, "high", "learned-root", false);
  }
  const keywordRule = activeRules.find((rule) => {
    if (rule.match_type !== "keyword" || !rule.pattern) return false;
    return haystack.toLowerCase().includes(String(rule.pattern).toLowerCase());
  });
  if (keywordRule) {
    const category = categories.find((item) => item.id === keywordRule.category_id && item.kind === kind);
    if (category) return result(category, "high", "learned-keyword", false);
  }

  const pfc = `${pfcDetailed || ""} ${pfcPrimary || ""}`.toUpperCase();
  if (pfc.trim()) {
    for (const mapping of PFC_MAP) {
      if (mapping.test.test(pfc)) {
        const category = findCategory(categories, mapping.names, kind);
        if (category) return result(category, "medium", "plaid-pfc", true);
      }
    }
  }

  for (const rule of KEYWORD_RULES) {
    if (Boolean(rule.income) !== (kind === "income")) continue;
    if (rule.pattern.test(haystack)) {
      const category = findCategory(categories, rule.names, kind);
      if (category) return result(category, rule.confidence, "heuristic", rule.confidence !== "high");
    }
  }

  const fallback = fallbackCategory(categories, kind);
  return result(fallback, "low", "fallback", true);
}

function result(category, confidence, source, needsReview) {
  return {
    categoryId: category ? category.id : null,
    categoryName: category ? category.name : null,
    confidence,
    source,
    needsReview: Boolean(needsReview || confidence !== "high" || !category),
  };
}

export function learnPatterns(merchant, description) {
  const label = merchant || description || "";
  const exact = normalizeMerchant(label);
  const root = merchantRoot(label);
  return { exact, root, label };
}
