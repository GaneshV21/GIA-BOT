import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { config } from './config';
import { ensureSheetSetup } from './sheets/client';
import {
  addTransaction,
  formatRupees,
  getBalance,
  parseAmount,
  savePendingEntries,
  setOpeningBalance,
  takePendingEntries,
  type Ledger,
} from './services/ledger';
import { balanceText, handleNaturalText, saveEntries, undoEntry, type Actions } from './services/assistant';
import { todayIST, transcribeAudio, type ParsedEntry } from './ai/gemini';
import cron from 'node-cron';
import { buildReportPdf, getDayReport, previousDay } from './services/report';
import { addDays, morningReminderText, prettyDay, upcomingReminders } from './services/reminders';
import { runJobAgent } from './jobs/agent';
import { applyByNumbers, jobsSummaryText, PENDING_NOTE, pendingJobs, pendingJobsText } from './jobs/applications';
import { usageText } from './jobs/usage';
import { buildJobsPdf } from './jobs/pdf';
import { jobsForDay } from './jobs/sheet';
import { searchSummary } from './jobs/searchLog';
import { getRunStatus, isRunning, noJobsReason } from './jobs/status';
import { getProfile, searchRoles } from './jobs/profile';
import { HELP_TEXT, MENU_COMMANDS } from './help';

const bot = new Bot(config.botToken);

// Only allow Ganesh
bot.use(async (ctx, next) => {
  if (String(ctx.from?.id) !== config.myId) return;
  await next();
});

bot.command('start', (ctx) =>
  ctx.reply(
    'Hi Ganesh! I am GIA, your assistant for expenses, reminders and jobs. What would you like to note today?\n\n' +
      'Send /help to see everything I can do.'
  )
);

// /help -> every command with examples
bot.command('help', (ctx) => ctx.reply(HELP_TEXT));

// /setbalance 500000
bot.command('setbalance', async (ctx) => {
  const amount = parseAmount(ctx.match.trim());
  if (!amount) return ctx.reply('Usage: /setbalance 500000\nAll commands: /help');
  await setOpeningBalance(amount);
  const b = await getBalance();
  return ctx.reply(
    `Opening balance set to ${formatRupees(amount)}.\nBalance in hand: ${formatRupees(b.balance)}`
  );
});

// "House or personal?" with two buttons. The entries wait in the sheet until a button is tapped.
// before: text to show above the question (e.g. entries already saved from the same message).
async function askLedger(entries: ParsedEntry[], before = '') {
  const id = await savePendingEntries(entries);
  const lines = entries.map((e) => `• ${formatRupees(e.amount)}  ${e.item}${e.date ? ` (${e.date})` : ''}`).join('\n');
  const keyboard = new InlineKeyboard().text('🏠 House', `ledger:house:${id}`).text('👤 Personal', `ledger:personal:${id}`);
  await bot.api.sendMessage(
    config.myId,
    `${before ? `${before}\n\n` : ''}Add ${entries.length > 1 ? 'these' : 'this'} to house or personal expenses?\n${lines}`,
    { reply_markup: keyboard }
  );
}

async function askUndoLedger() {
  const keyboard = new InlineKeyboard().text('🏠 House', 'undo:house').text('👤 Personal', 'undo:personal');
  await bot.api.sendMessage(config.myId, 'Remove the last entry from house or personal expenses?', { reply_markup: keyboard });
}

// Button tapped: save the waiting entries to that list.
bot.callbackQuery(/^ledger:(house|personal):(\w+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.editMessageReplyMarkup().catch(() => {}); // remove the buttons, so it can't be tapped twice
  const entries = await takePendingEntries<ParsedEntry>(ctx.match[2]);
  if (!entries) return ctx.reply('That question was already answered or replaced by a newer one, so nothing was added now.');
  return ctx.reply(await saveEntries(entries, ctx.match[1] as Ledger));
});

bot.callbackQuery(/^undo:(house|personal)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.editMessageReplyMarkup().catch(() => {});
  return ctx.reply(await undoEntry(ctx.match[1] as Ledger));
});

