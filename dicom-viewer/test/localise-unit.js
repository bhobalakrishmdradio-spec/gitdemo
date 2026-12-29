/* Ground-truth checks for locale-aware formatting and the intended-use text.
 *
 * Every expectation below is written out by hand. That is the point: the
 * whole module exists so that a date or a number means one thing to the
 * reader who wrote it and the reader who receives it, and a test that
 * derived its expectations from the code could not catch the code changing
 * its mind. If a string here has to change, it should take an argument. */
global.window = global;
require(require('path').join(__dirname, '..', 'js', 'localise.js'));
const L = window.CTLocale;

let fails = 0;
function check(name, ok, extra) {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   [' + extra + ']' : ''));
  if (!ok) fails++;
}
function eq(name, got, want) {
  check(name, got === want, got === want ? '' : JSON.stringify(got) + ' != ' + JSON.stringify(want));
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }

/* ======================================================================
   Dates — the reason this module exists
   ====================================================================== */

/* The one case everything else is a degradation of. 2026-04-15 is the
   fifteenth of April to every reader on earth; 15/04/2026 is not. */
eq('full date is ISO', L.formatDate('20260415'), '2026-04-15');
eq('full date, long form', L.formatDateLong('20260415'), '2026-04-15 (15 Apr 2026)');

/* A date whose day is ambiguous under either national convention is the
   case that must not be allowed to render as digits-and-slashes. Both
   readings are real days, so nothing downstream can flag it. */
eq('03/04 ambiguity is resolved by order', L.formatDate('20260304'), '2026-03-04');
eq('03/04 ambiguity is spelled out', L.formatDateLong('20260304'), '2026-03-04 (4 Mar 2026)');

/* Partial dates keep their own precision. The file did not state a day, so
   neither does the viewer. */
eq('year only stays a year', L.formatDate('2026'), '2026');
eq('year only gets no bracket', L.formatDateLong('2026'), '2026');
eq('year-month stays a year-month', L.formatDate('202604'), '2026-04');
eq('year-month, long form', L.formatDateLong('202604'), '2026-04 (Apr 2026)');
eq('year-month invents no day', L.parseDate('202604').day, null);
eq('year only invents no month', L.parseDate('2026').month, null);
eq('year-month precision', L.parseDate('202604').precision, 'month');

/* Absent. An empty tag is not an error and must not print as one. */
eq('empty date is empty', L.formatDate(''), '');
eq('empty date, long form', L.formatDateLong(''), '');
eq('null date is empty', L.formatDate(null), '');
eq('undefined date is empty', L.formatDate(undefined), '');
eq('empty date can ask for a marker', L.formatDate('', { empty: '—' }), '—');
eq('empty date precision', L.parseDate('').precision, 'none');

/* Malformed. The header's own text is shown, so the reader can see what the
   file actually contains instead of a dash that hides it. */
eq('month 13 is not rolled over', L.formatDate('20261345'), '20261345');
eq('31 April is rejected, not shifted to 1 May', L.formatDate('20260431'), '20260431');
eq('29 Feb in a non-leap year is rejected', L.formatDate('20260229'), '20260229');
eq('29 Feb in a leap year is fine', L.formatDate('20240229'), '2024-02-29');
eq('letters are not a date', L.formatDate('abcdefgh'), 'abcdefgh');
eq('seven digits are not a date', L.formatDate('2026041'), '2026041');
eq('a malformed date is not valid', L.parseDate('20261345').valid, false);
eq('a malformed date has no iso form', L.parseDate('20261345').iso, '');
eq('malformed precision', L.parseDate('abcdefgh').precision, 'invalid');
check('a malformed date does not throw', (function () {
  ['20261345', 'abc', '0', '00000000', '99999999', '2026-04-15', ' ', '2026041500']
    .forEach(function (s) { L.formatDate(s); L.formatDateLong(s); L.parseDate(s); });
  return true;
})());

/* Real but implausible. These format — a 1900 birth date is the file's
   statement, not the viewer's to correct — and are flagged for a caller
   that wants to say something about them. */
eq('1900-01-01 formats', L.formatDate('19000101'), '1900-01-01');
eq('1900-01-01, long form', L.formatDateLong('19000101'), '1900-01-01 (1 Jan 1900)');
eq('2999-12-31 formats', L.formatDate('29991231'), '2999-12-31');
eq('2999-12-31, long form', L.formatDateLong('29991231'), '2999-12-31 (31 Dec 2999)');
check('1900 is flagged implausible', L.parseDate('19000101').implausible === true);
check('2999 is flagged implausible', L.parseDate('29991231').implausible === true);
check('2026 is not flagged', L.parseDate('20260415').implausible === false);

