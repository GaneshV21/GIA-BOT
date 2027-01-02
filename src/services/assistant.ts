import { parseMessage, todayIST, type ParsedEntry } from '../ai/gemini';
import {
  addHouseExpense,
  addTransaction,
  formatRupees,
  getBalance,
  houseTotalByItem,
  readHouseRows,
  sumAmounts,
  totalByItem,
  undoLast,
  undoLastHouse,
  type Ledger,
} from './ledger';
import {
  addDays,
  addReminder,
  deleteReminder,
  findReminders,
  nextOccurrence,
  prettyDay,
  readReminders,
  upcomingReminders,
} from './reminders';
import { applyByCompany, applyByNumbers } from '../jobs/applications';

// Things that send files or long-running results to the user; they live in bot.ts.
export interface Actions {
  sendReport: (day: string) => Promise<void>; // expense PDF for a day
  sendJobs: (day: string) => Promise<void>; // job list + PDF for a day
  sendPendingJobs: (day: string) => Promise<boolean>; // not-applied jobs + PDF; false if no jobs that day
  jobSearch: (force: boolean) => Promise<void>; // run today's search (or resend if already done)
  askLedger: (entries: ParsedEntry[], before: string) => Promise<void>; // "House or personal?" buttons
  askUndoLedger: () => Promise<void>; // "Undo from house or personal?" buttons
}

// Saves entries to the house or personal list and returns the reply.
// ledger: the list you picked with a button; otherwise each entry's own ledger.
export async function saveEntries(entries: ParsedEntry[], ledger?: Ledger): Promise<string> {
  const list = entries.map((e) => ({ ...e, ledger: e.type === 'income' ? 'personal' : ledger ?? e.ledger ?? 'personal' }));
  for (const e of list) {
    if (e.ledger === 'house') await addHouseExpense(e.amount, e.item, e.date);
    else await addTransaction(e.type, e.amount, e.item, e.category, e.date);
  }
  const lines = list.map(
    (e) =>
      `• ${e.type === 'income' ? '+' : '-'} ${formatRupees(e.amount)}  ${e.item}${e.date ? ` (${e.date})` : ''}` +
      `  ${e.ledger === 'house' ? '🏠 house' : '👤 personal'}`
  );
  const spent = sumAmounts(list.filter((e) => e.type === 'expense'));
  const received = sumAmounts(list.filter((e) => e.type === 'income'));

  let reply = `OK Ganesh, noted:\n${lines.join('\n')}\n\n`;
  if (spent) reply += `Your expenses this time: ${formatRupees(spent)}\n`;
  if (received) reply += `Money received this time: ${formatRupees(received)}\n`;
  if (list.some((e) => e.ledger === 'personal')) {
    reply += `Personal balance in hand now: ${formatRupees((await getBalance()).balance)}\n`;
  }
  if (list.some((e) => e.ledger === 'house')) {
    reply += `House expenses so far: ${formatRupees(sumAmounts(await readHouseRows()))}\n`;
  }
  return reply + `\nI'll send the PDF report tomorrow morning.`;
}

// Personal: opening, income, spent, balance. House: total spent so far.
export async function balanceText(): Promise<string> {
  const [b, house] = await Promise.all([getBalance(), readHouseRows()]);
  return (
    `👤 Personal\n` +
    `Opening: ${formatRupees(b.opening)}\n` +
    `Income: ${formatRupees(b.income)}\n` +
    `Spent: ${formatRupees(b.expense)}\n` +
    `Balance in hand: ${formatRupees(b.balance)}\n\n` +
    `🏠 House\nSpent so far: ${formatRupees(sumAmounts(house))} (${house.length} entries)`
  );
}

// Removes the last entry from one list. For house, only entries GIA added can be removed.
export async function undoEntry(ledger: Ledger): Promise<string> {
  if (ledger === 'house') {
    const r = await undoLastHouse();
    if (!r) return 'Nothing to undo in house expenses. I only remove entries I added; rows you typed in the sheet are never touched.';
    return `Removed house expense ${formatRupees(r.amount)} - ${r.item} (${r.date})\nHouse expenses so far: ${formatRupees(sumAmounts(await readHouseRows()))}`;
  }
  const removed = await undoLast();
  if (!removed) return 'Nothing to undo in personal expenses.';
  const b = await getBalance();
  return (
    `Removed personal ${removed.type} ${formatRupees(removed.amount)} - ${removed.item}\n` +
    `Balance in hand: ${formatRupees(b.balance)}`
  );
}

