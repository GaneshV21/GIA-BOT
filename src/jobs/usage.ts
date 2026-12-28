import fs from 'fs';
import path from 'path';
import { config } from '../config';

// How many free API searches are left this month.
// - JSearch (RapidAPI) reports it in the headers of every search reply; we save the latest numbers.
// - SerpApi has a free account endpoint (doesn't use a search), so we ask it live.

const FILE = path.resolve(config.dataDir, 'api-usage.json');

interface JSearchUsage {
  limit: number;
  remaining: number;
  resetsOn: string; // YYYY-MM-DD
  checkedAt: string; // ISO time of the search that reported it
}

export function recordJSearchUsage(headers: Headers): void {
  const limit = Number(headers.get('x-ratelimit-requests-limit'));
  const remaining = Number(headers.get('x-ratelimit-requests-remaining'));
  const resetSeconds = Number(headers.get('x-ratelimit-requests-reset'));
  if (!Number.isFinite(limit) || !Number.isFinite(remaining) || !headers.has('x-ratelimit-requests-limit')) {
    return;
  }
  const usage: JSearchUsage = {
    limit,
    remaining,
    resetsOn: Number.isFinite(resetSeconds)
      ? new Date(Date.now() + resetSeconds * 1000).toISOString().slice(0, 10)
      : '',
    checkedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ jsearch: usage }, null, 2));
}

function readJSearchUsage(): JSearchUsage | null {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8')).jsearch ?? null;
  } catch {
    return null;
  }
}

async function serpApiUsage(): Promise<{ limit: number; remaining: number } | null> {
  if (!config.serpApiKey) return null;
  try {
    const res = await fetch(`https://serpapi.com/account.json?api_key=${config.serpApiKey.trim()}`, {
      signal: AbortSignal.timeout(15_000),
    });
    const a: any = await res.json();
    const remaining = Number(a?.plan_searches_left ?? a?.total_searches_left);
    const limit = Number(a?.searches_per_month);
    return Number.isFinite(remaining) && Number.isFinite(limit) ? { limit, remaining } : null;
  } catch {
    return null;
  }
}

function shortDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// "📊 API balance: JSearch 134 of 200 left (resets 24 Jan) · SerpApi 238 of 250 left"
export async function usageText(): Promise<string> {
  const parts: string[] = [];
  const js = readJSearchUsage();
  if (config.rapidApiKey) {
    parts.push(
      js
        ? `JSearch ${js.remaining} of ${js.limit} left${js.resetsOn ? ` (resets ${shortDay(js.resetsOn)})` : ''}`
        : 'JSearch: not known yet (shown after the next search)'
    );
  }
  const sa = await serpApiUsage();
  if (config.serpApiKey) {
    parts.push(sa ? `SerpApi ${sa.remaining} of ${sa.limit} left` : 'SerpApi: could not check');
  }
  const warn =
    (js && js.remaining < 12) || (sa && sa.remaining < 12)
      ? '\n⚠️ Low: avoid extra /findjobs runs until the limit resets.'
      : '';
  return parts.length ? `📊 API balance: ${parts.join(' · ')}${warn}` : '';
}
