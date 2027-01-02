import fs from 'fs';
import path from 'path';
import { auth, sheets } from '@googleapis/sheets';
import { config } from '../config';

function loadServiceAccount() {
  if (config.googleServiceAccountJson) {
    const key = JSON.parse(config.googleServiceAccountJson);
    return { client_email: key.client_email as string, private_key: key.private_key as string };
  }
  const file = path.resolve(config.googleServiceAccountFile);
  if (!fs.existsSync(file)) {
    throw new Error(
      `Google key file not found: ${file}\n` +
        'Download the service account JSON key and save it with exactly this name.'
    );
  }
  const key = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { client_email: key.client_email as string, private_key: key.private_key as string };
}

const key = loadServiceAccount();
const googleAuth = new auth.JWT({
  email: key.client_email,
  key: key.private_key,
  scopes: ['https://www.googleapis.com/auth/spreadsheets'],
});

export const api = sheets({ version: 'v4', auth: googleAuth });
export const spreadsheetId = config.googleSheetId;

export const TABS = {
  expenses: 'Expenses',
  settings: 'Settings',
  reminders: 'Reminders',
  jobs: 'Jobs',
  searches: 'Searches', // one row per job search: how many jobs each API gave, how many matched
  house: 'HouseExpenses', // your house expense list (your own layout; GIA only adds rows)
} as const;

const HEADERS: Record<string, string[]> = {
  [TABS.expenses]: ['Date', 'Type', 'Item', 'Category', 'Amount', 'Deleted', 'Added At'],
  [TABS.reminders]: ['Title', 'Date', 'Repeat Yearly', 'Notes', 'Added At'],
  // Your first 3 headers are kept as they are; only the 4th is added.
  [TABS.house]: ['Date', 'Reason', 'Amount', 'Added by GIA'],
  [TABS.searches]: ['Date', 'Time', 'JSearch', 'SerpApi', 'Remotive', 'Total Fetched', 'New', 'Checked by Gemini', 'Matched', 'Added', 'Next Pages'],
  [TABS.jobs]: [
    'Date',
    'Company',
    'Role',
    'Match %',
    'Matched Skills',
    'Missing Skills',
    'Location',
    'Remote',
    'Company Website',
    'Apply Link',
    'Cover Letter',
    'Status',
    'Posted On',
    'Source',
    'Applied On',
  ],
};

// Settings tab layout: B1 = opening balance (written by the bot), B2 = live balance formula.
export const OPENING_BALANCE_CELL = `${TABS.settings}!B1`;
const BALANCE_FORMULA =
  `=B1` +
  `+SUMIFS(${TABS.expenses}!E:E,${TABS.expenses}!B:B,"income",${TABS.expenses}!F:F,FALSE)` +
  `-SUMIFS(${TABS.expenses}!E:E,${TABS.expenses}!B:B,"expense",${TABS.expenses}!F:F,FALSE)`;

// Creates any missing tabs and headers. Never overwrites existing data.
export async function ensureSheetSetup(): Promise<void> {
  const meta = await api.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const existing = new Map(
    (meta.data.sheets ?? []).map((s) => [s.properties?.title ?? '', s.properties?.sheetId ?? 0])
  );

  const missing = Object.values(TABS).filter((t) => !existing.has(t));
  if (missing.length) {
    const res = await api.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: missing.map((title) => ({
          addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } },
        })),
      },
    });
    for (const reply of res.data.replies ?? []) {
      const p = reply.addSheet?.properties;
      if (p?.title) existing.set(p.title, p.sheetId ?? 0);
    }
  }

  // Headers: write if row 1 is empty, or add new columns at the end if row 1 is an older,
  // shorter version of the same headers. Anything else is left alone.
  for (const [tab, headers] of Object.entries(HEADERS)) {
    const row1 = await api.spreadsheets.values.get({ spreadsheetId, range: `${tab}!1:1` });
    const current = (row1.data.values?.[0] ?? []).map(String);
    const isOlderVersion =
      current.length > 0 &&
      current.length < headers.length &&
      current.every((h, i) => h === headers[i]);
    if (current.length && !isOlderVersion) continue;
    await api.spreadsheets.values.update({
      spreadsheetId,
      range: `${tab}!A1`,
      valueInputOption: 'RAW',
      requestBody: { values: [headers] },
    });
    await api.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          {
            repeatCell: {
              range: { sheetId: existing.get(tab), startRowIndex: 0, endRowIndex: 1 },
              cell: { userEnteredFormat: { textFormat: { bold: true } } },
              fields: 'userEnteredFormat.textFormat.bold',
            },
          },
        ],
      },
    });
  }

  // Settings: write defaults only if empty, so the opening balance is never reset.
  const settings = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${TABS.settings}!A1:B2`,
  });
  if (!settings.data.values?.length) {
    await api.spreadsheets.values.update({
      spreadsheetId,
      range: `${TABS.settings}!A1:B2`,
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [
          ['Opening balance', 0],
          ['Balance in hand', BALANCE_FORMULA],
        ],
      },
    });
  }

  console.log('Google Sheet ready');
}

// Numeric id of a tab (needed to delete rows).
export async function getSheetId(title: string): Promise<number> {
  const meta = await api.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const sheet = meta.data.sheets?.find((s) => s.properties?.title === title);
  if (sheet?.properties?.sheetId == null) throw new Error(`Tab not found: ${title}`);
  return sheet.properties.sheetId;
}

// "YYYY-MM-DD HH:mm:ss" in India time
export function nowIST(): string {
  return new Date()
    .toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata', hour12: false })
    .replace('T', ' ');
}

// A date cell may come back as text "2026-12-25" or, if edited by hand, as a Sheets
// date serial number. Both become "YYYY-MM-DD".
export function toDay(value: unknown): string {
  if (typeof value === 'number') {
    const ms = Date.UTC(1899, 11, 30) + Math.round(value) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}
