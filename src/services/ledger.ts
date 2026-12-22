import { Account } from '../models/Account';
import { Transaction, TransactionType } from '../models/Transaction';

export interface Balance {
  opening: number;
  income: number;
  expense: number;
  balance: number;
}

// 479750 -> "4,79,750"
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

export async function setOpeningBalance(telegramId: string, amount: number): Promise<void> {
  await Account.findOneAndUpdate(
    { telegramId },
    { openingBalance: amount },
    { upsert: true, new: true }
  );
}

// date: "YYYY-MM-DD" (an Indian calendar day) or null for now.
export async function addTransaction(
  telegramId: string,
  type: TransactionType,
  amount: number,
  item: string,
  category = 'other',
  date: string | null = null
) {
  const when = date ? new Date(`${date}T12:00:00+05:30`) : new Date();
  return Transaction.create({ telegramId, type, amount, item, category, date: when });
}

// Total spent on items matching a word, e.g. "plumber" -> all plumber entries.
export async function totalByItem(telegramId: string, query: string) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rows = await Transaction.aggregate([
    {
      $match: {
        telegramId,
        deleted: false,
        type: 'expense',
        item: { $regex: escaped, $options: 'i' },
      },
    },
    { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
  ]);
  return { total: rows[0]?.total ?? 0, count: rows[0]?.count ?? 0 };
}

// Balance = opening + income - expenses. Always calculated here, never by the AI.
export async function getBalance(telegramId: string): Promise<Balance> {
  const account = await Account.findOne({ telegramId });
  const opening = account?.openingBalance ?? 0;

  const rows = await Transaction.aggregate([
    { $match: { telegramId, deleted: false } },
    { $group: { _id: '$type', total: { $sum: '$amount' } } },
  ]);

  let income = 0;
  let expense = 0;
  for (const row of rows) {
    if (row._id === 'income') income = row.total;
    if (row._id === 'expense') expense = row.total;
  }

  return { opening, income, expense, balance: opening + income - expense };
}

// Soft delete: marks the latest entry as deleted instead of removing it.
export async function undoLast(telegramId: string) {
  const last = await Transaction.findOne({ telegramId, deleted: false }).sort({ createdAt: -1 });
  if (!last) return null;
  last.deleted = true;
  await last.save();
  return last;
}