/* Month names can be translated without the ISO part moving. */
eq('month names are overridable',
  L.formatDateLong('20260415', { months: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin',
                                          'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'] }),
  '2026-04-15 (15 avr. 2026)');
eq('a wrong-length month list is ignored',
  L.formatDateLong('20260415', { months: ['Jan'] }), '2026-04-15 (15 Apr 2026)');

/* ======================================================================
   Times, datetimes and ages
   ====================================================================== */

eq('full time drops the fraction', L.formatTime('143205.123456'), '14:32:05');
eq('time without a fraction', L.formatTime('143205'), '14:32:05');
eq('time to the minute', L.formatTime('1432'), '14:32');
eq('time to the hour', L.formatTime('14'), '14');
eq('midnight is 00, not 12', L.formatTime('000000'), '00:00:00');
eq('a leap second is accepted', L.formatTime('235960'), '23:59:60');
eq('empty time is empty', L.formatTime(''), '');
eq('hour 99 is not a time', L.formatTime('9999'), '9999');
eq('minute 71 is not a time', L.formatTime('1471'), '1471');
eq('a colon is not a DICOM time', L.formatTime('14:32'), '14:32');

/* A date and a time from two separate tags, which is how DICOM stores a
   study's date and time. */
eq('date with a time', L.formatDateTime('20260415', '143205'), '2026-04-15 14:32:05');
eq('date with a partial time', L.formatDateTime('20260415', '1432'), '2026-04-15 14:32');
eq('date with no time is just the date', L.formatDateTime('20260415', ''), '2026-04-15');
eq('time with no date is just the time', L.formatDateTime('', '143205'), '14:32:05');
eq('neither is empty', L.formatDateTime('', ''), '');

/* A single DT-valued tag. The offset is kept, because it is the one part
   that tells a reader in another country which clock this was. */
eq('datetime with an offset', L.formatDicomDateTime('20260415143205.000000+0530'),
  '2026-04-15 14:32:05 (UTC+05:30)');
eq('datetime with a negative offset', L.formatDicomDateTime('20260415143205-0500'),
  '2026-04-15 14:32:05 (UTC-05:00)');
eq('datetime with no offset', L.formatDicomDateTime('20260415143205'), '2026-04-15 14:32:05');
eq('datetime to the minute', L.formatDicomDateTime('202604151432'), '2026-04-15 14:32');
eq('datetime that is only a date', L.formatDicomDateTime('20260415'), '2026-04-15');
eq('datetime that is only a year', L.formatDicomDateTime('2026'), '2026');
eq('empty datetime is empty', L.formatDicomDateTime(''), '');
eq('malformed datetime shows itself', L.formatDicomDateTime('2026041599'), '2026041599');
eq('datetime with a silly offset shows itself',
  L.formatDicomDateTime('20260415143205+9900'), '20260415143205+9900');

/* Age. Every unit, with the leading padding dropped and the unit spelled
   far enough out that "18M" cannot be read as eighteen minutes. */
eq('age in years', L.formatAge('047Y'), '47 y');
eq('age in months', L.formatAge('018M'), '18 mo');
eq('age in weeks', L.formatAge('003W'), '3 wk');
eq('age in days', L.formatAge('012D'), '12 d');
eq('a one-day-old', L.formatAge('001D'), '1 d');
eq('a centenarian', L.formatAge('101Y'), '101 y');
eq('age without padding', L.formatAge('47Y'), '47 y');
eq('lowercase age unit', L.formatAge('047y'), '47 y');
eq('empty age is empty', L.formatAge(''), '');
eq('age with no unit shows itself', L.formatAge('047'), '047');
eq('age with a bad unit shows itself', L.formatAge('047X'), '047X');

/* The viewer's own wall-clock stamps — when a draft was edited, when a
   report was signed. The offset is a parameter so this is deterministic;
   without one the device's own offset is used. */
eq('a signing stamp carries its offset',
  L.formatStamp('2026-04-15T09:02:05Z', { offsetMinutes: 330 }),
  '2026-04-15 14:32 (UTC+05:30)');
eq('a stamp west of UTC',
  L.formatStamp('2026-04-15T09:02:05Z', { offsetMinutes: -300 }),
  '2026-04-15 04:02 (UTC-05:00)');
