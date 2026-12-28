export const SWR_OPTIONS = [0.03, 0.035, 0.04, 0.045];

export function realReturn(nominalReturn, inflationRate) {
  const nominal = Number(nominalReturn) || 0;
  const inflation = Number(inflationRate) || 0;
  return (1 + nominal) / (1 + inflation) - 1;
}

export function annualLifestyle({
  annualSpendingToday,
  lifestyleMultiplier = 1,
  yearIndex = 0,
  currentYear,
  mortgagePayoffYear = null,
  mortgageMonthlyPayment = 0,
}) {
  const base = Math.max(0, Number(annualSpendingToday) || 0) * (Number(lifestyleMultiplier) || 1);
  const payoffYear = mortgagePayoffYear == null || mortgagePayoffYear === "" ? null : Number(mortgagePayoffYear);
  const payment = Math.max(0, Number(mortgageMonthlyPayment) || 0);
  const year = Number(currentYear) + Number(yearIndex);
  const mortgageGone = payoffYear != null && Number.isFinite(payoffYear) && year >= payoffYear;
  const reduction = mortgageGone ? payment * 12 : 0;
  return Math.max(0, base - reduction);
}

export function workOptionalTarget({
  annualSpendingToday,
  lifestyleMultiplier = 1,
  retirementTaxRate = 0,
  swr,
  mortgagePayoffYear = null,
  mortgageMonthlyPayment = 0,
  currentYear,
  yearIndex = 0,
}) {
  const lifestyle = annualLifestyle({
    annualSpendingToday,
    lifestyleMultiplier,
    yearIndex,
    currentYear,
    mortgagePayoffYear,
    mortgageMonthlyPayment,
  });
  const tax = Math.min(0.9, Math.max(0, Number(retirementTaxRate) || 0));
  const grossNeed = tax >= 1 ? lifestyle : lifestyle / (1 - tax);
  const rate = Number(swr) || 0.04;
  return {
    lifestyle,
    grossNeed,
    target: rate > 0 ? grossNeed / rate : Infinity,
  };
}

export function projectRetirement(input) {
  const currentAge = Math.max(0, Number(input.currentAge) || 0);
  const currentYear = Number(input.currentYear) || new Date().getFullYear();
  const horizonYears = Math.min(80, Math.max(1, Number(input.horizonYears) || 50));
  const start = Math.max(0, Number(input.investableNetWorth) || 0);
  const savings = Number(input.annualSavings) || 0;
  const growth = realReturn(input.expectedNominalReturn ?? 0.10, input.inflationRate ?? 0.03);
  const swr = Number(input.swr) || 0.04;

  const points = [];
  let balance = start;
  let crossover = null;

  for (let yearIndex = 0; yearIndex <= horizonYears; yearIndex += 1) {
    const targetInfo = workOptionalTarget({
      annualSpendingToday: input.annualSpendingToday,
      lifestyleMultiplier: input.lifestyleMultiplier,
      retirementTaxRate: input.retirementTaxRate,
      swr,
      mortgagePayoffYear: input.mortgagePayoffYear,
      mortgageMonthlyPayment: input.mortgageMonthlyPayment,
      currentYear,
      yearIndex,
    });
    const age = currentAge + yearIndex;
    const year = currentYear + yearIndex;
    points.push({
      yearIndex,
      year,
      age,
      investable: balance,
      target: targetInfo.target,
      lifestyle: targetInfo.lifestyle,
    });
    if (!crossover && balance >= targetInfo.target && Number.isFinite(targetInfo.target)) {
      crossover = { yearIndex, year, age, investable: balance, target: targetInfo.target };
    }
    balance = balance * (1 + growth) + savings;
  }

  const scenarios = SWR_OPTIONS.map((rate) => {
    let bal = start;
    let hit = null;
    let targetNow = null;
    for (let yearIndex = 0; yearIndex <= horizonYears; yearIndex += 1) {
      const info = workOptionalTarget({
        annualSpendingToday: input.annualSpendingToday,
        lifestyleMultiplier: input.lifestyleMultiplier,
        retirementTaxRate: input.retirementTaxRate,
        swr: rate,
        mortgagePayoffYear: input.mortgagePayoffYear,
        mortgageMonthlyPayment: input.mortgageMonthlyPayment,
        currentYear,
        yearIndex,
      });
      if (yearIndex === 0) targetNow = info;
      if (!hit && bal >= info.target && Number.isFinite(info.target)) {
        hit = { year: currentYear + yearIndex, age: currentAge + yearIndex, yearIndex };
      }
      bal = bal * (1 + growth) + savings;
    }
    return {
      swr: rate,
      target: targetNow.target,
      lifestyle: targetNow.lifestyle,
      grossNeed: targetNow.grossNeed,
      crossover: hit,
      alreadyThere: start >= targetNow.target,
    };
  });

  return {
    realReturn: growth,
    swr,
    points,
    crossover,
    scenarios,
    currentTarget: scenarios.find((row) => row.swr === swr) || scenarios[2],
  };
}