// /add house 3000 cement · /add personal 500 lunch · /add 3000 cement (asks house or personal)
bot.command('add', async (ctx) => {
  const words = ctx.match.trim().split(/\s+/);
  const first = (words[0] ?? '').toLowerCase();
  const ledger: Ledger | null = first === 'house' || first === 'home' ? 'house' : first === 'personal' ? 'personal' : null;
  if (ledger) words.shift();
  const [amountText, ...rest] = words;
  const amount = parseAmount(amountText);
  if (!amount) return ctx.reply('Usage: /add house 3000 cement, /add personal 500 lunch, or /add 3000 cement\nAll commands: /help');
  const entry: ParsedEntry = { type: 'expense', amount, item: rest.join(' ') || 'misc', category: 'other', date: null, ledger };
  if (!ledger) return askLedger([entry]);
  return ctx.reply(await saveEntries([entry]));
});

// /income 100000 bank
bot.command('income', async (ctx) => {
  const [amountText, ...rest] = ctx.match.trim().split(/\s+/);
  const amount = parseAmount(amountText);
  if (!amount) return ctx.reply('Usage: /income 100000 bank\nAll commands: /help');
  const item = rest.join(' ') || 'income';
  await addTransaction('income', amount, item);
  const b = await getBalance();
  return ctx.reply(
    `Added income ${formatRupees(amount)} - ${item}\nBalance in hand: ${formatRupees(b.balance)}`
  );
});

bot.command('balance', async (ctx) => ctx.reply(await balanceText()));

// /undo house · /undo personal · /undo (asks which)
bot.command('undo', async (ctx) => {
  const arg = ctx.match.trim().toLowerCase();
  if (arg === 'house' || arg === 'home') return ctx.reply(await undoEntry('house'));
  if (arg === 'personal') return ctx.reply(await undoEntry('personal'));
  return askUndoLedger();
});

