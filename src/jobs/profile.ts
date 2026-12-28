import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Part } from '@google/genai';
import { config } from '../config';
import { generateJson } from '../ai/llm';
import { todayIST } from '../ai/gemini';
import type { Profile } from './types';

// The resume file is only READ. Nothing here writes to it or rewrites its content.

const CACHE_FILE = path.resolve(config.dataDir, 'profile.json');

// Bump when PROMPT changes so the cached profile is rebuilt.
const PROMPT_VERSION = 2;

const PROMPT = (today: string) => `Today is ${today}. You read a resume and return ONLY a JSON object:
{
  "name": string,
  "years_experience": number | null,
  "current_role": string,
  "skills": string[],
  "target_roles": string[],
  "summary": string,
  "resume_text": string
}
Rules:
- Use ONLY what is written in the resume. Do not add, guess, upgrade or improve anything.
- "skills": every technical skill, tool, language and framework the resume mentions, as short names (e.g. "Node.js", "MongoDB").
- "years_experience": total professional experience. If the resume states it (e.g. "3.5+ years of experience"), use that number (3.5). Otherwise add up the job date ranges, counting "Present" as today (${today}), rounded to one decimal. null if it can't be worked out.
- "target_roles": 3 job titles this person is qualified for today, based on their actual experience level (not more senior).
- "summary": 2-3 factual sentences about their experience.
- "resume_text": the full resume as plain text, word for word.`;

function readResume(): { parts: Part[]; hash: string } {
  const file = path.resolve(config.resumeFile);
  if (!fs.existsSync(file)) {
    throw new Error(`Resume not found: ${file}. Put your resume there (PDF or TXT) or set RESUME_FILE.`);
  }
  const bytes = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(bytes).update(`v${PROMPT_VERSION}`).digest('hex');
  const ext = path.extname(file).toLowerCase();
  const parts: Part[] =
    ext === '.pdf'
      ? [{ inlineData: { mimeType: 'application/pdf', data: bytes.toString('base64') } }]
      : [{ text: bytes.toString('utf8') }];
  return { parts: [...parts, { text: 'Read this resume.' }], hash };
}

// Returns the profile, re-reading the resume only when the file has changed.
export async function getProfile(): Promise<Profile> {
  // On Vercel the resume file isn't there: use the copy of data/profile.json from RESUME_PROFILE_JSON.
  if (config.resumeProfileJson) {
    const saved = JSON.parse(config.resumeProfileJson);
    return withOverrides((saved.profile ?? saved) as Profile);
  }
  const { parts, hash } = readResume();

  if (fs.existsSync(CACHE_FILE)) {
    const cached = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (cached.hash === hash) return withOverrides(cached.profile as Profile);
  }

  const raw: any = await generateJson(parts, PROMPT(todayIST()));
  const profile: Profile = {
    name: String(raw?.name ?? '').trim(),
    yearsExperience: Number.isFinite(Number(raw?.years_experience)) && raw?.years_experience !== null
      ? Number(raw.years_experience)
      : null,
    currentRole: String(raw?.current_role ?? '').trim(),
    skills: Array.isArray(raw?.skills) ? raw.skills.map(String).filter(Boolean) : [],
    targetRoles: Array.isArray(raw?.target_roles) ? raw.target_roles.map(String).filter(Boolean) : [],
    summary: String(raw?.summary ?? '').trim(),
    resumeText: String(raw?.resume_text ?? '').trim(),
  };
  if (!profile.skills.length) throw new Error('Could not read any skills from the resume.');

  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify({ hash, profile }, null, 2));
  return withOverrides(profile);
}

// YEARS_EXPERIENCE in .env (e.g. 3.5) always wins over the number read from the resume.
function withOverrides(profile: Profile): Profile {
  return config.yearsExperience != null ? { ...profile, yearsExperience: config.yearsExperience } : profile;
}

// Roles to search: JOB_ROLES from .env if set, otherwise the ones read from the resume. Max 3
// (keeps JSearch within its free monthly limit).
export function searchRoles(profile: Profile): string[] {
  const roles = config.jobRoles.length ? config.jobRoles : profile.targetRoles;
  return roles.slice(0, 3);
}
