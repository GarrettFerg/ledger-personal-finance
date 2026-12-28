import { useEffect, useState } from "react";
import { api, money } from "./api.js";

const ALLOC_COLORS = {
  cash: "#0f766e",
  investments: "#4338ca",
  rental_properties: "#db2777",
  real_estate: "#d97706",
  vehicles: "#0284c7",
  other_assets: "#94a3b8",
};

const MANUAL_TYPES = [
  { id: "real_estate", label: "Real Estate / Home", kind: "asset" },
  { id: "rental_property", label: "Rental Property", kind: "asset" },
  { id: "vehicle", label: "Vehicle / Car", kind: "asset" },
  { id: "investment", label: "Investment", kind: "asset" },
  { id: "cash", label: "Cash", kind: "asset" },
  { id: "other_asset", label: "Other Asset", kind: "asset" },
  { id: "mortgage", label: "Mortgage", kind: "liability" },
  { id: "auto_loan", label: "Auto Loan", kind: "liability" },
  { id: "other_debt", label: "Manual Loan / Debt", kind: "liability" },
];

const GROUP_LABELS = {
  cash: "Checking / Savings",
  investments: "Investments",
  real_estate: "Real Estate",
  rental_properties: "Rental Property",
  vehicles: "Vehicle",
  other_assets: "Other Asset",
  mortgage: "Mortgage",
  auto_loan: "Auto Loan",
  credit_card: "Credit Card",
  other_debt: "Loan / Debt",
};

function shortDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function TrendChart({ snapshots }) {
  if (!snapshots || snapshots.length < 2) {
    return (
      <div className="nw-baseline">
        <svg viewBox="0 0 320 70" className="chart" role="img" aria-label="Net worth baseline">
          <line x1="16" y1="40" x2="304" y2="40" stroke="#cfe3dd" strokeWidth="2" strokeDasharray="4 5" />
          <circle cx="160" cy="40" r="6" fill="#0f766e" />
        </svg>
        <p className="muted small" style={{ margin: "4px 0 0", textAlign: "center" }}>
          Tracking started today — snapshots save automatically as your balances update
        </p>
      </div>
    );
  }
  const width = 640;
  const height = 200;
  const values = snapshots.map((s) => (Number.isFinite(Number(s?.net_worth)) ? Number(s.net_worth) : 0));
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.15;
  min -= pad; max += pad;
  const x = (i) => 16 + (i / (snapshots.length - 1)) * (width - 32);
  const y = (v) => height - 28 - ((v - min) / (max - min)) * (height - 48);
  const line = snapshots.map((s, i) => (i === 0 ? "M" : "L") + " " + x(i).toFixed(1) + " " + y(values[i]).toFixed(1)).join(" ");
  const area = line + " L " + x(snapshots.length - 1).toFixed(1) + " " + (height - 24) + " L " + x(0).toFixed(1) + " " + (height - 24) + " Z";
  return (
    <div>
      <svg className="chart" viewBox={"0 0 " + width + " " + height} role="img" aria-label="Net worth history">
        <path d={area} fill="#0f766e" opacity="0.1" />
        <path d={line} fill="none" stroke="#0f766e" strokeWidth="3" strokeLinejoin="round" />
        {snapshots.map((s, i) => (
          <circle key={s.snapshot_date || i} cx={x(i)} cy={y(values[i])} r={i === snapshots.length - 1 ? 5 : 3} fill="#0f766e" />
        ))}
        <text x="16" y={height - 6} fontSize="13" fill="#5d6f6a">{shortDate(snapshots[0].snapshot_date)}</text>
        <text x={width - 16} y={height - 6} fontSize="13" fill="#5d6f6a" textAnchor="end">{shortDate(snapshots[snapshots.length - 1].snapshot_date)}</text>
      </svg>
    </div>
  );
}

function AccountRow({ account, excluded, onToggle, busy }) {
  const liability = account.side === "liability";
  const subtitle = [
    account.institution_name && account.institution_name !== account.name ? account.institution_name : null,
    GROUP_LABELS[account.group] || account.asset_class,
    account.mask ? "••" + account.mask : null,
  ].filter(Boolean).join(" · ");
  return (
    <div className={"nw-row" + (excluded ? " nw-excluded" : "")}>
      <div className="nw-row-main">
        <div className="nw-row-name">{account.name}</div>
        <div className="muted small">{subtitle}</div>
        <button className="nw-link-btn" disabled={busy} onClick={() => onToggle(account, !excluded)}>
          {excluded ? "Include in net worth" : "Remove from net worth"}
        </button>
      </div>
      <strong className={liability ? "amt-expense" : "amt-income"}>
        {liability ? "−" : ""}{money(Math.abs(account.balance))}
      </strong>
    </div>
  );
}

