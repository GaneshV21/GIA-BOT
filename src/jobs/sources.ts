import { config } from '../config';
import { htmlToText, jobKey } from './text';
import type { Job } from './types';
import { recordJSearchUsage } from './usage';

export { jobKey } from './text';
export type NextPages = Record<string, string>;

// Job search APIs (no scraping of sites that forbid it).
// Every field is read defensively: a source that changes its format gives fewer jobs, never a crash.

function toDay(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const d = typeof value === 'number' ? new Date(value * 1000) : new Date(String(value));
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

// onHeaders: optional, to read things like remaining-quota headers from the reply.
async function getJson(
  url: string,
  headers: Record<string, string> = {},
  onHeaders?: (h: Headers) => void
): Promise<any> {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...headers } });
  onHeaders?.(res.headers); // even on errors, e.g. 429 still reports the quota
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

// ---------- JSearch (RapidAPI): Google Jobs results for India incl. LinkedIn, Naukri, Indeed, company sites ----------
// Free plan: 200 requests/month. 2 searches per role, max 3 roles = 6/day (about 180/month).
// Endpoint /search-v2 returns { data: { jobs: [...], cursor } }, 10 jobs per request.
async function jsearch(query: string, extra: Record<string, string>, cursor?: string): Promise<{ jobs: Job[]; next?: string }> {
  const params = new URLSearchParams({ query, num_pages: '1', date_posted: 'week', ...extra });
  if (cursor) params.set('cursor', cursor);
  const data = await getJson(
    `https://jsearch.p.rapidapi.com/search-v2?${params}`,
    { 'X-RapidAPI-Key': config.rapidApiKey, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' },
    recordJSearchUsage
  );
  const list = Array.isArray(data?.data?.jobs) ? data.data.jobs : Array.isArray(data?.data) ? data.data : [];
  const jobs = list.map((j: any): Job => {
    const location =
      j.job_location ||
      [j.job_city, j.job_state, j.job_country].filter(Boolean).join(', ') ||
      (j.job_is_remote ? 'Remote' : '');
    return {
      key: jobKey(j.employer_name ?? '', j.job_title ?? ''),
      source: 'JSearch',
      title: String(j.job_title ?? ''),
      company: String(j.employer_name ?? ''),
      companyWebsite: String(j.employer_website ?? ''),
      applyLink: String(j.job_apply_link ?? j.job_google_link ?? ''),
      location: String(location),
      remote: j.job_is_remote === true,
      postedOn: toDay(j.job_posted_at_datetime_utc ?? j.job_posted_at_timestamp),
      description: htmlToText(j.job_description ?? ''),
    };
  });
  return { jobs, next: data?.data?.cursor || undefined };
}

// India focus: per role, one search for jobs in India and one for remote jobs in India.
// One failed request (e.g. limit reached) only skips that search.
async function fromJSearch(roles: string[], from: NextPages, next: NextPages): Promise<Job[]> {
  if (!config.rapidApiKey) return [];
  const jobs: Job[] = [];
  let failures = 0;
  let lastError: unknown;
  type Search = { query: string; extra: Record<string, string> };
  const searches = roles.flatMap((role): Search[] => [
    { query: `${role} in India`, extra: { country: 'in' } },
    { query: `${role} remote in India`, extra: { country: 'in', work_from_home: 'true' } },
  ]);
  for (const s of searches) {
    try {
      const res = await jsearch(s.query, s.extra, from[`js:${s.query}`]);
      jobs.push(...res.jobs);
      if (res.next) next[`js:${s.query}`] = res.next;
    } catch (err) {
      failures++;
      lastError = err;
      console.error(`JSearch "${s.query}" failed:`, (err as Error)?.message ?? err);
    }
  }
  if (failures === searches.length) throw lastError; // every search failed: report it
  return jobs;
}

// ---------- SerpApi (Google Jobs): LinkedIn, Naukri, Indeed, Shine, company sites, in India ----------
// Free plan: 250 searches/month. Per role: page 1 and page 2 = 6 searches/day (about 180/month).
// Page 2 reaches jobs that JSearch's single page doesn't. Duplicates are removed later.

// "2 days ago" / "5 hours ago" / "3 weeks ago" / "30+ days ago" -> YYYY-MM-DD ('' if unknown)
function relativeToDay(text: unknown, today = new Date()): string {
  const m = String(text ?? '').match(/(\d+)\+?\s*(minute|hour|day|week|month)s?\s+ago/i);
  if (!m) return '';
  const n = Number(m[1]);
  const daysBack = { minute: 0, hour: 0, day: n, week: n * 7, month: n * 30 }[
    m[2].toLowerCase() as 'minute' | 'hour' | 'day' | 'week' | 'month'
  ];
  const d = new Date(today.getTime() - daysBack * 864e5);
  return d.toISOString().slice(0, 10);
}

async function serpApiPage(query: string, pageToken?: string): Promise<{ jobs: Job[]; next?: string }> {
  const params = new URLSearchParams({
    engine: 'google_jobs',
    q: query,
    location: 'India',
    gl: 'in',
    hl: 'en',
    api_key: config.serpApiKey,
  });
  if (pageToken) params.set('next_page_token', pageToken);
  const data = await getJson(`https://serpapi.com/search.json?${params}`);
  if (data?.error) {
    // "hasn't returned any results" is a normal empty page, not a failure
    if (/hasn't returned any results/i.test(data.error)) return { jobs: [] };
    throw new Error(`SerpApi: ${data.error}`);
  }
  const jobs = (Array.isArray(data?.jobs_results) ? data.jobs_results : []).map((j: any): Job => {
    const ext = j.detected_extensions ?? {};
    const title = String(j.title ?? '');
    const location = String(j.location ?? 'India');
    return {
      key: jobKey(j.company_name ?? '', title),
      source: 'SerpApi',
      title,
      company: String(j.company_name ?? ''),
      companyWebsite: '',
      applyLink: String(j.apply_options?.[0]?.link ?? j.source_link ?? j.share_link ?? ''),
      location,
      remote: ext.work_from_home === true || /remote|work from home|wfh/i.test(`${title} ${location}`),
      postedOn: relativeToDay(ext.posted_at),
      description: String(j.description ?? ''),
    };
  });
  return { jobs, next: data?.serpapi_pagination?.next_page_token };
}

async function fromSerpApi(roles: string[], from: NextPages, next: NextPages): Promise<Job[]> {
  if (!config.serpApiKey) return [];
  const jobs: Job[] = [];
  let failures = 0;
  let lastError: unknown;
  for (const role of roles) {
    try {
      // Two pages, starting where the last search today stopped (page 1 if none)
      const first = await serpApiPage(role, from[`serp:${role}`]);
      jobs.push(...first.jobs);
      const second = first.next ? await serpApiPage(role, first.next) : undefined;
      if (second) jobs.push(...second.jobs);
      const after = second ? second.next : first.next;
      if (after) next[`serp:${role}`] = after;
    } catch (err) {
      failures++;
      lastError = err;
      console.error(`SerpApi "${role}" failed:`, (err as Error)?.message ?? err);
    }
  }
  if (roles.length && failures === roles.length) throw lastError;
  return jobs;
}

// ---------- Remotive: remote jobs worldwide (no key; one request per run) ----------
// Only keeps jobs open to candidates in India (worldwide / Asia / APAC / India).
const OPEN_TO_INDIA = /worldwide|anywhere|global|india|asia|apac/i;

async function fromRemotive(): Promise<Job[]> {
  const data = await getJson('https://remotive.com/api/remote-jobs?category=software-dev&limit=300');
  return (Array.isArray(data?.jobs) ? data.jobs : [])
    .filter((j: any) => {
      const where = String(j.candidate_required_location ?? '').trim();
      return !where || OPEN_TO_INDIA.test(where);
    })
    .map(
      (j: any): Job => ({
        key: jobKey(j.company_name ?? '', j.title ?? ''),
        source: 'Remotive',
        title: String(j.title ?? ''),
        company: String(j.company_name ?? ''),
        companyWebsite: '',
        applyLink: String(j.url ?? ''),
        location: `Remote (${j.candidate_required_location || 'Worldwide'})`,
        remote: true,
        postedOn: toDay(j.publication_date),
        description: htmlToText(j.description ?? ''),
      })
    );
}

// Collects from every source. A failing source is reported and skipped.
export async function fetchAllJobs(
  roles: string[],
  from: NextPages = {}
): Promise<{ jobs: Job[]; notes: string[]; next: NextPages }> {
  const notes: string[] = [];
  const next: NextPages = {};
  const results = await Promise.allSettled([fromJSearch(roles, from, next), fromSerpApi(roles, from, next), fromRemotive()]);
  const names = ['JSearch', 'SerpApi', 'Remotive'];
  const jobs: Job[] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      jobs.push(...r.value);
      notes.unshift(`${names[i]}: ${r.value.length}`);
    } else {
      notes.unshift(`${names[i]}: failed (${r.reason?.message ?? r.reason})`);
      console.error(`${names[i]} failed:`, r.reason);
    }
  });
  if (!config.rapidApiKey) notes.push('JSearch skipped: no RAPIDAPI_KEY');
  if (!config.serpApiKey) notes.push('SerpApi skipped: no SERPAPI_KEY');
  return { jobs, notes, next };
}
