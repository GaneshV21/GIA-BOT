import 'dotenv/config';
import fs from 'fs';
import path from 'path';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

function findResume(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const file = fs.readdirSync(dir).find((f) => /\.(pdf|txt|md)$/i.test(f));
  return file ? path.join(dir, file) : null;
}

export const config = {
  botToken: required('BOT_TOKEN'),          
  myId: required('MY_ID'),                  
  geminiApiKey: required('GEMINI_API_KEY'), 
  geminiModel: process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash', // must support audio input
  googleSheetId: required('GOOGLE_SHEET_ID'), // from the sheet URL: /spreadsheets/d/<THIS>/edit
  googleServiceAccountFile:
    process.env.GOOGLE_SERVICE_ACCOUNT_FILE || 'google-service-account.json',

  // ---- Vercel (no files from your PC are there) ----
  // The whole google-service-account.json content, pasted as one environment variable.
  googleServiceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  // The whole data/profile.json content (what GIA read from your resume), pasted the same way.
  resumeProfileJson: process.env.RESUME_PROFILE_JSON || '',
  // Where GIA saves its small working files. On Vercel only /tmp can be written (and it is temporary).
  dataDir: process.env.VERCEL ? '/tmp' : 'data',

  // ---- Job agent ----
  // .pdf, .txt or .md; read only, never changed. Default: the first such file in src/Resume.
  resumeFile: process.env.RESUME_FILE || findResume('src/Resume') || 'resume.pdf',
  // Optional: comma list like "Node.js Developer, Full Stack Developer". Empty = roles from your resume.
  jobRoles: (process.env.JOB_ROLES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  jobMinMatch: Number(process.env.JOB_MIN_MATCH) || 85,
  jobTopN: Number(process.env.JOB_TOP_N) || 15,
  // Optional: your total experience in years (e.g. 3.5). Overrides what is read from the resume.
  yearsExperience: Number(process.env.YEARS_EXPERIENCE) > 0 ? Number(process.env.YEARS_EXPERIENCE) : null,
  // Job sources: JSearch and SerpApi (each skipped if no key) and Remotive (no key needed).
  rapidApiKey: process.env.RAPIDAPI_KEY || '', // JSearch on RapidAPI
  serpApiKey: process.env.SERPAPI_KEY || '', // Google Jobs via SerpApi
};