eq('a stamp at UTC',
  L.formatStamp('2026-04-15T09:02:05Z', { offsetMinutes: 0 }),
  '2026-04-15 09:02 (UTC+00:00)');
eq('a stamp with seconds',
  L.formatStamp('2026-04-15T09:02:05Z', { offsetMinutes: 0, seconds: true }),
  '2026-04-15 09:02:05 (UTC+00:00)');
eq('an unparseable stamp is a dash', L.formatStamp('not a date'), L.MISSING);
eq('an empty stamp is a dash', L.formatStamp(''), L.MISSING);
check('a stamp with no offset argument still formats',
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)$/.test(L.formatStamp(new Date())),
  L.formatStamp(new Date()));

/* ======================================================================
   Numbers — a full stop, always, and no grouping
   ====================================================================== */

eq('zero', L.number(0), '0.0');
eq('zero to no decimals', L.fixed(0, 0), '0');
eq('negative zero never prints as "-0.0"', L.fixed(-0, 1), '0.0');
/* -0.004 is not zero, and at one decimal it cannot be written. It gets the
   "smaller than this" form rather than "0.0", which would assert it was. */
eq('a tiny negative is not flattened to zero', L.fixed(-0.004, 1), '> -0.1');
eq('a negative value keeps its sign', L.number(-12.34), '-12.3');
eq('a negative integer', L.integer(-7), '-7');
eq('rounding up at the half', L.fixed(153.25, 1), '153.3');
eq('rounding down below the half', L.fixed(153.24, 1), '153.2');
eq('rounding to a whole number', L.fixed(2.5, 0), '3');
eq('under 100 gets a tenth', L.number(99.94), '99.9');
eq('100 and over gets no decimals', L.number(153.26), '153');
eq('exactly 100 is "over"', L.number(100), '100');
eq('the decimal separator is a full stop', L.fixed(153.3, 1), '153.3');
check('no comma ever appears in a number',
  ['153.3', '1534.0', '0.1'].every(function (s) { return s.indexOf(',') === -1; }) &&
  [153.3, 1534, 0.1, 1234567.89].every(function (v) { return L.number(v).indexOf(',') === -1; }));
eq('no thousands separator', L.integer(1234567), '1234567');
eq('a unit is appended with one space', L.number(153.3, { decimals: 1, unit: 'mm' }), '153.3 mm');
eq('a plus sign can be asked for', L.number(4.2, { decimals: 1, plus: true }), '+4.2');
eq('zero gets no plus sign', L.number(0, { decimals: 1, plus: true }), '0.0');

/* Very large. Past 1e15 a decimal string stops being readable and toFixed
   starts emitting exponents of its own; this is an explicit, consistent
   form instead. */
eq('a very large value', L.number(1e21), '1.0e+21');
eq('a very large value with decimals', L.fixed(1.2345e18, 2), '1.23e+18');
eq('a large but printable value', L.integer(999999999), '999999999');

/* Very small. "0.0" for a forty-micron measurement is a statement that it
   was zero, which it was not. */
eq('a very small value does not round to zero', L.number(0.00004), '< 0.1');
eq('a very small value at two decimals', L.fixed(0.00004, 2), '< 0.01');
eq('a very small negative value', L.number(-0.00004), '> -0.1');
eq('a very small value at no decimals', L.fixed(0.4, 0), '< 1');
eq('an exact zero is not "less than"', L.fixed(0, 2), '0.00');

/* The ones that must never reach a reader as a word. An ROI with no pixels
   in it divides by zero; a Pixel Spacing of "0" does the same. */
eq('NaN is a dash, not "NaN"', L.number(NaN), '—');
eq('Infinity is a dash', L.number(Infinity), '—');
eq('-Infinity is a dash', L.number(-Infinity), '—');
eq('NaN with a unit is still a bare dash', L.number(NaN, { unit: 'mm' }), '—');
eq('null is a dash', L.number(null), '—');
eq('undefined is a dash', L.number(undefined), '—');
eq('an empty string is a dash', L.number(''), '—');
eq('a non-numeric string is a dash', L.number('abc'), '—');
eq('the missing marker is overridable', L.number(NaN, { missing: 'n/a' }), 'n/a');
check('no formatted number ever contains the letters NaN',
  [NaN, Infinity, -Infinity, null, undefined, '', 'abc', 0 / 0].every(function (v) {
    return !/NaN|Infinity/.test(L.number(v)) && !/NaN|Infinity/.test(L.fixed(v, 2));
  }));
