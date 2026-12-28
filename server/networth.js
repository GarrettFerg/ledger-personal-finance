// Unified net worth calculation shared by the Net Worth tab, Cash Flow summary,
// and the Retire Early calculator. Strictly scoped by user_id.

export const MANUAL_CATEGORIES = {
  real_estate: "asset",
  rental_property: "asset",
  vehicle: "asset",
  investment: "asset",
  cash: "asset",
  other_asset: "asset",
  mortgage: "liability",
  auto_loan: "liability",
  other_debt: "liability",
};

export const ALLOCATION_GROUPS = [
  { key: "cash", label: "Cash" },
  { key: "investments", label: "Stock Market" },
  { key: "rental_properties", label: "Rental Properties" },
  { key: "real_estate", label: "Home / Real Estate" },
  { key: "vehicles", label: "Vehicles" },
  { key: "other_assets", label: "Other Assets" },
];

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

export function todayLocalDate(now = new Date()) {
  // Snapshot days follow US Eastern time so a late-evening sync stays on the same day.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function text(account) {
  return `${account.subtype || ""} ${account.name || ""} ${account.official_name || ""}`.toLowerCase();
}

export function isLiabilityAccount(account) {
  return account.asset_class === "liability" || account.type === "credit" || account.type === "loan";
}

// Returns { side: "asset" | "liability", group }
export function classifyAccount(account) {
  if (isLiabilityAccount(account)) {
    const t = text(account);
    if (/mortgage|home equity|heloc/.test(t)) return { side: "liability", group: "mortgage" };
    if (/\bauto\b|vehicle|\bcar\b/.test(t)) return { side: "liability", group: "auto_loan" };
    return { side: "liability", group: account.type === "credit" ? "credit_card" : "other_debt" };
  }
  if (account.asset_class === "investment" || account.type === "investment" || account.type === "brokerage") {
    return { side: "asset", group: "investments" };
  }
  if (/rental/.test(text(account)) && account.asset_class !== "cash") return { side: "asset", group: "rental_properties" };
  if (account.asset_class === "real_estate") return { side: "asset", group: "real_estate" };
  if (account.asset_class === "vehicle") return { side: "asset", group: "vehicles" };
  return { side: "asset", group: "cash" };
}

const MANUAL_GROUP = {
  real_estate: "real_estate",
  rental_property: "rental_properties",
  vehicle: "vehicles",
  investment: "investments",
  cash: "cash",
  other_asset: "other_assets",
  mortgage: "mortgage",
  auto_loan: "auto_loan",
  other_debt: "other_debt",
};

function publicAccount(account, items) {
  const cls = classifyAccount(account);
  const item = items.get(account.plaid_item_id);
  return {
    id: account.id,
    name: account.name,
    official_name: account.official_name,
    institution_name: item?.institution_name || null,
    type: account.type,
    subtype: account.subtype,
    mask: account.mask,
    asset_class: account.asset_class,
    is_manual: Boolean(account.is_manual),
    linked: Boolean(account.plaid_item_id),
    balance: round2(account.current_balance),
    side: cls.side,
    group: cls.group,
    exclude_from_net_worth: Boolean(account.exclude_from_net_worth),
  };
}

