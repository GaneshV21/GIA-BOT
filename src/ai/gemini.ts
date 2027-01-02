import { GoogleGenAI } from '@google/genai';
import { config } from '../config';
import type { Ledger } from '../services/ledger';

const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

export type Intent =
  | 'add_entries'
  | 'get_balance'
  | 'total_by_item'
  | 'undo'
  | 'get_report'
  | 'add_reminder'
  | 'list_reminders'
  | 'delete_reminder'
  | 'mark_applied'
  | 'get_jobs'
  | 'get_pending_jobs'
  | 'search_jobs'
  | 'unknown';

export interface ParsedReminder {
  title: string;
  date: string; // YYYY-MM-DD
  repeatYearly: boolean;
  notes: string;
}

export interface ParsedEntry {
  type: 'expense' | 'income';
  item: string;
  amount: number; // whole rupees
  category: string;
  date: string | null; // YYYY-MM-DD or null (= today)
  ledger: Ledger | null; // house or personal; null = you didn't say (GIA asks)
}

export interface ParsedMessage {
  intent: Intent;
  entries: ParsedEntry[];
  itemQuery: string | null;
  reportDate: string | null; // YYYY-MM-DD, only for get_report
  reminder: ParsedReminder | null; // only for add_reminder
  reminderQuery: string | null; // only for delete_reminder
  listUntil: string | null; // YYYY-MM-DD, only for list_reminders
  appliedNumbers: number[]; // only for mark_applied: numbers from today's job list
  appliedCompany: string | null; // only for mark_applied
  appliedRole: string | null; // only for mark_applied
  jobsDate: string | null; // YYYY-MM-DD, only for get_jobs
  searchAgain: boolean; // only for search_jobs: user wants a fresh search even if it already ran
  undoLedger: Ledger | null; // only for undo: which list; null = not said (GIA asks)
  clarification: string | null;
}

const INTENTS: Intent[] = [
  'add_entries',
  'get_balance',
  'total_by_item',
  'undo',
  'get_report',
  'add_reminder',
  'list_reminders',
  'delete_reminder',
  'mark_applied',
  'get_jobs',
  'get_pending_jobs',
  'search_jobs',
  'unknown',
];

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function todayIST(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD
}

// For the prompt example: the next 3 March on or after today.
function nextMarch3(today: string): string {
  const year = Number(today.slice(0, 4));
  return today <= `${year}-03-03` ? `${year}-03-03` : `${year + 1}-03-03`;
}