// Stock Market + Rental Properties projection (today's dollars).
// - Stock market compounds at the real stock return and receives annual savings.
// - Rental property value compounds at real appreciation (property increase - inflation).
// - Sustainable pre-tax income in year t = stock(t) * SWR + rental(t) * rental return rate.
// - Retire Early = first year where after-tax income >= target lifestyle spending.
export function projectStockAndRentals(input) {
  const currentAge = Math.max(0, Number(input.currentAge) || 0);
  const currentYear = Number(input.currentYear) || new Date().getFullYear();
  const horizonYears = Math.min(80, Math.max(1, Number(input.horizonYears) || 50));
  const stockStart = Math.max(0, Number(input.stockMarketValue) || 0);
  const rentalStart = Math.max(0, Number(input.rentalPropertiesValue) || 0);
  const savings = Number(input.annualSavings) || 0;
  const inflation = Number(input.inflationRate ?? 0.03) || 0;
  const stockGrowth = realReturn(input.expectedNominalReturn ?? 0.10, inflation);
  const rentalGrowth = realReturn(input.propertyIncrease ?? 0.03, inflation);
  const rentalYield = Math.max(0, Number(input.rentalReturnRate ?? 0.065) || 0);
  const tax = Math.min(0.9, Math.max(0, Number(input.retirementTaxRate) || 0));
  const swr = Number(input.swr) || 0.04;

  const lifestyleArgs = {
    annualSpendingToday: input.annualSpendingToday,
    lifestyleMultiplier: input.lifestyleMultiplier,
    mortgagePayoffYear: input.mortgagePayoffYear,
    mortgageMonthlyPayment: input.mortgageMonthlyPayment,
    currentYear,
  };

  function simulate(rate, collect) {
    const points = [];
    let stock = stockStart;
    let rental = rentalStart;
    let crossover = null;
    for (let yearIndex = 0; yearIndex <= horizonYears; yearIndex += 1) {
      const lifestyle = annualLifestyle({ ...lifestyleArgs, yearIndex });
      const stockIncome = stock * rate;
      const rentalIncome = rental * rentalYield;
      const grossIncome = stockIncome + rentalIncome;
      const afterTaxIncome = grossIncome * (1 - tax);
      const total = stock + rental;
      const reached = afterTaxIncome >= lifestyle;
      const year = currentYear + yearIndex;
      const age = currentAge + yearIndex;
      if (collect) {
        // Asset level that would be needed at this year's mix to cover spending.
        const target = afterTaxIncome > 0
          ? total * (lifestyle / afterTaxIncome)
          : (rate > 0 ? (lifestyle / (1 - tax)) / rate : total);
        points.push({
          yearIndex, year, age,
          stock, rental,
          investable: total,
          stockIncome, rentalIncome, grossIncome, afterTaxIncome,
          lifestyle,
          target: Number.isFinite(target) ? target : total,
        });
      }
      if (!crossover && reached) {
        crossover = { yearIndex, year, age, stock, rental, investable: total, stockIncome, rentalIncome, grossIncome, afterTaxIncome, lifestyle };
      }
      stock = stock * (1 + stockGrowth) + savings;
      rental = rental * (1 + rentalGrowth);
    }
    return { points, crossover };
  }

  const main = simulate(swr, true);
  const scenarios = SWR_OPTIONS.map((rate) => {
    const { crossover } = simulate(rate, false);
    const info = workOptionalTarget({
      ...lifestyleArgs,
      retirementTaxRate: tax,
      swr: rate,
      yearIndex: 0,
    });
    const startAfterTax = (stockStart * rate + rentalStart * rentalYield) * (1 - tax);
    return {
      swr: rate,
      target: info.target,
      lifestyle: info.lifestyle,
      grossNeed: info.grossNeed,
      crossover,
      alreadyThere: startAfterTax >= info.lifestyle,
    };
  });

  return {
    realReturn: stockGrowth,
    realRentalAppreciation: rentalGrowth,
    rentalReturnRate: rentalYield,
    swr,
    points: main.points,
    crossover: main.crossover,
    scenarios,
    currentTarget: scenarios.find((row) => row.swr === swr) || scenarios[2],
    currentIncome: main.points[0] ? {
      stockIncome: main.points[0].stockIncome,
      rentalIncome: main.points[0].rentalIncome,
      afterTaxIncome: main.points[0].afterTaxIncome,
      lifestyle: main.points[0].lifestyle,
    } : null,
  };
}

