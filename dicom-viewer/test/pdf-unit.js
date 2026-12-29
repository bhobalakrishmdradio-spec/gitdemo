/*
 * Checks on the PDF the report exporter writes.
 *
 * The failure mode a hand-written PDF writer has is a file that looks
 * plausible and is not valid: the right-looking text in the right-looking
 * dictionaries, with a cross-reference table whose offsets point at the
 * middle of nothing. A reader opens it and says the file is damaged, and
 * nothing about the code that produced it looks wrong.
 *
 * So nothing here tests a code path. Everything parses the bytes back:
 *
 *   1. the container — header, binary comment, trailer, %%EOF
 *   2. the cross-reference table — every offset must land exactly on the
 *      "N 0 obj" it claims, and every object anything refers to must exist
 *   3. every stream's /Length against the real byte count
 *   4. pypdf, if it is there, opens the file, counts the pages, extracts
 *      the text and decodes the embedded images
 *   5. word wrapping against the shipped Helvetica width table, by hand
 *   6. pagination — a long section flows, and a continuation page holds the
 *      number of lines the geometry says it holds
 *   7. the embedded JPEG, byte for byte against what went in
 *   8. escaping — a caption full of the characters that break PDF string
 *      syntax, and characters WinAnsi does not have
 *
 * The generated files are written to the scratchpad so they can be opened
 * and looked at; nothing is left in the project.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

global.window = global;
require(path.join(__dirname, '..', 'js', 'pdfwriter.js'));
const P = window.CTPdf;

const OUT = process.env.CT_SCRATCH || '/tmp/claude-0/s/788843772652/scratchpad';
try { fs.mkdirSync(OUT, { recursive: true }); } catch (e) { /* already there */ }

let fails = 0;
const check = (name, ok, extra) => {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   [' + extra + ']' : ''));
  if (!ok) fails++;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

/* =======================================================================
 * Fixtures
 * ===================================================================== */

/* A real JPEG, the shape captureKeyImage() produces: 220 x 165, quality in
   the low range, three components, baseline. Carried inline rather than as
   a file in test/fixtures so this test stays self-contained. */
const JPEG_B64 =
  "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";
const JPEG_URL = 'data:image/jpeg;base64,' + JPEG_B64;
const JPEG_BYTES = Buffer.from(JPEG_B64, 'base64');

/* PNG is built here rather than carried, because building it is the point:
   the bytes come out of node's own zlib, so the inflate in js/pdfwriter.js
   is being read against a compressor it has never seen. */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
/* The inverse of the unfilter in pdfwriter.js, written out separately so
   the two are not the same code checking itself. */
function filterRow(filter, row, prev, channels) {
  const out = Buffer.alloc(row.length);
  for (let x = 0; x < row.length; x++) {
    const a = x >= channels ? row[x - channels] : 0;
    const b = prev ? prev[x] : 0;
    const c = (x >= channels && prev) ? prev[x - channels] : 0;
    let sub;
    switch (filter) {
      case 0: sub = 0; break;
      case 1: sub = a; break;
      case 2: sub = b; break;
      case 3: sub = (a + b) >> 1; break;
      default: {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        sub = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
      }
    }
    out[x] = (row[x] - sub) & 0xff;
  }
  return out;
}
function makePng(width, height, colorType, sampler, level) {
  const channels = { 0: 1, 2: 3, 6: 4 }[colorType];
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(width * channels);
    for (let x = 0; x < width; x++) {
      const px = sampler(x, y);
      for (let s = 0; s < channels; s++) row[x * channels + s] = px[s];
    }
    rows.push(row);
  }
  const raw = [];
  for (let y = 0; y < height; y++) {
    /* Cycle every filter type, so unfilter() is exercised on all five and
       on the first row, where "up" is zero. */
    const filter = y % 5;
    raw.push(Buffer.from([filter]));
    raw.push(filterRow(filter, rows[y], y > 0 ? rows[y - 1] : null, channels));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return {
    bytes: Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', zlib.deflateSync(Buffer.concat(raw),
        { level: level === undefined ? 9 : level })),
      pngChunk('IEND', Buffer.alloc(0)),
    ]),
    rows,
    channels,
  };
}

const PNG_W = 96, PNG_H = 64;
const pngSampler = (x, y) => [
  (x * 2) & 0xff,
  (y * 3) & 0xff,
  ((x + y) * 5) & 0xff,
  255,                                   /* opaque, as a canvas thumbnail is */
];
const PNG = makePng(PNG_W, PNG_H, 6, pngSampler);
const PNG_URL = 'data:image/png;base64,' + PNG.bytes.toString('base64');

/* =======================================================================
 * A structural PDF parser. Deliberately dumb and independent of the writer.
 * ===================================================================== */
