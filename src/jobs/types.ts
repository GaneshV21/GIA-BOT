// A job as collected from any source, in one common shape.
export interface Job {
  key: string; // used to skip duplicates and jobs already in the sheet
  source: 'JSearch' | 'SerpApi' | 'Remotive';
  title: string;
  company: string;
  companyWebsite: string; // '' when the source doesn't give one
  applyLink: string;
  location: string;
  remote: boolean;
  postedOn: string; // YYYY-MM-DD, '' if unknown
  description: string; // plain text
}

// What GIA read from the resume. Read-only: the resume itself is never changed.
export interface Profile {
  name: string;
  yearsExperience: number | null;
  currentRole: string;
  skills: string[];
  targetRoles: string[];
  summary: string;
  resumeText: string;
}

export interface ScoredJob extends Job {
  matchPercent: number;
  matchedSkills: string[];
  missingSkills: string[];
  eligibleFromIndia: boolean;
}
