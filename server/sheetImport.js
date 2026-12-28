import crypto from "node:crypto";
import * as XLSX from "xlsx";
import { parseCsv } from "./csv.js";
import {
  DEFAULT_EXPENSE_CATEGORIES,
  GENERIC_EXPENSE_CATEGORIES,
} from "./categories.js";

export const MAX_SHEET_BYTES = 25 * 1024 * 1024;

const EXPENSE_HEADER = /^(expense|expenses|expense categor(y|ies)|spending categor(y|ies)|outgoing categor(y|ies)|categor[ií]as? de gastos|gastos)$/i;
const INCOME_HEADER = /^(income|incomes|income categor(y|ies)|revenue|income sources|categor[ií]as? de ingresos|ingresos)$/i;
const BUDGET_WORD = /(budget|planned|plan|monthly|month|target|allowance|presupuesto|mensual)/i;
const ANNUAL_WORD = /(annual|yearly|year|anual)/i;
const GROUP_WORD = /^(group|type|kind|section|grupo)$/i;
const TOTAL_WORD = /^(total|totals|subtotal|sum|grand total|balance|remaining|difference|net)\b/i;
// Transaction rows: only exact summary labels count as summary rows, so a real
// merchant such as "Total Wine" or "Netflix" is never dropped.
const SUMMARY_ROW = /^(totals?|sub[\s-]?totals?|sum|grand\s+total|net|net\s+(income|total|pay|worth|savings?)|balance|remaining|difference)(\s+(expenses?|income|incomes|spending|amount|paid|for\s+(the\s+)?(month|year|period)))?\s*:?$/i;

function isSummaryLabel(value) {
  const text = cellText(value);
  return Boolean(text) && SUMMARY_ROW.test(text);
}
const NOTES_WORD = /^(notes?|comments?|notas?)$/i;

const DATE_COL = /^(date|posted|posted date|posted on|transaction date|posting date|fecha)\b/i;
const DESC_COL = /(description|merchant|payee|memo|details|narrative|descripci|store|vendor|source)/i;
const DESC_STRONG = /^(store\s*\/?\s*vendor|store|vendor|source|merchant|payee|description|paid to|name)\b/i;
const NOTES_COL = /^(notes?|comments?|memo|notas?)\b/i;
const SKIP_SHEET = /^(instructions?|readme|help|how to|dashboard|charts?|graphs?)\b/i;
const NAME_COL = /^name$/i;
const AMOUNT_COL = /^(amount|value|transaction amount|monto|importe|total|cost|\$)$|amount|\bcost\b/i;
const DEBIT_COL = /(debit|withdrawal|charge|spent|outflow)/i;
const CREDIT_COL = /(credit|deposit|inflow)/i;
const CATEGORY_COL = /(categor|category)/i;
const TYPE_COL = /^(type|transaction type|income\/expense|kind|dr\/cr)$/i;

const KNOWN_GROUPS = new Map();
for (const category of [...DEFAULT_EXPENSE_CATEGORIES, ...GENERIC_EXPENSE_CATEGORIES]) {
  KNOWN_GROUPS.set(norm(category.name), category.group);
}

