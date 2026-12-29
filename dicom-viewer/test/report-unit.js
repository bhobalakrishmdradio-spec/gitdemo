/* The report's state machine, its advisor, and what it writes out.

   This is a node test rather than a browser one because none of it needs a
   browser: signing, amending and advising are decisions about a plain
   object. Checking them here means each one is pinned by an assertion that
   runs in a tenth of a second, and the browser suite is left to check that
   the buttons are wired to them.

   The state machine is the part worth being strict about. A signed report
   that can be changed without leaving a trace is worse than an unsigned
   one, because its signature means nothing — so every transition is
   checked, including the ones that must be refused. */
global.window = global;
/* A localStorage that works, so load() and save() can be exercised. Each
   test that touches storage clears it first. */
const store = new Map();
global.localStorage = {
  get length() { return store.size; },
  key: (i) => [...store.keys()][i],
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
require(require('path').join(__dirname, '..', 'js', 'templates.js'));
require(require('path').join(__dirname, '..', 'js', 'report.js'));
const R = window.CTReport;
const T = window.CTTemplates;

let fails = 0;
const check = (n, ok, x) => {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + n + (x ? '   [' + x + ']' : ''));
  if (!ok) fails++;
};
const draft = (over) => Object.assign(R.empty(), over || {});
const warns = (d, ctx) => R.advise(d, ctx).filter(a => a.level === 'warn');
const warnText = (d, ctx) => warns(d, ctx).map(a => a.what).join(' | ');

/* =================================================================== */
console.log('\n1. A blank report');
const blank = R.empty();
check('starts as an unsigned draft',
  blank.status === 'draft' && blank.rev === 0 && !blank.signedBy,
  blank.status + ' rev' + blank.rev);
check('is empty', R.isEmpty(blank));
check('is not locked', !R.isLocked(blank));
check('is not signed', !R.isSigned(blank));
check('says so', /not signed/i.test(R.statusLabel(blank)), R.statusLabel(blank));
check('refuses to be signed', R.finalise(blank, 'Dr A').ok === false,
  R.finalise(blank, 'Dr A').why);
check('and says why', /nothing in this report/i.test(R.finalise(blank, 'Dr A').why),
  R.finalise(blank, 'Dr A').why);

/* =================================================================== */
console.log('\n2. Signing');
const written = draft({ findings: 'Normal study.', impression: 'No abnormality.' });
check('an unnamed signature is refused', R.finalise(written, '   ').ok === false,
  R.finalise(written, '   ').why);
check('and says why — an attribution with no name looks like one',
  /needs the name/i.test(R.finalise(written, '').why), R.finalise(written, '').why);
const v1r = R.finalise(written, '  Dr B. Hobalakrish  ');
check('a named signature is accepted', v1r.ok === true, v1r.why);
const v1 = v1r.data;
check('the name is trimmed', v1.signedBy === 'Dr B. Hobalakrish', JSON.stringify(v1.signedBy));
check('it becomes revision 1', v1.rev === 1, String(v1.rev));
check('it is locked', R.isLocked(v1));
check('and reads as Final · v1', R.statusLabel(v1) === 'Final · v1', R.statusLabel(v1));
check('signing records when', typeof v1.signedAt === 'string' &&
  !isNaN(Date.parse(v1.signedAt)), v1.signedAt);
check('signing does not touch the text',
  v1.findings === written.findings && v1.impression === written.impression);
check('signing it again is refused', R.finalise(v1, 'Dr C').ok === false,
  R.finalise(v1, 'Dr C').why);
check('and points at amendment instead',
  /amend/i.test(R.finalise(v1, 'Dr C').why), R.finalise(v1, 'Dr C').why);
/* A name longer than the cap is cut, not rejected: losing the end of a long
   title is better than refusing the signature. */
const longName = R.finalise(written, 'x'.repeat(400)).data;
check('an over-long name is cut to the stated cap',
  longName.signedBy.length === R.MAX_SIGNATURE, String(longName.signedBy.length));

/* =================================================================== */
console.log('\n3. Amending');
check('a draft cannot be amended', R.amend(written).ok === false, R.amend(written).why);
const amr = R.amend(v1);
check('a signed report can be', amr.ok === true, amr.why);
const am = amr.data;
check('the signed revision goes into the history', am.revisions.length === 1,
  String(am.revisions.length));
check('the history keeps its wording',
  am.revisions[0].findings === 'Normal study.', am.revisions[0].findings);
