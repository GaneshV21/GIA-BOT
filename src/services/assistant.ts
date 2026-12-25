import { parseMessage, todayIST } from '../ai/gemini';
import { addTransaction, formatRupees, getBalance, totalByItem, undoLast } from './ledger';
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

// sendReport: sends the PDF for a day (YYYY-MM-DD) to the user.
export async function handleNaturalText(
  telegramId: string,
  text: string,
  sendReport: (day: string) => Promise<void>
): Promise<string> {
  const parsed = await parseMessage(text);

  switch (parsed.intent) {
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
      await sendReport(day);
      return `📄 Here is your PDF report for ${day}.`;
    }

    case 'add_entries': {
      if (parsed.entries.length === 0) {
        return parsed.clarification ?? "I couldn't find an amount. Please say it again with the amount.";
      }

      for (const e of parsed.entries) {
        await addTransaction(telegramId, e.type, e.amount, e.item, e.category, e.date);
      }

      const lines = parsed.entries.map(
        (e) => `• ${e.type === 'income' ? '+' : '-'} ${formatRupees(e.amount)}  ${e.item}${e.date ? ` (${e.date})` : ''}`
      );
      const spent = parsed.entries
        .filter((e) => e.type === 'expense')
        .reduce((sum, e) => sum + e.amount, 0);
      const received = parsed.entries
        .filter((e) => e.type === 'income')
        .reduce((sum, e) => sum + e.amount, 0);
      const b = await getBalance(telegramId);

      let reply = `OK Ganesh, noted:\n${lines.join('\n')}\n\n`;
      if (spent) reply += `Your expenses this time: ${formatRupees(spent)}\n`;
      if (received) reply += `Money received this time: ${formatRupees(received)}\n`;
      reply += `Balance in hand now: ${formatRupees(b.balance)}\n\nI'll send the PDF report tomorrow morning.`;
      if (parsed.clarification) reply += `\n\nAlso: ${parsed.clarification}`;
      return reply;
    }

    case 'get_balance': {
      const b = await getBalance(telegramId);
      return (
        `Opening: ${formatRupees(b.opening)}\n` +
        `Income: ${formatRupees(b.income)}\n` +
        `Spent: ${formatRupees(b.expense)}\n` +
        `Balance in hand: ${formatRupees(b.balance)}`
      );
    }

    case 'total_by_item': {
      if (!parsed.itemQuery) return 'Which item do you want the total for?';
      const t = await totalByItem(telegramId, parsed.itemQuery);
      if (t.count === 0) return `No expenses found for "${parsed.itemQuery}".`;
      return `Total spent on "${parsed.itemQuery}": ${formatRupees(t.total)} (${t.count} entries)`;
    }

    case 'undo': {
      const removed = await undoLast(telegramId);
      if (!removed) return 'Nothing to undo.';
      const b = await getBalance(telegramId);
      return (
        `Removed ${removed.type} ${formatRupees(removed.amount)} - ${removed.item}\n` +
        `Balance in hand: ${formatRupees(b.balance)}`
      );
    }

    default:
      return (
        parsed.clarification ??
        `Sorry, I did not understand. Try: "gave 20000 for plumber work" or "remind me 3rd March is my mother's birthday".`
      );
  }
}