export function norm(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function cellText(value) {
  if (value == null) return "";
  if (value instanceof Date) return isoDate(value);
  return String(value).replace(/\s+/g, " ").trim();
}

function isoDate(date) {
  // Round to the nearest minute so 23:59:59.999 float noise doesn't land on the previous day.
  const rounded = new Date(Math.round(date.getTime() / 60000) * 60000);
  // A Date may be UTC midnight or local midnight for a date-only cell.
  // Prefer whichever clock reads midnight; fall back to local time for real timestamps.
  const utcMidnight = rounded.getUTCHours() === 0 && rounded.getUTCMinutes() === 0;
  const localMidnight = rounded.getHours() === 0 && rounded.getMinutes() === 0;
  const useUtc = utcMidnight && !localMidnight;
  const y = useUtc ? rounded.getUTCFullYear() : rounded.getFullYear();
  const m = String((useUtc ? rounded.getUTCMonth() : rounded.getMonth()) + 1).padStart(2, "0");
  const d = String(useUtc ? rounded.getUTCDate() : rounded.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
}

function serialToIso(value, date1904 = false) {
  if (!Number.isFinite(value) || value < 1 || value > 2958465) return null;
  // Excel serials are timezone-free. Round to the nearest minute to absorb float noise
  // (e.g. 46356.99999 stored for 2026-12-01) without moving genuine times of day.
  const rounded = Math.round(value * 1440) / 1440;
  const parsed = XLSX.SSF.parse_date_code(rounded, date1904 ? { date1904: true } : undefined);
  if (!parsed || !parsed.y || !parsed.m || !parsed.d) return null;
  return parsed.y + "-" + String(parsed.m).padStart(2, "0") + "-" + String(parsed.d).padStart(2, "0");
}

function isDateFormatted(cell) {
  if (!cell || cell.z == null) return false;
  try {
    return Boolean(XLSX.SSF.is_date(cell.z));
  } catch {
    return false;
  }
}

export function parseMoney(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return null;
  let text = String(value).trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (/^-/.test(text) || /-$/.test(text)) negative = true;
  text = text.replace(/[$,\s]/g, "").replace(/^-|-$/g, "").replace(/usd/i, "");
  if (!/^\d*\.?\d+$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isFinite(number)) return null;
  return negative ? -number : number;
}

function isIntegerLike(value) {
  if (typeof value === "number") return Number.isInteger(value);
  return /^\d{1,4}\.?$/.test(cellText(value));
}

export function parseDateCell(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return isoDate(value);
  if (typeof value === "number") return serialToIso(value);
  const raw = String(value).trim();
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) return match[1] + "-" + match[2].padStart(2, "0") + "-" + match[3].padStart(2, "0");
  match = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (match) {
    let year = match[3];
    if (year.length === 2) year = "20" + year;
    return year + "-" + match[1].padStart(2, "0") + "-" + match[2].padStart(2, "0");
  }
  match = raw.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (match) {
    const parsed = new Date(match[1] + " " + match[2] + ", " + match[3]);
    if (!Number.isNaN(parsed.getTime())) return isoDate(parsed);
  }
  return null;
}

function decodeUpload({ filename = "", data = "" } = {}) {
  let base64 = String(data || "");
  const comma = base64.indexOf(",");
  if (/^data:/i.test(base64) && comma !== -1) base64 = base64.slice(comma + 1);
  base64 = base64.replace(/\s+/g, "");
  if (!base64) throw Object.assign(new Error("Choose an .xlsx or .csv file first."), { status: 400 });
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) throw Object.assign(new Error("That file looks empty."), { status: 400 });
  if (buffer.length > MAX_SHEET_BYTES) throw Object.assign(new Error("That file is too large (8 MB max)."), { status: 413 });
  return { buffer, filename: String(filename || "") };
}

export function readWorkbookSheets(upload) {
  const { buffer, filename } = decodeUpload(upload);
  const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isOle = buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
  const looksCsv = /\.(csv|tsv|txt)$/i.test(filename) || (!isZip && !isOle);
  if (looksCsv && !isZip && !isOle) {
    const text = buffer.toString("utf8");
    if (/\u0000/.test(text.slice(0, 2000))) {
      throw Object.assign(new Error("That file isn't an Excel or CSV file."), { status: 400 });
    }
    const rows = parseCsv(text).map((row) => row.map((cell) => cell));
    return [{ name: filename.replace(/\.[^.]+$/, "") || "CSV", rows }];
  }
  let workbook;
  try {
    // cellDates: false keeps date cells as raw Excel serial numbers, which carry no
    // timezone and no JS Date rounding, so parseDateCell can read the exact calendar day.
    workbook = XLSX.read(buffer, { type: "buffer", cellDates: false, dense: false });
  } catch {
    throw Object.assign(new Error("Couldn't read that file. Download it from Google Sheets as Microsoft Excel (.xlsx) or CSV."), { status: 400 });
  }
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const rows = sheet && sheet["!ref"]
      ? XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true })
      : [];
    const range = sheet && sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]) : null;
    return {
      name,
      rows: rows.map((row, ri) => {
        if (!Array.isArray(row)) return [];
        if (!range) return row;
        // Turn date-formatted serials into "YYYY-MM-DD" text so header detection and
        // budget tables never mistake a date serial (e.g. 46357) for a dollar amount.
        return row.map((value, ci) => {
          if (typeof value !== "number") return value;
          const cell = sheet[XLSX.utils.encode_cell({ r: range.s.r + ri, c: range.s.c + ci })];
          if (!isDateFormatted(cell)) return value;
          return serialToIso(value, date1904) ?? value;
        });
      }),
    };
  });
}

