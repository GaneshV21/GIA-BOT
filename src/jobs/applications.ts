import { prettyDay } from '../services/reminders';
import { isApplied, jobsForDay, markApplied, readSheetJobs, sheetUrl, type SheetJob } from './sheet';
import { usageText } from './usage';
import type { NumberedJob } from './pdf';

// Telegram messages have a 4096-character limit; stay under it.
const MAX_MESSAGE = 3900;

function jobLine(n: number, j: SheetJob, withLink: boolean): string {
  const where = j.remote ? 'Remote' : j.location || 'India';
  const head = `${n}. ${isApplied(j) ? '✅ ' : ''}${j.matchPercent}% ${j.role} - ${j.company} (${where})`;
  return withLink && j.applyLink && !isApplied(j) ? `${head}\n   ${j.applyLink}` : head;
}

// Numbered list; drops the links if the message would be too long.
function numberedList(entries: { n: number; j: SheetJob }[]): string {
  const withLinks = entries.map((e) => jobLine(e.n, e.j, true)).join('\n');
  if (withLinks.length <= MAX_MESSAGE - 400) return withLinks;
  return entries.map((e) => jobLine(e.n, e.j, false)).join('\n');
}

// Morning message (and /jobs): every job of the day, numbered, with apply links.
export async function jobsSummaryText(day: string): Promise<string> {
  const [jobs, usage] = await Promise.all([jobsForDay(day), usageText()]);
  const balance = usage ? `\n\n${usage}` : '';
  if (!jobs.length) return `💼 No new matching jobs for ${prettyDay(day)}.${balance}`;
  const applied = jobs.filter(isApplied).length;
  return (
    `💼 ${jobs.length} job match${jobs.length > 1 ? 'es' : ''} for ${prettyDay(day)}` +
    (applied ? ` (${applied} applied ✅)` : '') +
    `\n\n${numberedList(jobs.map((j, i) => ({ n: i + 1, j })))}\n\n` +
    `After applying, send: /applied 1 3 (the job numbers)\n` +
    `Cover letters: ${sheetUrl()}${balance}`
  );
}

// The day's jobs not applied yet, each with its number in the day's full list.
export async function pendingJobs(day: string): Promise<{ total: number; pending: NumberedJob[] }> {
  const jobs = await jobsForDay(day);
  return { total: jobs.length, pending: jobs.map((j, i) => ({ n: i + 1, j })).filter((e) => !isApplied(e.j)) };
}

export const PENDING_NOTE =
  "Tomorrow morning you'll get fresh jobs, and these won't be sent again. Apply tonight so they aren't wasted.";

// 8 PM message (sent with a PDF of the pending jobs). null when no jobs came that day.
export async function pendingJobsText(day: string): Promise<string | null> {
  const { total, pending } = await pendingJobs(day);
  if (!total) return null;
  if (!pending.length) return `🎉 You applied to all ${total} of today's jobs. Well done!`;
  const names = pending.map((e) => `${e.n}. ${e.j.role} - ${e.j.company}`).join('\n');
  return (
    `⏰ ${pending.length} of today's ${total} jobs are not applied yet:\n\n${names}\n\n` +
    `${PENDING_NOTE}\n\n` +
    `📄 The PDF below has the apply links and cover letters.\n` +
    `After applying, send: /applied ${pending.slice(0, 2).map((e) => e.n).join(' ')}`
  );
}

// "/applied 1 3 5": numbers from today's list.
export async function applyByNumbers(day: string, numbers: number[]): Promise<string> {
  const jobs = await jobsForDay(day);
  if (!jobs.length) return 'There are no jobs in today\'s list.';
  const bad = numbers.filter((n) => !Number.isInteger(n) || n < 1 || n > jobs.length);
  if (bad.length) return `Today's list has jobs 1 to ${jobs.length}. Not found: ${bad.join(', ')}`;

  const chosen = [...new Set(numbers)].map((n) => ({ n, j: jobs[n - 1] }));
  const toMark = chosen.filter((c) => !isApplied(c.j));
  await markApplied(toMark.map((c) => c.j), day);

  const lines = chosen.map(
    (c) => `${c.n}. ${c.j.role} - ${c.j.company}${isApplied(c.j) ? ' (was already marked)' : ''}`
  );
  const left = jobs.filter(isApplied).length + toMark.length;
  return `✅ Marked as applied:\n${lines.join('\n')}\n\nToday: ${left} of ${jobs.length} applied.`;
}

// "I applied for Okta": search not-yet-applied jobs from any day by company (and role words).
export async function applyByCompany(today: string, company: string, role?: string): Promise<string> {
  const c = company.toLowerCase();
  const r = role?.toLowerCase();
  const matches = (await readSheetJobs()).filter(
    (j) =>
      !isApplied(j) &&
      j.company.toLowerCase().includes(c) &&
      (!r || j.role.toLowerCase().includes(r))
  );
  if (!matches.length) return `I couldn't find an un-applied job at "${company}" in the sheet.`;
  if (matches.length > 1) {
    const lines = matches.slice(0, 10).map((j) => `• ${j.role} - ${j.company} (${prettyDay(j.date)})`);
    return (
      `More than one job matches "${company}". Which role did you apply for?\n${lines.join('\n')}\n\n` +
      `Say it with the role, e.g. "applied for ${matches[0].company} ${matches[0].role}"`
    );
  }
  await markApplied(matches, today);
  return `✅ Marked as applied: ${matches[0].role} - ${matches[0].company}`;
}
