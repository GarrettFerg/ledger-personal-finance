import { useEffect, useMemo, useState } from "react";
import { money } from "./api.js";
import { DONUT_MODES, buildDonutBuckets, defaultDonutMode, donutView } from "./spendingDonut.js";

function DonutRing({ slices }) {
  const size = 220;
  const stroke = 16;
  const radius = (size - stroke) / 2 - 2;
  const circumference = 2 * Math.PI * radius;
  const gap = slices.length > 1 ? 4 : 0;
  let offset = 0;
  return (
    <svg className="donut-svg" viewBox={`0 0 ${size} ${size}`} role="img" aria-hidden="true" focusable="false">
      <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#e8eeec" strokeWidth={stroke} />
      <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
        {slices.map((slice) => {
          const length = slice.share * circumference;
          const drawn = Math.max(0.5, length - gap);
          const dashOffset = -(offset + gap / 2);
          offset += length;
          return (
            <circle
              key={slice.key}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={slice.color}
              strokeWidth={stroke}
              strokeDasharray={`${drawn} ${circumference - drawn}`}
              strokeDashoffset={dashOffset}
            />
          );
        })}
      </g>
    </svg>
  );
}

export default function SpendingDonut({ donut, showTargets = true }) {
  const [mode, setMode] = useState(defaultDonutMode(showTargets));
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!touched) setMode(defaultDonutMode(showTargets));
  }, [showTargets, touched]);

  const rows = useMemo(() => buildDonutBuckets(donut), [donut]);
  const view = useMemo(() => donutView(rows, mode), [rows, mode]);
  const centerLabel = DONUT_MODES.find((item) => item.key === mode)?.center || "";

  return (
    <section className="card donut-card" aria-label="Income, savings, essentials, and discretionary">
      <div className="donut-wrap">
        <DonutRing slices={view.slices} />
        <div className="donut-center">
          <div className="donut-center-label">{centerLabel}</div>
          <div className="donut-center-value">{money(Math.round(view.center))}</div>
        </div>
      </div>
      <div className="donut-tabs" role="tablist" aria-label="Actual, planned, spent, or remaining">
        {DONUT_MODES.map((item) => (
          <button
            key={item.key}
            role="tab"
            type="button"
            aria-selected={mode === item.key}
            className={`donut-tab ${mode === item.key ? "active" : ""}`}
            onClick={() => { setTouched(true); setMode(item.key); }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="donut-rows">
        {view.items.map((item) => (
          <div className="donut-row" key={item.key}>
            <span className="donut-bucket" style={{ background: item.pill, color: item.text }}>
              <span className="donut-dot" style={{ background: item.color }} />
              {item.label}
            </span>
            <span className="donut-amount">
              {money(Math.round(item.value))} <span className="donut-pct">({item.pct}%)</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