function headerKind(value) {
  const text = cellText(value).replace(/[:：]$/, "").trim();
  if (!text) return null;
  if (EXPENSE_HEADER.test(text)) return "expense";
  if (INCOME_HEADER.test(text)) return "income";
  return null;
}

function findSectionHeaders(rows) {
  const headers = [];
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      const kind = headerKind(cell);
      if (kind) headers.push({ r, c, kind });
    });
  });
  return headers;
}

function detectTransactionHeader(rows) {
  const limit = Math.min(rows.length, 40);
  for (let r = 0; r < limit; r += 1) {
    const row = rows[r] || [];
    const texts = row.map(cellText);
    const date = texts.findIndex((t) => DATE_COL.test(t));
    if (date === -1) continue;
    let desc = texts.findIndex((t, i) => i !== date && DESC_STRONG.test(t) && !NOTES_COL.test(t));
    if (desc === -1) desc = texts.findIndex((t, i) => i !== date && DESC_COL.test(t) && !NOTES_COL.test(t) && !CATEGORY_COL.test(t));
    if (desc === -1) desc = texts.findIndex((t, i) => i !== date && NAME_COL.test(t));
    if (desc === -1) desc = texts.findIndex((t, i) => i !== date && DESC_COL.test(t) && !CATEGORY_COL.test(t));
    const debit = texts.findIndex((t, i) => i !== desc && DEBIT_COL.test(t) && !CATEGORY_COL.test(t));
    const credit = texts.findIndex((t, i) => i !== desc && CREDIT_COL.test(t) && !CATEGORY_COL.test(t));
    let amount = texts.findIndex((t, i) => i !== date && i !== desc && i !== debit && i !== credit && AMOUNT_COL.test(t) && !BUDGET_WORD.test(t) && !CATEGORY_COL.test(t));
    if (desc === -1) continue;
    if (amount === -1 && debit === -1 && credit === -1) continue;
    const category = texts.findIndex((t, i) => i !== desc && i !== amount && CATEGORY_COL.test(t));
    const type = texts.findIndex((t, i) => i !== desc && i !== category && TYPE_COL.test(t));
    const notes = texts.findIndex((t, i) => i !== desc && NOTES_COL.test(t));
    return {
      r, date, desc, amount,
      debit: debit === -1 ? null : debit,
      credit: credit === -1 ? null : credit,
      category: category === -1 ? null : category,
      type: type === -1 ? null : type,
      notes: notes === -1 ? null : notes,
      categoryHeader: category === -1 ? "" : texts[category],
    };
  }
  return null;
}

// Which side of the ledger a whole tab belongs to, from its category header or tab name.
function sheetLedgerKind(sheetName, header) {
  const cat = norm(header?.categoryHeader || "");
  if (/income|revenue/.test(cat) && !/expense/.test(cat)) return "income";
  if (/expense|spending/.test(cat)) return "expense";
  const name = norm(sheetName);
  if (/categor/.test(name)) return null;
  if (/^income\b|^ingresos\b/.test(name)) return "income";
  if (/^expenses?\b|^spending\b|^gastos\b/.test(name)) return "expense";
  return null;
}

function columnValues(rows, col, from, to) {
  const out = [];
  for (let r = from; r < to; r += 1) out.push(rows[r]?.[col]);
  return out;
}

function looksLikeIndexColumn(values) {
  const filled = values.filter((v) => cellText(v) !== "");
  if (!filled.length) return false;
  return filled.every(isIntegerLike) && filled.every((v) => Number(cellText(v).replace(/\.$/, "")) <= 500);
}

function looksLikeMoneyColumn(values) {
  const filled = values.filter((v) => cellText(v) !== "");
  if (!filled.length) return false;
  const money = filled.filter((v) => parseMoney(v) != null);
  return money.length / filled.length >= 0.6;
}

