import { api, spreadsheetId, TABS, toDay } from '../sheets/client';
import { jobKey } from './sources';
import type { ScoredJob } from './types';

// Jobs tab columns:
// A Date | B Company | C Role | D Match % | E Matched Skills | F Missing Skills | G Location |
// H Remote | I Company Website | J Apply Link | K Cover Letter | L Status | M Posted On |
// N Source | O Applied On

export interface SheetJob {
  rowNumber: number;
  date: string;
  company: string;
  role: string;
  matchPercent: number;
  location: string;
  remote: boolean;
  applyLink: string;
  status: string; // "New", "Applied", or anything typed in the sheet
  matchedSkills: string;
  missingSkills: string;
  companyWebsite: string;
  coverLetter: string;
  postedOn: string;
  source: string;
}

export async function readSheetJobs(): Promise<SheetJob[]> {
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${TABS.jobs}!A2:O`,
    valueRenderOption: 'UNFORMATTED_VALUE',
  });
  return (res.data.values ?? [])
    .map((r, i) => ({
      rowNumber: i + 2,
      date: toDay(r[0]),
      company: String(r[1] ?? ''),
      role: String(r[2] ?? ''),
      matchPercent: Number(r[3]) || 0,
      location: String(r[6] ?? ''),
      remote: String(r[7]).toLowerCase() === 'yes',
      applyLink: String(r[9] ?? ''),
      status: String(r[11] ?? '').trim() || 'New',
      matchedSkills: String(r[4] ?? ''),
      missingSkills: String(r[5] ?? ''),
      companyWebsite: String(r[8] ?? ''),
      coverLetter: String(r[10] ?? ''),
      postedOn: toDay(r[12]),
      source: String(r[13] ?? ''),
    }))
    .filter((j) => j.company && j.role);
}

export function isApplied(j: SheetJob): boolean {
  return /^applied$/i.test(j.status);
}

// A day's jobs in a fixed order (best match first). The numbers people use in
// "/applied 1 3" are positions in this list, so the order must not change during the day.
export async function jobsForDay(day: string): Promise<SheetJob[]> {
  return (await readSheetJobs())
    .filter((j) => j.date === day)
    .sort((a, b) => b.matchPercent - a.matchPercent || a.rowNumber - b.rowNumber);
}

// Sets Status = Applied and Applied On = today for these rows (one request).
export async function markApplied(jobs: SheetJob[], today: string): Promise<void> {
  if (!jobs.length) return;
  await api.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: 'RAW',
      data: jobs.flatMap((j) => [
        { range: `${TABS.jobs}!L${j.rowNumber}`, values: [['Applied']] },
        { range: `${TABS.jobs}!O${j.rowNumber}`, values: [[today]] },
      ]),
    },
  });
}

// Keys of every job already in the sheet, so the same job is never added twice.
export async function existingJobKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const j of await readSheetJobs()) {
    keys.add(jobKey(j.company, j.role));
    if (j.applyLink) keys.add(j.applyLink);
  }
  return keys;
}

export async function appendJobs(
  day: string,
  jobs: (ScoredJob & { coverLetter: string })[]
): Promise<void> {
  if (!jobs.length) return;
  await api.spreadsheets.values.append({
    spreadsheetId,
    range: `${TABS.jobs}!A:N`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: {
      values: jobs.map((j) => [
        day,
        j.company,
        j.title,
        j.matchPercent,
        j.matchedSkills.join(', '),
        j.missingSkills.join(', '),
        j.location,
        j.remote ? 'Yes' : 'No',
        j.companyWebsite,
        j.applyLink,
        j.coverLetter,
        'New',
        j.postedOn,
        j.source,
      ]),
    },
  });
}

export function sheetUrl(): string {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}
