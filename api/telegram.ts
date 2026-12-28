import { waitUntil } from '@vercel/functions';
import { BotError } from 'grammy';
import { bot } from '../src/bot';

// Telegram sends every message here (webhook). Answer "ok" at once and handle the message in the
// background; if Telegram had to wait, it would send the message again (an expense added twice).
export async function POST(request: Request): Promise<Response> {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || request.headers.get('x-telegram-bot-api-secret-token') !== secret) {
    return new Response('Unauthorized', { status: 401 });
  }
  const update = await request.json();
  waitUntil(
    (async () => {
      try {
        await bot.init();
        await bot.handleUpdate(update);
      } catch (err) {
        if (err instanceof BotError) await bot.errorHandler(err); // same handler as on your PC
        else console.error('Webhook failed:', err);
      }
    })()
  );
  return new Response('ok');
}
