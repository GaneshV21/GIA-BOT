import {
  api,
  nowIST,
  OPENING_BALANCE_CELL,
  spreadsheetId,
  TABS,
  toDay,
} from '../sheets/client';

// Storage: Google Sheet. Settings!B1 = opening balance, Expenses tab = one row per entry.
// The telegramId parameters are kept so callers don't change; the sheet holds one person's data.

export type TransactionType = 'expense' | 'income';

export interface Balance {
  opening: number;
  income: number;
  expense: number;
  balance: number;
}

export interface ExpenseRow {
  rowNumber: number; // row in the sheet (2 = first data row)
  date: string; // YYYY-MM-DD
  type: TransactionType;
  item: string;
  category: string;
  amount: number;
  deleted: boolean;
  addedAt: string;
}

// 479750 -> "₹4,79,750"
export function formatRupees(n: number): string {
  return '₹' + new Intl.NumberFormat('en-IN').format(n);
}

// "20,000" or "20000" -> 20000. Returns null if not a positive whole number.
export function parseAmount(text: string | undefined): number | null {
  if (!text) return null;
  const cleaned = text.replace(/,/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return n > 0 ? n : null;
}

function todayIST(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// Reads every expense/income row (including deleted ones).
export async function readExpenseRows(): Promise<ExpenseRow[]> {
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${TABS.expenses}!A2:G`,
    valueRenderOption: 'UNFORMATTED_VALUE',
  });
  const rows: ExpenseRow[] = [];
  (res.data.values ?? []).forEach((r, i) => {
    const type = String(r[1] ?? '').trim().toLowerCase();
    const amount = Number(r[4]);
    if ((type !== 'expense' && type !== 'income') || !Number.isFinite(amount)) return; // skip blank/bad rows
    rows.push({
      rowNumber: i + 2,
      date: toDay(r[0]),
      type,
      item: String(r[2] ?? ''),
      category: String(r[3] ?? ''),
      amount,
      deleted: r[5] === true || String(r[5]).toUpperCase() === 'TRUE',
      addedAt: String(r[6] ?? ''),
    });
  });
  return rows;
}

export async function getOpeningBalance(): Promise<number> {
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: OPENING_BALANCE_CELL,
    valueRenderOption: 'UNFORMATTED_VALUE',
  });
  return Number(res.data.values?.[0]?.[0]) || 0;
}

export async function setOpeningBalance(_telegramId: string, amount: number): Promise<void> {
  await api.spreadsheets.values.update({
    spreadsheetId,
    range: OPENING_BALANCE_CELL,
    valueInputOption: 'RAW',
    requestBody: { values: [[amount]] },
  });
}

// date: "YYYY-MM-DD" (an Indian calendar day) or null for today.
export async function addTransaction(
  _telegramId: string,
  type: TransactionType,
  amount: number,
  item: string,
  category = 'other',
  date: string | null = null
): Promise<void> {
  await api.spreadsheets.values.append({
    spreadsheetId,
    range: `${TABS.expenses}!A:G`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: {
      values: [[date ?? todayIST(), type, item, category, amount, false, nowIST()]],
    },
  });
}

// Balance = opening + income - expenses. Always calculated here, never by the AI.
export async function getBalance(_telegramId: string): Promise<Balance> {
  const [opening, rows] = await Promise.all([getOpeningBalance(), readExpenseRows()]);
  let income = 0;
  let expense = 0;
  for (const r of rows) {
    if (r.deleted) continue;
    if (r.type === 'income') income += r.amount;
    else expense += r.amount;
  }
  return { opening, income, expense, balance: opening + income - expense };
}

// Total spent on items containing a word, e.g. "plumber" -> all plumber entries.
export async function totalByItem(_telegramId: string, query: string) {
  const q = query.toLowerCase();
  const matches = (await readExpenseRows()).filter(
    (r) => !r.deleted && r.type === 'expense' && r.item.toLowerCase().includes(q)
  );
  return { total: matches.reduce((s, r) => s + r.amount, 0), count: matches.length };
}

// Soft delete: sets Deleted = TRUE on the most recently added entry.
export async function undoLast(_telegramId: string): Promise<ExpenseRow | null> {
  const live = (await readExpenseRows()).filter((r) => !r.deleted);
  if (!live.length) return null;
  // Most recent by "Added At" (sortable text), then by row position.
  const last = live.reduce((a, b) =>
    b.addedAt > a.addedAt || (b.addedAt === a.addedAt && b.rowNumber > a.rowNumber) ? b : a
  );
  await api.spreadsheets.values.update({
    spreadsheetId,
    range: `${TABS.expenses}!F${last.rowNumber}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[true]] },
  });
  return { ...last, deleted: true };
}