check('and its signature', am.revisions[0].signedBy === 'Dr B. Hobalakrish' &&
  am.revisions[0].rev === 1, JSON.stringify(am.revisions[0].signedBy));
check('the live text is unlocked', !R.isLocked(am));
/* The previous signature belongs to the revision in the history. Leaving it
   on the live text would show the amendment as already signed by whoever
   signed the version before it. */
check('the amendment carries no signature of its own', !am.signedBy && !am.signedAt,
  JSON.stringify(am.signedBy));
check('and says which revision it is amending',
  /last signed/i.test(R.statusLabel(am)) && /v1/.test(R.statusLabel(am)),
  R.statusLabel(am));
check('the last signed revision number is kept', am.rev === 1, String(am.rev));

am.findings = 'Normal study. Small left renal cyst.';
const v2r = R.finalise(am, 'Dr B. Hobalakrish');
check('signing the amendment is accepted', v2r.ok === true, v2r.why);
const v2 = v2r.data;
check('it becomes revision 2', v2.rev === 2, String(v2.rev));
check('and reads as Amended, not Final', R.statusLabel(v2) === 'Amended · v2',
  R.statusLabel(v2));
check('v1 is still readable', v2.revisions.length === 1 &&
  v2.revisions[0].findings === 'Normal study.', JSON.stringify(v2.revisions.length));
check('the new wording is the live one',
  /renal cyst/.test(v2.findings), v2.findings);

/* Abandoning an amendment has to put back exactly what was signed, or the
   escape hatch is a way to lose the issued report. */
const am2 = R.amend(v2).data;
am2.findings = 'Something typed by mistake.';
const back = R.discardAmendment(am2);
check('an abandoned amendment restores the signed text', back.ok === true, back.why);
check('text and all', back.data.findings === v2.findings, back.data.findings);
check('revision and signature too',
  back.data.rev === 2 && back.data.signedBy === 'Dr B. Hobalakrish' &&
  back.data.status === 'final', JSON.stringify(back.data.rev));
check('and the history is back to where it was',
  back.data.revisions.length === 1, String(back.data.revisions.length));
check('there is nothing to abandon on a signed report',
  R.discardAmendment(v2).ok === false, R.discardAmendment(v2).why);

/* =================================================================== */
console.log('\n4. It survives a round trip through storage');
localStorage.clear();
const uid = '1.2.3.4.5';
R.save(uid, v2);
const back2 = R.load(uid);
check('the status comes back', back2.status === 'final', back2.status);
check('the revision number comes back', back2.rev === 2, String(back2.rev));
check('the signature comes back', back2.signedBy === 'Dr B. Hobalakrish', back2.signedBy);
check('the history comes back', back2.revisions.length === 1 &&
  back2.revisions[0].rev === 1, String(back2.revisions.length));
check('and so does the amended text', /renal cyst/.test(back2.findings));

/* Storage is not a trust boundary: a hand-edited record must not be able to
   show an attribution with nothing behind it. */
localStorage.clear();
localStorage.setItem('ctconsole.report.' + uid, JSON.stringify({
  version: 2, status: 'final', findings: 'x', rev: 0, signedBy: null,
}));
check('a record claiming to be signed with no signature loads as a draft',
  R.load(uid).status === 'draft', R.load(uid).status);
localStorage.setItem('ctconsole.report.' + uid, JSON.stringify({
  version: 2, status: 'final', findings: 'x', rev: 7, signedBy: 'Dr X',
  revisions: [null, 42, { rev: 0 }, { rev: 1, signedBy: 'Dr Y', findings: 'old' }],
}));
const hostile = R.load(uid);
check('junk in the history is dropped, the real revision kept',
  hostile.revisions.length === 1 && hostile.revisions[0].signedBy === 'Dr Y',
  JSON.stringify(hostile.revisions));
check('an unknown status loads as a draft', (() => {
  localStorage.setItem('ctconsole.report.' + uid, JSON.stringify({
    version: 2, status: 'issued', findings: 'x', rev: 1, signedBy: 'Dr X' }));
  return R.load(uid).status === 'draft';
})());
/* A version 1 record predates all of this and has to keep working. */
localStorage.clear();
localStorage.setItem('ctconsole.report.' + uid, JSON.stringify({
  version: 1, status: 'draft', findings: 'An old draft.', impression: '', keyImages: [],
}));
const old = R.load(uid);
check('a version 1 record still loads', old.findings === 'An old draft.', old.findings);
check('as an unsigned draft', old.status === 'draft' && old.rev === 0 && !old.signedBy);
localStorage.clear();

