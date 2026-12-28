export const EXPENSE_GROUPS = ["essential", "discretionary", "savings"];

// Stock categories seeded for every NEW sign-up and every new Demo Workspace.
// Existing users' categories live in the database and are never rewritten by these seeds.
export const STOCK_EXPENSE_CATEGORIES = [
  { name: "Housing / Mortgage", group: "essential", icon: "🏠", color: "#1d4ed8", budget: 0 },
  { name: "Utilities", group: "essential", icon: "💡", color: "#ca8a04", budget: 0 },
  { name: "Groceries", group: "essential", icon: "🛒", color: "#059669", budget: 0 },
  { name: "Gas & Fuel", group: "essential", icon: "⛽", color: "#ea580c", budget: 0 },
  { name: "Auto Maintenance", group: "essential", icon: "🔧", color: "#475569", budget: 0 },
  { name: "Phone", group: "essential", icon: "📱", color: "#4f46e5", budget: 0 },
  { name: "Internet", group: "essential", icon: "📶", color: "#4338ca", budget: 0 },
  { name: "Health & Medical", group: "essential", icon: "🩺", color: "#e11d48", budget: 0 },
  { name: "Auto Insurance", group: "essential", icon: "🚗", color: "#0369a1", budget: 0 },
  { name: "Life Insurance", group: "essential", icon: "🛡️", color: "#334155", budget: 0 },
  { name: "Taxes", group: "essential", icon: "🧾", color: "#7c3aed", budget: 0 },
  { name: "Debt Payments", group: "essential", icon: "💳", color: "#be185d", budget: 0 },
  { name: "Dining Out", group: "discretionary", icon: "🍽️", color: "#f97316", budget: 0 },
  { name: "Shopping & Clothing", group: "discretionary", icon: "👕", color: "#8b5cf6", budget: 0 },
  { name: "Subscriptions", group: "discretionary", icon: "📺", color: "#7c3aed", budget: 0 },
  { name: "Entertainment", group: "discretionary", icon: "🎬", color: "#2563eb", budget: 0 },
  { name: "Gym & Fitness", group: "discretionary", icon: "🏋️", color: "#16a34a", budget: 0 },
  { name: "Personal Care", group: "discretionary", icon: "💇", color: "#d946ef", budget: 0 },
  { name: "Travel & Vacations", group: "discretionary", icon: "✈️", color: "#0891b2", budget: 0 },
  { name: "Gifts & Giving", group: "discretionary", icon: "🎁", color: "#0d9488", budget: 0 },
  { name: "Fun Money", group: "discretionary", icon: "✨", color: "#6366f1", budget: 0 },
  { name: "Miscellaneous", group: "discretionary", icon: "📦", color: "#64748b", budget: 0 },
  { name: "Emergency Fund", group: "savings", icon: "🛟", color: "#047857", budget: 0 },
  { name: "Retirement (IRA / 401k)", group: "savings", icon: "🌱", color: "#065f46", budget: 0 },
  { name: "Investing", group: "savings", icon: "📈", color: "#0e7490", budget: 0 },
  { name: "Savings Goals", group: "savings", icon: "🎯", color: "#1e40af", budget: 0 },
];

export const STOCK_INCOME_CATEGORIES = [
  { name: "Primary Paycheck", icon: "💼", color: "#047857" },
  { name: "Secondary Paycheck", icon: "💼", color: "#0f766e" },
  { name: "Side / Rental Income", icon: "🏘️", color: "#0369a1" },
  { name: "Tax Refund", icon: "💵", color: "#059669" },
  { name: "Reimbursements", icon: "↩️", color: "#0d9488" },
  { name: "Other Income", icon: "🎉", color: "#7c3aed" },
];

// Backwards-compatible aliases: every preset now resolves to the stock set.
export const DEFAULT_EXPENSE_CATEGORIES = STOCK_EXPENSE_CATEGORIES;
export const DEFAULT_INCOME_CATEGORIES = STOCK_INCOME_CATEGORIES;
export const GENERIC_EXPENSE_CATEGORIES = STOCK_EXPENSE_CATEGORIES;
export const GENERIC_INCOME_CATEGORIES = STOCK_INCOME_CATEGORIES;

export const ICON_CHOICES = [
  "🙏", "🏠", "💧", "⚡", "🔥", "🔧", "🛒", "📱", "💊", "🩺", "🛡️", "🚗", "📶", "🧾", "💌",
  "🎁", "🏋️", "🍼", "🍽️", "👕", "✨", "🎯", "💇", "📺", "🎬", "✈️", "👨‍👩‍👧", "📦", "🎄", "🎂",
  "🌱", "📈", "🚙", "🏡", "💼", "💵", "🏘️", "🎉", "🤝", "•", "💡", "🚌", "🛍️", "🛟", "💹", "⛽", "💳",
];

export const COLOR_CHOICES = [
  "#0f766e", "#047857", "#059669", "#1d4ed8", "#4338ca", "#4f46e5", "#7c3aed",
  "#db2777", "#e11d48", "#ea580c", "#ca8a04", "#0891b2", "#475569", "#334155",
];
