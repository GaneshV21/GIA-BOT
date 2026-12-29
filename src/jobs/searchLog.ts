import { api, ensureSheetSetup, nowIST, spreadsheetId, TABS, toDay } from '../sheets/client';

// One row per job search in the "Searches" tab, so the counts survive between runs
// (on Vercel the 6 AM search and the 8 AM PDF are separate runs).
// Columns: A Date | B Time | C JSearch | D SerpApi | E Remotive | F Total | G New | H Checked | I Matched | J Added

export interface SearchCounts {
  jsearch: number;
  serpapi: number;
  remotive: number;
  total: number; // all jobs the APIs returned
  fresh: number; // not seen before and posted in the last 7 days
  checked: number; // sent to Gemini for a match %
  matched: number; // >= JOB_MIN_MATCH and open to India
  added: number; // saved to the Jobs tab (top N)
}

export async function logSearch(day: string, c: SearchCounts): Promise<void> {
  const append = () =>
    api.spreadsheets.values.append({
      spreadsheetId,
      range: `${TABS.searches}!A:J`,
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: {
        values: [[day, nowIST().slice(11, 16), c.jsearch, c.serpapi, c.remotive, c.total, c.fresh, c.checked, c.matched, c.added]],
      },
    });
  try {
    await append();
  } catch {
    await ensureSheetSetup(); // the tab doesn't exist yet: create it, then try again
    await append();
  }
}

// "JSearch 57 | SerpApi 55 | Remotive 7 = 119 jobs -> 45 new -> 45 checked by Gemini -> 7 matched 85%+"
// Adds up all searches of the day. '' if no search was logged that day.
export async function searchSummary(day: string, minMatch: number): Promise<string> {
  let rows: unknown[][];
  try {
    const res = await api.spreadsheets.values.get({
      spreadsheetId,
      range: `${TABS.searches}!A2:J`,
      valueRenderOption: 'UNFORMATTED_VALUE',
    });
    rows = (res.data.values ?? []).filter((r) => toDay(r[0]) === day);
  } catch {
    return ''; // no Searches tab yet
  }
  if (!rows.length) return '';
  const sum = (col: number) => rows.reduce((s, r) => s + (Number(r[col]) || 0), 0);
  const runs = rows.length > 1 ? ` (${rows.length} searches)` : '';
  return (
    `Search${runs}: JSearch ${sum(2)} | SerpApi ${sum(3)} | Remotive ${sum(4)} = ${sum(5)} jobs` +
    ` -> ${sum(6)} new -> ${sum(7)} checked by Gemini -> ${sum(8)} matched ${minMatch}%+`
  );
}