// Builds the PDF for one day and sends it to Ganesh.
// morning = true only for the 8 AM scheduled send.
async function sendDailyReport(day: string, morning = false) {
  const report = await getDayReport(day);
  const pdf = await buildReportPdf(report);
  const caption =
    `${morning ? 'Good morning Ganesh! ' : ''}Report for ${day}\n` +
    `👤 Personal spent: ${formatRupees(report.spent)} · balance in hand: ${formatRupees(report.closingInHand)}\n` +
    `🏠 House spent: ${formatRupees(report.house.spent)} · total so far: ${formatRupees(report.house.totalSpent)}`;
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
  else if (arg) return ctx.reply('Usage: /report, /report today, or /report 2026-12-20\nAll commands: /help');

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

// /profile -> what GIA read from the resume (to check nothing was added or changed)
bot.command('profile', async (ctx) => {
  await ctx.replyWithChatAction('typing');
  const p = await getProfile();
  return ctx.reply(
    `📄 From your resume (${config.resumeFile})\n\n` +
      `Name: ${p.name}\nExperience: ${p.yearsExperience ?? '?'} years\nCurrent role: ${p.currentRole}\n\n` +
      `Skills: ${p.skills.join(', ')}\n\n` +
      `Searching for: ${searchRoles(p).join(' | ')}` +
      (config.jobRoles.length ? ' (from JOB_ROLES)' : ' (from your resume)')
  );
});

// Today's job search, from /jobsearch or words like "search jobs".
// Already ran today (by the 6 AM cron or an earlier request)? Resend today's list + PDF from
// the sheet, with no API calls. Otherwise (cron missed, or it failed) run the search now.
// force = true ("/jobsearch again") searches anyway; only jobs not already in the sheet are added.
// The search runs in the background (takes a few minutes), so the bot keeps answering meanwhile.
async function jobSearch(force = false) {
  const today = todayIST();
  const status = getRunStatus(today);
  const say = (text: string) => bot.api.sendMessage(config.myId, text);

  if (isRunning(status)) {
    await say('⏳ Today\'s job search is already running. Ask again in a few minutes.');
    return;
  }
  const alreadyDone = status?.state === 'ok' || (await jobsForDay(today)).length > 0;
  if (alreadyDone && !force) {
    const at = status?.at
      ? ` at ${new Date(status.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}`
      : '';
    await say(
      `✅ Today's job search already ran${at}. Here is today's list again (no new API calls).\n` +
        `To search again anyway, send: /jobsearch again`
    );
    await sendJobs(today);
    return;
  }

  await say('🔎 Searching jobs now. This takes a few minutes; I will message you when done.');
  const search = runJobAgent(today)
    .then(async (r) => {
      await say(`Done. Fetched ${r.fetched}, checked ${r.scored} closely, added ${r.added}.\n(${r.notes.join(' · ')})`);
      await sendJobs(today);
    })
    .catch((err) => {
      console.error('Job search failed:', err);
      say(`⚠️ Today's job listing is not running: ${err?.message ?? err}`).catch(() => {});
    });
  // On Vercel the run ends once the message is handled, so wait for the search there.
  if (process.env.VERCEL) await search;
}

// /jobsearch (or /findjobs); /jobsearch again -> search even if it already ran today
bot.command(['jobsearch', 'findjobs'], async (ctx) => {
  await jobSearch(ctx.match.trim().toLowerCase() === 'again');
});

// Job lists contain many links; don't show a big preview card for the first one.
const NO_PREVIEW = { link_preview_options: { is_disabled: true } };

// Sends a day's jobs: the numbered text list, then the PDF (only that day's jobs) with
// clickable apply links and full cover letters. No PDF when there are no jobs that day.
// With no jobs, it says why: search failed / still running / never ran / ran but nothing new.
async function sendJobs(day: string) {
  const [jobs, summary] = await Promise.all([jobsForDay(day), searchSummary(day, config.jobMinMatch)]);
  if (!jobs.length) {
    const usage = await usageText();
    const extra = [summary && `📊 ${summary}`, usage].filter(Boolean).join('\n\n');
    await bot.api.sendMessage(config.myId, noJobsReason(day) + (extra ? `\n\n${extra}` : ''), NO_PREVIEW);
    return;
  }
  await bot.api.sendMessage(config.myId, await jobsSummaryText(day), NO_PREVIEW);
  const entries = jobs.map((j, i) => ({ n: i + 1, j }));
  const pdf = await buildJobsPdf(day, entries, await usageText(), { summary });
  await bot.api.sendDocument(config.myId, new InputFile(pdf, `jobs-${day}.pdf`), {
    caption: `📄 ${jobs.length} jobs for ${day}: apply links + cover letters`,
  });
}

// 8 PM and /pending: short message + a PDF of only the jobs not applied yet (same numbers as
// the morning list, so /applied still works). Returns false when there were no jobs that day.
async function sendPendingJobs(day: string): Promise<boolean> {
  const text = await pendingJobsText(day);
  if (!text) return false;
  await bot.api.sendMessage(config.myId, text, NO_PREVIEW);
  const { pending } = await pendingJobs(day);
  if (!pending.length) return true;
  const pdf = await buildJobsPdf(day, pending, await usageText(), {
    title: 'Not Applied Yet',
    note: PENDING_NOTE,
  });
  await bot.api.sendDocument(config.myId, new InputFile(pdf, `pending-jobs-${day}.pdf`), {
    caption: `📄 ${pending.length} jobs still to apply for ${day}: apply links + cover letters`,
  });
  return true;
}

// /jobs            -> today's matches (text + PDF)
// /jobs 2026-12-24 -> that day's matches
bot.command('jobs', async (ctx) => {
  const arg = ctx.match.trim();
  if (arg && !/^\d{4}-\d{2}-\d{2}$/.test(arg)) return ctx.reply('Usage: /jobs or /jobs 2026-12-24\nAll commands: /help');
  await ctx.replyWithChatAction('upload_document');
  await sendJobs(arg || todayIST());
});

// /usage -> searches left on JSearch and SerpApi this month
bot.command('usage', async (ctx) => ctx.reply((await usageText()) || 'No job search API keys set.'));

// /pending -> today's jobs not applied yet, text + PDF (same as the 8 PM message)
bot.command('pending', async (ctx) => {
  await ctx.replyWithChatAction('upload_document');
  if (!(await sendPendingJobs(todayIST()))) await ctx.reply('No jobs in today\'s list.');
});

// /applied 1 3 5 -> mark jobs from today's list as applied
bot.command('applied', async (ctx) => {
  const numbers = ctx.match
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  if (!numbers.length || numbers.some((n) => !Number.isInteger(n))) {
    return ctx.reply(
      'Send the job numbers from today\'s list, e.g. /applied 1 3 5\n' +
        'Or just say "I applied for <company>". See the list with /jobs, all commands with /help'
    );
  }
  return ctx.reply(await applyByNumbers(todayIST(), numbers));
});

// What normal messages and voice notes can trigger (see services/assistant.ts).
const actions: Actions = {
  sendReport: (day) => sendDailyReport(day),
  sendJobs,
  sendPendingJobs,
  jobSearch,
  askLedger,
  askUndoLedger,
};

// Plain typed message, e.g. "gave 20000 for plumber and 250 for tea"
bot.on('message:text', async (ctx) => {
  if (ctx.message.text.startsWith('/')) {
    const name = ctx.message.text.split(/\s/)[0];
    return ctx.reply(`I don't know the command ${name}. Send /help to see all commands.`);
  }
  await ctx.replyWithChatAction('typing');
  const reply = await handleNaturalText(ctx.message.text, actions);
  if (reply) await ctx.reply(reply);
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
  const reply = await handleNaturalText(transcript, actions);
  if (reply) await ctx.reply(reply);
});

// Anything else (photo, sticker, file, location...): GIA only understands text and voice.
bot.on('message', (ctx) =>
  ctx.reply('I can only read text messages and voice notes. Send /help to see what I can do.')
);

bot.catch(async (err) => {
  console.error('Bot error:', err.error);
  try {
    await err.ctx.reply('Something went wrong. Nothing was saved from that message. Please try again, or send /help to see what I can do.');
  } catch {
    // ignore: reply itself failed
  }
});

// ---------- Scheduled work: run by the timers in main(), or by Vercel cron (api/cron/[task].ts) ----------
export const tasks = {
  // 6 AM: job search, so results are in the sheet before the 8 AM message.
  async search() {
    try {
      await runJobAgent(todayIST());
    } catch (err) {
      console.error('Job agent failed:', err);
      await bot.api
        .sendMessage(
          config.myId,
          `⚠️ Today's job listing is not running: ${(err as Error)?.message ?? err}\nSend /jobsearch to try again.`
        )
        .catch(() => {});
    }
  },

  // 8 AM: yesterday's report, today's/tomorrow's reminders, today's jobs.
  // Each part is tried separately so one failing doesn't block the others.
  async morning() {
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
    try {
      await sendJobs(today);
    } catch (err) {
      console.error('Jobs summary failed:', err);
    }
  },

  // 8 PM: jobs from today not applied yet, text + PDF (nothing sent if no jobs today).
  async evening() {
    try {
      await sendPendingJobs(todayIST());
    } catch (err) {
      console.error('Evening job reminder failed:', err);
    }
  },
};

export { bot };

async function main() {
  await ensureSheetSetup();

  const at = (time: string, task: () => Promise<void>) => cron.schedule(time, task, { timezone: 'Asia/Kolkata' });
  at('0 6 * * *', tasks.search); // 6:00 AM
  at('0 8 * * *', tasks.morning); // 8:00 AM
  at('0 20 * * *', tasks.evening); // 8:00 PM

  // Commands shown in Telegram's Menu button.
  await bot.api.setMyCommands(MENU_COMMANDS).catch((err) => console.error('setMyCommands failed:', err));

  await bot.start();
}

// On your PC (npm run dev / npm start) this runs the bot. On Vercel, api/ uses the bot instead.
if (!process.env.VERCEL) {
  main().catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);
  });
  console.log('Gia is starting...');
}
