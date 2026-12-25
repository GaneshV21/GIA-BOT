import PDFDocument from 'pdfkit';
import { getOpeningBalance, readExpenseRows } from './ledger';

// PDFKit's built-in font has no ₹ glyph, so the PDF uses "Rs."
function rs(n: number): string {
  return 'Rs. ' + new Intl.NumberFormat('en-IN').format(n);
}

// "2026-12-22" -> "2026-12-21"
export function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export interface DayReport {
  day: string;
  entries: { type: 'expense' | 'income'; item: string; category: string; amount: number }[];
  openingInHand: number; // balance at the start of the day
  spent: number;
  received: number;
  closingInHand: number; // balance at the end of the day
}

export async function getDayReport(_telegramId: string, day: string): Promise<DayReport> {
  const [opening, rows] = await Promise.all([getOpeningBalance(), readExpenseRows()]);
  const live = rows.filter((r) => !r.deleted);

  // Money in hand at the start of the day = opening + everything before that day.
  let openingInHand = opening;
  for (const r of live) {
    if (r.date < day) openingInHand += r.type === 'income' ? r.amount : -r.amount;
  }

  const docs = live
    .filter((r) => r.date === day)
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.rowNumber - b.rowNumber);

  const entries = docs.map((d) => ({
    type: d.type,
    item: d.item,
    category: d.category,
    amount: d.amount,
  }));
  const spent = entries.filter((e) => e.type === 'expense').reduce((s, e) => s + e.amount, 0);
  const received = entries.filter((e) => e.type === 'income').reduce((s, e) => s + e.amount, 0);

  return { day, entries, openingInHand, spent, received, closingInHand: openingInHand + received - spent };
}

export function buildReportPdf(r: DayReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const prettyDate = new Date(`${r.day}T12:00:00+05:30`).toLocaleDateString('en-IN', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Asia/Kolkata',
    });

    doc.fontSize(20).font('Helvetica-Bold').text('House Expense Report');
    doc.fontSize(12).font('Helvetica').fillColor('#555').text(prettyDate);
    doc.moveDown(1.5).fillColor('#000');

    // Table
    const x = { no: 50, item: 80, cat: 300, type: 390, amt: 450 };
    const header = (y: number) => {
      doc.font('Helvetica-Bold').fontSize(11);
      doc.text('#', x.no, y);
      doc.text('Item', x.item, y);
      doc.text('Category', x.cat, y);
      doc.text('Type', x.type, y);
      doc.text('Amount', x.amt, y, { width: 95, align: 'right' });
      doc.moveTo(50, y + 16).lineTo(545, y + 16).strokeColor('#999').stroke();
      return y + 24;
    };

    let y = header(doc.y);
    doc.font('Helvetica').fontSize(11);

    if (r.entries.length === 0) {
      doc.fillColor('#555').text('No entries on this day.', x.item, y).fillColor('#000');
      y += 24;
    }

    r.entries.forEach((e, i) => {
      if (y > 740) {
        doc.addPage();
        y = header(50);
        doc.font('Helvetica').fontSize(11);
      }
      doc.fillColor('#000');
      doc.text(String(i + 1), x.no, y);
      doc.text(e.item, x.item, y, { width: 210, ellipsis: true, lineBreak: false });
      doc.text(e.category, x.cat, y);
      doc.fillColor(e.type === 'income' ? '#1a7f37' : '#000');
      doc.text(e.type === 'income' ? 'Income' : 'Expense', x.type, y);
      doc.text(rs(e.amount), x.amt, y, { width: 95, align: 'right' });
      y += 20;
    });

    doc.fillColor('#000').moveTo(50, y).lineTo(545, y).strokeColor('#999').stroke();
    y += 16;

    // Summary
    const line = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 13 : 11);
      doc.text(label, 300, y);
      doc.text(value, x.amt - 50, y, { width: 145, align: 'right' });
      y += bold ? 22 : 18;
    };
    line('In hand at start of day', rs(r.openingInHand));
    if (r.received) line('Received', '+ ' + rs(r.received));
    line('Spent', '- ' + rs(r.spent));
    y += 4;
    line('Balance in hand', rs(r.closingInHand), true);

    doc.end();
  });
}
