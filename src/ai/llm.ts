import { GoogleGenAI, type Part } from '@google/genai';
import { config } from '../config';

const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The free tier limits requests per minute. On a rate-limit or temporary server error,
// wait and try again (30s, 60s, 90s) instead of failing the whole job run.
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const status = err?.status ?? err?.code;
      const retryable = status === 429 || status === 500 || status === 503;
      if (!retryable || attempt >= 4) throw err;
      console.warn(`Gemini busy (${status}), retrying in ${30 * attempt}s...`);
      await sleep(30_000 * attempt);
    }
  }
}

export async function generateText(
  parts: Part[],
  systemInstruction?: string,
  temperature = 0.4
): Promise<string> {
  return withRetry(async () => {
    const res = await ai.models.generateContent({
      model: config.geminiModel,
      contents: [{ role: 'user', parts }],
      config: { systemInstruction, temperature },
    });
    return (res.text ?? '').trim();
  });
}

// Gemini sometimes returns slightly broken JSON (e.g. a "-" with no number). Ask once more
// before giving up; the second answer is almost always valid.
export async function generateJson<T>(parts: Part[], systemInstruction: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const text = await withRetry(async () => {
      const res = await ai.models.generateContent({
        model: config.geminiModel,
        contents: [{ role: 'user', parts }],
        config: { systemInstruction, responseMimeType: 'application/json', temperature: 0 },
      });
      return (res.text ?? '').replace(/```json|```/g, '').trim();
    });
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      if (attempt >= 2) throw err;
      console.warn(`Gemini sent invalid JSON (${(err as Error).message}), asking again...`);
    }
  }
}
