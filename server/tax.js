// Tax year 2026 figures from IRS Rev. Proc. 2025-32 and SSA 2026 COLA notice.
export const TAX_YEAR = 2026;

export const STANDARD_DEDUCTION = {
  single: 16100,
  mfj: 32200,
};

export const BRACKETS = {
  single: [
    { upTo: 12400, rate: 0.10 },
    { upTo: 50400, rate: 0.12 },
    { upTo: 105700, rate: 0.22 },
    { upTo: 201775, rate: 0.24 },
    { upTo: 256225, rate: 0.32 },
    { upTo: 640600, rate: 0.35 },
    { upTo: Infinity, rate: 0.37 },
  ],
  mfj: [
    { upTo: 24800, rate: 0.10 },
    { upTo: 100800, rate: 0.12 },
    { upTo: 211400, rate: 0.22 },
    { upTo: 403550, rate: 0.24 },
    { upTo: 512450, rate: 0.32 },
    { upTo: 768700, rate: 0.35 },
    { upTo: Infinity, rate: 0.37 },
  ],
};

export const SS_WAGE_BASE_2026 = 184500;
export const SS_RATE = 0.062;
export const MEDICARE_RATE = 0.0145;
export const ADDL_MEDICARE_RATE = 0.009;
export const ADDL_MEDICARE_THRESHOLD = { single: 200000, mfj: 250000 };

export function federalIncomeTax(taxableIncome, filingStatus) {
  const status = filingStatus === "single" ? "single" : "mfj";
  let remaining = Math.max(0, taxableIncome);
  let lastCap = 0;
  let tax = 0;
  const slices = [];
  for (const bracket of BRACKETS[status]) {
    const width = bracket.upTo - lastCap;
    const amount = Math.min(remaining, width);
    if (amount > 0) {
      const sliceTax = amount * bracket.rate;
      tax += sliceTax;
      slices.push({ rate: bracket.rate, amount, tax: sliceTax });
      remaining -= amount;
    }
    lastCap = bracket.upTo;
    if (remaining <= 0) break;
  }
  return { tax, slices };
}

export function ficaTax(wages, filingStatus) {
  const status = filingStatus === "single" ? "single" : "mfj";
  const earned = Math.max(0, wages);
  const socialSecurity = Math.min(earned, SS_WAGE_BASE_2026) * SS_RATE;
  const medicare = earned * MEDICARE_RATE;
  const additionalMedicare = Math.max(0, earned - ADDL_MEDICARE_THRESHOLD[status]) * ADDL_MEDICARE_RATE;
  return {
    socialSecurity,
    medicare,
    additionalMedicare,
    total: socialSecurity + medicare + additionalMedicare,
    wageBase: SS_WAGE_BASE_2026,
  };
}

export function estimateTaxes({ grossAnnual, filingStatus = "mfj", stateTaxRate = 0.0425 }) {
  const status = filingStatus === "single" ? "single" : "mfj";
  const gross = Math.max(0, Number(grossAnnual) || 0);
  const deduction = STANDARD_DEDUCTION[status];
  const taxableIncome = Math.max(0, gross - deduction);
  const federal = federalIncomeTax(taxableIncome, status);
  const stateRate = Math.max(0, Number(stateTaxRate) || 0);
  const state = taxableIncome * stateRate;
  const fica = ficaTax(gross, status);
  const totalTax = federal.tax + state + fica.total;
  const netAnnual = gross - totalTax;
  return {
    taxYear: TAX_YEAR,
    filingStatus: status,
    grossAnnual: gross,
    standardDeduction: deduction,
    taxableIncome,
    federalTax: federal.tax,
    federalSlices: federal.slices,
    stateTaxRate: stateRate,
    stateTax: state,
    fica,
    totalTax,
    netAnnual,
    netMonthly: netAnnual / 12,
    effectiveRate: gross > 0 ? totalTax / gross : 0,
  };
}

export function requiredGrossForNetMonthly({ netMonthly, filingStatus = "mfj", stateTaxRate = 0.0425 }) {
  const targetNet = Math.max(0, Number(netMonthly) || 0) * 12;
  if (targetNet === 0) {
    return { ...estimateTaxes({ grossAnnual: 0, filingStatus, stateTaxRate }), targetNetMonthly: 0, targetNetAnnual: 0 };
  }
  let low = targetNet;
  let high = Math.max(targetNet * 3, targetNet + 50000);
  while (estimateTaxes({ grossAnnual: high, filingStatus, stateTaxRate }).netAnnual < targetNet) {
    high *= 1.5;
    if (high > 50_000_000) break;
  }
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    const net = estimateTaxes({ grossAnnual: mid, filingStatus, stateTaxRate }).netAnnual;
    if (net < targetNet) low = mid;
    else high = mid;
  }
  const grossAnnual = (low + high) / 2;
  return {
    ...estimateTaxes({ grossAnnual, filingStatus, stateTaxRate }),
    targetNetMonthly: targetNet / 12,
    targetNetAnnual: targetNet,
    requiredGrossAnnual: grossAnnual,
    requiredGrossMonthly: grossAnnual / 12,
  };
}