// Returns the reply text, or null when the action already sent everything.
export async function handleNaturalText(text: string, actions: Actions): Promise<string | null> {
  const parsed = await parseMessage(text);

  switch (parsed.intent) {
    case 'mark_applied': {
      const today = todayIST();
      if (parsed.appliedNumbers.length) return applyByNumbers(today, parsed.appliedNumbers);
      if (parsed.appliedCompany) {
        return applyByCompany(today, parsed.appliedCompany, parsed.appliedRole ?? undefined);
      }
      return 'Which job did you apply for? Say the company name, or the number from today\'s list (/jobs).';
    }

    case 'get_jobs': {
      const day = parsed.jobsDate ?? todayIST();
      if (day > todayIST()) return "That day hasn't come yet. Ask for today or an earlier day.";
      await actions.sendJobs(day);
      return null;
    }

    case 'get_pending_jobs': {
      const sent = await actions.sendPendingJobs(todayIST());
      return sent ? null : 'No jobs in today\'s list yet. Say "search jobs" to run today\'s search.';
    }

    case 'search_jobs': {
      await actions.jobSearch(parsed.searchAgain);
      return null;
    }

    case 'add_reminder': {
      const r = parsed.reminder;
      if (!r) return parsed.clarification ?? 'Which date should I remember? Please say the date.';
      const today = todayIST();
      if (!r.repeatYearly && r.date < today) {
        return `${prettyDay(r.date)} has already passed. Please tell me a future date.`;
      }

      const already = (await readReminders()).find(
        (x) => x.title.toLowerCase() === r.title.toLowerCase() && x.date.slice(5) === r.date.slice(5)
      );
      if (already) return `"${already.title}" on ${prettyDay(r.date)} is already saved.`;

      await addReminder(r.title, r.date, r.repeatYearly, r.notes);
      const next = nextOccurrence({ ...r, rowNumber: 0 }, today) ?? r.date;
      return (
        `✅ Saved: ${r.title}\n` +
        `📅 ${prettyDay(next)}${r.repeatYearly ? ' (every year)' : ''}\n` +
        (r.notes ? `📝 ${r.notes}\n` : '') +
        `\nI'll remind you at 8 AM that day, and the day before.`
      );
    }

    case 'list_reminders': {
      const today = todayIST();
      const until =
        parsed.listUntil && parsed.listUntil >= today ? parsed.listUntil : addDays(today, 30);
      const list = await upcomingReminders(today, until);
      if (!list.length) return `No reminders from today to ${prettyDay(until)}.`;
      const lines = list.map(
        (r) => `• ${prettyDay(r.on)} - ${r.title}${r.repeatYearly ? ' 🔁' : ''}${r.notes ? ` (${r.notes})` : ''}`
      );
      return `🔔 Reminders until ${prettyDay(until)}:\n${lines.join('\n')}\n\n🔁 = every year`;
    }

    case 'delete_reminder': {
      if (!parsed.reminderQuery) return 'Which reminder should I delete?';
      const matches = await findReminders(parsed.reminderQuery);
      if (!matches.length) return `I couldn't find a reminder matching "${parsed.reminderQuery}".`;
      if (matches.length > 1) {
        const lines = matches.map((r) => `• ${r.title} - ${prettyDay(r.date)}`);
        return `More than one reminder matches. Which one?\n${lines.join('\n')}`;
      }
      await deleteReminder(matches[0]);
      return `🗑 Deleted reminder: ${matches[0].title} (${prettyDay(matches[0].date)})`;
    }

    case 'get_report': {
      const day = parsed.reportDate ?? todayIST();
      if (day > todayIST()) return "That day hasn't come yet. Ask for today or an earlier day.";
      await actions.sendReport(day);
      return `📄 Here is your PDF report for ${day}.`;
    }

    case 'add_entries': {
      if (parsed.entries.length === 0) {
        return parsed.clarification ?? "I couldn't find an amount. Please say it again with the amount.";
      }

      // Entries where you didn't say house or personal wait for a button tap.
      const ready = parsed.entries.filter((e) => e.ledger);
      const unsure = parsed.entries.filter((e) => !e.ledger);
      let reply = ready.length ? await saveEntries(ready) : '';
      if (parsed.clarification) reply += `${reply ? '\n\n' : ''}Also: ${parsed.clarification}`;
      if (unsure.length) {
        await actions.askLedger(unsure, reply);
        return null;
      }
      return reply;
    }

    case 'get_balance':
      return balanceText();

    case 'total_by_item': {
      if (!parsed.itemQuery) return 'Which item do you want the total for?';
      const [p, h] = await Promise.all([totalByItem(parsed.itemQuery), houseTotalByItem(parsed.itemQuery)]);
      if (p.count + h.count === 0) return `No expenses found for "${parsed.itemQuery}".`;
      return (
        `Total spent on "${parsed.itemQuery}": ${formatRupees(p.total + h.total)}\n` +
        `🏠 House: ${formatRupees(h.total)} (${h.count} entries)\n` +
        `👤 Personal: ${formatRupees(p.total)} (${p.count} entries)`
      );
    }

    case 'undo': {
      if (parsed.undoLedger) return undoEntry(parsed.undoLedger);
      await actions.askUndoLedger();
      return null;
    }

    default:
      return (
        (parsed.clarification ? `${parsed.clarification}\n\n` : 'Sorry, I did not understand that. ') +
        'Send /help to see everything I can do, with examples.'
      );
  }
}