function groupFromCell(value) {
  const text = norm(value);
  if (/^(essential|base|fixed|needs?|necessary|bills?)/.test(text)) return "essential";
  if (/^(discretionary|wants?|fun|variable|optional)/.test(text)) return "discretionary";
  if (/^(savings?|invest|saving)/.test(text)) return "savings";
  return null;
}

function extractCategoryBlock(rows, header, headers, sheetName) {
  const sameRow = headers.filter((h) => h.r === header.r && h.c > header.c).sort((a, b) => a.c - b.c)[0];
  const width = Math.max(...rows.map((row) => row.length), 0);
  const blockEnd = sameRow ? sameRow.c : width;
  // End row: next section header below within this block's columns, or end of sheet.
  let endRow = rows.length;
  for (const other of headers) {
    if (other.r > header.r && other.c >= header.c - 1 && other.c < blockEnd && other.r < endRow) endRow = other.r;
  }

  // Name column: header's own column unless it holds only index numbers and the right column holds names.
  let nameCol = header.c;
  const own = columnValues(rows, header.c, header.r + 1, endRow);
  const right = columnValues(rows, header.c + 1, header.r + 1, endRow);
  if (header.c + 1 < blockEnd && looksLikeIndexColumn(own) && right.some((v) => cellText(v) && !isIntegerLike(v))) {
    nameCol = header.c + 1;
  } else if (!own.some((v) => cellText(v)) && header.c + 1 < blockEnd && right.some((v) => cellText(v))) {
    nameCol = header.c + 1;
  }

  const candidateCols = [];
  for (let c = nameCol + 1; c < blockEnd; c += 1) candidateCols.push(c);
  if (nameCol === header.c && header.c - 1 >= 0 && !headers.some((h) => h.c === header.c - 1)) {
    // left column is usually the numbering; only consider it if it's not an index
  }

  let budgetCol = null;
  let groupCol = null;
  let annual = false;
  for (const c of candidateCols) {
    const label = cellText(rows[header.r]?.[c]) || cellText(rows[header.r + 1]?.[c]);
    if (NOTES_WORD.test(label)) continue;
    if (GROUP_WORD.test(label)) { groupCol = c; continue; }
    if (BUDGET_WORD.test(label) && budgetCol == null) {
      budgetCol = c;
      annual = ANNUAL_WORD.test(label) && !/month/i.test(label);
    }
  }
  if (budgetCol == null) {
    for (const c of candidateCols) {
      if (c === groupCol) continue;
      const label = cellText(rows[header.r]?.[c]);
      if (NOTES_WORD.test(label)) continue;
      const values = columnValues(rows, c, header.r + 1, endRow);
      if (looksLikeMoneyColumn(values) && !looksLikeIndexColumn(values)) { budgetCol = c; break; }
      // money column where values include decimals or currency even if some are ints
      if (looksLikeMoneyColumn(values) && values.some((v) => typeof v === "number" && !Number.isInteger(v) || /[$.,]/.test(cellText(v)))) { budgetCol = c; break; }
    }
  }
  if (groupCol == null) {
    for (const c of candidateCols) {
      const values = columnValues(rows, c, header.r + 1, endRow).filter((v) => cellText(v));
      if (values.length && values.filter((v) => groupFromCell(v)).length / values.length >= 0.6) { groupCol = c; break; }
    }
  }

  const items = [];
  let blanks = 0;
  for (let r = header.r + 1; r < endRow; r += 1) {
    const row = rows[r] || [];
    if (row.some((cell) => headerKind(cell))) break;
    let name = cellText(row[nameCol]);
    if (!name) {
      blanks += 1;
      // stop after a long empty stretch unless numbering continues (template rows)
      const numbered = isIntegerLike(row[nameCol - 1]) || isIntegerLike(row[header.c]);
      if (blanks >= 3 && !numbered) break;
      continue;
    }
    blanks = 0;
    if (isIntegerLike(name) && cellText(row[nameCol + 1]) && nameCol + 1 < blockEnd) {
      name = cellText(row[nameCol + 1]);
    }
    if (isIntegerLike(name) || TOTAL_WORD.test(name) || NOTES_WORD.test(name)) continue;
    if (/^(category|categories|name)$/i.test(name)) continue;
    name = name.replace(/^\d{1,3}[.)]\s+/, "").trim();
    if (!name || name.length > 80) continue;
    let budget = null;
    if (budgetCol != null) {
      const value = parseMoney(row[budgetCol]);
      if (value != null) budget = Math.abs(annual ? value / 12 : value);
    }
    const group = groupCol != null ? groupFromCell(row[groupCol]) : null;
    items.push({ name, kind: header.kind, budget, group, sheet: sheetName });
  }
  return items;
}