function ManualForm({ initial, onCancel, onSave }) {
  const [name, setName] = useState(initial?.name || "");
  const [category, setCategory] = useState(initial?.category || "real_estate");
  const [value, setValue] = useState(initial ? String(initial.value) : "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const amount = Number(String(value).replace(/[$,\s]/g, ""));
    if (!name.trim()) return setError("Give it a name.");
    if (!Number.isFinite(amount) || String(value).trim() === "") return setError("Enter a current value.");
    setBusy(true);
    try {
      await onSave({ name: name.trim(), category, value: Math.abs(amount), notes: notes.trim() });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="nw-form" onSubmit={submit}>
      <label className="field"><span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Primary Home, 2022 Ford F-150" />
      </label>
      <label className="field"><span>Type</span>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {MANUAL_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
        </select>
      </label>
      <label className="field"><span>Current value ($)</span>
        <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0" />
      </label>
      <label className="field"><span>Note (optional)</span>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
      </label>
      {error && <div className="error">{error}</div>}
      <div className="nw-form-actions">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{initial ? "Save changes" : "Add"}</button>
      </div>
    </form>
  );
}

export default function NetWorthSections({ onOpenAccounts, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);

  async function load() {
    const next = await api("/api/net-worth");
    setData(next);
  }

  useEffect(() => { load().catch((err) => setError(err.message)); }, []);

  async function run(fn) {
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      if (result?.netWorth) setData(result.netWorth);
      else await load();
      onChanged?.();
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  const toggleAccount = (account, exclude) =>
    run(() => api("/api/accounts/" + account.id + "/net-worth", { method: "PATCH", body: { exclude_from_net_worth: exclude } })).catch(() => {});

  if (!data) return <section className="card">{error || "Loading net worth…"}</section>;

  const includedAccounts = Array.isArray(data.includedAccounts) ? data.includedAccounts : [];
  const excludedAccounts = Array.isArray(data.excludedAccounts) ? data.excludedAccounts : [];
  const manualItems = Array.isArray(data.manualItems) ? data.manualItems : [];
  const assets = includedAccounts.filter((a) => a.side === "asset");
  const debts = includedAccounts.filter((a) => a.side === "liability");
  const change = data.change;
  const alloc = (Array.isArray(data.allocation) ? data.allocation : []).filter((g) => g && g.value > 0);
  const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
  const debtRatio = Number(data.debtToAssetRatio);

  return (
    <>
      {error && <div className="banner">{error}</div>}

      <section className="card nw-hero">
        <div className="row-between">
          <div className="muted small" style={{ fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" }}>Total net worth</div>
          <button className="nw-link-btn" disabled={busy} onClick={() => run(() => api("/api/net-worth/snapshot", { method: "POST", body: {} })).catch(() => {})}>Refresh</button>
        </div>
        <div className={"nw-total " + (data.totalNetWorth < 0 ? "amt-expense" : "")}>{money(data.totalNetWorth)}</div>
        {change && (
          <div className={"small nw-change " + (change.amount < 0 ? "amt-expense" : "amt-income")}>
            {change.amount >= 0 ? "▲ +" : "▼ −"}{money(Math.abs(change.amount))}
            {change.percent != null ? " (" + (change.percent >= 0 ? "+" : "−") + Math.abs(Number(change.percent) || 0).toFixed(1) + "%)" : ""}
            <span className="muted"> since {shortDate(change.since)}</span>
          </div>
        )}

        <div className="nw-two">
          <div className="stat"><div className="label">Total assets</div><div className="value sm amt-income">{money(data.totalAssets)}</div></div>
          <div className="stat"><div className="label">Total liabilities</div><div className="value sm amt-expense">{money(data.totalLiabilities)}</div></div>
        </div>

        <div className="nw-pills">
          <span className="nw-pill"><span>Stock market</span><strong>{money(data.stockMarketValue)}</strong></span>
          <span className="nw-pill"><span>Rental properties</span><strong>{money(data.rentalPropertiesValue)}</strong></span>
          {data.homeEquity != null && (
            <span className="nw-pill"><span>Home equity and land</span><strong>{money(data.homeEquity)}</strong></span>
          )}
          <span className="nw-pill"><span>Debt-to-asset</span><strong>{(Number.isFinite(debtRatio) ? debtRatio : 0).toFixed(1)}%</strong></span>
        </div>

        {alloc.length > 0 && (
          <div className="nw-alloc">
            <div className="nw-alloc-bar" role="img" aria-label="Asset allocation">
              {alloc.map((g) => (
                <span key={g.key} style={{ width: g.percent + "%", background: ALLOC_COLORS[g.key] }} title={g.label} />
              ))}
            </div>
            <div className="nw-legend">
              {alloc.map((g) => (
                <span key={g.key}><i style={{ background: ALLOC_COLORS[g.key] }} />{g.label} {money(g.value)} · {Math.round(g.percent)}%</span>
              ))}
            </div>
          </div>
        )}

        <div className="nw-trend">
          <div className="row-between"><strong className="small">Net worth over time</strong><span className="muted small">{data.snapshotCount} {data.snapshotCount === 1 ? "snapshot" : "snapshots"}</span></div>
          <TrendChart snapshots={snapshots} />
        </div>
      </section>

      <section className="card">
        <div className="row-between">
          <h2 style={{ margin: 0 }}>Connected accounts</h2>
          <span className="muted small">Auto-synced</span>
        </div>
        {includedAccounts.length === 0 && (
          <p className="muted small">No accounts counted yet. Connect a bank, card, or investment account, or add a house or car below.</p>
        )}
        {assets.length > 0 && <div className="group-title" style={{ marginTop: 10 }}><span>Assets</span></div>}
        {assets.map((account) => <AccountRow key={account.id} account={account} excluded={false} onToggle={toggleAccount} busy={busy} />)}
        {debts.length > 0 && <div className="group-title" style={{ marginTop: 10 }}><span>Liabilities</span></div>}
        {debts.map((account) => <AccountRow key={account.id} account={account} excluded={false} onToggle={toggleAccount} busy={busy} />)}

        {excludedAccounts.length > 0 && (
          <div className="nw-excluded-drawer">
            <button className="nw-drawer-toggle" onClick={() => setShowExcluded((v) => !v)}>
              <span>Excluded from net worth ({excludedAccounts.length})</span>
              <span>{showExcluded ? "Hide" : "Show"}</span>
            </button>
            {showExcluded && excludedAccounts.map((account) => (
              <AccountRow key={account.id} account={account} excluded onToggle={toggleAccount} busy={busy} />
            ))}
          </div>
        )}
        <button className="nw-link-btn" style={{ marginTop: 10 }} onClick={onOpenAccounts}>+ Connect another account</button>
      </section>

      <section className="card">
        <h2>Manual assets & debts</h2>
        <p className="muted small" style={{ marginTop: -4 }}>Add your home, cars, or anything else that isn't linked.</p>
        {manualItems.length === 0 && !adding && <p className="muted small">Nothing added yet.</p>}
        {manualItems.map((item) => (
          editingId === item.id ? (
            <ManualForm
              key={item.id}
              initial={item}
              onCancel={() => setEditingId(null)}
              onSave={async (payload) => {
                await run(() => api("/api/net-worth/manual/" + item.id, { method: "PATCH", body: payload }));
                setEditingId(null);
              }}
            />
          ) : (
            <div className="nw-row" key={item.id}>
              <div className="nw-row-main">
                <div className="nw-row-name">{item.name}</div>
                <div className="muted small">{MANUAL_TYPES.find((t) => t.id === item.category)?.label || item.category}{item.notes ? " · " + item.notes : ""}</div>
                <div className="nw-inline-actions">
                  <button className="nw-link-btn" onClick={() => { setAdding(false); setEditingId(item.id); }}>Edit value</button>
                  <button className="nw-link-btn nw-danger" disabled={busy} onClick={() => {
                    if (!confirm("Delete " + item.name + " from net worth?")) return;
                    run(() => api("/api/net-worth/manual/" + item.id, { method: "DELETE" })).catch(() => {});
                  }}>Delete</button>
                </div>
              </div>
              <strong className={item.kind === "liability" ? "amt-expense" : "amt-income"}>
                {item.kind === "liability" ? "−" : ""}{money(item.value)}
              </strong>
            </div>
          )
        ))}
        {adding ? (
          <ManualForm
            onCancel={() => setAdding(false)}
            onSave={async (payload) => {
              await run(() => api("/api/net-worth/manual", { method: "POST", body: payload }));
              setAdding(false);
            }}
          />
        ) : (
          <button className="secondary big-tap" style={{ marginTop: 10 }} onClick={() => { setEditingId(null); setAdding(true); }}>+ Add house, car, or asset</button>
        )}
      </section>
    </>
  );
}
