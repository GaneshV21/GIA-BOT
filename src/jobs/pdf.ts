import PDFDocument from 'pdfkit';
import { prettyDay } from '../services/reminders';
import { isApplied, type SheetJob } from './sheet';

// One day's jobs as a PDF: page 1 = numbered summary, then one page per job with a
// clickable apply link and the full cover letter (normal text, so it can be copied).

const LEFT = 50;
const WIDTH = 495; // A4 width 595 - 2 x 50 margin
const GREY = '#555555';
const BLUE = '#1a5fb4';
const GREEN = '#1a7f37';

// PDFKit's built-in fonts only have Western characters. Replace common symbols and drop the rest
// (emoji, other scripts) so the PDF never shows garbage boxes.
function safe(text: string): string {
  return String(text ?? '')
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u25CF\u25AA]/g, '-')
    .replace(/\u20B9/g, 'Rs.')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '')
    .trim();
}

export interface NumberedJob {
  n: number; // the job's number in the day's full list (what /applied uses)
  j: SheetJob;
}

export interface JobsPdfOptions {
  title?: string; // default 'Job Matches'
  note?: string; // extra line under the title, e.g. the 8 PM nudge
  summary?: string; // how many jobs each API gave and how many matched (from the Searches tab)
}

// entries: the jobs to include, each with its number in the day's full list, so the
// numbers stay the same as in the morning PDF even when only some jobs are included.
export function buildJobsPdf(
  day: string,
  entries: NumberedJob[],
  balance: string,
  opts: JobsPdfOptions = {}
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const applied = entries.filter((e) => isApplied(e.j)).length;

    // ---------- Page 1: summary ----------
    doc.font('Helvetica-Bold').fontSize(20).fillColor('#000').text(opts.title ?? 'Job Matches', LEFT, 50);
    doc
      .font('Helvetica')
      .fontSize(11)
      .fillColor(GREY)
      .text(`${prettyDay(day)}  |  ${entries.length} jobs  |  ${applied} applied`);
    if (opts.note) doc.moveDown(0.3).fillColor('#b42318').text(safe(opts.note)).fillColor(GREY);
    if (opts.summary) doc.moveDown(0.3).font('Helvetica-Bold').fillColor('#000').text(safe(opts.summary)).font('Helvetica').fillColor(GREY);
    doc.moveDown(0.3).text('After applying, send /applied <number> in Telegram, e.g. /applied 1 3');
    doc.moveDown(1.2);

    entries.forEach(({ n, j }) => {
      if (doc.y > 760) doc.addPage();
      const y = doc.y;
      const where = j.remote ? 'Remote' : j.location || 'India';
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#000').text(`${n}.`, LEFT, y, { width: 22 });
      doc
        .fillColor(j.matchPercent >= 90 ? GREEN : '#000')
        .text(`${j.matchPercent}%`, LEFT + 22, y, { width: 38 });
      doc
        .font('Helvetica')
        .fillColor('#000')
        .text(safe(`${j.role} - ${j.company} (${where})`), LEFT + 62, y, { width: WIDTH - 62 - 60 });
      const endY = doc.y;
      doc
        .fillColor(isApplied(j) ? GREEN : GREY)
        .text(isApplied(j) ? 'Applied' : 'Not yet', LEFT + WIDTH - 55, y, { width: 55, align: 'right' });
      doc.y = Math.max(endY, doc.y) + 6;
    });

    if (balance) {
      doc.moveDown(1.5);
      doc.font('Helvetica').fontSize(9.5).fillColor(GREY).text(safe(balance.replace('📊 ', '')), LEFT);
    }

    // ---------- One page per job ----------
    entries.forEach(({ n, j }) => {
      doc.addPage();
      doc
        .font('Helvetica-Bold')
        .fontSize(15)
        .fillColor('#000')
        .text(safe(`${n}. ${j.role}`), LEFT, 50, { width: WIDTH });
      doc.moveDown(0.2);
      doc.font('Helvetica-Bold').fontSize(12).text(safe(j.company));
      doc.moveDown(0.3);

      const facts = [
        `Match: ${j.matchPercent}%`,
        j.remote ? 'Remote' : j.location || 'India',
        j.postedOn ? `Posted ${j.postedOn}` : '',
        j.source ? `via ${j.source}` : '',
        isApplied(j) ? 'APPLIED' : '',
      ].filter(Boolean);
      doc.font('Helvetica').fontSize(10).fillColor(GREY).text(safe(facts.join('  |  ')));
      doc.moveDown(0.8);

      // Clickable links
      if (j.applyLink) {
        doc.font('Helvetica-Bold').fontSize(11).fillColor(BLUE).text('>> Apply for this job', {
          link: j.applyLink,
          underline: true,
        });
        doc.font('Helvetica').fontSize(8).fillColor(GREY).text(j.applyLink, { link: j.applyLink });
        doc.moveDown(0.4);
      }
      if (j.companyWebsite) {
        doc.font('Helvetica').fontSize(10).fillColor(BLUE).text(`Company website: ${j.companyWebsite}`, {
          link: j.companyWebsite,
          underline: true,
        });
        doc.moveDown(0.4);
      }

      doc.moveDown(0.4);
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#000').text('Your matching skills: ', { continued: true });
      doc.font('Helvetica').text(safe(j.matchedSkills) || '-');
      doc.moveDown(0.2);
      doc.font('Helvetica-Bold').text('Skills you lack: ', { continued: true });
      doc.font('Helvetica').text(safe(j.missingSkills) || 'none');
      doc.moveDown(1);

      // Cover letter (plain text so it can be selected and copied)
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#000').text('Cover letter');
      doc.moveTo(LEFT, doc.y + 3).lineTo(LEFT + WIDTH, doc.y + 3).strokeColor('#cccccc').stroke();
      doc.moveDown(0.6);
      doc
        .font('Helvetica')
        .fontSize(10.5)
        .fillColor('#000')
        .text(safe(j.coverLetter) || '(no cover letter)', { width: WIDTH, lineGap: 2 });
    });

    // Page numbers
    const range = doc.bufferedPageRange();
    for (let p = range.start; p < range.start + range.count; p++) {
      doc.switchToPage(p);
      // The footer sits below the normal bottom margin; without this PDFKit would start a new page.
      doc.page.margins.bottom = 0;
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(GREY)
        .text(`GIA ${(opts.title ?? 'job matches').toLowerCase()} - ${day} - page ${p + 1} of ${range.count}`, LEFT, 805, {
          width: WIDTH,
          align: 'center',
          lineBreak: false,
        });
    }

    doc.end();
  });
}
