import { GoogleGenAI } from '@google/genai';
import { config } from '../config';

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
}

export interface ParsedMessage {
  intent: Intent;
  entries: ParsedEntry[];
  itemQuery: string | null;
  reportDate: string | null; // YYYY-MM-DD, only for get_report
  reminder: ParsedReminder | null; // only for add_reminder
  reminderQuery: string | null; // only for delete_reminder
  listUntil: string | null; // YYYY-MM-DD, only for list_reminders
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
  return `You are Gia, a personal assistant in India who tracks house expenses and date reminders.
Read the user's message and reply with ONLY a JSON object, no other text.

JSON format:
{
  "intent": "add_entries" | "get_balance" | "total_by_item" | "undo" | "get_report" | "add_reminder" | "list_reminders" | "delete_reminder" | "unknown",
  "entries": [
    { "type": "expense" | "income", "item": string, "amount": integer, "category": string, "date": "YYYY-MM-DD" | null }
  ],
  "item_query": string | null,
  "report_date": "YYYY-MM-DD" | null,
  "reminder": { "title": string, "date": "YYYY-MM-DD", "repeat_yearly": boolean, "notes": string } | null,
  "reminder_query": string | null,
  "list_until": "YYYY-MM-DD" | null,
  "clarification": string | null
}

Rules:
- Amounts are whole rupees as integers. "lakh" = 100000, "crore" = 10000000, "k" or "thousand" = 1000. "2.5 lakh" = 250000. Ignore words like rupees, rs, INR.
- type "expense" = money given, paid or spent. type "income" = money received or got.
- One entry per payment. "item" is a short phrase like "plumber work" or "tea and coffee".
- category must be one of: labour, material, food, transport, utilities, other.
- date: today's date is ${today}. Use YYYY-MM-DD only if the user says a day (yesterday, a specific date). Otherwise null.
- intent "add_entries" when the user reports money given or received.
- intent "get_balance" when the user asks the balance or money in hand.
- intent "total_by_item" when the user asks how much was spent on something. Put that thing in "item_query".
- intent "undo" when the user wants to remove or cancel the last entry.
- intent "get_report" when the user asks for a report, PDF, statement or summary of a day. Put that day in "report_date" as YYYY-MM-DD ("today" = ${today}, "yesterday" = the day before). If no day is said, use ${today}.
- intent "add_reminder" when the user asks to remember or be reminded of a date or event (birthday, anniversary, bill, appointment). Fill "reminder":
  - "title": short, in the user's words, e.g. "Mother's birthday", "Pay EB bill".
  - "date": YYYY-MM-DD. If the user gives no year, use the next time that day comes, on or after ${today}.
  - "repeat_yearly": true for birthdays, anniversaries, or when the user says every year. false for one-time things.
  - "notes": any extra detail, else "".
  - If the date is missing or unclear, set "reminder" to null and ask for the date in "clarification".
- intent "list_reminders" when the user asks what reminders, birthdays or events are coming. Set "list_until" to the last day asked about: "this week" = 6 days after ${today}, "this month" = last day of this month, "next month" = last day of next month. If no period is said, null.
- intent "delete_reminder" when the user wants to remove or cancel a reminder. Put words that identify it in "reminder_query", e.g. "EB bill".
- Otherwise intent "unknown".
- NEVER guess a missing amount. If an amount or item is unclear, skip that entry and write a short question in "clarification".
- The message may be English, Tamil, or Tanglish.
- "entries" must be [] unless intent is "add_entries".

Example input: "today I gave 20000 for plumber work and 250 for tea and coffee"
Example output: {"intent":"add_entries","entries":[{"type":"expense","item":"plumber work","amount":20000,"category":"labour","date":null},{"type":"expense","item":"tea and coffee","amount":250,"category":"food","date":null}],"item_query":null,"report_date":null,"reminder":null,"reminder_query":null,"list_until":null,"clarification":null}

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

  return {
    intent,
    entries: intent === 'add_entries' ? entries : [],
    itemQuery,
    reportDate,
    reminder,
    reminderQuery,
    listUntil,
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