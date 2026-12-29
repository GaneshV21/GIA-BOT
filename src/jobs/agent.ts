import { config } from '../config';
import { addDays } from '../services/reminders';
import { preFilter, scoreJobs, writeCoverLetter } from './matching';
import { getProfile, searchRoles } from './profile';
import { appendJobs, existingJobKeys } from './sheet';
import { lastNextPages, logSearch } from './searchLog';
import { fetchAllJobs } from './sources';
import { setRunStatus, STALE_MS } from './status';

export interface AgentResult {
  added: number;
  fetched: number;
  scored: number;
  notes: string[];
}

let runningSince = 0; // 0 = not running

// The daily job hunt:
// search -> keep last 7 days, India or remote -> skip already-seen -> keyword pre-filter ->
// Gemini match % -> keep >= JOB_MIN_MATCH and open to India -> top N -> cover letters -> Jobs tab.
export async function runJobAgent(today: string): Promise<AgentResult> {
  if (runningSince && Date.now() - runningSince < STALE_MS) throw new Error('The job search is already running.');
  runningSince = Date.now();
  setRunStatus(today, { state: 'running' });
  try {
    const result = await search(today);
    setRunStatus(today, { state: 'ok', fetched: result.fetched, added: result.added, notes: result.notes });
    return result;
  } catch (err) {
    setRunStatus(today, { state: 'failed', error: (err as Error)?.message ?? String(err) });
    throw err;
  } finally {
    runningSince = 0;
  }
}

// Vercel stops a run after 5 minutes. Finish before that and save what's done:
// scoring stops after ~2.5 minutes, cover letters after ~4 (jobs past that are saved without one).
const TIME_LIMIT_MS = process.env.VERCEL ? 240_000 : Infinity;

async function search(today: string): Promise<AgentResult> {
  const deadline = Date.now() + TIME_LIMIT_MS;
  const profile = await getProfile();
  const roles = searchRoles(profile);
  console.log('Job agent: searching for', roles.join(' | '));

  // A second search today continues from the next pages, so it finds different jobs
  const startAt = await lastNextPages(today);
  const { jobs, notes, next } = await fetchAllJobs(roles, startAt);
  if (Object.keys(startAt).length) notes.push('continued from the next pages');
  // Nothing came back and at least one site errored: the listing did not really run.
  if (!jobs.length && notes.some((n) => n.includes('failed') || n.includes('skipped'))) {
    throw new Error(`no job site answered (${notes.join(' · ')})`);
  }
  const weekAgo = addDays(today, -7);
  const seen = await existingJobKeys();
  const unique = new Map<string, (typeof jobs)[number]>();
  for (const j of jobs) {
    if (!j.title || !j.company || !j.applyLink) continue;
    if (j.postedOn && j.postedOn < weekAgo) continue; // older than a week
    if (seen.has(j.key) || seen.has(j.applyLink) || unique.has(j.key)) continue;
    unique.set(j.key, j);
  }

  const candidates = preFilter([...unique.values()], profile, roles);
  const scored = await scoreJobs(candidates, profile, deadline - 90_000);
  const matched = scored.filter((j) => j.eligibleFromIndia && j.matchPercent >= config.jobMinMatch);
  const best = matched.sort((a, b) => b.matchPercent - a.matchPercent).slice(0, config.jobTopN);

  const withLetters = [];
  for (const job of best) {
    const inTime = Date.now() < deadline - 20_000;
    withLetters.push({ ...job, coverLetter: inTime ? await writeCoverLetter(job, profile) : '' });
  }
  await appendJobs(today, withLetters);

  // Counts for the "Searches" tab and the PDF. A logging problem never fails the search.
  const from = (source: string) => jobs.filter((j) => j.source === source).length;
  await logSearch(today, {
    jsearch: from('JSearch'),
    serpapi: from('SerpApi'),
    remotive: from('Remotive'),
    total: jobs.length,
    fresh: unique.size,
    checked: scored.length,
    matched: matched.length,
    added: best.length,
  }, next).catch((err) => console.error('Saving search counts failed:', err));

  console.log(`Job agent: ${jobs.length} fetched, ${candidates.length} scored, ${best.length} added`);
  return { added: best.length, fetched: jobs.length, scored: candidates.length, notes };
}
