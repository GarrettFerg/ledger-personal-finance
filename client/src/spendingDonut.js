// Math for the Spending donut card (Actual / Planned / Spent / Remaining across 4 buckets).
// Buckets: Income (light green), Savings (light blue), Essentials (light purple), Discretionary (light orange).

export const DONUT_BUCKETS = [
  { key: "income", label: "Income", color: "#86efac", text: "#15803d", pill: "#dcfce7" },
  { key: "savings", label: "Savings", color: "#7dd3fc", text: "#0369a1", pill: "#e0f2fe" },
  { key: "essentials", label: "Essentials", color: "#c4b5fd", text: "#6d28d9", pill: "#ede9fe" },
  { key: "discretionary", label: "Discretionary", color: "#fdba74", text: "#c2410c", pill: "#ffedd5" },
];

export const DONUT_MODES = [
  { key: "actual", label: "Actual", center: "Income" },
  { key: "planned", label: "Planned", center: "Income" },
  { key: "spent", label: "Spent", center: "Spent" },
  { key: "remaining", label: "Remaining", center: "Remaining" },
];

// Default tab before the user taps one: Actual when budget targets are hidden, Planned when they are shown.
export function defaultDonutMode(showTargets) {
  return showTargets ? "planned" : "actual";
}

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

export function buildDonutBuckets(donut) {
  const d = donut || {};
  const incomeActual = num(d.income?.actual);
  const incomeTarget = num(d.income?.target);
  // Planned income uses income targets when any are set; otherwise falls back to actual income.
  const incomePlanned = incomeTarget > 0 ? incomeTarget : incomeActual;

  const essPlanned = num(d.essentials?.planned);
  const essSpent = num(d.essentials?.spent);
  const discPlanned = num(d.discretionary?.planned);
  const discSpent = num(d.discretionary?.spent);

  // Savings-category spending as recorded (never replaced by the surplus fallback).
  const savSpentRaw = num(d.savings?.spent);
  let savPlanned = num(d.savings?.planned);
  let savSpent = savSpentRaw;
  // No explicit savings categories: use the savings surplus (income left after essentials + discretionary).
  if (!num(d.savings?.categoryCount)) {
    savPlanned = Math.max(0, incomePlanned - essPlanned - discPlanned);
    savSpent = Math.max(0, incomeActual - essSpent - discSpent);
  }

  // Actual tab mirrors Income vs Expenses: Total Expenses there sums every expense category
  // (essentials + discretionary incl. uncategorized + savings categories), and
  // Implied Total Savings = Total Income - Total Expenses. Can be negative.
  const impliedSavings = incomeActual - essSpent - discSpent - savSpentRaw;

  const rows = [
    { key: "income", actual: incomeActual, planned: incomePlanned, spent: incomeActual, remaining: incomePlanned - incomeActual },
    { key: "savings", actual: impliedSavings, planned: savPlanned, spent: savSpent, remaining: savPlanned - savSpent },
    { key: "essentials", actual: essSpent, planned: essPlanned, spent: essSpent, remaining: essPlanned - essSpent },
    { key: "discretionary", actual: discSpent, planned: discPlanned, spent: discSpent, remaining: discPlanned - discSpent },
  ];
  return rows.map((row) => ({ ...row, ...DONUT_BUCKETS.find((b) => b.key === row.key) }));
}

export function donutView(rows, mode) {
  const incomeRow = rows.find((row) => row.key === "income") || { planned: 0, spent: 0, actual: 0 };
  const outflow = rows.filter((row) => row.key !== "income");
  const outflowSpent = outflow.reduce((sum, row) => sum + row.spent, 0);
  let center;
  if (mode === "actual") center = incomeRow.spent;
  else if (mode === "planned") center = incomeRow.planned;
  else if (mode === "spent") center = outflowSpent;
  else center = incomeRow.planned - outflowSpent;

  // Percentages are shares of income for the view (actual/spent: actual income, planned/remaining: planned income).
  // When that income is $0, fall back to the sum of positive row values so nothing shows NaN/Infinity.
  let base = mode === "spent" || mode === "actual" ? incomeRow.spent : incomeRow.planned;
  if (!(base > 0)) base = rows.reduce((sum, row) => sum + Math.max(0, num(row[mode])), 0);

  const items = rows.map((row) => {
    const value = num(row[mode]);
    const pct = base > 0 ? Math.round((value / base) * 100) : 0;
    return { ...row, value, pct: Number.isFinite(pct) ? pct : 0 };
  });
  const sliceTotal = items.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  const slices = items
    .filter((item) => item.value > 0)
    .map((item) => ({ key: item.key, color: item.color, share: sliceTotal > 0 ? item.value / sliceTotal : 0 }));
  return { center: num(center), items, slices };
}
