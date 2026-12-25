import { Bot, InputFile } from 'grammy';
import { config } from './config';
import { ensureSheetSetup } from './sheets/client';
import {
  addTransaction,
  formatRupees,
  getBalance,
  parseAmount,
  setOpeningBalance,
  undoLast,
} from './services/ledger';
import { handleNaturalText } from './services/assistant';
import { todayIST, transcribeAudio } from './ai/gemini';
import cron from 'node-cron';
import { buildReportPdf, getDayReport, previousDay } from './services/report';
import { addDays, morningReminderText, prettyDay, upcomingReminders } from './services/reminders';

const bot = new Bot(config.botToken);

// Only allow Ganesh
bot.use(async (ctx, next) => {
  if (String(ctx.from?.id) !== config.myId) return;
  await next();
});

bot.command('start', (ctx) =>
  ctx.reply('Good morning, Ganesh! This is Gia. What would you like to note today?')
);

// /setbalance 500000
bot.command('setbalance', async (ctx) => {
  const amount = parseAmount(ctx.match.trim());
  if (!amount) return ctx.reply('Usage: /setbalance 500000');
  await setOpeningBalance(config.myId, amount);
  const b = await getBalance(config.myId);
  return ctx.reply(
    `Opening balance set to ${formatRupees(amount)}.\nBalance in hand: ${formatRupees(b.balance)}`
  );
});

// /add 20000 plumber work
bot.command('add', async (ctx) => {
  const [amountText, ...rest] = ctx.match.trim().split(/\s+/);
  const amount = parseAmount(amountText);
  if (!amount) return ctx.reply('Usage: /add 20000 plumber work');
  const item = rest.join(' ') || 'misc';
  await addTransaction(config.myId, 'expense', amount, item);
  const b = await getBalance(config.myId);
  return ctx.reply(
    `Added expense ${formatRupees(amount)} - ${item}\nBalance in hand: ${formatRupees(b.balance)}`
  );
});

// /income 100000 bank
bot.command('income', async (ctx) => {
  const [amountText, ...rest] = ctx.match.trim().split(/\s+/);
  const amount = parseAmount(amountText);
  if (!amount) return ctx.reply('Usage: /income 100000 bank');
  const item = rest.join(' ') || 'income';
  await addTransaction(config.myId, 'income', amount, item);
  const b = await getBalance(config.myId);
  return ctx.reply(
    `Added income ${formatRupees(amount)} - ${item}\nBalance in hand: ${formatRupees(b.balance)}`
  );
});

bot.command('balance', async (ctx) => {
  const b = await getBalance(config.myId);
  return ctx.reply(
    `Opening: ${formatRupees(b.opening)}\n` +
      `Income: ${formatRupees(b.income)}\n` +
      `Spent: ${formatRupees(b.expense)}\n` +
      `Balance in hand: ${formatRupees(b.balance)}`
  );
});

bot.command('undo', async (ctx) => {
  const removed = await undoLast(config.myId);
  if (!removed) return ctx.reply('Nothing to undo.');
  const b = await getBalance(config.myId);
  return ctx.reply(
    `Removed ${removed.type} ${formatRupees(removed.amount)} - ${removed.item}\n` +
      `Balance in hand: ${formatRupees(b.balance)}`
  );
});

// Builds the PDF for one day and sends it to Ganesh.
// morning = true only for the 8 AM scheduled send.
async function sendDailyReport(day: string, morning = false) {
  const report = await getDayReport(config.myId, day);
  const pdf = await buildReportPdf(report);
  const caption =
    `${morning ? 'Good morning Ganesh! ' : ''}Report for ${day}\n` +
    `Spent: ${formatRupees(report.spent)}\n` +
    `Balance in hand: ${formatRupees(report.closingInHand)}`;
  await bot.api.sendDocument(config.myId, new InputFile(pdf, `expense-report-${day}.pdf`), {
    caption,
  });
}

// /report            -> yesterday
// /report today      -> today so far
// /report 2026-12-20 -> that day
bot.command('report', async (ctx) => {
  const arg = ctx.match.trim().toLowerCase();
  const today = todayIST();
  let day = previousDay(today);
  if (arg === 'today') day = today;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) day = arg;
  else if (arg) return ctx.reply('Usage: /report, /report today, or /report 2026-12-20');

  await ctx.replyWithChatAction('upload_document');
  await sendDailyReport(day);
});

// /reminders -> everything in the next 30 days
bot.command('reminders', async (ctx) => {
  const today = todayIST();
  const until = addDays(today, 30);
  const list = await upcomingReminders(today, until);
  if (!list.length) return ctx.reply('No reminders in the next 30 days.');
  const lines = list.map((r) => `• ${prettyDay(r.on)} - ${r.title}${r.repeatYearly ? ' 🔁' : ''}`);
  return ctx.reply(`🔔 Next 30 days:\n${lines.join('\n')}\n\n🔁 = every year`);
});

// Plain typed message, e.g. "gave 20000 for plumber and 250 for tea"
bot.on('message:text', async (ctx) => {
  if (ctx.message.text.startsWith('/')) {
    return ctx.reply(
      'Unknown command. Try /setbalance, /add, /income, /balance, /undo, /report, /reminders'
    );
  }
  await ctx.replyWithChatAction('typing');
  const reply = await handleNaturalText(config.myId, ctx.message.text, (day) =>
    sendDailyReport(day)
  );
  return ctx.reply(reply);
});

// Voice note: download -> Gemini transcribes -> same logic as text
bot.on('message:voice', async (ctx) => {
  await ctx.replyWithChatAction('typing');

  const file = await ctx.getFile();
  if (!file.file_path) return ctx.reply('Could not download the voice note. Please try again.');

  const url = `https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`;
  const res = await fetch(url);
  if (!res.ok) return ctx.reply('Could not download the voice note. Please try again.');
  const audio = Buffer.from(await res.arrayBuffer());

  const mimeType = ctx.message.voice.mime_type ?? 'audio/ogg';
  const transcript = await transcribeAudio(audio, mimeType);
  if (!transcript) return ctx.reply("I couldn't hear anything clearly. Please say it again.");

  // Show what was heard first, so it appears above any PDF that gets sent.
  await ctx.reply(`🎙 I heard: "${transcript}"`);
  const reply = await handleNaturalText(config.myId, transcript, (day) => sendDailyReport(day));
  return ctx.reply(reply);
});

bot.catch(async (err) => {
  console.error('Bot error:', err.error);
  try {
    await err.ctx.reply('Something went wrong. Nothing was saved from that message. Please try again.');
  } catch {
    // ignore: reply itself failed
  }
});

async function main() {
  await ensureSheetSetup();

  // Every morning at 8:00 AM India time: yesterday's report, then today's/tomorrow's reminders.
  // Each part is tried separately so one failing doesn't block the other.
  cron.schedule(
    '0 8 * * *',
    async () => {
      const today = todayIST();
      try {
        await sendDailyReport(previousDay(today), true);
        console.log('Daily report sent');
      } catch (err) {
        console.error('Daily report failed:', err);
      }
      try {
        const text = await morningReminderText(today);
        if (text) await bot.api.sendMessage(config.myId, text);
      } catch (err) {
        console.error('Reminders failed:', err);
      }
    },
    { timezone: 'Asia/Kolkata' }
  );

  await bot.start();
}

main().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
console.log('Gia is starting...');