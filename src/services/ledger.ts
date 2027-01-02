import {
  api,
  getSheetId,
  nowIST,
  OPENING_BALANCE_CELL,
  spreadsheetId,
  TABS,
  toDay,
} from '../sheets/client';

// Storage: Google Sheet. Settings!B1 = opening balance, Expenses tab = one row per entry.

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

export async function setOpeningBalance(amount: number): Promise<void> {
  await api.spreadsheets.values.update({
    spreadsheetId,
    range: OPENING_BALANCE_CELL,
    valueInputOption: 'RAW',
    requestBody: { values: [[amount]] },
  });
}

// date: "YYYY-MM-DD" (an Indian calendar day) or null for today.
export async function addTransaction(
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
export async function getBalance(): Promise<Balance> {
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
export async function totalByItem(query: string) {
  const q = query.toLowerCase();
  const matches = (await readExpenseRows()).filter(
    (r) => !r.deleted && r.type === 'expense' && r.item.toLowerCase().includes(q)
  );
  return { total: matches.reduce((s, r) => s + r.amount, 0), count: matches.length };
}

// Soft delete: sets Deleted = TRUE on the most recently added entry.
export async function undoLast(): Promise<ExpenseRow | null> {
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

// ---------- House expenses: the "HouseExpenses" tab (your own layout) ----------
// Columns: A Date (DD.MM.YYYY, as you type it) | B Reason | C Amount | D Added by GIA (time)
// GIA only ADDS rows here. It never edits your rows; undo removes only a row GIA added itself
// (those have column D filled; rows you typed have it empty).

export type Ledger = 'personal' | 'house';

export interface HouseRow {
  rowNumber: number;
  date: string; // YYYY-MM-DD
  item: string;
  amount: number;
  addedAt: string; // '' for rows you typed yourself
}

// "21.06.2026", "02.09.2026 " or "02.12.2026`" -> "2026-06-21". A real date cell (number) works too.
function houseDay(value: unknown): string {
  if (typeof value === 'number') return toDay(value);
  const m = String(value ?? '').match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : toDay(value);
}

export async function readHouseRows(): Promise<HouseRow[]> {
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${TABS.house}!A2:D`,
    valueRenderOption: 'UNFORMATTED_VALUE',
  });
  const rows: HouseRow[] = [];
  (res.data.values ?? []).forEach((r, i) => {
    const text = String(r[2] ?? '').replace(/,/g, '').trim();
    const amount = Number(text);
    if (!text || !Number.isFinite(amount)) return; // skip blank/bad rows
    rows.push({
      rowNumber: i + 2,
      date: houseDay(r[0]),
      item: String(r[1] ?? '').trim(),
      amount,
      addedAt: String(r[3] ?? '').trim(),
    });
  });
  return rows;
}

// date: "YYYY-MM-DD" or null for today. Written as DD.MM.YYYY like your own rows.
export async function addHouseExpense(amount: number, item: string, date: string | null = null): Promise<void> {
  const d = date ?? todayIST();
  await api.spreadsheets.values.append({
    spreadsheetId,
    range: `${TABS.house}!A:D`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [[`${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`, item, amount, nowIST()]] },
  });
}

export function sumAmounts(rows: { amount: number }[]): number {
  return rows.reduce((s, r) => s + r.amount, 0);
}

// Total spent on house items containing a word, e.g. "cement".
export async function houseTotalByItem(query: string) {
  const q = query.toLowerCase();
  const matches = (await readHouseRows()).filter((r) => r.item.toLowerCase().includes(q));
  return { total: sumAmounts(matches), count: matches.length };
}

// Removes the last row GIA added to HouseExpenses. Rows you typed are never touched.
export async function undoLastHouse(): Promise<HouseRow | null> {
  const mine = (await readHouseRows()).filter((r) => r.addedAt);
  if (!mine.length) return null;
  const last = mine.reduce((a, b) =>
    b.addedAt > a.addedAt || (b.addedAt === a.addedAt && b.rowNumber > a.rowNumber) ? b : a
  );
  const sheetId = await getSheetId(TABS.house);
  await api.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        { deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: last.rowNumber - 1, endIndex: last.rowNumber } } },
      ],
    },
  });
  return last;
}

// ---------- "House or personal?" question ----------
// When you don't say which list, the entries wait in Settings!A4:B4 until you tap a button.
// Saved in the sheet (not in memory) because on Vercel every message is a separate run.
const PENDING = `${TABS.settings}!A4:B4`;

export async function savePendingEntries(entries: unknown[]): Promise<string> {
  const id = Date.now().toString(36);
  await api.spreadsheets.values.update({
    spreadsheetId,
    range: PENDING,
    valueInputOption: 'RAW',
    requestBody: { values: [['Waiting: house or personal?', JSON.stringify({ id, entries })]] },
  });
  return id;
}

// The waiting entries for this button, or null if a newer question replaced them / already saved.
export async function takePendingEntries<T>(id: string): Promise<T[] | null> {
  const res = await api.spreadsheets.values.get({ spreadsheetId, range: PENDING });
  let saved: any;
  try {
    saved = JSON.parse(String(res.data.values?.[0]?.[1] ?? ''));
  } catch {
    return null;
  }
  if (saved?.id !== id || !Array.isArray(saved.entries)) return null;
  await api.spreadsheets.values.clear({ spreadsheetId, range: PENDING });
  return saved.entries as T[];
}
