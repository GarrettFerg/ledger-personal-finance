import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, clearSessionToken, money, moneyExact } from "./api.js";
import NetWorthSections from "./NetWorth.jsx";
import IncomeVsExpenses from "./Variance.jsx";
import SpendingDonut from "./SpendingDonut.jsx";

const TABS = [
  { id: "spending", label: "Spending", glyph: "◎" },
  { id: "variance", label: "Income vs Expenses", shortLabel: "Income vs Exp", glyph: "↕" },
  { id: "networth", label: "Net Worth", glyph: "◆" },
  { id: "accounts", label: "Accounts", glyph: "☰" },
];

const GROUP_LABEL = {
  essential: "Essential / Base",
  discretionary: "Discretionary",
  savings: "Savings / Investing",
};

function paceLabel(pace) {
  if (pace === "over") return "Over budget";
  if (pace === "watch") return "Watch";
  if (pace === "on_budget") return "On budget";
  return "On pace";
}

// Keeps one broken tab from blanking the whole app. Resets when the user switches tabs.
class TabErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.setState({ error: null });
  }
  componentDidCatch(error) {
    console.error("Tab failed to render", error);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="page">
          <section className="card">
            <h2>This tab couldn’t load</h2>
            <p className="muted small">Something went wrong showing this tab. Your data is safe. Try again, or switch to another tab.</p>
            <button className="secondary" onClick={() => this.setState({ error: null })}>Try again</button>
          </section>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [tab, setTab] = useState("spending");
  const [showTargets, setShowTargets] = useState(true);

  useEffect(() => {
    if (!user) return;
    api("/api/settings")
      .then((data) => setShowTargets((data.settings?.show_budget_targets ?? 1) !== 0))
      .catch(() => {});
  }, [user]);

  async function toggleTargets(next) {
    setShowTargets(next);
    try {
      await api("/api/settings", { method: "PATCH", body: { show_budget_targets: next } });
    } catch {
      setShowTargets(!next);
    }
  }

  const [bootError, setBootError] = useState(false);
  const [bootAttempt, setBootAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Only a real 401 from the server means "signed out". A network error (common when an
    // iPhone wakes the Home Screen app) must not drop the user on the sign-in screen.
    async function check() {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const data = await api("/api/auth/me");
          if (!cancelled) { setUser(data.user); setBootError(false); setBooting(false); }
          return;
        } catch (err) {
          if (err.status === 401) {
            if (!cancelled) { setUser(null); setBootError(false); setBooting(false); }
            return;
          }
          if (err.status && err.status < 500) break;
          await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
          if (cancelled) return;
        }
      }
      if (!cancelled) { setBootError(true); setBooting(false); }
    }
    check();
    return () => { cancelled = true; };
  }, [bootAttempt]);

  async function signOut() {
    try {
      await api("/api/auth/signout", { method: "POST" });
    } catch {
      // Even if the request fails, forget this device's saved token.
    }
    clearSessionToken();
    setUser(null);
  }

  if (booting) return <div className="auth"><div className="muted">Loading…</div></div>;
  if (bootError && !user) {
    return (
      <div className="auth">
        <div className="card auth-card">
          <h1>Ledger</h1>
          <p className="muted">Can&rsquo;t reach Ledger right now. You&rsquo;re still signed in — check your connection and try again.</p>
          <button className="primary" onClick={() => { setBooting(true); setBootError(false); setBootAttempt((n) => n + 1); }}>Try again</button>
        </div>
      </div>
    );
  }
  if (!user) return <AuthScreen onAuthed={setUser} />;

  return (
    <div className="app">
      <aside className="side-nav">
        <div className="brand" style={{ marginBottom: 18 }}>
          <div className="mark">L</div>
          <div>
            <h1>Ledger</h1>
            <p>Private finance</p>
          </div>
        </div>
        {TABS.map((item) => (
          <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)}>
            {item.label}
          </button>
        ))}
        <button style={{ marginTop: "auto" }} onClick={async () => { signOut(); }}>
          Sign out
        </button>
      </aside>
      <div>
        <header className="topbar">
          <div className="brand">
            <div className="mark">L</div>
            <div>
              <h1>{TABS.find((item) => item.id === tab)?.label}</h1>
              <p>{user.isDemo ? "Example workspace" : user.email}</p>
            </div>
          </div>
          <button className="chip" onClick={async () => { signOut(); }}>
            Sign out
          </button>
        </header>
        {user.isDemo && (
          <div className="banner">Example Data Mode — sample household numbers, not your real accounts. Connect Plaid after you create your own login.</div>
        )}
        <TabErrorBoundary resetKey={tab}>
          {tab === "spending" && <SpendingView showTargets={showTargets} onToggleTargets={toggleTargets} />}
          {tab === "variance" && <IncomeVsExpensesView showTargets={showTargets} onToggleTargets={toggleTargets} />}
          {tab === "networth" && <NetWorthView onOpenAccounts={() => setTab("accounts")} showTargets={showTargets} />}
          {tab === "accounts" && <AccountsView isDemo={user.isDemo} showTargets={showTargets} onToggleTargets={toggleTargets} />}
        </TabErrorBoundary>
      </div>
      <nav className="bottom-nav">
        {TABS.map((item) => (
          <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)} aria-label={item.label}>
            <span className="glyph">{item.glyph}</span>
            {item.shortLabel ? <span className="nav-label-long">{item.label}</span> : item.label}
            {item.shortLabel && <span className="nav-label-short" aria-hidden="true">{item.shortLabel}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}

function AuthScreen({ onAuthed }) {
  const [mode, setMode] = useState("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await api(mode === "signup" ? "/api/auth/signup" : "/api/auth/signin", {
        method: "POST",
        body: { email, password },
      });
      onAuthed(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function demo() {
    setBusy(true);
    setError("");
    try {
      const data = await api("/api/auth/demo", { method: "POST", body: {} });
      onAuthed(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="card auth-card">
        <div className="brand">
          <div className="mark">L</div>
          <div>
            <h1>Ledger</h1>
            <p>Your money, privately.</p>
          </div>
        </div>
        <p className="muted">A calm spending tracker with automatic imports, categories that learn, and a Retire Early plan.</p>
        <form onSubmit={submit}>
          <label className="field"><span>Email</span><input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
          <label className="field"><span>Password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></label>
          {busy && <div className="banner" role="status">{busy}</div>}
      {error && <div className="error banner-error" role="alert">{error}</div>}
          <div className="stack" style={{ marginTop: 12 }}>
            <button className="primary" disabled={busy}>{mode === "signup" ? "Create private workspace" : "Sign in"}</button>
            <button type="button" className="secondary" onClick={() => setMode(mode === "signup" ? "signin" : "signup")}>
              {mode === "signup" ? "I already have an account" : "Create an account"}
            </button>
            <button type="button" className="secondary" onClick={demo} disabled={busy}>Try Demo Workspace (Example Data)</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function BudgetTargetsToggle({ showTargets, onToggleTargets }) {
  return (
    <div className="targets-toggle">
      <div>
        <div className="targets-toggle-title">Budget targets</div>
        <div className="muted small">{showTargets ? "Showing budget targets" : "Budget targets hidden"}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={showTargets}
        aria-label="Budget targets"
        className={`switch ${showTargets ? "on" : ""}`}
        onClick={() => onToggleTargets(!showTargets)}
      ><i /></button>
    </div>
  );
}

function SpendingView({ showTargets = true, onToggleTargets = () => {} }) {
  const [period, setPeriod] = useState("month");
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [picker, setPicker] = useState(null);
  const [categories, setCategories] = useState([]);
  const [reviewOpen, setReviewOpen] = useState(true);
  const [error, setError] = useState("");
  const [ignoredOpen, setIgnoredOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameSaved, setRenameSaved] = useState(null);
  const [merging, setMerging] = useState(null);
  const [mergeNotice, setMergeNotice] = useState("");
  const mergeNoticeTimer = useRef(null);

  async function saveRename(category) {
    const name = renameDraft.trim();
    if (!name || name === category.name) return;
    try {
      const res = await api(`/api/categories/${category.id}`, { method: "PATCH", body: { name } });
      await load();
      setRenameSaved(category.id);
      setTimeout(() => setRenameSaved((current) => (current === category.id ? null : current)), 2000);
      void res;
    } catch (err) { setError(err.message); }
  }

  function showToast(next) {
    clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), 9000);
  }

  useEffect(() => () => { clearTimeout(toastTimer.current); clearTimeout(mergeNoticeTimer.current); }, []);

  function showMergeNotice(text) {
    clearTimeout(mergeNoticeTimer.current);
    setMergeNotice(text);
    mergeNoticeTimer.current = setTimeout(() => setMergeNotice(""), 7000);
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

  async function restoreTx(tx) {
    try {
      await api(`/api/transactions/${tx.id}/ignore`, { method: "POST", body: { ignored: false } });
      await load();
    } catch (err) { setError(err.message); }
  }

  async function load() {
    const [spending, cats] = await Promise.all([
      api(`/api/spending?period=${period}`),
      api("/api/categories"),
    ]);
    setData(spending);
    setCategories(cats.categories);
  }

  useEffect(() => { load().catch((err) => setError(err.message)); }, [period]);

  if (!data) return <div className="page"><div className="card">{error || "Loading spending…"}</div></div>;

  const budgetPct = data.totalBudget > 0 ? Math.min(100, (data.totalSpent / data.totalBudget) * 100) : 0;
  const ignoredList = data.ignored || [];

  return (
    <div className="page">
      <div className="pills">
        <button className={`pill ${period === "month" ? "active" : ""}`} onClick={() => setPeriod("month")}>This Month</button>
        <button className={`pill ${period === "ytd" ? "active" : ""}`} onClick={() => setPeriod("ytd")}>Calendar YTD</button>
      </div>
      <BudgetTargetsToggle showTargets={showTargets} onToggleTargets={onToggleTargets} />

      {data.donut && <SpendingDonut donut={data.donut} showTargets={showTargets} />}

      {mergeNotice && <div className="toast-success merge-notice" role="status">{mergeNotice}</div>}


      <section className="card">
        <div className="row-between">
          <div>
            <div className="muted small">{showTargets ? "Spent vs budget" : "Total spent"}</div>
            <div className="stat"><div className="value amt-expense">{money(data.totalSpent)}</div></div>
            {showTargets && <div className="muted small">of {money(data.totalBudget)} budget</div>}
          </div>
          {showTargets && <span className={`pace ${data.pace}`}>{paceLabel(data.pace)}</span>}
        </div>
        {showTargets && <div className={`bar ${data.pace}`}><span style={{ width: `${budgetPct}%` }} /></div>}
        {showTargets && <div className="muted small" style={{ marginTop: 8 }}>Projected finish <span className="amt-expense">{money(data.projected)}</span></div>}
      </section>

      <div className="group-cards">
        {["essential", "discretionary", "savings"].map((group) => (
          <div className="card" key={group}>
            <div className={"muted small bucket-label bucket-" + group}>{GROUP_LABEL[group]}</div>
            <div className="stat"><div className="value sm amt-expense">{money(data.groupTotals[group] || 0)}</div></div>
          </div>
        ))}
      </div>

      {data.reviewCount > 0 && (
        <section className="card">
          <button className="row-between" style={{ width: "100%", border: 0, background: "transparent", padding: 0 }} onClick={() => setReviewOpen(!reviewOpen)}>
            <div>
              <h2>Needs review</h2>
              <div className="muted small">{data.reviewCount} new or uncertain charges</div>
            </div>
            <span className="chip">{reviewOpen ? "Hide" : "Show"}</span>
          </button>
          {reviewOpen && data.review.map((tx) => (
            <div className="review-item" key={tx.id}>
              <div className="row-between">
                <div>
                  <div className="cat-name">{tx.merchant_name || tx.name}</div>
                  <div className="muted small">{tx.date} · {tx.confidence} confidence</div>
                  {tx.amount_overridden ? <div className="muted small edited-note">edited (orig {moneyExact(Math.abs(tx.original_amount ?? 0))})</div> : null}
                </div>
                <button className={`amount amount-tap ${tx.amount < 0 ? "amt-income" : "amt-expense"}`} onClick={() => setPicker(tx)} aria-label="Edit amount or category">{tx.amount < 0 ? `+${moneyExact(Math.abs(tx.amount))}` : moneyExact(tx.amount)}</button>
              </div>
              <div className="tx-actions" style={{ marginTop: 8 }}>
                <button className="cat-pill" onClick={() => setPicker(tx)}>{tx.category_name || "Choose category"}</button>
                <button className="ok" onClick={async () => { await api(`/api/transactions/${tx.id}/review`, { method: "POST", body: {} }); await load(); }}>Looks good</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {["essential", "discretionary", "savings"].map((group) => (
        <section key={group}>
          <div className="group-title"><span className={"bucket-label bucket-" + group}>{GROUP_LABEL[group]}</span><span className="amt-expense">{money((data.groups[group] || []).reduce((sum, row) => sum + row.spent, 0))}</span></div>
          <div className="card">
            {(data.groups[group] || []).map((category) => {
              const pct = category.budget > 0 ? Math.min(100, (category.spent / category.budget) * 100) : 0;
              const expanded = open === category.id;
              return (
                <div key={category.id}>
                  <button className="cat" onClick={() => { setOpen(expanded ? null : category.id); if (!expanded) { setRenameDraft(category.name); setRenameSaved(null); } }}>
                    <div className="cat-row">
                      <div className="icon" style={{ background: `${category.color}22` }}>{category.icon}</div>
                      <div>
                        <div className="cat-name">{category.name}</div>
                        {showTargets && <div className="cat-meta"><span className="amt-expense">{money(category.spent)}</span> of {money(category.budget)}</div>}
                        {showTargets && <div className={`bar ${category.pace}`}><span style={{ width: `${pct}%` }} /></div>}
                      </div>
                      <div>
                        <div className="amount amt-expense">{money(category.spent)}</div>
                        {showTargets && <div className={`pace ${category.pace}`}>{paceLabel(category.pace)}</div>}
                      </div>
                    </div>
                  </button>
                  {expanded && (
                    <div style={{ paddingBottom: 8 }}>
                      <div className="rename-row">
                        <label className="small muted rename-label">
                          Category name
                          <input
                            className="inline-name"
                            type="text"
                            value={renameDraft}
                            maxLength={60}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveRename(category); } }}
                            aria-label={`Rename ${category.name}`}
                          />
                        </label>
                        <button className="cat-pill rename-save" disabled={!renameDraft.trim() || renameDraft.trim() === category.name} onClick={() => saveRename(category)}>
                          {renameSaved === category.id ? "Saved ✓" : "Save"}
                        </button>
                      </div>
                      <button type="button" className="merge-open" onClick={() => setMerging(category)}>
                        ⇄ Merge into another category
                      </button>
                      {showTargets && <label className="row-between small muted">
                        Monthly budget
                        <input
                          className="inline-budget"
                          type="number"
                          defaultValue={category.monthly_budget}
                          onBlur={async (event) => {
                            await api(`/api/categories/${category.id}`, { method: "PATCH", body: { monthly_budget: Number(event.target.value) || 0 } });
                            await load();
                          }}
                        />
                      </label>}
                      {category.transactions.length === 0 && <div className="muted small">No charges in this period.</div>}
                      {category.transactions.map((tx) => (
                        <div className="tx" key={tx.id}>
                          <div>
                            <div className="cat-name">{tx.merchant_name || tx.name}</div>
                            <div className="muted small">{tx.date}</div>
                            {tx.amount_overridden ? <div className="muted small edited-note">edited (orig {moneyExact(Math.abs(tx.original_amount ?? 0))})</div> : null}
                          </div>
                          <div className="tx-actions">
                            <button className={`amount amount-tap ${tx.amount < 0 ? "amt-income" : "amt-expense"}`} onClick={() => setPicker(tx)} aria-label="Edit amount or category">{moneyExact(tx.amount)}</button>
                            <button className="cat-pill" onClick={() => setPicker(tx)}>{category.name}</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <section className="card ignored-card">
        <button className="row-between" style={{ width: "100%", border: 0, background: "transparent", padding: 0 }} onClick={() => setIgnoredOpen(!ignoredOpen)} aria-expanded={ignoredOpen}>
          <div style={{ textAlign: "left" }}>
            <h2>Ignored from budget ({data.ignoredCount ?? ignoredList.length})</h2>
            <div className="muted small">Transfers, card payments, and other items left out of your totals</div>
          </div>
          <span className="chip">{ignoredOpen ? "Hide" : "Show"}</span>
        </button>
        {ignoredOpen && ignoredList.length === 0 && <div className="muted small" style={{ marginTop: 10 }}>Nothing ignored. Open a transaction's category and choose “Ignore (exclude from budget)” to leave it out.</div>}
        {ignoredOpen && ignoredList.map((tx) => (
          <div className="tx ignored-tx" key={tx.id}>
            <div>
              <div className="cat-name">{tx.merchant_name || tx.name}</div>
              <div className="muted small">{tx.date}{tx.category_name ? ` · ${tx.category_name}` : ""}</div>
            </div>
            <div className="tx-actions">
              <div className={`amount ${tx.amount < 0 ? "amt-income" : "amt-expense"}`}>{tx.amount < 0 ? `+${moneyExact(Math.abs(tx.amount))}` : moneyExact(tx.amount)}</div>
              <button className="cat-pill" onClick={() => restoreTx(tx)}>Restore</button>
            </div>
          </div>
        ))}
      </section>

      {toast && (
        <div className="ignore-toast" role="status">
          <span className="ignore-toast-text">{toast.always ? `Always ignoring ${toast.merchant}` : "Ignored from budget"}</span>
          {!toast.always && (
            <button className="toast-action" onClick={alwaysIgnore}>Always ignore {toast.merchant}</button>
          )}
          <button className="toast-action" onClick={undoIgnore}>Undo</button>
        </div>
      )}

      {merging && (
        <MergeCategorySheet
          source={merging}
          categories={categories}
          onClose={() => setMerging(null)}
          onMerged={async (result) => {
            setMerging(null);
            setOpen(null);
            await load();
            showMergeNotice(mergeMessage(result));
          }}
        />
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
    </div>
  );
}

export function CategorySheet({ tx, categories, onClose, onSaved, onIgnore }) {
  const [remember, setRemember] = useState(false);
  const [alsoPast, setAlsoPast] = useState(false);
  const merchant = tx.merchant_name || tx.name;
  const isIncome = tx.amount < 0;
  const [amountDraft, setAmountDraft] = useState(String(Math.abs(Number(tx.amount) || 0).toFixed(2)));
  const [amountError, setAmountError] = useState("");
  const [amountBusy, setAmountBusy] = useState(false);
  const edited = Boolean(tx.amount_overridden) && tx.original_amount != null;

  async function saveAmount() {
    const value = Number(String(amountDraft).replace(/[$,\s]/g, ""));
    if (!Number.isFinite(value) || value < 0) { setAmountError("Enter an amount of $0 or more"); return; }
    setAmountBusy(true);
    try {
      await api(`/api/transactions/${tx.id}`, { method: "PATCH", body: { amount: value } });
      await onSaved();
    } catch (err) {
      setAmountError(err.message);
    } finally {
      setAmountBusy(false);
    }
  }

  async function resetAmount() {
    setAmountBusy(true);
    try {
      await api(`/api/transactions/${tx.id}`, { method: "PATCH", body: { resetAmount: true } });
      await onSaved();
    } catch (err) {
      setAmountError(err.message);
    } finally {
      setAmountBusy(false);
    }
  }

  const known = ["essential", "discretionary", "savings"];
  const sections = isIncome
    ? [{ key: "income", label: "Income", items: categories }]
    : [
        ...["essential", "discretionary", "savings"].map((group) => ({
          key: group,
          label: GROUP_LABEL[group],
          items: categories.filter((category) => category.group_name === group),
        })),
        { key: "other", label: "Other", items: categories.filter((category) => !known.includes(category.group_name)) },
      ];
  const visibleSections = sections.filter((section) => section.items.length > 0);

  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-card" onClick={(event) => event.stopPropagation()}>
        <h3>Move {merchant}</h3>
        <div className="amount-edit">
          <label className="field amount-edit-field">
            <span>Amount{isIncome ? " (income)" : ""}</span>
            <div className="amount-edit-row">
              <span className="re-dollar">$</span>
              <input
                className="amount-edit-input"
                inputMode="decimal"
                value={amountDraft}
                onChange={(event) => { setAmountDraft(event.target.value); setAmountError(""); }}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveAmount(); } }}
                aria-label="Transaction amount"
              />
              <button className="primary amount-save" disabled={amountBusy} onClick={saveAmount}>Save</button>
            </div>
          </label>
          {edited && (
            <div className="muted small amount-edited">
              edited (orig {moneyExact(Math.abs(tx.original_amount))}) · <button className="link-btn" disabled={amountBusy} onClick={resetAmount}>Reset</button>
            </div>
          )}
          {!edited && <div className="muted small amount-edited">Paid back part of this? Change the amount to just your share.</div>}
          {amountError && <div className="error">{amountError}</div>}
        </div>
        <p className="muted small">Pick the right category. Turn on the toggle below if you want Ledger to remember this merchant.</p>
        <label className="toggle small"><span>Remember for future charges from {merchant}</span>
          <button className={`switch ${remember ? "on" : ""}`} onClick={() => setRemember(!remember)}><i /></button>
        </label>
        <label className="toggle small" style={{ marginTop: 8 }}><span>Also update past charges from this merchant</span>
          <button className={`switch ${alsoPast ? "on" : ""}`} onClick={() => setAlsoPast(!alsoPast)}><i /></button>
        </label>
        {onIgnore && (
          <button className="choice ignore-choice" onClick={onIgnore}>
            <span className="icon">🚫</span>
            <span>Ignore (exclude from budget)<div className="muted small">Leaves this out of Spending, Cash Flow, and totals</div></span>
          </button>
        )}
        {visibleSections.map((section) => (
          <div key={section.key} className="picker-section">
            <div className="group-title picker-group-title"><span>{section.label}</span></div>
            {section.items.map((category) => (
          <button
            key={category.id}
            className="choice"
            onClick={async () => {
              await api(`/api/transactions/${tx.id}/category`, {
                method: "POST",
                body: { category_id: category.id, remember, updatePast: alsoPast },
              });
              await onSaved();
            }}
          >
            <span className="icon">{category.icon}</span>
            <span>{category.name}</span>
          </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function IncomeVsExpensesView({ showTargets = true, onToggleTargets = () => {} }) {
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api("/api/categories")
      .then((cats) => setCategories(cats.categories))
      .catch((err) => setError(err.message));
  }, []);

  return (
    <div className="page">
      <BudgetTargetsToggle showTargets={showTargets} onToggleTargets={onToggleTargets} />
      {error && <div className="error banner-error" role="alert">{error}</div>}
      <IncomeVsExpenses categories={categories} CategorySheet={CategorySheet} showTargets={showTargets} />
    </div>
  );
}

function CashFlowView({ showTargets = true }) {
  const [data, setData] = useState(null);
  const [openIncome, setOpenIncome] = useState(null);
  const [picker, setPicker] = useState(null);
  const [categories, setCategories] = useState([]);
  const [toast, setToast] = useState(null);
  const [error, setError] = useState("");
  const toastTimer = useRef(null);
  const initialized = useRef(false);

  function showToast(next) {
    clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), 9000);
  }

  useEffect(() => () => clearTimeout(toastTimer.current), []);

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
  const [draw, setDraw] = useState(6000);
  const [tax, setTax] = useState(null);
  const [filing, setFiling] = useState("mfj");
  const [stateRate, setStateRate] = useState(4.25);

  async function load() {
    const [next, cats] = await Promise.all([api("/api/cashflow"), api("/api/categories")]);
    setData(next);
    setCategories(cats.categories);
    if (initialized.current) return;
    initialized.current = true;
    setFiling(next.settings.filing_status);
    setStateRate(Number(next.settings.state_tax_rate) * 100);
    const target = Math.max(1000, Math.round(next.baseLiving + next.health + next.discretionaryBudget) || 6000);
    setDraw(target);
  }

  useEffect(() => { load().catch(() => {}); }, []);

  useEffect(() => {
    if (!data) return;
    api("/api/tax/estimate", {
      method: "POST",
      body: { netMonthly: draw, filingStatus: filing, stateTaxRate: stateRate / 100 },
    }).then(setTax).catch(() => {});
  }, [draw, filing, stateRate, data]);

  if (!data) return <div className="page"><div className="card">Loading cash flow…</div></div>;

  return (
    <div className="page">
      {error && <div className="banner">{error}</div>}
      <section className="card">
        <h2>This month’s income</h2>
        {data.incomeCategories.map((category) => {
          const expanded = openIncome === category.id;
          const txs = category.transactions || [];
          return (
            <div className="income-cat" key={category.id}>
              <button className="kv income-cat-toggle" aria-expanded={expanded} onClick={() => setOpenIncome(expanded ? null : category.id)}>
                <span className="income-cat-label">
                  <span className={`chev ${expanded ? "open" : ""}`} aria-hidden="true">›</span>
                  <span>{category.icon} {category.name}</span>
                  {txs.length > 0 && <span className="muted small income-count">{txs.length}</span>}
                </span>
                <strong className="amt-income">{money(category.amount)}</strong>
              </button>
              {expanded && (
                <div className="income-cat-body">
                  {txs.length === 0 && <div className="muted small">No transactions in this category this month.</div>}
                  {txs.map((tx) => (
                    <div className="tx" key={tx.id}>
                      <div>
                        <div className="cat-name">{tx.merchant_name || tx.name}</div>
                        <div className="muted small">{tx.date}</div>
                        {tx.amount_overridden ? <div className="muted small edited-note">edited (orig {moneyExact(Math.abs(tx.original_amount ?? 0))})</div> : null}
                      </div>
                      <div className="tx-actions">
                        <button className={"amount amount-tap " + (tx.amount > 0 ? "amt-expense" : "amt-income")} onClick={() => setPicker(tx)} aria-label="Edit amount or category">{tx.amount > 0 ? "−" : "+"}{moneyExact(Math.abs(tx.amount))}</button>
                        <button className="cat-pill" onClick={() => setPicker(tx)}>{category.name}</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div className="kv"><span>Total income</span><strong className="amt-income">{money(data.incomeTotal)}</strong></div>
      </section>

      <section className="card">
        <h2>Monthly savings surplus</h2>
        <div className="kv"><span>Base living</span><strong className="amt-expense">{money(data.baseLiving)}</strong></div>
        <div className="kv"><span>Health</span><strong className="amt-expense">{money(data.health)}</strong></div>
        {showTargets ? (
          <div className="kv"><span>Discretionary budget</span><strong>{money(data.discretionaryBudget)}</strong></div>
        ) : (
          <div className="kv"><span>Discretionary spending</span><strong className="amt-expense">{money(data.actualDiscretionary ?? data.discretionarySpent)}</strong></div>
        )}
        <div className="kv"><span>Savings surplus</span><strong>{money(showTargets ? data.surplus : data.incomeTotal - data.baseLiving - data.health - (data.actualDiscretionary ?? data.discretionarySpent))}</strong></div>
        <p className="muted small">{showTargets ? "Surplus = income − base living − health − discretionary budget." : "Surplus = income − base living − health − discretionary spending."} Health uses Medicine and Doctor visits.</p>
      </section>

      <section className="card">
        <h2>Income needed</h2>
        <div className="pills" style={{ marginBottom: 8 }}>
          <button className={`pill ${filing === "mfj" ? "active" : ""}`} onClick={() => setFiling("mfj")}>Married filing jointly</button>
          <button className={`pill ${filing === "single" ? "active" : ""}`} onClick={() => setFiling("single")}>Single</button>
        </div>
        <div className="stat"><div className="label">Target monthly net spending or draw</div><div className="value">{money(draw)}</div></div>
        <input className="slider" type="range" min="1500" max="20000" step="50" value={draw} onChange={(e) => setDraw(Number(e.target.value))} />
        <label className="field"><span>State tax rate %</span><input type="number" step="0.01" value={stateRate} onChange={(e) => setStateRate(Number(e.target.value))} /></label>
        {tax && (
          <>
            <div className="kv"><span>Required pre-tax income / year</span><strong>{money(tax.requiredGrossAnnual)}</strong></div>
            <div className="kv"><span>Federal tax, 2026 brackets</span><strong>{money(tax.federalTax)}</strong></div>
            <div className="kv"><span>State tax</span><strong>{money(tax.stateTax)}</strong></div>
            <div className="kv"><span>Social Security + Medicare</span><strong>{money(tax.fica.total)}</strong></div>
            <div className="kv"><span>Take-home / month</span><strong>{money(tax.netMonthly)}</strong></div>
            <p className="muted small">Uses the 2026 standard deduction, progressive federal brackets, editable state rate, and the 2026 Social Security wage cap of $184,500.</p>
          </>
        )}
      </section>

      <section className="card">
        <h2>Net worth</h2>
        <div className="kv"><span>Cash & checking</span><strong>{money(data.netWorth.cash)}</strong></div>
        <div className="kv"><span>Investments</span><strong>{money(data.netWorth.investments)}</strong></div>
        <div className="kv"><span>Real estate & rentals</span><strong>{money(data.netWorth.realEstate)}</strong></div>
        {data.netWorth.vehicles ? <div className="kv"><span>Vehicles</span><strong>{money(data.netWorth.vehicles)}</strong></div> : null}
        {data.netWorth.otherAssets ? <div className="kv"><span>Other assets</span><strong>{money(data.netWorth.otherAssets)}</strong></div> : null}
        <div className="kv"><span>Liabilities</span><strong className="amt-expense">−{money(data.netWorth.liabilities)}</strong></div>
        <div className="kv"><span>Total net worth</span><strong>{money(data.netWorth.total)}</strong></div>
        <div className="kv"><span>Investable net worth</span><strong>{money(data.netWorth.investable)}</strong></div>
      </section>

      <section className="card">
        <div className="toggle">
          <div>
            <h2>Business snapshot</h2>
            <div className="muted small">Kept separate from personal totals</div>
          </div>
          <button
            className={`switch ${data.settings.show_business ? "on" : ""}`}
            onClick={async () => {
              await api("/api/settings", { method: "PATCH", body: { show_business: !data.settings.show_business } });
              await load();
            }}
          ><i /></button>
        </div>
        {data.settings.show_business && (
          <>
            <div className="kv"><span>Business cash</span><strong>{money(data.settings.business_cash)}</strong></div>
            <div className="kv"><span>Business revenue</span><strong className="amt-income">{money(data.settings.business_revenue)}</strong></div>
            <div className="kv"><span>Business expenses</span><strong className="amt-expense">{money(data.settings.business_expense)}</strong></div>
          </>
        )}
      </section>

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
    </div>
  );
}

function NetWorthView({ onOpenAccounts, showTargets = true }) {
  const [nwVersion, setNwVersion] = useState(0);
  return (
    <div className="page">
      <NetWorthSections onOpenAccounts={onOpenAccounts} onChanged={() => setNwVersion((v) => v + 1)} />
      <div className="nw-divider" role="separator">
        <span>Retire Early Calculator</span>
      </div>
      <RetireView refreshKey={nwVersion} showTargets={showTargets} />
    </div>
  );
}

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function RetireView({ refreshKey = 0, showTargets = true }) {
  const [data, setData] = useState(null);
  const [swr, setSwr] = useState(0.04);
  const [form, setForm] = useState(null);
  const [stockOverride, setStockOverride] = useState(null);
  const [rentalOverride, setRentalOverride] = useState(null);
  const [targetModeChoice, setTargetModeChoice] = useState(null);
  const [targetDraft, setTargetDraft] = useState(null);
  const [loadError, setLoadError] = useState("");

  async function load(nextSwr = swr, stock = stockOverride, rentals = rentalOverride) {
    const params = new URLSearchParams({ swr: String(nextSwr) });
    if (stock != null) params.set("stock", String(stock));
    if (rentals != null) params.set("rentals", String(rentals));
    let next;
    try {
      next = await api(`/api/retirement?${params.toString()}`);
    } catch (err) {
      setLoadError(err.message || "Could not load the retirement plan.");
      return;
    }
    setLoadError("");
    setData(next);
    setForm({
      current_age: next.settings.current_age,
      annual_savings: next.annualSavings ?? next.settings.annual_savings ?? 0,
      expected_return: next.settings.expected_return * 100,
      inflation_rate: next.settings.inflation_rate * 100,
      property_increase: (next.propertyIncrease ?? next.settings.property_appreciation_rate ?? 0.03) * 100,
      rental_return: (next.rentalReturnRate ?? next.settings.rental_return_rate ?? 0.065) * 100,
      retirement_tax_rate: next.settings.retirement_tax_rate * 100,
      lifestyle_multiplier: next.settings.lifestyle_multiplier,
      mortgage_payoff_year: next.settings.mortgage_payoff_year || "",
      mortgage_monthly_payment: next.settings.mortgage_monthly_payment,
    });
  }

  useEffect(() => { load().catch(() => {}); }, [swr, stockOverride, rentalOverride, refreshKey]);

  async function save(patch) {
    await api("/api/settings", { method: "PATCH", body: patch });
    await load();
  }

  if (!data || !form) {
    return (
      <div className="card">
        {loadError ? (
          <>
            <p className="muted">Couldn’t load the Retire Early plan: {loadError}</p>
            <button className="secondary" onClick={() => { setLoadError(""); load().catch(() => {}); }}>Try again</button>
          </>
        ) : "Loading retirement plan…"}
      </div>
    );
  }

  const projection = data.splitProjection || data.projection || {};
  const points = Array.isArray(projection.points) ? projection.points : [];
  const scenarios = Array.isArray(projection.scenarios) ? projection.scenarios : [];
  const maxY = Math.max(...points.map((point) => Math.max(finite(point?.investable), finite(point?.stock), finite(point?.rental), finite(point?.target))), 1);
  const width = 640;
  const height = 240;
  const x = (index) => 28 + (index / Math.max(1, points.length - 1)) * (width - 48);
  const y = (value) => height - 24 - (Math.max(0, finite(value)) / maxY) * (height - 48);
  const line = (key) => points.map((point, index) => `${index === 0 ? "M" : "L"} ${x(index)} ${y(point[key] ?? 0)}`).join(" ");
  const cross = projection.crossover;
  const sliderMax = (live) => Math.max(100000, Math.ceil(((Number(live) || 0) * 3) / 10000) * 10000);
  const targetMode = !showTargets ? "custom" : (targetModeChoice || data.targetMode || "budget");
  const savedTarget = data.targetAnnualIncome;
  const targetInput = targetDraft != null ? targetDraft : (savedTarget != null ? String(Math.round(savedTarget / 12)) : "");
  const progress = data.retireEarly;

  async function chooseTargetMode(mode) {
    setTargetModeChoice(mode);
    if (mode === "budget" && savedTarget != null) {
      await save({ target_annual_income: null });
    }
  }

  async function commitTarget() {
    if (targetDraft == null) return;
    const amount = Number(String(targetDraft).replace(/[$,\s]/g, ""));
    if (Number.isFinite(amount) && amount > 0) {
      await save({ target_annual_income: Math.round(amount * 12 * 100) / 100 });
    }
    setTargetDraft(null);
  }

  const projected = progress?.projected;
  let projectedLabel = "50+ yrs";
  if (progress?.reached) projectedLabel = "Reached now";
  else if (projected && !projected.reachedNow) projectedLabel = projected.label + " · Age " + Math.round(projected.age) + " (" + finite(projected.yearsFromNow).toFixed(1) + " yrs)";

  return (
    <>
      <section className="card re-progress-card">
        <div className="row-between">
          <h2 style={{ margin: 0 }}>Retire Early progress</h2>
          {progress && <span className="chip">{progress.reached ? "100% — Ready!" : finite(progress.percent).toFixed(1) + "% there"}</span>}
        </div>

        <div className="re-toggle" role="tablist" aria-label="Retire Early income target">
          <button role="tab" aria-selected={targetMode === "custom"} className={targetMode === "custom" ? "active" : ""} onClick={() => chooseTargetMode("custom")}>Target $/month</button>
          {showTargets && <button role="tab" aria-selected={targetMode === "budget"} className={targetMode === "budget" ? "active" : ""} onClick={() => chooseTargetMode("budget")}>From my budget</button>}
        </div>

        {targetMode === "custom" ? (
          <label className="field" style={{ marginTop: 10 }}>
            <span>Monthly amount to live off (after tax, today’s dollars)</span>
            <div className="re-target-input">
              <span className="re-dollar">$</span>
              <input
                inputMode="decimal"
                placeholder={String(Math.round((data.budgetAnnualSpending || 0) / 12))}
                value={targetInput}
                onChange={(e) => setTargetDraft(e.target.value)}
                onBlur={commitTarget}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              />
              <span className="re-per">/ mo</span>
            </div>
            <span className="muted small">
              {(() => {
                const typed = Number(String(targetInput).replace(/[$,\s]/g, ""));
                const amount = targetInput !== "" && Number.isFinite(typed) && typed > 0 ? typed : null;
                if (amount == null) return "Enter your monthly after-tax amount, then tap outside the box to save.";
                const taxPct = Number(form.retirement_tax_rate) || 0;
                const preTax = taxPct < 100 ? amount / (1 - taxPct / 100) : amount;
                return money(amount * 12) + "/yr after tax · " + money(preTax * 12) + "/yr pre-tax at " + taxPct.toFixed(taxPct % 1 ? 1 : 0) + "% tax";
              })()}
            </span>
          </label>
        ) : (
          <p className="muted small" style={{ margin: "10px 0 0" }}>
            Using your budget spending: about {money(data.budgetAnnualSpending)}/yr ({money((data.budgetAnnualSpending || 0) / 12)}/mo) after tax, in today’s dollars, times your lifestyle multiplier.
          </p>
        )}

        {progress && (
          <>
            <div className="re-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(finite(progress.percentCapped))} aria-label="Retire Early progress">
              <span style={{ width: Math.min(100, Math.max(finite(progress.percentCapped) > 0 ? 2 : 0, finite(progress.percentCapped))) + "%" }} />
            </div>
            <div className="row-between small" style={{ marginTop: 6 }}>
              <strong>{progress.reached ? "Target reached!" : finite(progress.percent).toFixed(1) + "% complete · " + money(progress.remaining) + " to go"}</strong>
              <span className="muted">Goal: {money(progress.targetAnnualIncome)}/yr after tax</span>
            </div>

            <div className="nw-two" style={{ marginTop: 12 }}>
              <div className="stat">
                <div className="label">Where you are</div>
                <div className="value sm">{money(progress.current)}</div>
                <div className="muted small">Stock market + rental properties · generates {money(progress.currentIncomeAfterTax)}/yr after tax</div>
              </div>
              <div className="stat">
                <div className="label">Where you need to be</div>
                <div className="value sm">{money(progress.target)}</div>
                <div className="muted small">Retire Early target in today’s dollars</div>
              </div>
            </div>

            <div className="re-date">
              <span className="muted small">Projected Retire Early date</span>
              <strong>{projectedLabel}</strong>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2>Retire Early</h2>
        <p className="muted small">Stock market income (safe withdrawal rate) plus rental property income, after retirement tax. All figures are in today’s dollars.</p>
        <div className="pills">
          {[0.03, 0.035, 0.04, 0.045].map((rate) => (
            <button key={rate} className={`pill ${swr === rate ? "active" : ""}`} onClick={() => setSwr(rate)}>{(rate * 100).toFixed(1)}%</button>
          ))}
        </div>
        <div className="nw-two" style={{ marginTop: 12 }}>
          <div className="stat"><div className="label">Stock market today</div><div className="value sm">{money(data.stockMarketValue)}</div></div>
          <div className="stat"><div className="label">Rental properties today</div><div className="value sm">{money(data.rentalPropertiesValue)}</div></div>
        </div>
        {projection.currentIncome && (
          <p className="small" style={{ margin: "10px 0 0" }}>
            Income today at {(swr * 100).toFixed(1)}%: Stock market {money(projection.currentIncome.stockIncome)}/yr + Rental properties {money(projection.currentIncome.rentalIncome)}/yr
            <span className="muted"> · {money(projection.currentIncome.afterTaxIncome)}/yr after tax vs {money(projection.currentIncome.lifestyle)}/yr lifestyle</span>
          </p>
        )}
        {cross ? (
          <>
            <div className="chip" style={{ marginTop: 10 }}>{cross.yearIndex === 0 ? "Already at your Retire Early target" : `Retire Early date: ${projected && !projected.reachedNow ? projected.label + " · " : ""}age ${cross.age}`}</div>
            <p className="small" style={{ margin: "8px 0 0" }}>
              At that point: Stock market {money(cross.stockIncome)}/yr + Rental properties {money(cross.rentalIncome)}/yr
            </p>
          </>
        ) : (
          <div className="muted small" style={{ marginTop: 10 }}>No crossover inside the next 50 years at this savings pace.</div>
        )}
      </section>

      <section className="card">
        <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Stock market and rental properties projection">
          <path d={line("target")} fill="none" stroke="#4338ca" strokeWidth="2.5" strokeDasharray="5 5" />
          <path d={line("stock")} fill="none" stroke="#0f766e" strokeWidth="2" opacity="0.75" />
          <path d={line("rental")} fill="none" stroke="#db2777" strokeWidth="2" opacity="0.75" />
          <path d={line("investable")} fill="none" stroke="#10201c" strokeWidth="3" />
          {cross && <circle cx={x(cross.yearIndex)} cy={y(cross.investable)} r="5" fill="#10201c" />}
        </svg>
        <div className="nw-legend" style={{ marginTop: 6 }}>
          <span><i style={{ background: "#10201c" }} />Stock market + rental properties</span>
          <span><i style={{ background: "#0f766e" }} />Stock market</span>
          <span><i style={{ background: "#db2777" }} />Rental properties</span>
          <span><i style={{ background: "#4338ca" }} />Retire Early target</span>
        </div>
      </section>

      <section className="card">
        <h2>Safe withdrawal comparison</h2>
        <table>
          <thead><tr><th>Rate</th><th>Year</th><th>Age</th><th>Stock / yr</th><th>Rentals / yr</th></tr></thead>
          <tbody>
            {scenarios.map((row) => (
              <tr key={row.swr}>
                <td>{(row.swr * 100).toFixed(1)}%</td>
                <td>{row.crossover ? row.crossover.year : "—"}</td>
                <td>{row.crossover ? row.crossover.age : "—"}</td>
                <td>{row.crossover ? money(row.crossover.stockIncome) : "—"}</td>
                <td>{row.crossover ? money(row.crossover.rentalIncome) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Year and age you reach Retire Early at each stock market withdrawal rate, with rental income counted too.</p>
      </section>

      <section className="card stack">
        <h2>Assumptions</h2>
        <SliderField label="Current age" min={18} max={80} value={form.current_age} onChange={(value) => setForm({ ...form, current_age: value })} onCommit={(value) => save({ current_age: value })} />

        <div className="group-title" style={{ marginTop: 8 }}><span>Stock market</span></div>
        <SliderField
          label="Starting stock market"
          min={0}
          max={sliderMax(data.liveStockMarketValue)}
          step={1000}
          value={Math.max(0, Math.round(data.stockMarketValue))}
          display={money(data.stockMarketValue)}
          onChange={(value) => setStockOverride(value)}
          onCommit={(value) => setStockOverride(value)}
        />
        <div className="row-between small muted">
          <span>{stockOverride == null ? "Prefilled from your live Stock market above." : `Live Stock market is ${money(data.liveStockMarketValue)}.`}</span>
          {stockOverride != null && <button className="nw-link-btn" onClick={() => setStockOverride(null)}>Use live amount</button>}
        </div>
        <SliderField label="Stock market return" min={0} max={12} step={0.1} value={form.expected_return} display={`${Number(form.expected_return).toFixed(1)}%`} onChange={(value) => setForm({ ...form, expected_return: value })} onCommit={(value) => save({ expected_return: value / 100 })} />
        <SliderField label="Annual savings (added to stock market)" min={0} max={150000} step={500} value={Number(form.annual_savings) || 0} display={money(Number(form.annual_savings) || 0)} onChange={(value) => setForm({ ...form, annual_savings: value })} onCommit={(value) => save({ annual_savings: value })} />

        <div className="group-title" style={{ marginTop: 8 }}><span>Rental properties</span></div>
        <SliderField
          label="Starting rental properties"
          min={0}
          max={sliderMax(data.liveRentalPropertiesValue)}
          step={1000}
          value={Math.max(0, Math.round(data.rentalPropertiesValue))}
          display={money(data.rentalPropertiesValue)}
          onChange={(value) => setRentalOverride(value)}
          onCommit={(value) => setRentalOverride(value)}
        />
        <div className="row-between small muted">
          <span>{rentalOverride == null ? "Prefilled from your live Rental properties above." : `Live Rental properties are ${money(data.liveRentalPropertiesValue)}.`}</span>
          {rentalOverride != null && <button className="nw-link-btn" onClick={() => setRentalOverride(null)}>Use live amount</button>}
        </div>
        <SliderField label="Annual property value increase" min={0} max={10} step={0.5} value={form.property_increase} display={`${Number(form.property_increase).toFixed(1)}%`} onChange={(value) => setForm({ ...form, property_increase: value })} onCommit={(value) => save({ property_appreciation_rate: value / 100 })} />
        <SliderField label="Return off rental properties" min={0} max={15} step={0.5} value={form.rental_return} display={`${Number(form.rental_return).toFixed(1)}%`} onChange={(value) => setForm({ ...form, rental_return: value })} onCommit={(value) => save({ rental_return_rate: value / 100 })} />
        <p className="muted small">Return off rental properties is the yearly net rental income as a percent of the property value.</p>

        <div className="group-title" style={{ marginTop: 8 }}><span>General</span></div>
        <SliderField label="Inflation" min={0} max={8} step={0.1} value={form.inflation_rate} display={`${Number(form.inflation_rate).toFixed(1)}%`} onChange={(value) => setForm({ ...form, inflation_rate: value })} onCommit={(value) => save({ inflation_rate: value / 100 })} />
        <SliderField label="Retirement tax rate" min={0} max={40} step={0.5} value={form.retirement_tax_rate} display={`${Number(form.retirement_tax_rate).toFixed(1)}%`} onChange={(value) => setForm({ ...form, retirement_tax_rate: value })} onCommit={(value) => save({ retirement_tax_rate: value / 100 })} />
        <SliderField label="Lifestyle multiplier" min={0.8} max={1.5} step={0.05} value={form.lifestyle_multiplier} display={`${Number(form.lifestyle_multiplier).toFixed(2)}×`} onChange={(value) => setForm({ ...form, lifestyle_multiplier: value })} onCommit={(value) => save({ lifestyle_multiplier: value })} />
        <label className="field"><span>Mortgage payoff year</span>
          <input type="number" value={form.mortgage_payoff_year} onChange={(e) => setForm({ ...form, mortgage_payoff_year: e.target.value })} onBlur={(e) => save({ mortgage_payoff_year: Number(e.target.value) || null })} />
        </label>
        <SliderField label="Monthly payment that ends at payoff" min={0} max={6000} step={25} value={form.mortgage_monthly_payment} display={money(form.mortgage_monthly_payment)} onChange={(value) => setForm({ ...form, mortgage_monthly_payment: value })} onCommit={(value) => save({ mortgage_monthly_payment: value })} />
        <p className="muted small">Lifestyle today is about {money(data.annualSpendingToday)} a year before the multiplier. After the payoff year, required spending drops by the mortgage payment.</p>
      </section>
    </>
  );
}

function SliderField({ label, min, max, step = 1, value, display, onChange, onCommit }) {
  return (
    <label className="field">
      <span className="row-between"><span>{label}</span><strong>{display ?? value}</strong></span>
      <input className="slider" type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} onMouseUp={(e) => onCommit(Number(e.target.value))} onTouchEnd={(e) => onCommit(Number(e.target.value))} />
    </label>
  );
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsDataURL(file);
  });
}

function SheetImporter({ onImported }) {
  const inputRef = useRef(null);
  const [fileData, setFileData] = useState(null);
  const [preview, setPreview] = useState(null);
  const [mode, setMode] = useState("merge");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [datePreset, setDatePreset] = useState("all");
  const [rangeStart, setRangeStart] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [refreshSheet, setRefreshSheet] = useState(false);

  async function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    setSuccess("");
    setPreview(null);
    setShowDetails(false);
    setDatePreset("all");
    setRangeStart("");
    setRangeEnd("");
    setRefreshSheet(false);
    setBusy("Reading workbook…");
    try {
      const data = await fileToBase64(file);
      const payload = { filename: file.name, data };
      const result = await api("/api/import/sheet/preview", { method: "POST", body: payload });
      setFileData(payload);
      setPreview(result);
    } catch (err) {
      setError(err.status === 413 ? "That file is too large to upload. Try saving just the tabs you need as CSV." : (err.message || "Could not read that file."));
    } finally {
      setBusy("");
    }
  }

  const activeRange = (() => {
    if (datePreset === "2026") return { startDate: "2026-01-01", endDate: "2026-12-31" };
    if (datePreset === "before" || datePreset === "custom") return { startDate: rangeStart || null, endDate: rangeEnd || null };
    return { startDate: null, endDate: null };
  })();
  const inActiveRange = (tx) => (!activeRange.startDate || tx.date >= activeRange.startDate) && (!activeRange.endDate || tx.date <= activeRange.endDate);

  // Re-check the preview so duplicate counts (and "replaces X" count) match the refresh option and date range.
  async function refreshPreview(nextRefresh, range) {
    if (!fileData) return;
    setBusy("Updating preview…");
    setError("");
    try {
      const result = await api("/api/import/sheet/preview", {
        method: "POST",
        body: { ...fileData, replaceSheetTransactions: nextRefresh, startDate: range.startDate, endDate: range.endDate, keepAllDates: true },
      });
      setPreview(result);
    } catch (err) {
      setError(err.message || "Could not update the preview.");
    } finally {
      setBusy("");
    }
  }

  function toggleRefreshSheet(checked) {
    setRefreshSheet(checked);
    refreshPreview(checked, activeRange);
  }

  function changeDatePreset(id) {
    setDatePreset(id);
    const cleared = id === "all" || id === "2026";
    if (cleared) { setRangeStart(""); setRangeEnd(""); }
    if (refreshSheet) {
      const range = id === "2026"
        ? { startDate: "2026-01-01", endDate: "2026-12-31" }
        : (id === "before" || id === "custom") && !cleared
          ? { startDate: id === "custom" ? rangeStart || null : null, endDate: rangeEnd || null }
          : { startDate: null, endDate: null };
      refreshPreview(true, range);
    }
  }

  async function commit() {
    if (!fileData) return;
    if (mode === "replace" && !confirm("Replace your categories with the ones in this sheet? Categories not in the sheet will be removed; their transactions move to a remaining category.")) return;
    const planned = preview ? preview.transactions.filter(inActiveRange).length : 0;
    setBusy(planned ? "Importing " + planned.toLocaleString() + " transactions…" : "Importing…");
    setError("");
    setSuccess("");
    try {
      const result = await api("/api/import/sheet/commit", { method: "POST", body: { ...fileData, mode, startDate: activeRange.startDate, endDate: activeRange.endDate, replaceSheetTransactions: refreshSheet } });
      const parts = [];
      if (result.categoriesAdded) parts.push(result.categoriesAdded + " categories added");
      if (result.categoriesUpdated) parts.push(result.categoriesUpdated + " categories updated");
      if (result.categoriesRemoved) parts.push(result.categoriesRemoved + " categories removed");
      if (result.budgetsUpdated) parts.push(result.budgetsUpdated + " budgets set");
      parts.push(result.transactionsImported + " transactions imported");
      if (result.duplicatesSkipped) parts.push(result.duplicatesSkipped + " duplicates skipped");
      if (refreshSheet) parts.unshift("replaced " + (result.replacedSheetTransactions || 0) + " previous spreadsheet " + ((result.replacedSheetTransactions || 0) === 1 ? "entry" : "entries"));
      setSuccess("Imported into your account: " + parts.join(" · "));
      setPreview(null);
      setFileData(null);
      setRefreshSheet(false);
      await onImported?.();
    } catch (err) {
      setError("Import failed: " + (err.message || "please try again."));
    } finally {
      setBusy("");
    }
  }

  const counts = preview?.counts;
  const rangedTx = preview ? preview.transactions.filter(inActiveRange) : [];
  const rangedNew = rangedTx.filter((tx) => !tx.duplicate).length;
  const hasCategories = preview && (preview.expenseCategories.length || preview.incomeCategories.length);

  return (
    <section className="card stack sheet-import">
      <div className="row-between">
        <h2>Import Google Sheet / Excel Budget</h2>
        <span className="chip">.xlsx · .csv</span>
      </div>
      <p className="muted small">In Google Sheets: File → Download → Microsoft Excel (.xlsx) or CSV, then tap below.</p>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
        style={{ display: "none" }}
        onChange={pick}
      />
      <button className="primary big-tap" onClick={() => inputRef.current?.click()} disabled={Boolean(busy)}>
        {busy === "Reading workbook…" ? "Reading workbook…" : "Choose .xlsx or .csv file"}
      </button>
      <p className="muted small">Everything imports only into your own login. The file is read in memory and never stored.</p>
      {error && <div className="error">{error}</div>}
      {success && <div className="toast-success" role="status">✓ {success}</div>}

      {preview && (
        <div className="preview-card stack">
          <div className="row-between">
            <strong>{preview.filename || "Your sheet"}</strong>
            <button className="cat-pill" onClick={() => { setPreview(null); setFileData(null); }}>Cancel</button>
          </div>
          <div className="muted small">
            Tabs: {preview.sheets.map((sheet) => sheet.name + " (" + sheet.roles.join(", ").replace(/-categories/g, " categories") + ")").join(" · ")}
          </div>
          {!preview.recognized && <div className="error">{preview.message}</div>}
          <div className="preview-counts">
            <div><strong>{counts.expenseCategories}</strong><span>Expense categories</span><small>{counts.newExpenseCategories} new</small></div>
            <div><strong>{counts.incomeCategories}</strong><span>Income categories</span><small>{counts.newIncomeCategories} new</small></div>
            <div><strong>{counts.monthlyBudgets}</strong><span>Monthly budgets</span><small>will be set</small></div>
            <div><strong>{rangedTx.length.toLocaleString()}</strong><span>Transactions</span><small>{rangedNew.toLocaleString()} new · {(rangedTx.length - rangedNew).toLocaleString()} dupes</small></div>
          </div>
          {preview.transactions.length > 0 && (
            <div className="date-filter stack">
              <div className="muted small">
                Transactions dated {preview.dateSpan ? preview.dateSpan.start + " to " + preview.dateSpan.end : "—"}. Choose which dates to import:
              </div>
              <div className="pills">
                {[["all", "All dates"], ["2026", "2026 only"], ["before", "Before Plaid (up to date)"], ["custom", "Custom range"]].map(([id, label]) => (
                  <button key={id} className={"pill " + (datePreset === id ? "active" : "")} onClick={() => changeDatePreset(id)}>{label}</button>
                ))}
              </div>
              {datePreset === "before" && (
                <label className="field"><span>Import transactions up to</span><input type="date" value={rangeEnd} onChange={(e) => { setRangeEnd(e.target.value); if (refreshSheet) refreshPreview(true, { startDate: null, endDate: e.target.value || null }); }} /></label>
              )}
              {datePreset === "custom" && (
                <div className="split-2">
                  <label className="field"><span>Start</span><input type="date" value={rangeStart} onChange={(e) => { setRangeStart(e.target.value); if (refreshSheet) refreshPreview(true, { startDate: e.target.value || null, endDate: rangeEnd || null }); }} /></label>
                  <label className="field"><span>End</span><input type="date" value={rangeEnd} onChange={(e) => { setRangeEnd(e.target.value); if (refreshSheet) refreshPreview(true, { startDate: rangeStart || null, endDate: e.target.value || null }); }} /></label>
                </div>
              )}
              {rangedTx.length !== preview.transactions.length && (
                <div className="muted small">{(preview.transactions.length - rangedTx.length).toLocaleString()} transactions outside this range will be skipped.</div>
              )}
            </div>
          )}
          <button className="secondary" onClick={() => setShowDetails(!showDetails)}>
            {showDetails ? "Hide details" : "Show what will be added / updated"}
          </button>
          {showDetails && (
            <div className="preview-details">
              {preview.expenseCategories.length > 0 && (
                <>
                  <div className="group-title"><span>Expense categories</span></div>
                  {preview.expenseCategories.map((c) => (
                    <div className="kv" key={"e-" + c.name}>
                      <span>{c.name}<div className="muted small">{GROUP_LABEL[c.group] || c.group} · {c.existing ? "update existing" : "add new"}</div></span>
                      <strong>{c.budget != null ? money(c.budget) : ""}</strong>
                    </div>
                  ))}
                </>
              )}
              {preview.incomeCategories.length > 0 && (
                <>
                  <div className="group-title"><span>Income categories</span></div>
                  {preview.incomeCategories.map((c) => (
                    <div className="kv" key={"i-" + c.name}>
                      <span>{c.name}<div className="muted small">{c.existing ? "update existing" : "add new"}</div></span>
                      <strong>{c.budget != null ? money(c.budget) : ""}</strong>
                    </div>
                  ))}
                </>
              )}
              {preview.transactions.length > 0 && (
                <>
                  <div className="group-title"><span>Transactions</span></div>
                  {rangedTx.slice(0, 200).map((tx, index) => (
                    <div className="kv" key={index}>
                      <span>{tx.name}<div className="muted small">{tx.date} · {tx.category || "auto-categorize"}{tx.duplicate ? " · already imported" : ""}</div></span>
                      <strong className={tx.amount < 0 ? "amt-income" : "amt-expense"}>{tx.amount < 0 ? "+" : ""}{moneyExact(Math.abs(tx.amount))}</strong>
                    </div>
                  ))}
                  {rangedTx.length > 200 && <div className="muted small">…and {(rangedTx.length - 200).toLocaleString()} more</div>}
                </>
              )}
            </div>
          )}
          {preview.transactions.length > 0 && (
            <label className="refresh-sheet-option">
              <input type="checkbox" checked={refreshSheet} onChange={(e) => toggleRefreshSheet(e.target.checked)} disabled={Boolean(busy)} />
              <span>
                <strong>Refresh previous spreadsheet entries</strong>
                <small>Replaces older rows from earlier spreadsheet uploads so fixed dates and missing rows come in cleanly without doubling up. Keeps bank-synced and manual entries.</small>
                {refreshSheet && (
                  <small className="refresh-sheet-count">
                    Replaces {(preview.replacingSheetTransactions || 0).toLocaleString()} previous spreadsheet {(preview.replacingSheetTransactions || 0) === 1 ? "entry" : "entries"}
                    {activeRange.startDate || activeRange.endDate ? " in the selected dates" : ""}.
                  </small>
                )}
              </span>
            </label>
          )}
          {hasCategories ? (
            <div className="mode-toggle" role="radiogroup" aria-label="Import mode">
              <button className={mode === "merge" ? "active" : ""} onClick={() => setMode("merge")}>Merge with my existing categories</button>
              <button className={mode === "replace" ? "active" : ""} onClick={() => setMode("replace")}>Replace my categories with this sheet</button>
            </div>
          ) : null}
          <button className="primary big-tap" onClick={commit} disabled={!preview.recognized || Boolean(busy)}>
            {busy && busy !== "Reading workbook…" ? busy : "Import into My Account"}
          </button>
        </div>
      )}
    </section>
  );
}

function PlaidStartDate({ accounts, onSaved }) {
  const saved = accounts.plaidStartDate || "";
  const [open, setOpen] = useState(Boolean(saved));
  const [value, setValue] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { setValue(accounts.plaidStartDate || ""); }, [accounts.plaidStartDate]);

  async function save(next) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const result = await api("/api/plaid/start-date", { method: "POST", body: { startDate: next || null } });
      if (result.plaid_start_date) {
        setNote("Saved! Removed " + result.removedCount.toLocaleString() + " earlier Plaid transaction" + (result.removedCount === 1 ? "" : "s") + ". Your Excel history and live balances are untouched.");
      } else {
        setNote("Cleared. Plaid will import transactions from all dates on the next sync.");
      }
      await onSaved?.();
    } catch (err) {
      setError(err.message || "Could not save the start date.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="plaid-start" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Plaid transactions start date (optional){saved ? " · " + saved : ""}</summary>
      <div className="stack" style={{ marginTop: 8 }}>
        <p className="muted small">Only import Plaid transactions on or after this date (balances still stay live). Saving removes earlier Plaid-synced transactions while keeping your Excel/manual history.</p>
        <label className="field"><span>Start date</span><input type="date" value={value} onChange={(e) => setValue(e.target.value)} /></label>
        <div className="split-2">
          <button className="secondary" disabled={busy || !value} onClick={() => save(value)}>Save</button>
          {saved && <button className="secondary" disabled={busy} onClick={() => save(null)}>Clear</button>}
        </div>
        {note && <div className="toast-success" role="status">✓ {note}</div>}
        {error && <div className="error banner-error" role="alert">{error}</div>}
      </div>
    </details>
  );
}

function AccountsView({ isDemo, showTargets = true, onToggleTargets = () => {} }) {
  const [accounts, setAccounts] = useState(null);
  const [settings, setSettings] = useState(null);
  const [categories, setCategories] = useState([]);
  const [rules, setRules] = useState([]);
  const [meta, setMeta] = useState({ icons: [], colors: [] });
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [environment, setEnvironment] = useState("production");
  const [message, setMessage] = useState("");
  const [csvText, setCsvText] = useState("");
  const [preview, setPreview] = useState(null);
  const [editing, setEditing] = useState(null);
  const [exportText, setExportText] = useState("");
  const [merging, setMerging] = useState(null);

  async function load() {
    const [acct, sett, cats, ruleData, metaData] = await Promise.all([
      api("/api/accounts"),
      api("/api/settings"),
      api("/api/categories"),
      api("/api/rules"),
      api("/api/meta"),
    ]);
    setAccounts(acct);
    setSettings(sett);
    setCategories(cats.categories);
    setRules(ruleData.rules);
    setMeta(metaData);
  }

  useEffect(() => { load().catch((err) => setMessage(err.message)); }, []);

  async function openPlaid(itemId) {
    setMessage("");
    const { link_token: linkToken } = await api("/api/plaid/link-token", { method: "POST", body: itemId ? { item_id: itemId } : {} });
    await loadPlaid();
    const handler = window.Plaid.create({
      token: linkToken,
      onSuccess: async (publicToken, metadata) => {
        await api("/api/plaid/exchange", {
          method: "POST",
          body: {
            public_token: publicToken,
            institution_name: metadata?.institution?.name,
            institution_id: metadata?.institution?.institution_id,
          },
        });
        setMessage(itemId ? "Bank reconnected. This did not use a new Trial slot." : "Account connected and synced.");
        await load();
      },
    });
    handler.open();
  }

  if (!accounts || !settings) return <div className="page"><div className="card">{message || "Loading accounts…"}</div></div>;

  return (
    <div className="page">
      {message && <div className="banner">{message}</div>}

      <SheetImporter onImported={load} />

      <section className="card stack">
        <h2>Plaid Trial</h2>
        <span className="chip">{accounts.slotsUsed} / {accounts.slotsTotal} lifetime connections used</span>
        <p className="muted small">Each household uses its own free Plaid Trial keys. Reconnecting a bank uses Update Mode and does not burn another slot. Removing a connection does not give the slot back.</p>
        <label className="field"><span>Client ID</span><input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" /></label>
        <label className="field"><span>Secret</span><input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
        <label className="field"><span>Environment</span>
          <select value={environment} onChange={(e) => setEnvironment(e.target.value)}>
            <option value="production">production — Plaid Trial</option>
            <option value="sandbox">sandbox — testing</option>
          </select>
        </label>
        <button className="primary" onClick={async () => {
          await api("/api/plaid/credentials", { method: "POST", body: { client_id: clientId, secret, environment } });
          setSecret("");
          setMessage("Plaid keys saved and encrypted.");
          await load();
        }}>Save Plaid keys</button>
        <div className="muted small">{settings.plaid.configured ? `Keys saved for ${settings.plaid.environment}.` : "No Plaid keys saved yet."}</div>
        <button className="secondary" onClick={() => openPlaid().catch((err) => setMessage(err.message))}>Connect a bank</button>
        <label className="field"><span>Auto-sync</span>
          <select value={accounts.syncInterval} onChange={async (e) => { await api("/api/settings", { method: "PATCH", body: { sync_interval: e.target.value } }); await load(); }}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="manual">Manual only</option>
          </select>
        </label>
        <button className="secondary" onClick={async () => {
          try {
            await api("/api/plaid/sync", { method: "POST", body: {} });
            setMessage("Sync finished.");
            await load();
          } catch (err) { setMessage(err.message); }
        }}>Sync now</button>
        <PlaidStartDate accounts={accounts} onSaved={load} />

        {accounts.items.map((item) => (
          <div className="kv" key={item.id}>
            <span>{item.institution_name}</span>
            <span className="tx-actions">
              <button className="cat-pill" onClick={() => openPlaid(item.id).catch((err) => setMessage(err.message))}>Reconnect</button>
              <button className="cat-pill" onClick={async () => {
                if (!confirm("Remove this bank? Plaid Trial will not restore the lifetime slot.")) return;
                const result = await api(`/api/plaid/items/${item.id}/remove`, { method: "POST", body: {} });
                setMessage(result.warning);
                await load();
              }}>Remove</button>
            </span>
          </div>
        ))}
      </section>

      <section className="card">
        <h2>Balances</h2>
        {accounts.accounts.filter((account) => !account.is_business).map((account) => (
          <div className="kv" key={account.id}>
            <span>{account.name}<div className="muted small">{account.asset_class}{account.mask ? ` · ${account.mask}` : ""}</div></span>
            <strong>{money(account.current_balance)}</strong>
          </div>
        ))}
      </section>

      <BudgetTargetsToggle showTargets={showTargets} onToggleTargets={onToggleTargets} />

      <section className="card stack">
        <h2>Categories</h2>
        <p className="muted small">{showTargets ? "Rename, regroup, rebudget, merge, or delete." : "Rename, regroup, merge, or delete."} Tap Merge to combine a duplicate category into another one. New workspaces start with the stock categories.</p>
        {["expense", "income"].map((kind) => (
          <div key={kind}>
            <div className="group-title"><span>{kind === "expense" ? "Expense categories" : "Income categories"}</span></div>
            {categories.filter((category) => category.kind === kind).map((category) => (
              <div className="cat-manage-row" key={category.id}>
              <button className="choice" onClick={() => setEditing(category)}>
                <span className="icon">{category.icon}</span>
                <span style={{ flex: 1 }}>{category.name}<div className="muted small">{kind === "expense" ? `${GROUP_LABEL[category.group_name]}${showTargets ? ` · ${money(category.monthly_budget)}` : ""}` : (showTargets && category.monthly_budget ? `Income · ${money(category.monthly_budget)} target` : "Income")}</div></span>
                </button>
                <button type="button" className="cat-pill merge-row-btn" onClick={() => setMerging(category)} aria-label={"Merge " + category.name + " into another category"}>Merge</button>
              </div>
            ))}
          </div>
        ))}
        <button className="secondary" onClick={() => setEditing({ name: "", kind: "expense", group_name: "discretionary", monthly_budget: 0, icon: "•", color: "#475569" })}>Add category</button>
        <button className="secondary" onClick={async () => {
          if (!confirm("Replace your categories with the stock categories? Existing transactions will become uncategorized.")) return;
          await api("/api/categories/reset", { method: "POST", body: { preset: "stock" } });
          await load();
        }}>Reset to Stock Categories</button>
      </section>

      <section className="card">
        <h2>Learned rules</h2>
        {rules.length === 0 && <p className="muted small">Rules appear when you recategorize a merchant or choose “Always ignore” for one. Delete an “Always ignored” rule to stop auto-ignoring that merchant.</p>}
        {rules.map((rule) => (
          <div className="kv" key={rule.id}>
            <span>{rule.label || rule.pattern}<div className="muted small">{rule.ignore_tx ? "Always ignored from budget" : `${rule.match_type} → ${rule.category_name || "—"}`}</div></span>
            <button className="cat-pill" onClick={async () => { await api(`/api/rules/${rule.id}`, { method: "DELETE" }); await load(); }}>Delete</button>
          </div>
        ))}
      </section>

      <section className="card stack">
        <h2>CSV import</h2>
        <p className="muted small">Use this when a bank is offline. Map the columns, then Ledger categorizes each row.</p>
        <input type="file" accept=".csv,text/csv" onChange={async (event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          const text = await file.text();
          setCsvText(text);
          setPreview(await api("/api/import/preview", { method: "POST", body: { csv: text } }));
        }} />
        {preview && (
          <CsvMapper
            preview={preview}
            onImport={async (mapping, positiveIsExpense) => {
              const result = await api("/api/import/csv", { method: "POST", body: { csv: csvText, mapping, positiveIsExpense } });
              setMessage(`Imported ${result.imported} transactions.`);
              await load();
            }}
          />
        )}
      </section>

      <section className="card stack">
        <h2>Private summary</h2>
        <button className="primary" onClick={async () => {
          const result = await api("/api/export/summary");
          setExportText(result.markdown);
          try { await navigator.clipboard.writeText(result.markdown); setMessage("Summary copied."); } catch { setMessage("Summary ready to copy."); }
        }}>Export private summary (for ChatGPT)</button>
        {exportText && <textarea rows={8} readOnly value={exportText} />}
        {isDemo && <button className="secondary" onClick={async () => { await api("/api/demo/reset", { method: "POST", body: {} }); setMessage("Example data restored."); await load(); }}>Reset example data</button>}
      </section>

      {editing && (
        <CategoryEditor
          showTargets={showTargets}
          category={editing}
          meta={meta}
          onClose={() => setEditing(null)}
          onSave={async (payload) => {
            if (editing.id) await api(`/api/categories/${editing.id}`, { method: "PATCH", body: payload });
            else await api("/api/categories", { method: "POST", body: payload });
            setEditing(null);
            await load();
          }}
          onDelete={editing.id ? async () => {
            await api(`/api/categories/${editing.id}`, { method: "DELETE" });
            setEditing(null);
            await load();
          } : null}
          onMerge={editing.id ? () => { setMerging(editing); setEditing(null); } : null}
        />
      )}

      {merging && (
        <MergeCategorySheet
          source={merging}
          categories={categories}
          onClose={() => setMerging(null)}
          onMerged={async (result) => {
            setMerging(null);
            await load();
            setMessage(mergeMessage(result));
          }}
        />
      )}
    </div>
  );
}

function mergeMessage(result) {
  const n = Number(result?.movedTransactions) || 0;
  return "Merged " + result.mergedFrom + " into " + result.mergedInto + " (" + n + " transaction" + (n === 1 ? "" : "s") + " moved)";
}

function MergeCategorySheet({ source, categories, onClose, onMerged }) {
  const [targetId, setTargetId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = categories.filter((category) => category.kind === source.kind && category.id !== source.id);
  const target = options.find((category) => category.id === targetId) || null;
  const known = ["essential", "discretionary", "savings"];
  const sections = source.kind === "income"
    ? [{ key: "income", label: "Income", items: options }]
    : [
        ...known.map((group) => ({ key: group, label: GROUP_LABEL[group], items: options.filter((category) => category.group_name === group) })),
        { key: "other", label: "Other", items: options.filter((category) => !known.includes(category.group_name)) },
      ];
  const visibleSections = sections.filter((section) => section.items.length > 0);

  async function merge() {
    if (!target || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/categories/" + source.id + "/merge", { method: "POST", body: { targetCategoryId: target.id } });
      await onMerged(result);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-card stack merge-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label={"Merge " + source.name}>
        <h3>Merge “{source.name}”</h3>
        <p className="muted small">Choose the {source.kind === "income" ? "income" : "expense"} category to keep. Tap one below.</p>
        {visibleSections.length === 0 && <div className="muted small">There is no other {source.kind} category to merge into.</div>}
        {visibleSections.map((section) => (
          <div key={section.key}>
            <div className="group-title"><span>{section.label}</span></div>
            {section.items.map((category) => (
              <button
                type="button"
                key={category.id}
                className={"choice merge-choice" + (category.id === targetId ? " selected" : "")}
                aria-pressed={category.id === targetId}
                onClick={() => setTargetId(category.id)}
              >
                <span className="icon">{category.icon}</span>
                <span style={{ flex: 1 }}>{category.name}</span>
                {category.id === targetId && <span className="merge-check" aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        ))}
        <div className="merge-footer stack">
        {target && (
          <p className="small merge-explain">Moves all transactions &amp; rules from {source.name} into {target.name} and removes {source.name}.</p>
        )}
        {error && <div className="error small">{error}</div>}
        <button type="button" className="primary big-tap" disabled={!target || busy} onClick={merge}>
          {busy ? "Merging…" : target ? "Merge into " + target.name : "Merge into…"}
        </button>
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function CategoryEditor({ category, meta, onClose, onSave, onDelete, onMerge, showTargets = true }) {
  const [form, setForm] = useState(category);
  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet-card stack" onClick={(event) => event.stopPropagation()}>
        <h3>{category.id ? "Edit category" : "New category"}</h3>
        <label className="field"><span>Name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="field"><span>Type</span>
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} disabled={Boolean(category.id)}>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
          </select>
        </label>
        {form.kind === "expense" && (
          <label className="field"><span>Group</span>
            <select value={form.group_name} onChange={(e) => setForm({ ...form, group_name: e.target.value })}>
              <option value="essential">Essential / Base</option>
              <option value="discretionary">Discretionary</option>
              <option value="savings">Savings / Investing</option>
            </select>
          </label>
        )}
        {showTargets && <label className="field"><span>{form.kind === "income" ? "Monthly income target" : "Monthly budget"}</span><input type="number" value={form.monthly_budget} onChange={(e) => setForm({ ...form, monthly_budget: e.target.value })} /></label>}
        <div className="pills">{(meta.icons || []).map((icon) => <button key={icon} className={`pill ${form.icon === icon ? "active" : ""}`} onClick={() => setForm({ ...form, icon })}>{icon}</button>)}</div>
        <div className="pills">{(meta.colors || []).map((color) => <button key={color} className="pill" style={{ background: color, color: "white" }} onClick={() => setForm({ ...form, color })}>{form.color === color ? "✓" : " "}</button>)}</div>
        <button className="primary" onClick={() => onSave({ ...form, monthly_budget: Number(form.monthly_budget) || 0 })}>Save</button>
        {onMerge && <button type="button" className="secondary merge-editor-btn" onClick={onMerge}>⇄ Merge into another category</button>}
        {onDelete && <button className="danger" onClick={onDelete}>Delete category</button>}
      </div>
    </div>
  );
}

function CsvMapper({ preview, onImport }) {
  const [mapping, setMapping] = useState(preview.mapping);
  const [positiveIsExpense, setPositiveIsExpense] = useState(true);
  const fields = [
    ["date", "Date"],
    ["description", "Description"],
    ["amount", "Amount"],
    ["debit", "Debit"],
    ["credit", "Credit"],
  ];
  return (
    <div className="stack">
      <div className="muted small">{preview.rowCount} rows. Match each field to a column.</div>
      {fields.map(([key, label]) => (
        <label className="field" key={key}>
          <span>{label}</span>
          <select
            value={mapping[key] ?? ""}
            onChange={(event) => setMapping({ ...mapping, [key]: event.target.value === "" ? null : Number(event.target.value) })}
          >
            <option value="">Not used</option>
            {preview.headers.map((header, index) => (
              <option key={`${header}-${index}`} value={index}>{header || `Column ${index + 1}`}</option>
            ))}
          </select>
        </label>
      ))}
      <label className="toggle small">
        <span>Positive amounts are expenses</span>
        <button className={`switch ${positiveIsExpense ? "on" : ""}`} onClick={() => setPositiveIsExpense(!positiveIsExpense)}><i /></button>
      </label>
      <button className="primary" onClick={() => onImport(mapping, positiveIsExpense)}>Import and auto-categorize</button>
    </div>
  );
}

function loadPlaid() {
  if (window.Plaid) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
    script.onload = resolve;
    script.onerror = () => reject(new Error("Could not load Plaid Link"));
    document.head.appendChild(script);
  });
}
