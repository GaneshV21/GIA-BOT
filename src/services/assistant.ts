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
import { applyByCompany, applyByNumbers } from '../jobs/applications';

// Things that send files or long-running results to the user; they live in bot.ts.
export interface Actions {
  sendReport: (day: string) => Promise<void>; // expense PDF for a day
  sendJobs: (day: string) => Promise<void>; // job list + PDF for a day
  sendPendingJobs: (day: string) => Promise<boolean>; // not-applied jobs + PDF; false if no jobs that day
  jobSearch: (force: boolean) => Promise<void>; // run today's search (or resend if already done)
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

      for (const e of parsed.entries) {
        await addTransaction(e.type, e.amount, e.item, e.category, e.date);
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
      const b = await getBalance();

      let reply = `OK Ganesh, noted:\n${lines.join('\n')}\n\n`;
      if (spent) reply += `Your expenses this time: ${formatRupees(spent)}\n`;
      if (received) reply += `Money received this time: ${formatRupees(received)}\n`;
      reply += `Balance in hand now: ${formatRupees(b.balance)}\n\nI'll send the PDF report tomorrow morning.`;
      if (parsed.clarification) reply += `\n\nAlso: ${parsed.clarification}`;
      return reply;
    }

    case 'get_balance': {
      const b = await getBalance();
      return (
        `Opening: ${formatRupees(b.opening)}\n` +
        `Income: ${formatRupees(b.income)}\n` +
        `Spent: ${formatRupees(b.expense)}\n` +
        `Balance in hand: ${formatRupees(b.balance)}`
      );
    }

    case 'total_by_item': {
      if (!parsed.itemQuery) return 'Which item do you want the total for?';
      const t = await totalByItem(parsed.itemQuery);
      if (t.count === 0) return `No expenses found for "${parsed.itemQuery}".`;
      return `Total spent on "${parsed.itemQuery}": ${formatRupees(t.total)} (${t.count} entries)`;
    }

    case 'undo': {
      const removed = await undoLast();
      if (!removed) return 'Nothing to undo.';
      const b = await getBalance();
      return (
        `Removed ${removed.type} ${formatRupees(removed.amount)} - ${removed.item}\n` +
        `Balance in hand: ${formatRupees(b.balance)}`
      );
    }

    default:
      return (
        (parsed.clarification ? `${parsed.clarification}\n\n` : 'Sorry, I did not understand that. ') +
        'Send /help to see everything I can do, with examples.'
      );
  }
}
