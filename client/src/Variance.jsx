import { useEffect, useRef, useState } from "react";
import { api, money, moneyExact } from "./api.js";

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function presetRange(preset) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  if (preset === "last") {
    return { start: iso(new Date(y, m - 1, 1)), end: iso(new Date(y, m, 0)) };
  }
  if (preset === "ytd") {
    return { start: `${y}-01-01`, end: iso(now) };
  }
  return { start: iso(new Date(y, m, 1)), end: iso(new Date(y, m + 1, 0)) };
}

function fmtMoney(value) {
  return money(Math.round(Number(value) || 0));
}

function fmtPct(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

// Expense variance: under target (negative) is good → green in parentheses. Over target → red with +.
// Income/savings variance: at or above target is good → green with +. Below target → red in parentheses.
function VarianceCell({ dollars, pct, kind }) {
  const d = Math.round(Number(dollars) || 0);
  if (d === 0) return <span className="muted">—</span>;
  const good = kind === "expense" ? d < 0 : d > 0;
  const text = d < 0 ? `(${money(Math.abs(d))})` : `+${money(d)}`;
  return (
    <span className={`var-cell ${good ? "var-good" : "var-bad"}`}>
      <span>{text}</span>
      {pct != null && Number.isFinite(pct) && <small>{Math.round(pct)}%</small>}
    </span>
  );
}

function TargetInput({ row, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.monthlyTarget || 0);
  if (!row.id) return <span>{row.target > 0 ? fmtMoney(row.target) : "—"}</span>;
  if (!editing) {
    return (
      <button className="target-btn" onClick={(event) => { event.stopPropagation(); setValue(row.monthlyTarget || 0); setEditing(true); }} aria-label={`Edit monthly target for ${row.name}`}>
        {row.target > 0 ? fmtMoney(row.target) : <span className="muted">Set</span>}
      </button>
    );
  }
  return (
    <input
      className="inline-budget target-input"
      type="number"
      inputMode="decimal"
      autoFocus
      value={value}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={async () => {
        setEditing(false);
        if (Number(value) !== Number(row.monthlyTarget || 0)) {
          await api(`/api/categories/${row.id}`, { method: "PATCH", body: { monthly_budget: Number(value) || 0 } });
          await onSaved();
        }
      }}
      aria-label={`Monthly target for ${row.name}`}
    />
  );
}

function shareText(row) {
  if (!row.actual || !row.sharePct) return "—";
  return `${row.sharePct.toFixed(1)}%`;
}

function VarianceTable({ title, rows, kind, totals, totalLabel, openKey, setOpenKey, onPick, onSaved, showTargets = true }) {
  return (
    <section className="card variance-card">
      <h2>{title}</h2>
      <div className="var-scroll">
      <div className={`var-table ${showTargets ? "var-table-5" : "var-table-3"}`} role="table">
        <div className="var-row var-head" role="row">
          <span>Category</span><span>Actual</span><span>{kind === "income" ? "% Income" : "% Spend"}</span>{showTargets && <><span>Target</span><span>Variance</span></>}
        </div>
        {rows.map((row) => {
          const key = `${kind}-${row.id}`;
          const expanded = openKey === key;
          return (
            <div key={key} className="var-group">
              <button className={`var-row var-body ${expanded ? "open" : ""}`} onClick={() => setOpenKey(expanded ? null : key)} aria-expanded={expanded}>
                <span className="var-name"><span className="var-icon">{row.icon}</span>{row.name}{row.count > 0 && <small className="muted"> · {row.count}</small>}</span>
                <span className={kind === "income" ? "amt-income" : "amt-expense"}>{row.actual ? fmtMoney(row.actual) : "—"}</span>
                <span className="var-share">{shareText(row)}</span>
                 {showTargets && <><span onClick={(event) => event.stopPropagation()}><TargetInput row={row} onSaved={onSaved} /></span>
                <VarianceCell dollars={row.varianceDollar} pct={row.target > 0 ? row.variancePct : null} kind={kind} /></>}
              </button>
              {expanded && (
                <div className="var-txs">
                  {row.transactions.length === 0 && <div className="muted small">No transactions in this category for this date range.</div>}
                  {row.transactions.map((tx) => (
                    <div className="tx" key={tx.id}>
                      <div>
                        <div className="cat-name">{tx.merchant_name || tx.name}</div>
                        <div className="muted small">{tx.date}</div>
                        {tx.amount_overridden ? <div className="muted small edited-note">edited (orig {moneyExact(Math.abs(tx.original_amount ?? 0))})</div> : null}
                      </div>
                      <div className="tx-actions">
                        <button className={`amount amount-tap ${tx.amount < 0 ? "amt-income" : "amt-expense"}`} onClick={() => onPick(tx)} aria-label="Edit amount or category">{tx.amount < 0 ? `+${moneyExact(Math.abs(tx.amount))}` : moneyExact(tx.amount)}</button>
                        {row.id ? <button className="cat-pill" onClick={() => onPick(tx)}>{row.name}</button> : <button className="cat-pill" onClick={() => onPick(tx)}>Choose category</button>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div className="var-row var-total">
          <span>{totalLabel}</span>
          <span className={kind === "income" ? "amt-income" : "amt-expense"}>{fmtMoney(totals.actual)}</span>
          <span className="var-share">{totals.actual > 0 ? "100%" : "—"}</span>
          {showTargets && <><span>{totals.target ? fmtMoney(totals.target) : "—"}</span>
          <VarianceCell dollars={totals.varianceDollar} pct={totals.target > 0 ? totals.variancePct : null} kind={kind} /></>}
        </div>
      </div>
      </div>
      <p className="muted small" style={{ marginTop: 8 }}>{showTargets ? "Tap a category to see its transactions. Tap a target to edit its monthly amount." : "Tap a category to see its transactions."}</p>
    </section>
  );
}

export default function IncomeVsExpenses({ categories, CategorySheet, showTargets = true }) {
  const initial = presetRange("month");
  const [preset, setPreset] = useState("month");
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [openKey, setOpenKey] = useState(null);
  const [picker, setPicker] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  function showToast(next) {
    clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), 9000);
  }
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  async function load() {
    try {
      const next = await api(`/api/variance?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
      setData(next);
      setError("");
    } catch (err) { setError(err.message); }
  }

  useEffect(() => { load(); }, [start, end]);

  function choosePreset(next) {
    const range = presetRange(next);
    setPreset(next);
    setStart(range.start);
    setEnd(range.end);
  }

  async function ignoreTx(tx) {
    try {
      await api(`/api/transactions/${tx.id}/ignore`, { method: "POST", body: { ignored: true } });
      await load();
      showToast({ id: tx.id, merchant: tx.merchant_name || tx.name, always: false, ruleId: null, affectedIds: [] });
    } catch (err) { setError(err.message); }
  }

  async function alwaysIgnore() {
    if (!toast) return;
    try {
      const result = await api(`/api/transactions/${toast.id}/ignore`, {
        method: "POST",
        body: { ignored: true, alwaysIgnoreMerchant: true, applyToExisting: true },
      });
      await load();
      showToast({ ...toast, always: true, ruleId: result.ruleId, affectedIds: result.affectedIds || [] });
    } catch (err) { setError(err.message); }
  }

  async function undoIgnore() {
    if (!toast) return;
    try {
      if (toast.always) {
        await api("/api/transactions/ignore/undo", { method: "POST", body: { ids: [toast.id, ...toast.affectedIds], ruleId: toast.ruleId } });
      } else {
        await api(`/api/transactions/${toast.id}/ignore`, { method: "POST", body: { ignored: false } });
      }
      clearTimeout(toastTimer.current);
      setToast(null);
      await load();
    } catch (err) { setError(err.message); }
  }

  const summary = data?.summary;

  return (
    <>
      <section className="card variance-period">
        <div className="pills">
          {[["month", "This Month"], ["last", "Last Month"], ["ytd", "YTD"]].map(([key, label]) => (
            <button key={key} className={`pill ${preset === key ? "active" : ""}`} onClick={() => choosePreset(key)}>{label}</button>
          ))}
          {data && <span className="chip implied-chip">Implied: {Number(data.impliedMonths).toFixed(1)} mo</span>}
        </div>
        <div className="date-range">
          <label className="field"><span>Start</span><input type="date" value={start} onChange={(e) => { if (e.target.value) { setPreset("custom"); setStart(e.target.value); } }} /></label>
          <label className="field"><span>End</span><input type="date" value={end} onChange={(e) => { if (e.target.value) { setPreset("custom"); setEnd(e.target.value); } }} /></label>
        </div>
      </section>

      {error && <div className="banner">{error}</div>}
      {!data && !error && <div className="card">Loading income vs expenses…</div>}

      {summary && (
        <section className="card variance-card">
          <h2>Summary</h2>
          <div className="var-table">
            <div className="var-row var-head"><span></span><span>Actual</span>{showTargets && <><span>Target</span><span>Variance</span></>}</div>
            <div className={`var-row ${showTargets ? "" : "var-row-actual"}`}>
              <span>Total Income</span>
              <span className="amt-income">{fmtMoney(summary.totalIncome.actual)}</span>
              {showTargets && <><span>{fmtMoney(summary.totalIncome.target)}</span>
              <VarianceCell dollars={summary.totalIncome.varianceDollar} pct={summary.totalIncome.target > 0 ? summary.totalIncome.variancePct : null} kind="income" /></>}
            </div>
            <div className={`var-row ${showTargets ? "" : "var-row-actual"}`}>
              <span>Total Expenses</span>
              <span className="amt-expense">{fmtMoney(summary.totalExpenses.actual)}</span>
              {showTargets && <><span>{fmtMoney(summary.totalExpenses.target)}</span>
              <VarianceCell dollars={summary.totalExpenses.varianceDollar} pct={summary.totalExpenses.target > 0 ? summary.totalExpenses.variancePct : null} kind="expense" /></>}
            </div>
            <div className={`var-row ${showTargets ? "" : "var-row-actual"}`}>
              <span>Implied Total Savings</span>
              <span>{fmtMoney(summary.impliedSavings.actual)}</span>
              {showTargets && <><span>{fmtMoney(summary.impliedSavings.target)}</span>
              <VarianceCell dollars={summary.impliedSavings.varianceDollar} pct={summary.impliedSavings.target > 0 ? summary.impliedSavings.variancePct : null} kind="income" /></>}
            </div>
            <div className={`var-row ${showTargets ? "" : "var-row-actual"}`}>
              <span>Implied Savings Rate</span>
              <span>{fmtPct(summary.savingsRate.actual)}</span>
              {showTargets && <><span>{fmtPct(summary.savingsRate.target)}</span>
              <span className="muted">—</span></>}
            </div>
          </div>
        </section>
      )}

      {data && (
        <VarianceTable title="Expenses by Category" rows={data.expenses} kind="expense" totals={summary.totalExpenses} totalLabel="Total Expenses" openKey={openKey} setOpenKey={setOpenKey} onPick={setPicker} onSaved={load} showTargets={showTargets} />
      )}
      {data && (
        <VarianceTable title="Income by Category" rows={data.income} kind="income" totals={summary.totalIncome} totalLabel="Total Income" openKey={openKey} setOpenKey={setOpenKey} onPick={setPicker} onSaved={load} showTargets={showTargets} />
      )}

      {toast && (
        <div className="ignore-toast" role="status">
          <span className="ignore-toast-text">{toast.always ? `Always ignoring ${toast.merchant}` : "Ignored from budget"}</span>
          {!toast.always && (
            <button className="toast-action" onClick={alwaysIgnore}>Always ignore {toast.merchant}</button>
          )}
          <button className="toast-action" onClick={undoIgnore}>Undo</button>
        </div>
      )}

      {picker && (
        <CategorySheet
          tx={picker}
          categories={categories.filter((category) => category.kind === (picker.amount < 0 || picker.category_kind === "income" ? "income" : "expense"))}
          onClose={() => setPicker(null)}
          onSaved={async () => { setPicker(null); await load(); }}
          onIgnore={async () => { const tx = picker; setPicker(null); await ignoreTx(tx); }}
        />
      )}
    </>
  );
}