/* =================================================================== */
console.log('\n5. The advisor');
check('a blank report is warned about its empty findings',
  /Findings are empty/.test(warnText(R.empty())), warnText(R.empty()));
const noImp = draft({ findings: 'There is a mass.' });
check('findings without an impression are warned about',
  /Impression is empty/.test(warnText(noImp)), warnText(noImp));
check('and it says why that matters',
  /most referrers read/i.test(R.advise(noImp).find(a => /Impression/.test(a.what)).detail));
const complete = draft({ findings: 'There is a mass.', impression: 'Mass.' });
check('a complete report draws no warnings', warns(complete).length === 0,
  warnText(complete));
check('but it is noted that no key images are attached',
  R.advise(complete).some(a => a.level === 'note' && /key image/i.test(a.what)));

const holes = draft({ findings: 'The [SIDE] kidney measures [SIZE] mm.', impression: 'x' });
check('unfilled placeholders are warned about',
  /2 placeholders still unfilled/.test(warnText(holes)), warnText(holes));
check('and they are listed, so the reader can go to them',
  /\[SIDE\]/.test(R.advise(holes)[0].detail), R.advise(holes)[0].detail);

/* The check the README's own warning asks for: "a template inserted and
   signed unread is a normal report on an abnormal study". */
const tpl = T.TEMPLATES.ctHead;
const verbatim = draft({ findings: tpl.findings, impression: 'Normal.' });
check('a section still verbatim from a template is warned about',
  /still the template's wording/.test(warnText(verbatim)), warnText(verbatim));
check('and the warning names the template',
  R.advise(verbatim).some(a => (a.detail || '').indexOf(tpl.label) >= 0));
const edited = draft({ findings: tpl.findings + '\nAcute left MCA infarct.',
                       impression: 'Infarct.' });
check('one edited line is enough to clear it',
  !/still the template's wording/.test(warnText(edited)), warnText(edited));
check('and the check is an equality test, not a guess',
  R.uneditedTemplateSections(verbatim).length === 1 &&
  R.uneditedTemplateSections(edited).length === 0);

const crossed = draft({ findings: 'A cyst in the right kidney.',
                        impression: 'Left renal cyst.' });
check('findings and impression naming different sides are warned about',
  /different sides/.test(warnText(crossed)), warnText(crossed));
const sameSide = draft({ findings: 'A cyst in the right kidney.',
                         impression: 'Right renal cyst.' });
check('the same side on both is not', !/different sides/.test(warnText(sameSide)),
  warnText(sameSide));
/* A report covering both sides must not fire: counting sides across the
   whole report would warn on every study of a paired organ. */
const bothSides = draft({ findings: 'Cysts in the right and left kidneys.',
                          impression: 'Bilateral renal cysts.' });
check('a report that names both sides is not warned about',
  !/different sides/.test(warnText(bothSides)), warnText(bothSides));
check('and neither is one that names no side',
  !/different sides/.test(warnText(complete)), warnText(complete));

const quoted = draft({ findings: 'The nodule measures 14.2 mm.', impression: 'Nodule.' });
check('a size quoted with no measurement behind it is warned about',
  /quotes? a size/.test(warnText(quoted, { measurements: 0 })),
  warnText(quoted, { measurements: 0 }));
check('but not while the measurement still exists',
  !/quotes? a size/.test(warnText(quoted, { measurements: 1 })),
  warnText(quoted, { measurements: 1 }));
check('and not when the viewer did not say how many there are',
  !/quotes? a size/.test(warnText(quoted)), warnText(quoted));
check('warningCount counts warnings and not notes',
  R.warningCount(R.advise(complete)) === 0 &&
  R.warningCount(R.advise(holes)) === warns(holes).length,
  R.warningCount(R.advise(holes)) + ' of ' + R.advise(holes).length);

/* =================================================================== */
console.log('\n6. The exported text says what state the report is in');
const header = [['Patient', 'SCOUT, PHANTOM'], ['Study', 'CT ABDOMEN']];
const draftText = R.format(header, complete);
check('a draft is marked as one', /\[Draft/.test(draftText),
  draftText.split('\n').filter(l => /^\[/.test(l)).join(' '));
check('and carries no attribution', !/Reported by/.test(draftText));
const signed = R.finalise(complete, 'Dr B. Hobalakrish').data;
const signedText = R.format(header, signed);
check('a signed report is marked Final · v1', /\[Final · v1\]/.test(signedText));
check('and names who signed it', /Reported by: Dr B. Hobalakrish/.test(signedText));
check('and when', /^Signed: /m.test(signedText));
/* The export is what leaves the building and is read by someone who never
   saw the viewer, so the limits of the attribution travel with it. */
check('and says the attribution is not a verified signature',
  /not a verified electronic signature/.test(signedText),
  signedText.split('\n').find(l => /attribution/.test(l)));
const amended = (() => {
  const a = R.amend(signed).data;
  a.findings = 'There is a mass. Also a cyst.';
  return R.finalise(a, 'Dr B. Hobalakrish').data;
})();
const amendedText = R.format(header, amended);
check('an amended report is marked Amended · v2', /\[Amended · v2\]/.test(amendedText));
check('and lists what it superseded',
  /AMENDMENT HISTORY/.test(amendedText) && /v1 — Dr B. Hobalakrish/.test(amendedText),
  amendedText.split('\n').filter(l => /^  v/.test(l)).join(' | '));
const v1Text = R.formatRevision(header, amended.revisions[0]);
check('a superseded revision can be read back on its own',
  /\[Final · v1\]/.test(v1Text) && /There is a mass\./.test(v1Text) &&
  !/Also a cyst/.test(v1Text),
  v1Text.split('\n').filter(l => /^\[/.test(l)).join(' '));

{
/* ----------------------------------------------------------------------
   Section 8 — what a signed report survives

   Every check here is a bug that shipped and was reproduced. The common
   thread is that none of them could be caught by the sections above,
   because those only ever store a `final` record and only ever have one
   tab. An amending record was never written to storage and read back, so
   the most damaging bug in the file passed every green check. */
console.log('\n-- surviving a reload, and another tab --');

const RT = 'rt-study';
localStorage.clear();
const signedV1 = (() => {
  const d = R.empty();
  d.findings = 'signedV1 wording.';
  d.impression = 'Nodule.';
  return R.finalise(d, 'Dr A').data;
})();
const inProgress = (() => { const a = R.amend(signedV1).data; a.findings = 'v2 wording.'; return a; })();
R.save(RT, inProgress);
const afterReload = R.load(RT);
check('an amending record survives a reload as an amendment',
  afterReload.status === 'amending' && afterReload.rev === 1,
  `${afterReload.status} rev ${afterReload.rev}`);
check('  with the revision it supersedes still in the history',
  afterReload.revisions.length === 1 && afterReload.revisions[0].rev === 1);
check('  and Discard amendment still reachable',
  R.discardAmendment(afterReload).ok === true);
check('  its label still names the last signed revision',
  /v1 is the last signed/.test(R.statusLabel(afterReload)), R.statusLabel(afterReload));
const afterResign = R.finalise(afterReload, 'Dr A').data;
check('re-signing after a reload issues the NEXT revision, not v1 again',
  afterResign.rev === 2 && /Amended · v2/.test(R.statusLabel(afterResign)),
  R.statusLabel(afterResign));

/* Four rounds of sign/amend/reload: the bug produced three documents all
   called signedV1, two of them printing byte-identical history lines. */
let chain = afterResign;
for (let i = 0; i < 3; i++) {
  const a = R.amend(chain).data;
  a.findings = `round ${i}`;
  R.save(RT, a);
  chain = R.finalise(R.load(RT), 'Dr A').data;
}
const revNums = chain.revisions.map((r) => r.rev);
check('repeated amend-and-reload keeps every revision number distinct',
  new Set(revNums).size === revNums.length && chain.rev === 5,
  `live v${chain.rev}, history ${revNums.map((n) => 'v' + n).join(', ')}`);

/* mayReplace: a blank from a stale tab must not erase a signature. */
const blank = R.empty();
check('a blank report may NOT replace a stored signed one',
  R.mayReplace(signedV1, blank).ok === false,
  R.mayReplace(signedV1, blank).why);
check('  and the refusal names the revision at risk',
  /v1/.test(R.mayReplace(signedV1, blank).why));
check('a signed report may replace a stored signed one',
  R.mayReplace(signedV1, afterResign).ok === true);
check('an amendment in progress may replace the signed one it came from',
  R.mayReplace(signedV1, inProgress).ok === true);
check('anything may replace a stored draft',
  R.mayReplace(R.empty(), blank).ok === true &&
  R.mayReplace(null, blank).ok === true);
check('a draft with typed text may NOT replace a stored signed report',
  R.mayReplace(signedV1, (() => { const d = R.empty(); d.findings = 'scratch'; return d; })()).ok === false,
  'this is the second-tab autosave case');

/* Discard must put back the document that was issued, not a hybrid. */
localStorage.clear();
const withImage = (() => {
  const d = R.empty();
  d.findings = 'Signed wording.';
  d.keyImages = [{ thumb: 'data:image/jpeg;base64,AAAA', caption: 'Axial slice 1 / 10' }];
  return R.finalise(d, 'Dr A').data;
})();
const amendedWithExtra = (() => {
  const a = R.amend(withImage).data;
  a.keyImages = a.keyImages.concat([
    { thumb: 'data:image/jpeg;base64,BBBB', caption: 'Coronal slice 4 / 10' },
  ]);
  a.credits = (a.credits || []).concat(['Template: CT head']);
  return a;
})();
const discarded = R.discardAmendment(amendedWithExtra);
check('discarding an amendment drops what was attached during it',
  discarded.ok && discarded.data.keyImages.length === 1 &&
  discarded.data.keyImages[0].caption === 'Axial slice 1 / 10',
  `${discarded.data.keyImages.length} key image(s), dropped ${discarded.dropped}`);
check('  and the credits it collected',
  (discarded.data.credits || []).length === 0);
check('  and says how many went',
  discarded.dropped === 1);
check('  while restoring the signed text and attribution exactly',
  discarded.data.findings === 'Signed wording.' && discarded.data.rev === 1 &&
  discarded.data.signedBy === 'Dr A' && discarded.data.status === 'final');

/* ----------------------------------------------------------------------
   Section 9 — advice that must stay quiet

   A checker that cries wolf is worse than no checker: it trains the reader
   to click through the one that mattered. */
console.log('\n-- the advisor, in both directions --');

const bilat = R.empty();
bilat.findings = 'Bilateral pleural effusions, larger on the right.';
bilat.impression = 'Bilateral pleural effusions. Left basal atelectasis.';
check('a bilateral report naming each side in turn draws no laterality warning',
  !R.advise(bilat, { measurements: 1 }).some((a) => /different sides/.test(a.what)),
  R.advise(bilat, { measurements: 1 }).map((a) => a.what).join(' | ') || 'no warnings');

const bothSides = R.empty();
bothSides.findings = 'Cyst in both kidneys, larger on the left.';
bothSides.impression = 'The right renal cyst is unchanged.';
check('  nor does one that says "both kidneys"',
  !R.advise(bothSides, { measurements: 1 }).some((a) => /different sides/.test(a.what)));

const contradiction = R.empty();
contradiction.findings = 'A mass in the right upper lobe.';
contradiction.impression = 'Left upper lobe mass.';
check('but a genuine left-versus-right contradiction still warns',
  R.advise(contradiction, { measurements: 1 }).some((a) => /different sides/.test(a.what)));

const sizeInImpression = R.empty();
sizeInImpression.findings = 'There is a pulmonary nodule.';
sizeInImpression.impression = 'Right upper lobe nodule, 8 mm.';
check('a size quoted only in the impression is caught',
  R.advise(sizeInImpression, { measurements: 0 })
    .some((a) => /quotes? a size/.test(a.what)),
  R.advise(sizeInImpression, { measurements: 0 }).map((a) => a.what).join(' | '));
check('  and is not raised once something has been measured',
  !R.advise(sizeInImpression, { measurements: 1 })
    .some((a) => /quotes? a size/.test(a.what)));

/* The cap is disclosed rather than silently dropping the oldest. */
check('MAX_HISTORY is exported so the panel can say what it keeps',
  typeof R.MAX_HISTORY === 'number' && R.MAX_HISTORY > 0, String(R.MAX_HISTORY));
let deep = signedV1;
for (let i = 0; i < R.MAX_HISTORY + 2; i++) {
  const a = R.amend(deep).data;
  a.findings = `wording ${i}`;
  deep = R.finalise(a, 'Dr A').data;
}
check('the history is capped at MAX_HISTORY, keeping the most recent',
  deep.revisions.length === R.MAX_HISTORY &&
  deep.revisions[deep.revisions.length - 1].rev === deep.rev - 1,
  `${deep.revisions.length} kept, live v${deep.rev}, oldest kept v${deep.revisions[0].rev}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nAll report-model checks passed.');
process.exit(fails ? 1 : 0);