function buildPrompt(today: string): string {
  return `You are Gia, a personal assistant in India who tracks house expenses, date reminders and job applications.
Read the user's message and reply with ONLY a JSON object, no other text.

JSON format:
{
  "intent": "add_entries" | "get_balance" | "total_by_item" | "undo" | "get_report" | "add_reminder" | "list_reminders" | "delete_reminder" | "mark_applied" | "get_jobs" | "get_pending_jobs" | "search_jobs" | "unknown",
  "entries": [
    { "type": "expense" | "income", "item": string, "amount": integer, "category": string, "date": "YYYY-MM-DD" | null, "ledger": "house" | "personal" | null }
  ],
  "item_query": string | null,
  "report_date": "YYYY-MM-DD" | null,
  "reminder": { "title": string, "date": "YYYY-MM-DD", "repeat_yearly": boolean, "notes": string } | null,
  "reminder_query": string | null,
  "list_until": "YYYY-MM-DD" | null,
  "applied_numbers": integer[],
  "applied_company": string | null,
  "applied_role": string | null,
  "jobs_date": "YYYY-MM-DD" | null,
  "search_again": boolean,
  "undo_ledger": "house" | "personal" | null,
  "clarification": string | null
}

Rules:
- Amounts are whole rupees as integers. "lakh" = 100000, "crore" = 10000000, "k" or "thousand" = 1000. "2.5 lakh" = 250000. Ignore words like rupees, rs, INR.
- type "expense" = money given, paid or spent. type "income" = money received or got.
- One entry per payment. "item" is a short phrase like "plumber work" or "tea and coffee".
- category must be one of: labour, material, food, transport, utilities, other.
- date: today's date is ${today}. Use YYYY-MM-DD only if the user says a day (yesterday, a specific date). Otherwise null.
- ledger: the user keeps two expense lists. "house" ONLY if the user clearly says it is a house expense (e.g. "house", "home", "house expense", "veedu", "veetu", "veetuku"). "personal" ONLY if the user says the word "personal" (or "sontha"). "my expenses", "my expense", "expenses" or nothing at all do NOT tell the list: then ledger must be null, so GIA can ask. Never guess it from the item. Income is always "personal".
- intent "add_entries" when the user reports money given or received.
- intent "get_balance" when the user asks the balance or money in hand.
- intent "total_by_item" when the user asks how much was spent on something. Put that thing in "item_query".
- intent "undo" when the user wants to remove or cancel the last entry. "undo_ledger" = "house" or "personal" only if the user says which list, else null.
- intent "get_report" when the user asks for an EXPENSE report, PDF, statement or summary of a day. Put that day in "report_date" as YYYY-MM-DD ("today" = ${today}, "yesterday" = the day before). If no day is said, use ${today}.
- intent "add_reminder" when the user asks to remember or be reminded of a date or event (birthday, anniversary, bill, appointment). Fill "reminder":
  - "title": short, in the user's words, e.g. "Mother's birthday", "Pay EB bill".
  - "date": YYYY-MM-DD. If the user gives no year, use the next time that day comes, on or after ${today}.
  - "repeat_yearly": true for birthdays, anniversaries, or when the user says every year. false for one-time things.
  - "notes": any extra detail, else "".
  - If the date is missing or unclear, set "reminder" to null and ask for the date in "clarification".
- intent "list_reminders" when the user asks what reminders, birthdays or events are coming. Set "list_until" to the last day asked about: "this week" = 6 days after ${today}, "this month" = last day of this month, "next month" = last day of next month. If no period is said, null.
- intent "delete_reminder" when the user wants to remove or cancel a reminder. Put words that identify it in "reminder_query", e.g. "EB bill".
- intent "mark_applied" when the user says they applied for a job. Put job numbers they mention (e.g. "applied to 2 and 5", "job number 3") in "applied_numbers". If they name a company, put it in "applied_company", and the role (if said) in "applied_role". Otherwise [] and null.
- intent "get_pending_jobs" when the user asks which jobs are pending, not applied yet, or left to apply (e.g. "any pending jobs today?", "which jobs I didn't apply", "innum apply pannatha jobs").
- intent "get_jobs" when the user asks to see or send the job list / job PDF / job matches (e.g. "send today's jobs", "show yesterday's job list"). Put the day in "jobs_date" as YYYY-MM-DD; if no day is said, null.
- intent "search_jobs" when the user asks to search, find, fetch or run the job search (e.g. "search jobs", "find new jobs", "job listing not came, run it"). "search_again" = true only if they clearly want a fresh search again (e.g. "search again", "run it once more"), else false.
- Otherwise intent "unknown".
- NEVER guess a missing amount. If an amount or item is unclear, skip that entry and write a short question in "clarification".
- The message may be English, Tamil, or Tanglish.
- "entries" must be [] unless intent is "add_entries".

Example input: "today I gave 20000 for plumber work and 250 for tea and coffee"
Example output: {"intent":"add_entries","entries":[{"type":"expense","item":"plumber work","amount":20000,"category":"labour","date":null,"ledger":null},{"type":"expense","item":"tea and coffee","amount":250,"category":"food","date":null,"ledger":null}],"item_query":null,"report_date":null,"reminder":null,"reminder_query":null,"list_until":null,"clarification":null}

Example input: "add the 3000 in my expenses"
Example output: {"intent":"add_entries","entries":[{"type":"expense","item":"misc","amount":3000,"category":"other","date":null,"ledger":null}],"item_query":null,"report_date":null,"reminder":null,"reminder_query":null,"list_until":null,"clarification":null}

Example input: "add 32000 for cement in house expenses"
Example output: {"intent":"add_entries","entries":[{"type":"expense","item":"cement","amount":32000,"category":"material","date":null,"ledger":"house"}],"item_query":null,"report_date":null,"reminder":null,"reminder_query":null,"list_until":null,"clarification":null}

Example input: "remind me 3rd March is my mother's birthday"
Example output: {"intent":"add_reminder","entries":[],"item_query":null,"report_date":null,"reminder":{"title":"Mother's birthday","date":"${nextMarch3(today)}","repeat_yearly":true,"notes":""},"reminder_query":null,"list_until":null,"clarification":null}`;
}