function parsePdf(bytes) {
  const buf = Buffer.from(bytes);
  const s = buf.toString('latin1');          /* 1 byte = 1 char = 1 index */
  const report = { buf, s, problems: [], objects: new Map(), xref: new Map() };

  if (!s.startsWith('%PDF-1.')) report.problems.push('no %PDF header');
  if (!/%%EOF\s*$/.test(s)) report.problems.push('no %%EOF at the end');

  const sx = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s);
  if (!sx) { report.problems.push('no startxref'); return report; }
  const xrefAt = Number(sx[1]);
  if (!s.startsWith('xref', xrefAt)) {
    report.problems.push('startxref ' + xrefAt + ' does not point at "xref"');
    return report;
  }

  /* xref: "xref\n0 N\n" then N entries of exactly 20 bytes each. */
  const head = /^xref\n(\d+) (\d+)\n/.exec(s.slice(xrefAt, xrefAt + 40));
  if (!head) { report.problems.push('malformed xref header'); return report; }
  const first = Number(head[1]), count = Number(head[2]);
  let at = xrefAt + head[0].length;
  for (let i = 0; i < count; i++) {
    const entry = s.slice(at, at + 20);
    /* PS3 7.5.4: each entry is exactly 20 bytes — 10-digit offset, space,
       5-digit generation, space, the keyword, then a 2-byte end of line. */
    if (entry.length !== 20 || !/^\d{10} \d{5} [nf] \n$/.test(entry)) {
      report.problems.push('xref entry ' + (first + i) + ' is not 20 well-formed bytes: ' +
        JSON.stringify(entry));
      break;
    }
    report.xref.set(first + i, { offset: Number(entry.slice(0, 10)), kind: entry[17] });
    at += 20;
  }
  report.xrefCount = count;
  report.xrefAt = xrefAt;

  /* Every "N 0 obj" actually in the file, with its body and stream. */
  const objRe = /(\d+) 0 obj\n/g;
  let m;
  while ((m = objRe.exec(s)) !== null) {
    const num = Number(m[1]);
    const bodyAt = m.index + m[0].length;
    const streamAt = s.indexOf('stream\n', bodyAt);
    const endObjAt = s.indexOf('\nendobj\n', bodyAt);
    if (endObjAt < 0) { report.problems.push('object ' + num + ' has no endobj'); continue; }
    const hasStream = streamAt >= 0 && streamAt < endObjAt;
    const body = s.slice(bodyAt, hasStream ? streamAt : endObjAt);
    const obj = { num, at: m.index, body, stream: null };
    if (hasStream) {
      const from = streamAt + 'stream\n'.length;
      const endstreamAt = s.indexOf('\nendstream\n', from);
      if (endstreamAt < 0) {
        report.problems.push('object ' + num + ' has no endstream');
      } else {
        obj.stream = buf.subarray(from, endstreamAt);
        obj.streamAt = from;
      }
    }
    report.objects.set(num, obj);
  }

  /* Offsets must land exactly on the object they claim. */
  for (const [num, entry] of report.xref) {
    if (num === 0) {
      if (entry.kind !== 'f') report.problems.push('object 0 is not marked free');
      continue;
    }
    if (entry.kind !== 'n') { report.problems.push('object ' + num + ' is marked free'); continue; }
    if (!s.startsWith(num + ' 0 obj\n', entry.offset)) {
      report.problems.push('xref offset ' + entry.offset + ' for object ' + num +
        ' points at ' + JSON.stringify(s.slice(entry.offset, entry.offset + 24)));
      continue;
    }
    const obj = report.objects.get(num);
    if (!obj) report.problems.push('xref lists object ' + num + ' but it is not in the file');
    else if (obj.at !== entry.offset) {
      report.problems.push('object ' + num + ' is at ' + obj.at + ', xref says ' + entry.offset);
    }
  }
  for (const num of report.objects.keys()) {
    if (!report.xref.has(num)) report.problems.push('object ' + num + ' is not in the xref');
  }

  /* Every indirect reference, read out of object bodies only — a content
     stream is full of numbers and would give false hits. */
  report.references = new Set();
  for (const obj of report.objects.values()) {
    const refRe = /(\d+) 0 R\b/g;
    let r;
    while ((r = refRe.exec(obj.body)) !== null) report.references.add(Number(r[1]));
  }
  for (const num of report.references) {
    if (!report.objects.has(num)) report.problems.push('reference to missing object ' + num);
  }

  /* /Length against the real stream length. */
  for (const obj of report.objects.values()) {
    const len = /\/Length (\d+)/.exec(obj.body);
    if (!len && obj.stream) { report.problems.push('object ' + obj.num + ' has a stream but no /Length'); continue; }
    if (!len) continue;
    if (!obj.stream) { report.problems.push('object ' + obj.num + ' has /Length but no stream'); continue; }
    if (Number(len[1]) !== obj.stream.length) {
      report.problems.push('object ' + obj.num + ' says /Length ' + len[1] +
        ' but the stream is ' + obj.stream.length + ' bytes');
    }
  }

  const trailer = /trailer\n<<([^>]*(?:>[^>][^>]*)*)>>/.exec(s.slice(xrefAt));
  report.trailer = trailer ? trailer[1] : null;
  if (!trailer) report.problems.push('no trailer dictionary');
  else {
    const size = /\/Size (\d+)/.exec(trailer[1]);
    if (!size) report.problems.push('trailer has no /Size');
    else if (Number(size[1]) !== count) {
      report.problems.push('trailer /Size ' + size[1] + ' but the xref holds ' + count);
    }
    if (!/\/Root 1 0 R/.test(trailer[1])) report.problems.push('trailer has no /Root');
  }

  report.pages = [...report.objects.values()]
    .filter((o) => /\/Type\s*\/Page\b/.test(o.body))
    .sort((a, b) => a.num - b.num);
  report.imageObjects = [...report.objects.values()]
    .filter((o) => /\/Subtype\s*\/Image\b/.test(o.body))
    .sort((a, b) => a.num - b.num);
  report.contentOf = (pageObj) => {
    const ref = /\/Contents (\d+) 0 R/.exec(pageObj.body);
    const target = ref && report.objects.get(Number(ref[1]));
    return target && target.stream ? target.stream.toString('latin1') : '';
  };
  return report;
}

/* =======================================================================
 * A report to export, with the awkward characters in it.
 * ===================================================================== */
