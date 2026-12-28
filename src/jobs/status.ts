import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';

// Remembers how the job search went each day, so the 8 AM message and /jobs can say
// "today's job listing is not running" instead of a plain "no jobs".
export type RunState = 'running' | 'ok' | 'failed';

export interface RunStatus {
  state: RunState;
  at: string; // ISO time of the last change
  error?: string;
  fetched?: number;
  added?: number;
  notes?: string[];
}

const FILE = path.resolve(config.dataDir, 'job-agent-status.json');

function readAll(): Record<string, RunStatus> {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
}

export function getRunStatus(day: string): RunStatus | undefined {
  return readAll()[day];
}

export function setRunStatus(day: string, status: Omit<RunStatus, 'at'>) {
  const all = readAll();
  all[day] = { ...status, at: new Date().toISOString() };
  // keep only the last 14 days
  const keep = Object.keys(all).sort().slice(-14);
  const trimmed = Object.fromEntries(keep.map((d) => [d, all[d]]));
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(trimmed, null, 2));
}

// Message for a day with no jobs in the sheet: explains whether the search failed,
// is still running, never ran, or ran fine and found nothing new.
export function noJobsReason(day: string): string {
  const s = getRunStatus(day);
  if (!s) {
    return (
      `⚠️ Today's job listing is not running: the job search has not run for ${day}.\n` +
      `Send /jobsearch to run it now.`
    );
  }
  if (s.state === 'running') return '⏳ Today\'s job search is still running. Send /jobs again in a few minutes.';
  if (s.state === 'failed') {
    return (
      `⚠️ Today's job listing is not running: the job search failed.\n` +
      `Reason: ${s.error ?? 'unknown'}\n` +
      `Send /jobsearch to try again.`
    );
  }
  return (
    `💼 The job search ran today but found no new jobs at ${config.jobMinMatch}%+ match` +
    (s.fetched != null ? ` (checked ${s.fetched} listings)` : '') +
    '.'
  );
}