function detectBudgetTable(rows, sheetName) {
  const limit = Math.min(rows.length, 25);
  for (let r = 0; r < limit; r += 1) {
    const texts = (rows[r] || []).map(cellText);
    const budgetCols = texts.map((t, i) => (t && BUDGET_WORD.test(t) && !/actual|spent|paid/i.test(t) ? i : -1)).filter((i) => i !== -1);
    if (!budgetCols.length) continue;
    let nameCol = texts.findIndex((t, i) => t && !budgetCols.includes(i) && /(categor|expense|item|name|description|budget item|line)/i.test(t));
    if (nameCol === -1) {
      nameCol = texts.findIndex((t, i) => !budgetCols.includes(i) && columnValues(rows, i, r + 1, rows.length).some((v) => cellText(v) && parseMoney(v) == null && !parseDateCell(v)));
    }
    if (nameCol === -1) continue;
    const budgetCol = budgetCols.find((i) => i !== nameCol);
    if (budgetCol == null) continue;
    const label = texts[budgetCol];
    const annual = ANNUAL_WORD.test(label) && !/month/i.test(label);
    const kindCol = texts.findIndex((t) => /^(type|kind|income\/expense)$/i.test(t));
    const groupCol = texts.findIndex((t) => GROUP_WORD.test(t) && t && !/^(type|kind)$/i.test(t));
    const items = [];
    let blanks = 0;
    for (let i = r + 1; i < rows.length; i += 1) {
      const row = rows[i] || [];
      let name = cellText(row[nameCol]);
      if (!name) { blanks += 1; if (blanks >= 3) break; continue; }
      blanks = 0;
      if (isIntegerLike(name)) continue;
      if (TOTAL_WORD.test(name) || headerKind(name)) continue;
      name = name.replace(/^\d{1,3}[.)]\s+/, "").trim();
      const value = parseMoney(row[budgetCol]);
      if (value == null) continue;
      const kindText = kindCol !== -1 ? norm(row[kindCol]) : "";
      const kind = /income|revenue/.test(kindText) ? "income" : null;
      const group = groupCol !== -1 ? groupFromCell(row[groupCol]) : groupFromCell(kindText);
      items.push({ name, kind, budget: Math.abs(annual ? value / 12 : value), group, sheet: sheetName });
    }
    if (items.length) return items;
  }
  return [];
}

function extractTransactions(rows, header, sheetName) {
  const out = [];
  for (let r = header.r + 1; r < rows.length; r += 1) {
    const row = rows[r] || [];
    const date = parseDateCell(row[header.date]);
    const rawName = header.desc != null && header.desc !== -1 ? cellText(row[header.desc]) : "";
    let amount = null;
    let direction = null; // "expense" | "income"
    if (header.amount !== -1 && header.amount != null) {
      amount = parseMoney(row[header.amount]);
    }
    if ((amount == null || amount === 0) && (header.debit != null || header.credit != null)) {
      const debit = header.debit != null ? parseMoney(row[header.debit]) : null;
      const credit = header.credit != null ? parseMoney(row[header.credit]) : null;
      if (debit) { amount = Math.abs(debit); direction = "expense"; }
      else if (credit) { amount = Math.abs(credit); direction = "income"; }
    }
    if (!date || amount == null || amount === 0) continue;
    const category = header.category != null ? cellText(row[header.category]) : "";
    const type = header.type != null ? norm(row[header.type]) : "";
    const notes = header.notes != null ? cellText(row[header.notes]) : "";
    // Blank Store / Vendor or Source: keep the row, naming it from its category or notes.
    const name = rawName || category || notes || (header.ledgerKind === "income" ? "Income" : "Expense");
    if (isSummaryLabel(name) || isSummaryLabel(rawName) || (!rawName && isSummaryLabel(category))) continue;
    const example = /^examples?\s*:?$/i;
    if (example.test(cellText(row[header.date])) || example.test(rawName) || example.test(category) || example.test(notes)) continue;
    if (row.some((cell) => typeof cell === "string" && example.test(cell.trim()))) continue;
    if (!direction && type) {
      if (/income|credit|deposit|refund/.test(type)) direction = "income";
      else if (/expense|debit|purchase|withdraw|spend/.test(type)) direction = "expense";
    }
    out.push({ date, name, amount, direction, category: category || null, notes: notes || null, sheet: sheetName, ledgerKind: header.ledgerKind || null });
  }
  return out;
}

