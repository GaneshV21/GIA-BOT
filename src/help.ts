// Everything GIA can do, for /help. Plain text (no Markdown), so nothing needs escaping.
export const HELP_TEXT = `🤖 GIA - Ganesh Intelligent Agent
You can type a command, or just say it in words (text or voice note, English or Tanglish).

💰 EXPENSES
/balance - opening, income, spent, balance in hand
/add 20000 plumber work - add an expense
/income 100000 salary - add income
/undo - remove the last entry
/report - yesterday's expense PDF
/report today - today's PDF so far
/report 2026-12-20 - PDF for that day
/setbalance 500000 - set the opening balance
Say: "gave 20000 for plumber and 250 for tea", "yesterday I spent 1 lakh for cement", "got salary 1 lakh", "how much in hand?", "how much for cement?", "delete the last entry", "send today's expense report"

🔔 REMINDERS
/reminders - everything in the next 30 days
Say: "remind me 3rd March is my mother's birthday", "pay EB bill on 5th", "what reminders this month?", "delete EB bill reminder"

💼 JOBS
/jobs - today's job list + PDF (apply links, cover letters)
/jobs 2026-12-24 - list + PDF for that day
/jobsearch - run today's search (if already done, resends today's list without using the APIs)
/jobsearch again - force a fresh search
/pending - jobs not applied yet + PDF
/applied 1 3 - mark jobs 1 and 3 from today's list as applied
/usage - JSearch and SerpApi searches left
/profile - what GIA read from your resume
Say: "any pending jobs today?", "send today's jobs", "search jobs", "I applied for Fynd", "job number 3 apply panniten"

⏰ AUTOMATIC (India time)
6:00 AM - job search
8:00 AM - yesterday's expense PDF, reminders, today's jobs PDF
8:00 PM - jobs not applied yet + PDF
If any of these doesn't come, just ask in words (e.g. "search jobs", "any pending jobs today?").

ℹ️ /help - show this list again`;

// Shown in Telegram's "Menu" button next to the message box.
export const MENU_COMMANDS = [
  { command: 'help', description: 'All commands and examples' },
  { command: 'balance', description: 'Balance in hand' },
  { command: 'add', description: 'Add expense: /add 20000 plumber' },
  { command: 'income', description: 'Add income: /income 100000 salary' },
  { command: 'undo', description: 'Remove the last entry' },
  { command: 'report', description: 'Expense PDF (yesterday / today / date)' },
  { command: 'setbalance', description: 'Set opening balance' },
  { command: 'reminders', description: 'Reminders in the next 30 days' },
  { command: 'jobs', description: "Today's jobs + PDF" },
  { command: 'jobsearch', description: "Run today's job search" },
  { command: 'pending', description: 'Jobs not applied yet + PDF' },
  { command: 'applied', description: 'Mark applied: /applied 1 3' },
  { command: 'usage', description: 'Job API searches left' },
  { command: 'profile', description: 'What GIA read from your resume' },
];