// Progress toward the Retire Early target (today's dollars).
// Target assets today = the asset level that produces the desired annual income
// at today's stock/rental mix. Progress = current income-producing assets / target.
export function retireEarlyProgress(projection, { now = new Date(), horizonYears = 50 } = {}) {
  const points = projection.points || [];
  const first = points[0];
  if (!first) return null;
  const current = first.investable;
  const target = first.target;
  const ratio = target > 0 ? current / target : (first.afterTaxIncome >= first.lifestyle ? 1 : 0);
  const percent = Math.max(0, ratio * 100);
  const reached = first.afterTaxIncome >= first.lifestyle || (target > 0 && current >= target);
  const remaining = reached ? 0 : Math.max(0, target - current);

  let projected = null;
  const cross = projection.crossover;
  if (reached) {
    projected = { reachedNow: true };
  } else if (cross && cross.yearIndex > 0) {
    const prev = points[cross.yearIndex - 1];
    const curr = points[cross.yearIndex];
    const gapPrev = prev.lifestyle - prev.afterTaxIncome;
    const gapCurr = curr.lifestyle - curr.afterTaxIncome;
    const denom = gapPrev - gapCurr;
    let fraction = denom > 0 ? gapPrev / denom : 1;
    fraction = Math.min(1, Math.max(0, fraction));
    const yearsFromNow = cross.yearIndex - 1 + fraction;
    const monthsFromNow = Math.max(1, Math.ceil(yearsFromNow * 12 - 1e-9));
    const date = new Date(now.getFullYear(), now.getMonth() + monthsFromNow, 1);
    projected = {
      reachedNow: false,
      month: date.getMonth() + 1,
      year: date.getFullYear(),
      label: date.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
      yearsFromNow: Math.round(yearsFromNow * 10) / 10,
      age: Math.round((cross.age - 1 + fraction) * 10) / 10,
    };
  } else if (cross) {
    projected = { reachedNow: true };
  }

  return {
    current,
    target,
    currentIncomeAfterTax: first.afterTaxIncome,
    targetAnnualIncome: first.lifestyle,
    percent: Math.round(percent * 10) / 10,
    percentCapped: Math.min(100, Math.round(percent * 10) / 10),
    remaining,
    reached,
    projected,
    beyondHorizon: !reached && !cross,
    horizonYears,
  };
}