eq('a numeric string is accepted', L.fixed('153.26', 1), '153.3');

/* ======================================================================
   Paper
   ====================================================================== */

const a4 = L.paper('a4');
const letter = L.paper('letter');
eq('A4 is 210 mm wide', a4.widthMm, 210);
eq('A4 is 297 mm tall', a4.heightMm, 297);
check('A4 is 595.28 pt wide', near(a4.widthPt, 595.28, 0.01), a4.widthPt);
check('A4 is 841.89 pt tall', near(a4.heightPt, 841.89, 0.01), a4.heightPt);
check('Letter is 612 pt wide', near(letter.widthPt, 612, 1e-9), letter.widthPt);
check('Letter is 792 pt tall', near(letter.heightPt, 792, 1e-9), letter.heightPt);
eq('Letter is 215.9 mm wide', letter.widthMm, 215.9);
eq('Letter is 279.4 mm tall', letter.heightMm, 279.4);
check('Letter is 8.5 x 11 inches', near(letter.widthPt / 72, 8.5, 1e-9) &&
  near(letter.heightPt / 72, 11, 1e-9));
/* The difference that cuts the signature line off the bottom of a page. */
check('A4 is ~18 mm taller than Letter', near(a4.heightMm - letter.heightMm, 17.6, 0.01),
  a4.heightMm - letter.heightMm);
eq('the default is A4', L.DEFAULT_PAPER, 'a4');
eq('the default resolves', L.paper(L.DEFAULT_PAPER).id, 'a4');
eq('an unknown size falls back rather than failing', L.paper('foolscap').id, 'a4');
eq('an absent size falls back', L.paper(undefined).id, 'a4');
eq('"US Letter" resolves to letter', L.paper('US Letter').id, 'letter');
eq('"A4" in capitals resolves', L.paper('A4').id, 'a4');
eq('both sizes have a margin', a4.marginMm === 15 && letter.marginMm === 15, true);
check('margins are inside the page', a4.marginPt * 2 < a4.widthPt);
eq('the label names the size and its millimetres', L.paperLabel('a4'), 'A4 · 210 × 297 mm');
eq('the Letter label', L.paperLabel('letter'), 'US Letter · 216 × 279 mm');

/* ======================================================================
   The intended-use statement
   ====================================================================== */

const doc = L.intendedUse('2026-04-15-abcdef1');
const text = L.intendedUseText('2026-04-15-abcdef1');
const lower = text.toLowerCase();

check('it has sections', Array.isArray(doc.sections) && doc.sections.length >= 5,
  doc.sections && doc.sections.length);
check('every section has a heading and lines', doc.sections.every(function (s) {
  return typeof s.heading === 'string' && s.heading.length > 0 &&
    Array.isArray(s.lines) && s.lines.length > 0 &&
    s.lines.every(function (l) { return typeof l === 'string' && l.trim().length > 0; });
}));
check('every section has a stable key', doc.sections.every(function (s) {
  return typeof s.key === 'string' && s.key.length > 0;
}));
check('section keys are unique',
  new Set(doc.sections.map(function (s) { return s.key; })).size === doc.sections.length);

/* The statements that have to be in there, asserted on the actual words
   rather than on a flag the module sets about itself. */
check('it says what it is for',
  /viewing and measuring/.test(lower) && /qualified reader/.test(lower), null);
check('it says "not cleared"', lower.indexOf('not cleared') !== -1);
check('it names all three jurisdictions it is not cleared in',
  /ce mark/.test(lower) && /fda clearance/.test(lower) && /cdsco licence/.test(lower));
check('it says "not validated"', lower.indexOf('not validated') !== -1);
check('it names primary diagnosis', /primary diagnosis/.test(lower));
check('it names a validated workstation', /validated workstation/.test(lower));
check('it names mammography', /mammography/.test(lower));
check('it names radiotherapy planning', /radiotherapy planning/.test(lower));
check('it names dose reporting', /dose reporting/.test(lower));
check('it says "anonymis"', lower.indexOf('anonymis') !== -1);
check('it ties measurements to the metadata',
  /pixel spacing/.test(lower) && /only as good as the metadata/.test(lower));
check('it says where reports live',
  /one browser profile/.test(lower) && /one device/.test(lower));
check('it says they are not backed up', /not backed up/.test(lower));

/* The build identifier is the caller's, and this module must not have one
   of its own: a fabricated version on the document that states what a tool
   is not cleared for is the worst possible place for an invention. */