function sanitize(raw: any): ParsedMessage {
  const intent: Intent = INTENTS.includes(raw?.intent) ? raw.intent : 'unknown';

  const entries: ParsedEntry[] = [];
  if (Array.isArray(raw?.entries)) {
    for (const e of raw.entries) {
      const amount = Number(e?.amount);
      if (!Number.isInteger(amount) || amount <= 0) continue;
      if (e?.type !== 'expense' && e?.type !== 'income') continue;
      entries.push({
        type: e.type,
        item: String(e?.item ?? '').trim() || 'misc',
        amount,
        category: String(e?.category ?? '').trim() || 'other',
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(e?.date ?? '')) ? String(e.date) : null,
        ledger: e.type === 'income' ? 'personal' : e?.ledger === 'house' || e?.ledger === 'personal' ? e.ledger : null,
      });
    }
  }

  const itemQuery =
    typeof raw?.item_query === 'string' && raw.item_query.trim() ? raw.item_query.trim() : null;
  const clarification =
    typeof raw?.clarification === 'string' && raw.clarification.trim()
      ? raw.clarification.trim()
      : null;

  const reportDate = DAY_RE.test(String(raw?.report_date ?? '')) ? String(raw.report_date) : null;
  const listUntil = DAY_RE.test(String(raw?.list_until ?? '')) ? String(raw.list_until) : null;

  let reminder: ParsedReminder | null = null;
  const r = raw?.reminder;
  if (intent === 'add_reminder' && r && DAY_RE.test(String(r.date ?? '')) && String(r.title ?? '').trim()) {
    reminder = {
      title: String(r.title).trim(),
      date: String(r.date),
      repeatYearly: r.repeat_yearly === true,
      notes: String(r.notes ?? '').trim(),
    };
  }

  const reminderQuery =
    typeof raw?.reminder_query === 'string' && raw.reminder_query.trim()
      ? raw.reminder_query.trim()
      : null;

  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const appliedNumbers = Array.isArray(raw?.applied_numbers)
    ? raw.applied_numbers.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];

  return {
    intent,
    entries: intent === 'add_entries' ? entries : [],
    itemQuery,
    reportDate,
    reminder,
    reminderQuery,
    listUntil,
    appliedNumbers: intent === 'mark_applied' ? appliedNumbers : [],
    appliedCompany: intent === 'mark_applied' ? text(raw?.applied_company) : null,
    appliedRole: intent === 'mark_applied' ? text(raw?.applied_role) : null,
    jobsDate: intent === 'get_jobs' && DAY_RE.test(String(raw?.jobs_date ?? '')) ? String(raw.jobs_date) : null,
    searchAgain: intent === 'search_jobs' && raw?.search_again === true,
    undoLedger: intent === 'undo' && (raw?.undo_ledger === 'house' || raw?.undo_ledger === 'personal') ? raw.undo_ledger : null,
    clarification,
  };
}

// Voice note (audio bytes) -> plain text, exactly as spoken.
export async function transcribeAudio(audio: Buffer, mimeType: string): Promise<string> {
  const res = await ai.models.generateContent({
    model: config.geminiModel,
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType, data: audio.toString('base64') } },
          {
            text:
              'Transcribe this voice note exactly as spoken. The speaker may use English, Tamil, or Tanglish. ' +
              'Write numbers as digits (e.g. 20000, 2.5 lakh). Reply with only the transcript, nothing else. ' +
              'If there is no clear speech, reply with an empty string.',
          },
        ],
      },
    ],
    config: { temperature: 0 },
  });
  return (res.text ?? '').trim();
}

export async function parseMessage(text: string): Promise<ParsedMessage> {
  const res = await ai.models.generateContent({
    model: config.geminiModel,
    contents: [{ role: 'user', parts: [{ text }] }],
    config: {
      systemInstruction: buildPrompt(todayIST()),
      responseMimeType: 'application/json',
      temperature: 0,
    },
  });

  const cleaned = (res.text ?? '').replace(/```json|```/g, '').trim();
  return sanitize(JSON.parse(cleaned));
}