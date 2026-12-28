export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const input = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((item) => item.some((cell) => String(cell).trim() !== ""));
}

export function guessMapping(headers) {
  const lower = headers.map((header) => String(header).trim().toLowerCase());
  const find = (candidates) => {
    const index = lower.findIndex((header) => candidates.some((candidate) => header.includes(candidate)));
    return index >= 0 ? index : null;
  };
  return {
    date: find(["date", "posted", "transaction date"]),
    description: find(["description", "memo", "name", "payee", "merchant"]),
    amount: find(["amount", "value"]),
    debit: find(["debit", "withdrawal"]),
    credit: find(["credit", "deposit"]),
  };
}

function parseAmount(value) {
  if (value == null || value === "") return null;
  const cleaned = String(value).replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function parseDate(value) {
  const raw = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const match = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!match) return null;
  const month = match[1].padStart(2, "0");
  const day = match[2].padStart(2, "0");
  let year = match[3];
  if (year.length === 2) year = `20${year}`;
  return `${year}-${month}-${day}`;
}

export function rowsToTransactions(rows, mapping, { positiveIsExpense = true } = {}) {
  if (!rows.length) return [];
  const body = rows.slice(1);
  const transactions = [];
  for (const row of body) {
    const date = mapping.date == null ? null : parseDate(row[mapping.date]);
    const description = mapping.description == null ? "" : String(row[mapping.description] || "").trim();
    let amount = null;
    if (mapping.amount != null) {
      amount = parseAmount(row[mapping.amount]);
      if (amount != null && !positiveIsExpense) amount = -amount;
    } else {
      const debit = mapping.debit == null ? null : parseAmount(row[mapping.debit]);
      const credit = mapping.credit == null ? null : parseAmount(row[mapping.credit]);
      if (debit) amount = Math.abs(debit);
      else if (credit) amount = -Math.abs(credit);
    }
    if (!date || !description || amount == null || amount === 0) continue;
    transactions.push({ date, name: description, merchant_name: description, amount });
  }
  return transactions;
}