eq('the build identifier is carried through', doc.build, '2026-04-15-abcdef1');
check('the build identifier appears in the text', text.indexOf('2026-04-15-abcdef1') !== -1);
check('a different build gives different text',
  L.intendedUseText('zzz-9').indexOf('zzz-9') !== -1 &&
  L.intendedUseText('zzz-9').indexOf('2026-04-15-abcdef1') === -1);
eq('no build means no build, not a made-up one',
  L.intendedUse().build, 'build not stated');
eq('an empty build is the same', L.intendedUse('   ').build, 'build not stated');
check('the text with no build hard-codes no version number',
  !/\bv?\d+\.\d+(\.\d+)?\b/.test(L.intendedUseText()), L.intendedUseText().match(/\d[\d.]*/g));
check('the text with no build hard-codes no date',
  !/\b(19|20)\d{2}\b/.test(L.intendedUseText()));
check('the text with no build names no manufacturer or address',
  !/\b(gmbh|inc\.|ltd|llc|udi|manufactured by|address)\b/i.test(L.intendedUseText()));

/* Rendering. Three places read this, and none of them may lose a section. */
const headings = doc.sections.map(function (s) { return s.heading; });
check('plain text keeps every heading',
  headings.every(function (h) { return text.indexOf(h) !== -1; }),
  headings.filter(function (h) { return text.indexOf(h) === -1; }).join(', '));
check('plain text keeps every line', doc.sections.every(function (s) {
  return s.lines.every(function (l) { return text.indexOf(l) !== -1; });
}));
const lineCount = doc.sections.reduce(function (n, s) { return n + s.lines.length; }, 0);
check('plain text has a line per line plus a heading per section',
  text.split('\n').filter(function (l) { return l.trim(); }).length ===
    lineCount + headings.length + 1,
  text.split('\n').filter(function (l) { return l.trim(); }).length +
    ' vs ' + (lineCount + headings.length + 1));
check('the title can be dropped',
  L.intendedUseText('b', { title: false }).indexOf(doc.title) === -1);
check('report lines keep every heading', (function () {
  const lines = L.intendedUseLines('b');
  return headings.every(function (h) { return lines.indexOf(h) !== -1; });
})());
check('report lines are an array of strings',
  Array.isArray(L.intendedUseLines('b')) &&
  L.intendedUseLines('b').every(function (l) { return typeof l === 'string'; }));

/* The screenshot footer: one line, the two facts that change how an image
   with no context should be read, and the build. */
const footer = L.intendedUseFooter('2026-04-15-abcdef1');
eq('the footer is one line', footer.indexOf('\n'), -1);
check('the footer says it is not a medical device',
  /not a medical device/i.test(footer), footer);
check('the footer says it is not validated for primary diagnosis',
  /not validated for primary diagnosis/i.test(footer), footer);
check('the footer carries the build', footer.indexOf('2026-04-15-abcdef1') !== -1);
check('the footer with no build says so', /build not stated/.test(L.intendedUseFooter()));

/* Tone. Nothing drafted by a lawyer, and nothing shouting. */
check('no legal boilerplate',
  !/\b(liability|liable|warrant(y|ies)|indemnif|as is|hereby|disclaim)\b/i.test(text),
  (text.match(/\b(liability|liable|warranty|indemnify|as is|hereby|disclaim)\b/i) || [])[0]);
/* Acronyms a reader needs are fine; a word shouted for emphasis is not. */
const ACRONYMS = /\b(DICOM|CDSCO|FDA|CE|HU|PDF|UTC)\b/g;
check('no capitals for emphasis', !doc.sections.some(function (s) {
  return s.lines.concat([s.heading]).some(function (l) {
    return /[A-Z]{2,}/.test(l.replace(ACRONYMS, ''));
  });
}), doc.sections.map(function (s) {
  return s.lines.concat([s.heading]).filter(function (l) {
    return /[A-Z]{2,}/.test(l.replace(ACRONYMS, ''));
  });
}).filter(function (a) { return a.length; }).join(' | '));
check('sentences are short', doc.sections.every(function (s) {
  return s.lines.every(function (l) { return l.split(/\s+/).length <= 40; });
}));
check('no section heading ends in a full stop',
  headings.every(function (h) { return h.slice(-1) !== '.'; }));

console.log(fails ? '\n' + fails + ' check(s) failed' : '\nAll locale and intended-use checks passed');
process.exit(fails ? 1 : 0);
