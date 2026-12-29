import { generateJson, generateText } from '../ai/llm';
import type { Job, Profile, ScoredJob } from './types';

const BATCH_SIZE = 8; // jobs per Gemini request (keeps daily requests low on the free tier)
const MAX_TO_SCORE = 60; // after a cheap keyword pre-filter
const DESC_CHARS = 2500;

// Cheap first pass without AI: how many of the resume's skills appear in the job,
// plus a bonus when the title looks like one of the target roles.
function quickScore(job: Job, profile: Profile, roles: string[]): number {
  const text = `${job.title} ${job.description}`.toLowerCase();
  const title = job.title.toLowerCase();
  let score = 0;
  for (const s of profile.skills) if (text.includes(s.toLowerCase())) score += 1;
  for (const role of roles) {
    const words = role.toLowerCase().split(/[^a-z0-9.+#]+/).filter((w) => w.length > 2);
    if (words.length && words.filter((w) => title.includes(w)).length >= Math.ceil(words.length / 2)) {
      score += 3;
    }
  }
  return score;
}

// Titles that never fit a ~3.5-year full stack developer: too senior, too junior, or not a dev job.
const WRONG_LEVEL =
  /\b(senior|sr\.?|lead|principal|staff|architect|manager|head|director|vp|chief|cto|intern|internship|trainee|fresher|graduate|apprentice|part[\s-]?time)\b/i;

export function isWrongLevel(title: string): boolean {
  return WRONG_LEVEL.test(title);
}

export function preFilter(jobs: Job[], profile: Profile, roles: string[]): Job[] {
  return jobs
    .filter((j) => !isWrongLevel(j.title))
    .map((j) => ({ j, s: quickScore(j, profile, roles) }))
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s)
    .slice(0, MAX_TO_SCORE)
    .map((x) => x.j);
}

function profileBlock(p: Profile): string {
  return (
    `Experience: ${p.yearsExperience ?? 'unknown'} years. Current role: ${p.currentRole}\n` +
    `Skills: ${p.skills.join(', ')}\nSummary: ${p.summary}`
  );
}

const SCORE_PROMPT = `You compare one candidate's resume with job posts and return ONLY a JSON array, one object per job:
[{ "id": string, "match_percent": integer 0-100, "matched_skills": string[], "missing_skills": string[], "min_years_required": number | null, "main_stack_matches": boolean, "eligible_from_india": boolean }]

Scoring (be strict and honest; 85+ means the candidate could apply today with almost nothing missing):
- Judge the candidate exactly as the resume is. Never assume a skill that is not listed.
- 60% = how many of the job's REQUIRED skills the candidate has.
- 25% = experience level fit. If the job needs more years than the candidate has, match_percent must be at most 60. If it is only for freshers / 0-1 years, at most 70.
- 15% = role and domain fit.
- "min_years_required": the minimum years of experience the post asks for (e.g. "4-7 years" -> 4). null if not stated.
- "main_stack_matches": true only if the job's main language/framework is one the candidate has (e.g. React, Node.js, Next.js, TypeScript, MERN). False if the job is mainly Java, .NET, Python, PHP, Angular, mobile, QA, data, DevOps-only, etc. If false, match_percent must be at most 60.
- "matched_skills": required skills the candidate has. "missing_skills": required skills the candidate lacks.
- "eligible_from_india": false only if the post clearly limits candidates to places that exclude India (e.g. "US residents only", "must be based in EU"). Otherwise true.`;

// deadline: no new batch starts after this time (ms); the rest (the weakest matches) are skipped.
export async function scoreJobs(jobs: Job[], profile: Profile, deadline = Infinity): Promise<ScoredJob[]> {
  const scored: ScoredJob[] = [];
  let tried = 0;
  let failed = 0;
  let lastError: unknown;
  for (let i = 0; i < jobs.length; i += BATCH_SIZE) {
    if (Date.now() > deadline) break;
    tried++;
    const batch = jobs.slice(i, i + BATCH_SIZE);
    const posts = batch
      .map(
        (j, n) =>
          `### id: ${n}\nTitle: ${j.title}\nCompany: ${j.company}\nLocation: ${j.location}\n` +
          `Description:\n${j.description.slice(0, DESC_CHARS)}`
      )
      .join('\n\n');

    // One bad batch (e.g. Gemini's answer still broken after a retry) skips only these 8 jobs,
    // not the whole day's search.
    let raw: any[];
    try {
      raw = await generateJson<any[]>(
        [{ text: `CANDIDATE\n${profileBlock(profile)}\n\nJOB POSTS\n${posts}` }],
        SCORE_PROMPT
      );
    } catch (err) {
      failed++;
      lastError = err;
      console.error(`Scoring batch ${i / BATCH_SIZE + 1} skipped:`, (err as Error)?.message ?? err);
      continue;
    }

    for (const r of Array.isArray(raw) ? raw : []) {
      const job = batch[Number(r?.id)];
      let pct = Math.round(Number(r?.match_percent));
      if (!job || !Number.isFinite(pct)) continue;
      const matchedSkills: string[] = Array.isArray(r.matched_skills) ? r.matched_skills.map(String) : [];
      const missingSkills: string[] = Array.isArray(r.missing_skills) ? r.missing_skills.map(String) : [];

      // Hard limits applied in code, so a generous AI score can't slip through:
      const years = profile.yearsExperience;
      const minYears = Number(r?.min_years_required);
      if (years != null && Number.isFinite(minYears) && minYears > years) pct = Math.min(pct, 60); // needs more experience
      if (r?.main_stack_matches === false) pct = Math.min(pct, 60); // different main tech stack
      if (missingSkills.length > matchedSkills.length) pct = Math.min(pct, 70); // lacks most required skills

      scored.push({
        ...job,
        matchPercent: Math.max(0, Math.min(100, pct)),
        matchedSkills,
        missingSkills,
        eligibleFromIndia: r.eligible_from_india !== false,
      });
    }
  }
  // Every batch failed (e.g. Gemini overloaded the whole time): say so, instead of "no matches".
  if (tried > 0 && failed === tried) {
    const status = (lastError as any)?.status ?? (lastError as any)?.code;
    throw new Error(
      status === 503 || status === 429
        ? 'Gemini is busy right now, so no job could be checked. Try /jobsearch again in a while.'
        : `Gemini could not check the jobs (${(lastError as Error)?.message ?? lastError})`
    );
  }
  return scored;
}

const LETTER_PROMPT = `You write a cover letter for a job application.
Rules:
- Use ONLY facts from the candidate's resume. Never invent skills, projects, numbers, employers or achievements.
- Do not claim the missing skills. You may say the candidate is keen to learn them.
- 180-250 words, plain text, no markdown, no placeholders like [Your Name] or [Company Address].
- Address it to the "Hiring Team at <company>". Sign off with the candidate's name.
- Mention the company and the exact job title. Connect the candidate's real experience to the job's needs.`;

export async function writeCoverLetter(job: ScoredJob, profile: Profile): Promise<string> {
  return generateText(
    [
      {
        text:
          `CANDIDATE NAME: ${profile.name}\n\nRESUME:\n${profile.resumeText}\n\n` +
          `JOB: ${job.title} at ${job.company} (${job.location})\n` +
          `Skills the candidate has for this job: ${job.matchedSkills.join(', ')}\n` +
          `Skills the candidate lacks: ${job.missingSkills.join(', ') || 'none'}\n\n` +
          `JOB DESCRIPTION:\n${job.description.slice(0, 4000)}`,
      },
    ],
    LETTER_PROMPT,
    0.6
  );
}
