import { tasks } from '../../src/bot';

// Vercel cron calls /api/cron/search, /api/cron/morning and /api/cron/evening (see vercel.json).
export async function GET(request: Request): Promise<Response> {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  const name = new URL(request.url).pathname.split('/').pop() as keyof typeof tasks;
  if (!(name in tasks)) return new Response('Unknown task', { status: 404 });
  await tasks[name]();
  return new Response('done');
}
