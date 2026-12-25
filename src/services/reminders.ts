import { api, getSheetId, nowIST, spreadsheetId, TABS, toDay } from '../sheets/client';

// Reminders tab columns: Title | Date | Repeat Yearly | Notes | Added At

export interface Reminder {
  rowNumber: number;
  title: string;
  date: string; // YYYY-MM-DD as given (for yearly ones only month/day matter)
  repeatYearly: boolean;
  notes: string;
}

export interface Upcoming extends Reminder {
  on: string; // the actual upcoming day, YYYY-MM-DD
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// "2027-03-03" -> "Wed, 3 Mar 2027"
export function prettyDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function isLeap(y: number) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

// Yearly reminder's date in a given year. 29 Feb falls on 28 Feb in non-leap years.
function inYear(date: string, year: number): string {
  let md = date.slice(5);
  if (md === '02-29' && !isLeap(year)) md = '02-28';
  return `${year}-${md}`;
}

// First day on or after `from` when this reminder happens, or null if it's a past one-time reminder.
export function nextOccurrence(r: Reminder, from: string): string | null {
  if (!r.repeatYearly) return r.date >= from ? r.date : null;
  const year = Number(from.slice(0, 4));
  const thisYear = inYear(r.date, year);
  return thisYear >= from ? thisYear : inYear(r.date, year + 1);
}

export async function readReminders(): Promise<Reminder[]> {
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${TABS.reminders}!A2:E`,
    valueRenderOption: 'UNFORMATTED_VALUE',
  });
  const out: Reminder[] = [];
  (res.data.values ?? []).forEach((r, i) => {
    const title = String(r[0] ?? '').trim();
    const date = toDay(r[1]);
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return; // skip blank/bad rows
    out.push({
      rowNumber: i + 2,
      title,
      date,
      repeatYearly: r[2] === true || String(r[2]).toUpperCase() === 'TRUE',
      notes: String(r[3] ?? ''),
    });
  });
  return out;
}

export async function addReminder(
  title: string,
  date: string,
  repeatYearly: boolean,
  notes = ''
): Promise<void> {
  await api.spreadsheets.values.append({
    spreadsheetId,
    range: `${TABS.reminders}!A:E`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [[title, date, repeatYearly, notes, nowIST()]] },
  });
}

// Reminders happening between from and to (both inclusive), soonest first.
export async function upcomingReminders(from: string, to: string): Promise<Upcoming[]> {
  const list: Upcoming[] = [];
  for (const r of await readReminders()) {
    const on = nextOccurrence(r, from);
    if (on && on <= to) list.push({ ...r, on });
  }
  return list.sort((a, b) => a.on.localeCompare(b.on));
}

// Reminders whose title contains the words, e.g. "EB bill".
export async function findReminders(query: string): Promise<Reminder[]> {
  const q = query.toLowerCase();
  return (await readReminders()).filter((r) => r.title.toLowerCase().includes(q));
}

export async function deleteReminder(r: Reminder): Promise<void> {
  const sheetId = await getSheetId(TABS.reminders);
  await api.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: r.rowNumber - 1,
              endIndex: r.rowNumber,
            },
          },
        },
      ],
    },
  });
}

// Text for the 8 AM message: today's reminders and tomorrow's heads-up. null if nothing.
export async function morningReminderText(today: string): Promise<string | null> {
  const tomorrow = addDays(today, 1);
  const list = await upcomingReminders(today, tomorrow);
  if (!list.length) return null;

  const line = (r: Upcoming) => `• ${r.title}${r.notes ? ` (${r.notes})` : ''}`;
  const todays = list.filter((r) => r.on === today);
  const tomorrows = list.filter((r) => r.on === tomorrow);

  let text = '🔔 Reminders\n';
  if (todays.length) text += `\nToday:\n${todays.map(line).join('\n')}\n`;
  if (tomorrows.length) text += `\nTomorrow (${prettyDay(tomorrow)}):\n${tomorrows.map(line).join('\n')}\n`;
  return text.trim();
}