function inferGroup(name, explicit) {
  if (explicit) return explicit;
  return KNOWN_GROUPS.get(norm(name)) || "discretionary";
}

/**
 * Parse an uploaded workbook/CSV into detected categories, budgets and transactions.
 * existingCategories: the signed-in user's categories (used to match names and kinds).
 */
export function analyzeUpload(upload, existingCategories = []) {
  const sheets = readWorkbookSheets(upload);
  const expense = new Map();
  const income = new Map();
  const budgetRows = [];
  const rawTransactions = [];
  const sheetSummaries = [];

  const existingByName = new Map();
  for (const category of existingCategories) {
    const key = norm(category.name);
    if (!existingByName.has(key)) existingByName.set(key, category);
  }

  for (const sheet of sheets) {
    const rows = sheet.rows || [];
    const summary = { name: sheet.name, roles: [], expenseCategories: 0, incomeCategories: 0, budgets: 0, transactions: 0 };
    const txHeader = SKIP_SHEET.test(norm(sheet.name)) ? null : detectTransactionHeader(rows);
    if (txHeader) {
      txHeader.ledgerKind = sheetLedgerKind(sheet.name, txHeader);
      const txs = extractTransactions(rows, txHeader, sheet.name);
      rawTransactions.push(...txs);
      summary.transactions = txs.length;
      summary.roles.push("transactions");
    } else {
      const headers = findSectionHeaders(rows);
      for (const header of headers) {
        const items = extractCategoryBlock(rows, header, headers, sheet.name);
        for (const item of items) {
          const map = item.kind === "income" ? income : expense;
          const key = norm(item.name);
          if (!map.has(key)) map.set(key, item);
          else if (map.get(key).budget == null && item.budget != null) map.get(key).budget = item.budget;
          if (item.kind === "income") summary.incomeCategories += 1; else summary.expenseCategories += 1;
        }
        if (items.length && !summary.roles.includes(header.kind + "-categories")) summary.roles.push(header.kind + "-categories");
      }
      const table = detectBudgetTable(rows, sheet.name);
      if (table.length) {
        budgetRows.push(...table);
        summary.budgets = table.length;
        summary.roles.push("budgets");
      } else if (!headers.length && /budget|monthly|summary|plan/i.test(sheet.name)) {
        // Budget tab without a header row: category name in one column, amount in another.
        const loose = looseBudgetRows(rows, sheet.name, existingByName, expense, income);
        if (loose.length) {
          budgetRows.push(...loose);
          summary.budgets = loose.length;
          summary.roles.push("budgets");
        }
      }
    }
    if (!summary.roles.length) summary.roles.push("ignored");
    sheetSummaries.push(summary);
  }

  // Apply budget-table rows to categories.
  const budgets = [];
  for (const row of budgetRows) {
    const key = norm(row.name);
    let target = null;
    if (expense.has(key)) target = expense.get(key);
    else if (income.has(key)) target = income.get(key);
    if (target) {
      target.budget = row.budget;
      if (row.group && !target.group) target.group = row.group;
    } else {
      const existing = existingByName.get(key);
      const kind = row.kind || existing?.kind || "expense";
      const item = { name: existing?.name || row.name, kind, budget: row.budget, group: row.group, sheet: row.sheet, fromBudgetTab: true };
      (kind === "income" ? income : expense).set(key, item);
    }
  }

  const describe = (item) => {
    const existing = existingByName.get(norm(item.name));
    const sameKind = existing && existing.kind === item.kind ? existing : null;
    return {
      name: item.name,
      kind: item.kind,
      group: item.kind === "income" ? "income" : inferGroup(item.name, item.group || (sameKind ? sameKind.group_name : null)),
      budget: item.budget,
      existing: Boolean(sameKind),
      currentBudget: sameKind ? sameKind.monthly_budget : null,
      sheet: item.sheet,
    };
  };
  const expenseCategories = [...expense.values()].map(describe);
  const incomeCategories = [...income.values()].map(describe);
  for (const item of [...expenseCategories, ...incomeCategories]) {
    if (item.budget != null) budgets.push({ name: item.name, kind: item.kind, budget: item.budget, currentBudget: item.currentBudget });
  }

  // Resolve transaction signs and categories.
  const incomeNames = new Set([...incomeCategories.map((c) => norm(c.name)), ...existingCategories.filter((c) => c.kind === "income").map((c) => norm(c.name))]);
  const expenseNames = new Set([...expenseCategories.map((c) => norm(c.name)), ...existingCategories.filter((c) => c.kind === "expense").map((c) => norm(c.name))]);
  const unresolved = rawTransactions.filter((tx) => !tx.direction && !(tx.category && (incomeNames.has(norm(tx.category)) || expenseNames.has(norm(tx.category)))));
  const negCount = unresolved.filter((tx) => tx.amount < 0).length;
  const posCount = unresolved.filter((tx) => tx.amount > 0).length;
  // Bank exports usually list spending as negative; budget sheets usually list spending as positive.
  const negativeMeansExpense = negCount > posCount;
  const transactions = rawTransactions.map((tx) => {
    let direction = tx.direction;
    const catKey = tx.category ? norm(tx.category) : "";
    let signed;
    if (tx.ledgerKind === "income") {
      // Income tab: positive = income (stored negative); negative/parenthesized = adjustment
      // that reduces that income category (stored positive, still tied to the income category).
      direction = "income";
      signed = tx.amount < 0 ? Math.abs(tx.amount) : -Math.abs(tx.amount);
    } else if (tx.ledgerKind === "expense") {
      direction = "expense";
      signed = Math.abs(tx.amount);
    } else {
      if (!direction && catKey && incomeNames.has(catKey)) direction = "income";
      if (!direction && catKey && expenseNames.has(catKey)) direction = "expense";
      if (!direction) {
        if (tx.amount < 0) direction = negativeMeansExpense ? "expense" : "income";
        else direction = negativeMeansExpense ? "income" : "expense";
      }
      signed = direction === "income" ? -Math.abs(tx.amount) : Math.abs(tx.amount);
    }
    return {
      date: tx.date,
      name: tx.name,
      amount: signed,
      direction,
      adjustment: direction === "income" && signed > 0,
      category: tx.category,
      notes: tx.notes || null,
      sheet: tx.sheet,
    };
  });

  const dates = transactions.map((tx) => tx.date).sort();
  const dateSpan = dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null;

  return {
    filename: upload?.filename || "",
    sheets: sheetSummaries,
    expenseCategories,
    incomeCategories,
    budgets,
    transactions,
    dateSpan,
    signConvention: negativeMeansExpense ? "negative-is-expense" : "positive-is-expense",
  };
}

function looseBudgetRows(rows, sheetName, existingByName, expense, income) {
  const width = Math.max(...rows.map((r) => r.length), 0);
  let best = [];
  for (let nameCol = 0; nameCol < width; nameCol += 1) {
    for (let budgetCol = 0; budgetCol < width; budgetCol += 1) {
      if (budgetCol === nameCol) continue;
      const found = [];
      for (const row of rows) {
        const name = cellText(row?.[nameCol]);
        if (!name || TOTAL_WORD.test(name)) continue;
        const key = norm(name);
        if (!(existingByName.has(key) || expense.has(key) || income.has(key))) continue;
        const value = parseMoney(row?.[budgetCol]);
        if (value == null) continue;
        found.push({ name, kind: null, budget: Math.abs(value), group: null, sheet: sheetName });
      }
      if (found.length > best.length) best = found;
    }
  }
  return best.length >= 2 ? best : [];
}

export function transactionExternalId(userId, tx, occurrence) {
  const hash = crypto.createHash("sha1")
    .update([tx.date, norm(tx.name), Number(tx.amount).toFixed(2)].join("|"))
    .digest("hex")
    .slice(0, 20);
  return "sheet-" + userId + "-" + hash + "-" + occurrence;
}