export function computeNetWorth(db, userId) {
  const settings = db.prepare("SELECT real_estate_value FROM settings WHERE user_id = ?").get(userId) || {};
  const accounts = db.prepare("SELECT * FROM accounts WHERE user_id = ? AND is_business = 0 ORDER BY asset_class, name").all(userId);
  const plaidItems = new Map(
    db.prepare("SELECT id, institution_name FROM plaid_items WHERE user_id = ?").all(userId).map((row) => [row.id, row]),
  );
  const manualRows = db.prepare("SELECT * FROM manual_net_worth_items WHERE user_id = ? ORDER BY kind, category, name").all(userId);

  const includedAccounts = [];
  const excludedAccounts = [];
  const groups = { cash: 0, investments: 0, rental_properties: 0, real_estate: 0, vehicles: 0, other_assets: 0 };
  let liabilities = 0;
  let mortgageDebt = 0;
  let realEstateAccountCount = 0;

  for (const account of accounts) {
    const pub = publicAccount(account, plaidItems);
    if (account.asset_class === "real_estate" || pub.group === "rental_properties") realEstateAccountCount += 1;
    if (account.exclude_from_net_worth) {
      excludedAccounts.push(pub);
      continue;
    }
    includedAccounts.push(pub);
    const balance = Number(account.current_balance || 0);
    if (pub.side === "liability") {
      liabilities += balance;
      if (pub.group === "mortgage") mortgageDebt += balance;
    } else {
      groups[pub.group] += balance;
    }
  }

  // Legacy fallback: a real estate value saved in settings when no real estate account exists.
  const settingsRealEstate = realEstateAccountCount === 0 ? Number(settings.real_estate_value || 0) : 0;
  if (settingsRealEstate) groups.real_estate += settingsRealEstate;

  const manualItems = manualRows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    category: row.category,
    value: round2(row.value),
    notes: row.notes || "",
    updated_at: row.updated_at,
    group: MANUAL_GROUP[row.category] || (row.kind === "liability" ? "other_debt" : "other_assets"),
  }));

  for (const item of manualItems) {
    const value = Number(item.value || 0);
    if (item.kind === "liability") {
      liabilities += value;
      if (item.category === "mortgage") mortgageDebt += value;
    } else {
      groups[item.group in groups ? item.group : "other_assets"] += value;
    }
  }

  const totalAssets = Object.values(groups).reduce((sum, value) => sum + value, 0);
  const totalLiabilities = liabilities;
  const investable = groups.cash + groups.investments;
  const propertyAssets = groups.real_estate + groups.rental_properties;
  const illiquid = propertyAssets + groups.vehicles + groups.other_assets;
  // Home equity and land: non-rental real estate/land only, minus mortgages (rentals excluded).
  const hasHomeOrLand = groups.real_estate !== 0 || mortgageDebt !== 0;
  const allocation = ALLOCATION_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    value: round2(groups[group.key]),
    percent: totalAssets > 0 ? round2((groups[group.key] / totalAssets) * 100) : 0,
  }));

  return {
    totalNetWorth: round2(totalAssets - totalLiabilities),
    totalAssets: round2(totalAssets),
    totalLiabilities: round2(totalLiabilities),
    investableNetWorth: round2(investable),
    stockMarketValue: round2(groups.investments),
    rentalPropertiesValue: round2(groups.rental_properties),
    liquidAssets: round2(investable),
    illiquidAssets: round2(illiquid),
    homeEquity: hasHomeOrLand ? round2(groups.real_estate - mortgageDebt) : null,
    mortgageDebt: round2(mortgageDebt),
    debtToAssetRatio: totalAssets > 0 ? round2((totalLiabilities / totalAssets) * 100) : 0,
    breakdown: {
      cash: round2(groups.cash),
      investments: round2(groups.investments),
      realEstate: round2(propertyAssets),
      homeRealEstate: round2(groups.real_estate),
      rentalProperties: round2(groups.rental_properties),
      stockMarket: round2(groups.investments),
      vehicles: round2(groups.vehicles),
      otherAssets: round2(groups.other_assets),
      settingsRealEstate: round2(settingsRealEstate),
    },
    allocation,
    includedAccounts,
    excludedAccounts,
    manualItems,
  };
}

export function recordSnapshot(db, userId, summary = computeNetWorth(db, userId), date = todayLocalDate()) {
  db.prepare(`
    INSERT INTO net_worth_snapshots (user_id, snapshot_date, total_assets, total_liabilities, net_worth, investable_net_worth, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, snapshot_date) DO UPDATE SET
      total_assets = excluded.total_assets,
      total_liabilities = excluded.total_liabilities,
      net_worth = excluded.net_worth,
      investable_net_worth = excluded.investable_net_worth
  `).run(userId, date, summary.totalAssets, summary.totalLiabilities, summary.totalNetWorth, summary.investableNetWorth, new Date().toISOString());
}

export function snapshotHistory(db, userId) {
  const rows = db.prepare(`
    SELECT snapshot_date, total_assets, total_liabilities, net_worth, investable_net_worth
    FROM net_worth_snapshots WHERE user_id = ? ORDER BY snapshot_date ASC
  `).all(userId);
  const latest = rows[rows.length - 1] || null;
  const previous = rows.length >= 2 ? rows[rows.length - 2] : null;
  let change = null;
  if (latest && previous) {
    const amount = round2(latest.net_worth - previous.net_worth);
    change = {
      amount,
      percent: previous.net_worth !== 0 ? round2((amount / Math.abs(previous.net_worth)) * 100) : null,
      since: previous.snapshot_date,
    };
  }
  return { snapshots: rows, change, snapshotCount: rows.length };
}