const LONG_FINDINGS = (() => {
  const sentence = 'The pulmonary arteries opacify to the subsegmental level with ' +
    'no filling defect; the lungs are clear and the pleural spaces are dry. ';
  return sentence.repeat(42).trim();
})();

const DOC = {
  pageSize: 'a4',
  title: 'CT thorax \u2014 report',
  header: [
    ['Patient', 'M\u00fcller-L\u00fcdenscheidt, Ren\u00e9e \u00c5'],
    ['Patient ID', 'PX-00417'],
    ['Accession', 'ACC-2026-0931'],
    ['Study date', '14 Mar 2026'],
    ['Modality', 'CT'],
    ['Study', 'CT pulmonary angiogram, portal venous 1.0mm reconstruction'],
  ],
  sections: [
    { heading: 'Clinical history', body: 'Pleuritic chest pain, D-dimer 2.1 mg/L.' },
    { heading: 'Technique', body: 'Volume acquisition from lung apices to adrenals ' +
      'after 70 mL of iodinated contrast.\n\nReconstructed at 1.0 mm.' },
    { heading: 'Comparison', body: 'CT thorax of 2 Jan 2026.' },
    { heading: 'Findings', body: LONG_FINDINGS },
    { heading: 'Impression', body: 'No pulmonary embolism. Lesion measures 12.4 mm ' +
      '(42 \u00b1 9.8 HU), temperature probe 37.5 \u00b0C, flow 42 \u00b5V/s.' },
  ],
  images: [
    { thumb: JPEG_URL, caption: 'Axial slice 13 / 240 \u2014 lesion (left) upper lobe' },
    { thumb: PNG_URL, caption: 'Coronal reformat, 2.0 mm' },
    { thumb: 'data:image/webp;base64,UklGRhYAAABXRUJQVlA4TAoAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      caption: 'A WebP capture' },
  ],
  placeholders: [{ section: 'Findings', text: '[No PE]' }],
  status: {
    label: 'Amended \u00b7 v2',
    signed: true,
    signedBy: 'Dr A. B. Surname, FRCR',
    signedAt: '2026-03-14T09:31:00.000Z',
    updated: '2026-03-14T09:40:00.000Z',
    revisions: [{ rev: 1, signedBy: 'Dr A. B. Surname, FRCR', signedAt: '2026-03-14T08:02:00.000Z' }],
  },
  credits: ['Template wording \u00a9 2024 Mark Thurston, Apache License 2.0.'],
  generated: new Date('2026-03-14T09:45:00.000Z'),
};

const bytes = P.build(DOC);
const pdfPath = path.join(OUT, 'report.pdf');
fs.writeFileSync(pdfPath, Buffer.from(bytes));
const pdf = parsePdf(bytes);

console.log('\n1. The container');
check('build() returns bytes', bytes instanceof Uint8Array && bytes.length > 2000,
  bytes.length + ' bytes');
check('starts with a %PDF header', pdf.s.startsWith('%PDF-1.4\n'),
  JSON.stringify(pdf.s.slice(0, 9)));
check('line 2 is the binary-file comment',
  pdf.buf[9] === 0x25 && pdf.buf[10] > 127 && pdf.buf[11] > 127 && pdf.buf[12] > 127,
  [...pdf.buf.subarray(9, 15)].map((b) => b.toString(16)).join(' '));
check('ends with %%EOF', /%%EOF\n$/.test(pdf.s));
check('written to ' + pdfPath, fs.statSync(pdfPath).size === bytes.length);

console.log('\n2. The cross-reference table and the object graph');
check('no structural problems', pdf.problems.length === 0,
  pdf.problems.slice(0, 4).join(' | ') || 'clean');
check('xref covers every object plus the free head',
  pdf.xrefCount === pdf.objects.size + 1,
  pdf.xrefCount + ' entries for ' + pdf.objects.size + ' objects');
check('catalog, both fonts and /Info are there',
  /\/Type\s*\/Catalog/.test(pdf.objects.get(1).body) &&
  /\/BaseFont\s*\/Helvetica\b/.test(pdf.objects.get(3).body) &&
  /\/BaseFont\s*\/Helvetica-Bold\b/.test(pdf.objects.get(4).body) &&
  /\/Producer/.test(pdf.objects.get(5).body));
check('both fonts are declared /WinAnsiEncoding',
  /\/WinAnsiEncoding/.test(pdf.objects.get(3).body) &&
  /\/WinAnsiEncoding/.test(pdf.objects.get(4).body));
/* /Info strings are PDFDocEncoding, not WinAnsi, so a non-ASCII title has
   to go in as UTF-16BE or the document properties show the wrong
   character. */
check('an ASCII text string is a plain literal',
  P.pdfTextString('CT Console') === '(CT Console)', P.pdfTextString('CT Console'));
check('a non-ASCII title is written as UTF-16BE with a BOM',
  P.pdfTextString('a\u2014b') === '<FEFF006120140062>',
  P.pdfTextString('a\u2014b'));
check('the /Title in this file is the UTF-16BE form',
  /\/Title <FEFF[0-9A-F]+>/.test(pdf.objects.get(5).body),
  (/\/Title (\S+)/.exec(pdf.objects.get(5).body) || [])[1]);
check('/Pages /Count matches the page objects found',
  new RegExp('/Count ' + pdf.pages.length + '\\b').test(pdf.objects.get(2).body),
  pdf.pages.length + ' pages');
check('every page is a kid of /Pages',
  pdf.pages.every((p) => pdf.objects.get(2).body.includes(p.num + ' 0 R')));
check('every page has a MediaBox of A4',
  pdf.pages.every((p) => /\/MediaBox \[ 0 0 595.28 841.89 \]/.test(p.body)));
check('every referenced object exists',
  [...pdf.references].every((n) => pdf.objects.has(n)),
  pdf.references.size + ' distinct references');

console.log('\n3. Streams');
const streams = [...pdf.objects.values()].filter((o) => o.stream);
check('every stream /Length matches its real byte count', streams.length > 0 &&
  !pdf.problems.some((p) => /Length/.test(p)),
  streams.length + ' streams');
check('no content stream is empty',
  pdf.pages.every((p) => pdf.contentOf(p).length > 100),
  pdf.pages.map((p) => pdf.contentOf(p).length).join(', '));

console.log('\n4. Every page carries the identification and a page number');
pdf.pages.forEach((p, i) => {
  const content = pdf.contentOf(p);
  check('page ' + (i + 1) + ' names the patient and says which page it is',
    content.includes('Patient: M') && content.includes('Page ' + (i + 1) + ' of ' + pdf.pages.length),
    content.includes('Page ' + (i + 1) + ' of ' + pdf.pages.length) ? 'ok' : 'no page number');
});

console.log('\n5. Word wrapping, against the shipped Helvetica widths');
/* Spot-check the table itself against the published AFM values before
   trusting anything measured with it. */
const widthOf = (ch) => P.WIDTH_REGULAR[ch.charCodeAt(0) - 32];
check('Helvetica space = 278', widthOf(' ') === 278, widthOf(' '));
check('Helvetica i = 222', widthOf('i') === 222, widthOf('i'));
check('Helvetica M = 833', widthOf('M') === 833, widthOf('M'));
check('Helvetica W = 944', widthOf('W') === 944, widthOf('W'));
check('Helvetica-Bold M = 833, A = 722', P.WIDTH_BOLD['M'.charCodeAt(0) - 32] === 833 &&
  P.WIDTH_BOLD['A'.charCodeAt(0) - 32] === 722,
  P.WIDTH_BOLD['M'.charCodeAt(0) - 32] + ', ' + P.WIDTH_BOLD['A'.charCodeAt(0) - 32]);
check('the bold table differs from the regular one where Helvetica does',
  P.WIDTH_BOLD['a'.charCodeAt(0) - 32] === 556 && P.WIDTH_REGULAR['a'.charCodeAt(0) - 32] === 556 &&
  P.WIDTH_BOLD['b'.charCodeAt(0) - 32] === 611 && P.WIDTH_REGULAR['b'.charCodeAt(0) - 32] === 556);
check('Helvetica 0-9 are all 556 (tabular figures)',
  '0123456789'.split('').every((d) => widthOf(d) === 556));

/* textWidth() must be the sum of the table, scaled. */
{
  const word = 'Mediastinum';
  const expected = word.split('').reduce((a, c) => a + widthOf(c), 0) * 9.5 / 1000;
  check('textWidth is the sum of the advances',
    near(P.textWidth(word, 9.5, false), expected, 1e-9),
    P.textWidth(word, 9.5, false).toFixed(4) + ' pt');
}

/* A known-answer wrap: nine identical words, in a column exactly wide
   enough for four of them and a hair narrower than five. */
{
  const word = 'nodule';                               /* n o d u l e */
  const size = 10;
  const wordW = P.textWidth(word, size, false);
  const spaceW = P.textWidth(' ', size, false);
  const fourW = 4 * wordW + 3 * spaceW;
  const fiveW = 5 * wordW + 4 * spaceW;
  const column = (fourW + fiveW) / 2;
  const lines = P.wrapText(Array(9).fill(word).join(' '), column, size, false);
  check('four words fit, the fifth does not',
    lines.length === 3 && lines[0].split(' ').length === 4 &&
    lines[1].split(' ').length === 4 && lines[2].split(' ').length === 1,
    lines.map((l) => l.split(' ').length).join('+'));
  check('no wrapped line is wider than the column',
    lines.every((l) => P.textWidth(l, size, false) <= column + 1e-9),
    lines.map((l) => P.textWidth(l, size, false).toFixed(2)).join(', '));
  check('adding one more word to the first line would overflow',
    P.textWidth(lines[0] + ' ' + word, size, false) > column,
    P.textWidth(lines[0] + ' ' + word, size, false).toFixed(2) + ' > ' + column.toFixed(2));
}

/* Hard newlines are kept; a word wider than the column is split. */
check('a hard newline starts a new line',
  P.wrapText('alpha\nbeta', 400, 9.5, false).join('|') === 'alpha|beta',
  P.wrapText('alpha\nbeta', 400, 9.5, false).join('|'));
{
  const long = 'A'.repeat(200);
  const lines = P.wrapText(long, 100, 9.5, false);
  check('an unbreakable word is split by character, not left to overflow',
    lines.length > 1 && lines.every((l) => P.textWidth(l, 9.5, false) <= 100) &&
    lines.join('') === long,
    lines.length + ' pieces');
}

console.log('\n6. Pagination');
/* A continuation page starts at height - margin - HEADER_SPACE, spends
   HEAD_SIZE + 4 + 7 on the repeated heading, and then fits body lines while
   y - 12.6 >= margin + FOOTER_SPACE:
 *
 *   top        = 841.89 - 56 - 26 = 759.89
 *   after head = 759.89 - (10.5 + 4 + 7) = 738.39
 *   bottom     = 56 + 24 = 80
 *   lines      = floor((738.39 - 80) / 12.6) = floor(52.25) = 52
 */
const CONTINUATION_LINES = 52;
check('the geometry this expects is the geometry shipped',
  P.PAGE_SIZES.a4.height === 841.89 && P.MARGIN === 56 && P.BODY_SIZE === 9.5,
  P.PAGE_SIZES.a4.width + ' x ' + P.PAGE_SIZES.a4.height);
check('the full report takes exactly 3 pages, as counted', pdf.pages.length === 3,
  pdf.pages.length + ' pages');
{
  /* Headings are drawn through the same escaping as everything else, so a
     continued heading appears in the stream with its brackets escaped.
     Finding it unescaped would mean the escaper had been bypassed. */
  const bodyLines = (content) => (content.match(/\/F1 9\.5 Tf/g) || []).length;
  const continuedRe = /FINDINGS \\\(CONTINUED\\\)/;
  check('the spilled section repeats its heading as "(continued)"',
    pdf.pages.filter((p) => continuedRe.test(pdf.contentOf(p))).length === 1,
    pdf.pages.map((p, i) => (continuedRe.test(pdf.contentOf(p)) ? 'page ' + (i + 1) : null))
      .filter(Boolean).join(', ') || 'none');
  check('the continued heading is not emitted unescaped anywhere',
    !pdf.pages.some((p) => pdf.contentOf(p).includes('FINDINGS (CONTINUED)')));

  /* A section long enough that one whole page is nothing but its body, so
     the per-page line count can be checked against the geometry. */
  const COLUMN = 595.28 - 2 * 56;
  const longBody = ('Segmental and subsegmental pulmonary arteries opacify well. ')
    .repeat(400).trim();
  const expectedLines = P.wrapText(longBody, COLUMN, 9.5, false).length;
  const flow = parsePdf(P.build({
    title: 'Pagination', header: DOC.header.slice(0, 2),
    sections: [{ heading: 'Findings', body: longBody }],
    status: { label: 'Draft \u2014 not signed', signed: false },
    generated: DOC.generated,
  }));
  check('the long-section file is structurally valid', flow.problems.length === 0,
    flow.problems.slice(0, 3).join(' | ') || 'clean');
  const perPage = flow.pages.map((p) => bodyLines(flow.contentOf(p)));
  check('every body line of the section is drawn exactly once',
    perPage.reduce((a, b) => a + b, 0) === expectedLines,
    perPage.join(' + ') + ' = ' + perPage.reduce((a, b) => a + b, 0) +
    ', wrapped to ' + expectedLines);
  check('each middle page holds exactly ' + CONTINUATION_LINES + ' body lines',
    perPage.slice(1, -1).length > 0 &&
    perPage.slice(1, -1).every((n) => n === CONTINUATION_LINES),
    perPage.slice(1, -1).join(', '));
  check('the page count is 1 + ceil((lines - page 1) / ' + CONTINUATION_LINES + ')',
    flow.pages.length === 1 + Math.ceil((expectedLines - perPage[0]) / CONTINUATION_LINES),
    flow.pages.length + ' pages for ' + expectedLines + ' lines, ' + perPage[0] + ' on page 1');
  check('and that comes to 5 pages', flow.pages.length === 5, flow.pages.length);
  check('every page after the first carries the continued heading',
    flow.pages.slice(1).every((p) => continuedRe.test(flow.contentOf(p))));

  /* Nothing may be drawn into the bottom margin: the footer sits at
     margin + 5 and is the lowest thing on the page. */
  let lowest = Infinity;
  pdf.pages.forEach((p) => {
    const re = /1 0 0 1 ([-\d.]+) ([-\d.]+) Tm/g;
    let m;
    while ((m = re.exec(pdf.contentOf(p))) !== null) lowest = Math.min(lowest, Number(m[2]));
  });
  check('nothing is drawn below the footer baseline', lowest >= 56 + 5 - 1e-9,
    'lowest baseline ' + lowest);
}

console.log('\n7. Images');
check('two of the three key images embedded, the WebP did not',
  pdf.imageObjects.length === 2, pdf.imageObjects.length + ' image XObjects');
{
  const jpegObj = pdf.imageObjects.find((o) => /\/DCTDecode/.test(o.body));
  check('the JPEG is a /DCTDecode /DeviceRGB XObject of the right size',
    !!jpegObj && /\/Width 220\b/.test(jpegObj.body) && /\/Height 165\b/.test(jpegObj.body) &&
    /\/ColorSpace \/DeviceRGB/.test(jpegObj.body) && /\/BitsPerComponent 8/.test(jpegObj.body),
    jpegObj ? jpegObj.body.replace(/\s+/g, ' ').slice(0, 110) : 'missing');
  check('the JPEG stream is byte-for-byte what went in',
    !!jpegObj && jpegObj.stream.length === JPEG_BYTES.length &&
    jpegObj.stream.equals(JPEG_BYTES),
    jpegObj ? jpegObj.stream.length + ' vs ' + JPEG_BYTES.length + ' bytes' : 'missing');

  const pngObj = pdf.imageObjects.find((o) => !/\/DCTDecode/.test(o.body));
  check('the PNG became an unfiltered /DeviceRGB XObject',
    !!pngObj && /\/Width 96\b/.test(pngObj.body) && /\/Height 64\b/.test(pngObj.body) &&
    !/\/Filter/.test(pngObj.body) && pngObj.stream.length === PNG_W * PNG_H * 3,
    pngObj ? pngObj.stream.length + ' bytes' : 'missing');
  check('the PNG pixels decoded correctly through inflate and the five filters',
    !!pngObj && (() => {
      for (let y = 0; y < PNG_H; y++) {
        for (let x = 0; x < PNG_W; x++) {
          const want = pngSampler(x, y);
          const at = (y * PNG_W + x) * 3;
          for (let s = 0; s < 3; s++) if (pngObj.stream[at + s] !== want[s]) return false;
        }
      }
      return true;
    })());
  check('the WebP is drawn as an outlined box saying why, not left out',
    pdf.pages.some((p) => {
      const c = pdf.contentOf(p);
      return /re B Q/.test(c) && c.includes('Image not embedded: WebP');
    }));
  check('the images section says they are screenshots, not originals',
    pdf.pages.some((p) => pdf.contentOf(p).includes('diagnostic-quality originals')));
}

console.log('\n8. inflate(), against node\'s own deflate');
{
  const sample = Buffer.alloc(40000);
  for (let i = 0; i < sample.length; i++) {
    sample[i] = i % 977 < 400 ? (i * 31) & 0xff : 0x20 + (i % 7);  /* runs and noise */
  }
  const cases = [
    ['stored blocks (level 0)', zlib.deflateSync(sample, { level: 0 })],
    ['fixed Huffman (Z_FIXED)', zlib.deflateSync(sample, { strategy: zlib.constants.Z_FIXED })],
    ['dynamic Huffman (level 9)', zlib.deflateSync(sample, { level: 9 })],
    ['empty input', zlib.deflateSync(Buffer.alloc(0))],
  ];
  for (const [name, compressed] of cases) {
    let out = null, err = null;
    try { out = P.inflate(new Uint8Array(compressed)); } catch (e) { err = e.message; }
    const expected = name === 'empty input' ? Buffer.alloc(0) : sample;
    check('inflate: ' + name,
      !err && out.length === expected.length && Buffer.from(out).equals(expected),
      err || out.length + ' bytes');
  }
  const corrupt = Buffer.from(zlib.deflateSync(sample, { level: 9 }));
  corrupt[1] ^= 0xff;
  let threw = null;
  try { P.inflate(new Uint8Array(corrupt)); } catch (e) { threw = e.message; }
  check('a corrupt zlib header is reported, not silently wrong', !!threw,
    threw ? threw.slice(0, 60) : 'no error raised');
}

console.log('\n9. PNG shapes that are refused rather than drawn wrong');
{
  const interlaced = makePng(8, 8, 2, () => [1, 2, 3]);
  /* flip the interlace byte in IHDR: signature 8 + length 4 + type 4 + 12 */
  interlaced.bytes[8 + 8 + 12] = 1;
  const refusals = [
    ['interlaced', interlaced.bytes, /nterlac/],
    ['truncated', PNG.bytes.subarray(0, 40), /./],
    ['not a PNG', Buffer.from('not an image at all'), /Not a PNG/],
  ];
  for (const [name, buf, re] of refusals) {
    let why = null;
    try { P.decodePng(new Uint8Array(buf)); } catch (e) { why = e.message; }
    check('a ' + name + ' PNG throws with a reason', !!why && re.test(why),
      why ? why.slice(0, 64) : 'no error raised');
  }
  const grey = makePng(10, 6, 0, (x, y) => [(x * 20 + y) & 0xff]);
  const decoded = P.decodePng(new Uint8Array(grey.bytes));
  check('an 8-bit greyscale PNG decodes to one channel',
    decoded.channels === 1 && decoded.width === 10 && decoded.height === 6 &&
    decoded.data.length === 60 && decoded.data[0] === 0 && decoded.data[11] === 21,
    decoded.channels + ' channel(s)');
}

console.log('\n10. Text encoding and escaping');
const enc = P.encodeWinAnsi.bind(P);
const codes = (s) => [...enc(s)].map((c) => c.charCodeAt(0)).join(',');
check('ASCII is untouched', enc('Findings: 12.4 mm') === 'Findings: 12.4 mm');
check('Latin-1 accents keep their WinAnsi codes',
  codes('\u00e9\u00fc\u00c5\u00f8') === '233,252,197,248', codes('\u00e9\u00fc\u00c5\u00f8'));
check('degree, micro and plus-minus are WinAnsi 176, 181, 177',
  codes('\u00b0\u00b5\u00b1') === '176,181,177', codes('\u00b0\u00b5\u00b1'));
check('the Greek mu becomes the micro sign', codes('\u03bc') === '181', codes('\u03bc'));
check('en dash, em dash and the bullet map to 150, 151, 149',
  codes('\u2013\u2014\u2022') === '150,151,149', codes('\u2013\u2014\u2022'));
check('a macron and an ogonek fold to their base letters',
  enc('V\u0101is\u0105l\u0103') === 'Vaisala', enc('V\u0101is\u0105l\u0103'));
check('l-stroke and d-stroke fold, having no decomposition',
  enc('\u0141\u0142\u0110\u0111') === 'LlDd', enc('\u0141\u0142\u0110\u0111'));
check('<= and >= are spelled out', enc('\u2264 \u2265') === '<= >=', enc('\u2264 \u2265'));
check('a character with no mapping at all becomes a visible ?',
  enc('\u03a9\u4e2d') === '??', enc('\u03a9\u4e2d'));
check('an astral character consumes both halves and becomes one ?',
  enc('a\u{1f600}b') === 'a?b', enc('a\u{1f600}b'));
check('control characters become spaces, never raw bytes',
  codes('a\u0007b\tc') === '97,32,98,32,99', codes('a\u0007b\tc'));
check('escapeString escapes backslash and both parentheses',
  P.escapeString('a(b)c\\d') === 'a\\(b\\)c\\\\d', P.escapeString('a(b)c\\d'));

/* A caption built to break PDF string syntax, re-parsed from the bytes. */
{
  const nasty = 'Lesion (left) \\ "upper" lobe\nsecond line \u2014 37.5 \u00b0C, ' +
    '42 \u00b5V, \u03a9 unknown, ) stray (';
  const hostile = P.build({
    title: 'Escaping \\ (test)',
    header: [['Patient', 'O\u2019Brien (n\u00e9e M\u00fcller) \\ Ren\u00e9e']],
    sections: [{ heading: 'Findings', body: 'A ) stray ( and a \\ backslash.' }],
    images: [{ thumb: JPEG_URL, caption: nasty }],
    status: { label: 'Draft \u2014 not signed', signed: false },
    generated: new Date('2026-03-14T09:45:00.000Z'),
  });
  const hostilePath = path.join(OUT, 'report-escaping.pdf');
  fs.writeFileSync(hostilePath, Buffer.from(hostile));
  const hp = parsePdf(hostile);
  check('a hostile caption still produces a structurally valid file',
    hp.problems.length === 0, hp.problems.slice(0, 3).join(' | ') || 'clean');
  const hostileContent = hp.contentOf(hp.pages[0]);
  check('the parentheses and the backslash are escaped in the content stream',
    /Lesion \\\(left\\\) \\\\ "upper" lobe/.test(hostileContent),
    /Lesion \\\(left\\\)/.test(hostileContent) ? 'escaped' : 'NOT escaped');

  /* Pull every literal string back out of the stream, honouring the escapes,
     and check what is inside them. An unescaped bracket would have ended a
     string early and this would come apart. */
  const literals = (() => {
    const out = [];
    for (let i = 0; i < hostileContent.length; i++) {
      if (hostileContent[i] !== '(') continue;
      let value = '', depth = 1, j = i + 1;
      for (; j < hostileContent.length && depth; j++) {
        const c = hostileContent[j];
        if (c === '\\') { value += hostileContent[++j]; continue; }
        if (c === '(') { depth++; value += c; continue; }
        if (c === ')') { depth--; if (depth) value += c; continue; }
        value += c;
      }
      out.push(value);
      i = j - 1;
    }
    return out;
  })();
  check('every string literal closes, and the brackets balance out',
    literals.length > 10 && literals.every((l) => !/[\r\n]/.test(l)),
    literals.length + ' literals');
  check('one literal is exactly the caption\'s first line',
    literals.some((l) => l === '1. Lesion (left) \\ "upper" lobe'),
    JSON.stringify(literals.filter((l) => l.includes('Lesion'))[0]));
  check('the newline in the caption became a second drawn literal',
    literals.some((l) => l.startsWith('second line') && l.includes('37.5 \u00b0C')),
    JSON.stringify(literals.filter((l) => l.startsWith('second line'))[0]));
  check('the unmappable character in it is a visible ?, not a raw byte',
    literals.some((l) => l.includes('? unknown')),
    JSON.stringify(literals.filter((l) => l.includes('unknown'))[0]));
  check('the JPEG in the hostile file is still byte-exact',
    hp.imageObjects.length === 1 && hp.imageObjects[0].stream.equals(JPEG_BYTES));
  global.__hostilePath = hostilePath;
}

console.log('\n11. What the document says about itself');
{
  const all = pdf.pages.map((p) => pdf.contentOf(p)).join('\n');
  check('the status label is printed', all.includes('Amended'), 'Amended \u00b7 v2');
  check('the revision number is printed', /v2/.test(all) && /v1/.test(all));
  check('who signed it is printed', all.includes('Dr A. B. Surname, FRCR'));
  check('it says the attribution is not a verified electronic signature',
    all.includes('not a verified electronic signature'));
  check('it says it is not a medical device',
    all.includes('Not a medical device') || all.includes('not a medical device'));
  check('the amendment history names the superseded revision',
    all.includes('superseded'));
  check('the unfilled placeholder is printed', all.includes('[No PE]'));
  check('the template credit is printed', all.includes('Mark Thurston'));

  /* An unsigned draft must say so, in place of the signature wording. */
  const draft = parsePdf(P.build({
    title: 'Draft', header: [['Patient', 'Test']],
    sections: [{ heading: 'Findings', body: 'Normal.' }],
    status: { label: 'Draft \u2014 not signed', signed: false },
    generated: DOC.generated,
  }));
  const draftText = draft.pages.map((p) => draft.contentOf(p)).join('\n');
  check('a draft says it has not been signed and must not be acted on',
    draftText.includes('has not been signed') && draftText.includes('must not be acted on'),
    draft.problems.join(' | ') || 'clean');
  check('a draft does not claim a signature',
    !draftText.includes('Reported by'));
}

console.log('\n12. Letter, and the degenerate cases');
{
  const letter = parsePdf(P.build({ pageSize: 'letter', header: DOC.header,
    sections: DOC.sections.slice(0, 3), generated: DOC.generated }));
  check('US Letter is 612 x 792', letter.problems.length === 0 &&
    letter.pages.every((p) => /\/MediaBox \[ 0 0 612 792 \]/.test(p.body)),
    letter.problems.join(' | ') || 'clean');
  const emptyDoc = parsePdf(P.build({}));
  check('build({}) is still a valid one-page PDF', emptyDoc.problems.length === 0 &&
    emptyDoc.pages.length === 1, emptyDoc.problems.join(' | ') || 'clean');
  check('and it says there is no report in it and no identification',
    emptyDoc.contentOf(emptyDoc.pages[0]).includes('no text in it') &&
    emptyDoc.contentOf(emptyDoc.pages[0]).includes('no patient or study identification'));
  const brokenImage = parsePdf(P.build({
    header: [['Patient', 'X']],
    images: [{ thumb: 'data:image/jpeg;base64,Zm9v', caption: 'truncated' },
             { thumb: 'not a data url', caption: 'nonsense' }],
    generated: DOC.generated,
  }));
  check('an unreadable image never produces an image XObject',
    brokenImage.problems.length === 0 && brokenImage.imageObjects.length === 0,
    brokenImage.problems.join(' | ') || 'clean');
  check('and the page says why instead',
    (brokenImage.contentOf(brokenImage.pages[0]).match(/Image not embedded/g) || []).length === 2);
}

console.log('\n13. pypdf opens it');
{
  const script = path.join(OUT, 'pdfcheck.py');
  fs.writeFileSync(script, `
import json, sys
try:
    from pypdf import PdfReader
except Exception as e:
    print(json.dumps({"available": False, "why": str(e)}))
    sys.exit(0)
out = {"available": True, "files": {}}
for arg in sys.argv[1:]:
    r = PdfReader(arg)
    pages = []
    for p in r.pages:
        text = p.extract_text() or ""
        box = p.mediabox
        images = []
        try:
            for im in p.images:
                images.append([im.image.width, im.image.height, im.image.mode])
        except Exception as e:
            images = [["error", str(e), ""]]
        pages.append({
            "chars": len(text.strip()),
            "text": " ".join(text.split()),
            "box": [float(box.width), float(box.height)],
            "images": images,
        })
    meta = r.metadata or {}
    out["files"][arg] = {
        "pages": pages,
        "title": meta.get("/Title", ""),
        "producer": meta.get("/Producer", ""),
    }
print(json.dumps(out))
`);
  let result = null, why = null;
  for (const attempt of [0, 1]) {
    try {
      const stdout = execFileSync('python3', ['-I', script, pdfPath, global.__hostilePath],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
      result = JSON.parse(stdout.trim().split('\n').pop());
    } catch (e) {
      why = (e.stderr || e.message || '').toString().slice(0, 200);
    }
    if (result && result.available) break;
    if (attempt === 0) {
      /* The sandbox has PyPI; try once to install it rather than skip. */
      try { execFileSync('pip', ['install', '--quiet', 'pypdf', 'pillow'], { timeout: 300000 }); }
      catch (e) { why = why || 'pip install failed: ' + (e.message || '').slice(0, 120); }
      result = null;
    }
  }

  if (!result || !result.available) {
    check('pypdf is available', false,
      'NOT AVAILABLE — structural checks above stand alone. ' + (why || ''));
  } else {
    const main = result.files[pdfPath].pages;
    const text = main.map((p) => p.text).join(' ');
    check('pypdf reads the document title back with its em dash intact',
      result.files[pdfPath].title === DOC.title,
      JSON.stringify(result.files[pdfPath].title));
    check('pypdf opens the file and agrees on the page count',
      main.length === pdf.pages.length, main.length + ' pages');
    check('pypdf finds no empty page', main.every((p) => p.chars > 200),
      main.map((p) => p.chars).join(', '));
    check('pypdf agrees the pages are A4',
      main.every((p) => near(p.box[0], 595.28, 0.02) && near(p.box[1], 841.89, 0.02)),
      main[0].box.join(' x '));
    const wanted = [
      'CT thorax', 'CLINICAL HISTORY', 'TECHNIQUE', 'FINDINGS', 'IMPRESSION',
      'No pulmonary embolism', 'FINDINGS (CONTINUED)',
      'Dr A. B. Surname, FRCR',
      'not a verified electronic signature',
      'diagnostic-quality originals',
      'Not a medical device',
      '[No PE]', 'Mark Thurston', 'superseded',
      'PX-00417', 'Page 1 of ' + main.length,
    ];
    wanted.forEach((phrase) => {
      check('pypdf extracts: "' + phrase + '"', text.includes(phrase),
        text.includes(phrase) ? 'found' : 'MISSING');
    });
    check('pypdf reads the accented patient name back',
      text.includes('M\u00fcller-L\u00fcdenscheidt') && text.includes('Ren\u00e9e'),
      text.slice(text.indexOf('Patient'), text.indexOf('Patient') + 60));
    const imgs = main.reduce((a, p) => a.concat(p.images), []);
    check('pypdf decodes both embedded images at their stated sizes, each ' +
      'listed on exactly the one page that draws it',
      imgs.length === 2 &&
      imgs.some((i) => i[0] === 220 && i[1] === 165) &&
      imgs.some((i) => i[0] === 96 && i[1] === 64),
      JSON.stringify(imgs));
    const hostile = result.files[global.__hostilePath].pages;
    const hostileText = hostile.map((p) => p.text).join(' ');
    check('pypdf reads the hostile caption back without corruption',
      hostileText.includes('Lesion (left)') && hostileText.includes('stray'),
      hostileText.includes('Lesion (left)') ? 'intact' : hostileText.slice(0, 80));
  }
}

console.log('\nWritten for inspection:\n  ' + pdfPath + '\n  ' + global.__hostilePath);
console.log('\n' + (fails ? fails + ' CHECK(S) FAILED' : 'All PDF checks passed') + '\n');
process.exit(fails ? 1 : 0);
