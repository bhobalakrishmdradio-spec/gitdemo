/* The lesion tracker's arithmetic, its refusals, and what it writes out.

   A node test rather than a browser one because none of it needs a browser:
   collecting measurements into a lesion and working out what it did is
   arithmetic over plain objects.

   Every expected number here is computed by hand and written out as the
   arithmetic that produced it, not copied from a run of the code. The
   sequence is the one test/fixtures/make_followup.py builds: patient FUP001
   scanned on 2024-03-11, 2025-06-02 and 2026-09-20 with a lesion of 8, 14
   and 22 mm, each study at a different slice thickness.

   The refusals matter as much as the sums. A growth rate that is quietly
   wrong — px read as mm, a coronal reformat compared with an axial cut, a
   doubling time extrapolated across a zero-length interval — is worse than
   no growth rate, because it reads exactly like a right one. */
global.window = global;

/* A localStorage that works, so load() and save() can be exercised. Tests
   that touch storage clear it first. */
const store = new Map();
global.localStorage = {
  get length() { return store.size; },
  key: (i) => [...store.keys()][i],
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};

const path = require('path');
const fs = require('fs');
require(path.join(__dirname, '..', 'js', 'measure.js'));
require(path.join(__dirname, '..', 'js', 'tracker.js'));
const M = window.CTMeasure;
const K = window.CTTracker;

let fails = 0;
const check = (n, ok, x) => {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + n + (x === undefined || x === null || x === '' ? '' : '   [' + x + ']'));
  if (!ok) fails++;
};
const near = (a, b, tol) => typeof a === 'number' && isFinite(a) && Math.abs(a - b) <= tol;

/* ---- the fixture's numbers, as literals ------------------------------ */
const D1 = '20240311', D2 = '20250602', D3 = '20260920';
const V1 = 8, V2 = 14, V3 = 22;

/* Build an observation the way the app will: a measurement record, the
   result CTMeasure.evaluate() produced, the calibration's unit, and what
   study it came from. */
let mid = 100;
function observation(date, value, over) {
  const o = over || {};
  const m = {
    id: o.measurementId === undefined ? mid++ : o.measurementId,
    tool: o.tool || 'distance',
    plane: o.plane || 'axial',
    sliceIndex: o.sliceIndex === undefined ? 10 : o.sliceIndex,
    seriesUid: o.seriesUid || ('series-' + date),
  };
  let raw = { distance: value };
  if (m.tool === 'ellipse' || m.tool === 'circle') raw = { radiusX: value / 2, radiusY: value / 4 };
  if (m.tool === 'rect') raw = { width: value, height: value / 2 };
  const r = K.observationFrom(m, { raw: raw }, o.unit || 'mm', {
    studyUid: o.studyUid || ('study-' + date),
    studyDate: date,
    seriesDescription: o.seriesDescription || 'AX PORTAL VENOUS',
  });
  if (!r.ok) throw new Error('test fixture built a bad observation: ' + r.why);
  return r.observation;
}

/** A lesion holding the given observations, in the order given. */
function lesionOf(name, list) {
  let lesions = K.addLesion(K.empty(), name).lesions;
  const id = lesions[0].id;
  list.forEach((o) => {
    const r = K.addObservation(lesions, id, o);
    if (!r.ok) throw new Error('test fixture could not add an observation: ' + r.why);
    lesions = r.lesions;
  });
  return lesions[0];
}

/* =================================================================== */
console.log('\n1. Study dates and the intervals between them');
check('a DICOM date parses', K.parseDate(D1) === Date.UTC(2024, 2, 11), K.parseDate(D1));
check('an ISO date parses the same', K.parseDate('2024-03-11') === K.parseDate(D1));
check('a DICOM date displays as ISO', K.formatDate(D1) === '2024-03-11', K.formatDate(D1));
check('an impossible date is refused', K.parseDate('20250230') === null, K.parseDate('20250230'));
check('a missing date is refused', K.parseDate(null) === null);
check('a missing date displays as "no date"', K.formatDate(undefined) === 'no date',
  K.formatDate(undefined));
/* 2024-03-11 -> 2025-03-11 is 365 days (29 Feb 2024 falls before 11 March);
   11 March -> 2 June is 31+30+31-9 = 83. */
check('2024-03-11 to 2025-06-02 is 365 + 83 = 448 days',
  K.daysBetween(D1, D2) === 448, K.daysBetween(D1, D2));
/* 2025-06-02 -> 2026-06-02 is 365; 2 June -> 20 Sept is 30+31+31+18 = 110. */
check('2025-06-02 to 2026-09-20 is 365 + 110 = 475 days',
  K.daysBetween(D2, D3) === 475, K.daysBetween(D2, D3));
check('and the two steps sum to the whole interval, 923 days',
  K.daysBetween(D1, D3) === 448 + 475 && K.daysBetween(D1, D3) === 923,
  K.daysBetween(D1, D3));
check('the interval agrees with a UTC-millisecond count',
  K.daysBetween(D1, D3) === (Date.UTC(2026, 8, 20) - Date.UTC(2024, 2, 11)) / 86400000);
check('an interval with no second date is null', K.daysBetween(D1, '') === null);

/* =================================================================== */
console.log('\n2. The 8 -> 14 -> 22 mm sequence');
const grow = lesionOf('RLL nodule',
  [observation(D1, V1), observation(D2, V2), observation(D3, V3)]);
const g = K.summarise(grow);
check('three observations', g.count === 3, g.count);
check('one unit, mm', g.unit === 'mm' && g.units.length === 1, g.units.join());
check('comparable', g.comparable === true, (g.blocked[0] || {}).what);
check('nothing is flagged — one tool, one plane, three dates',
  g.flags.length === 0, g.flags.map(f => f.what).join(' | '));
check('two consecutive steps', g.steps.length === 2, g.steps.length);

/* Step 1: 14 - 8 = +6 mm; 6/8 = 0.75 = +75.0%. */
check('step 1 absolute: 14 - 8 = +6 mm', g.steps[0].absolute === 6, g.steps[0].absolute);
check('step 1 percent: 6/8 = +75.0%', near(g.steps[0].percent, 75, 1e-12), g.steps[0].percent);
check('step 1 interval is 448 days', g.steps[0].days === 448, g.steps[0].days);

/* Step 2: 22 - 14 = +8 mm; 8/14 = 0.571428... = +57.142857...%. */
check('step 2 absolute: 22 - 14 = +8 mm', g.steps[1].absolute === 8, g.steps[1].absolute);
check('step 2 percent: 8/14 = +57.142857%',
  near(g.steps[1].percent, (8 / 14) * 100, 1e-12), g.steps[1].percent);
check('step 2 percent is not 57.0 or 57.5 — the sum is exact, not rounded',
  near(g.steps[1].percent, 57.142857142857146, 1e-9), g.steps[1].percent);
check('step 2 interval is 475 days', g.steps[1].days === 475, g.steps[1].days);

/* Total: 22 - 8 = +14 mm; 14/8 = 1.75 = +175.0%. */
check('total absolute: 22 - 8 = +14 mm', g.total.absolute === 14, g.total.absolute);
check('total percent: 14/8 = +175.0%', near(g.total.percent, 175, 1e-12), g.total.percent);
check('total interval is 923 days', g.total.days === 923, g.total.days);
check('the total is first-to-last, not a sum of the step percentages',
  Math.abs(g.total.percent - (75 + (8 / 14) * 100)) > 40, g.total.percent);
check('the total runs from the first value to the last',
  g.total.from.value === V1 && g.total.to.value === V3,
  g.total.from.value + ' -> ' + g.total.to.value);

/* A lesion that shrinks, so the signs are checked in both directions. */
const shrink = lesionOf('Treated node', [observation(D1, 20), observation(D2, 12)]);
const sh = K.summarise(shrink);
check('shrinking: 12 - 20 = -8 mm', sh.steps[0].absolute === -8, sh.steps[0].absolute);
check('shrinking: -8/20 = -40.0%', near(sh.steps[0].percent, -40, 1e-12), sh.steps[0].percent);

/* A zero baseline has no percentage. Infinity is not a percentage. */
const zeroBase = K.change(0, 5);
check('a zero baseline gives an absolute change', zeroBase.absolute === 5, zeroBase.absolute);
check('but no percentage', zeroBase.percent === null, zeroBase.percent);
check('and says why', /no baseline/i.test(zeroBase.why), zeroBase.why);

/* =================================================================== */
console.log('\n3. Doubling time');
/* Td = t · ln2 / ln(v1/v0). First to last: 923 · ln2 / ln(22/8). */
const expectedWhole = (923 * Math.LN2) / Math.log(22 / 8);
check('8 -> 22 mm over 923 days: Td = 923·ln2/ln(2.75)',
  near(g.doubling.days, expectedWhole, 1e-9), g.doubling.days);
check('which is 632 days', Math.round(g.doubling.days) === 632,
  Math.round(g.doubling.days));
check('and it is computed', g.doubling.ok === true, g.doubling.why);
check('and it states the assumption everywhere it appears',
  /exponential growth/.test(g.doubling.assumption), g.doubling.assumption);

/* Step 1 on its own: 448 · ln2 / ln(14/8). */
const expectedStep1 = (448 * Math.LN2) / Math.log(14 / 8);
check('8 -> 14 mm over 448 days: Td = 448·ln2/ln(1.75)',
  near(g.steps[0].doubling.days, expectedStep1, 1e-9), g.steps[0].doubling.days);
check('which is 555 days', Math.round(g.steps[0].doubling.days) === 555,
  Math.round(g.steps[0].doubling.days));

/* A value that exactly doubles must give back the interval itself. */
const exact = K.doublingTime(10, 20, 100);
check('10 -> 20 mm over 100 days is a doubling time of exactly 100 days',
  exact.ok && near(exact.days, 100, 1e-12), exact.days);

/* The four refusals. */
const zeroInterval = K.doublingTime(8, 22, 0);
check('a zero-day interval is refused', zeroInterval.ok === false);
check('and says there is no interval to double over',
  /same date/i.test(zeroInterval.why) && /no interval/i.test(zeroInterval.why),
  zeroInterval.why);
const backwards = K.doublingTime(8, 22, -5);
check('a negative interval is refused', backwards.ok === false);
check('and says the measurements are out of order',
  /out of order/i.test(backwards.why), backwards.why);
const shrinking = K.doublingTime(22, 8, 923);
check('a shrinking lesion is refused', shrinking.ok === false);
check('and says a doubling time describes growth',
  /shrinking/i.test(shrinking.why), shrinking.why);
const unchanged = K.doublingTime(14, 14, 400);
check('an unchanged lesion is refused', unchanged.ok === false, unchanged.why);
const zeroFrom = K.doublingTime(0, 14, 400);
check('a zero earlier value is refused', zeroFrom.ok === false);
check('and says it needs two values above zero',
  /greater than zero/i.test(zeroFrom.why), zeroFrom.why);
const zeroTo = K.doublingTime(14, 0, 400);
check('a zero later value is refused', zeroTo.ok === false, zeroTo.why);
check('every refusal still carries the assumption, so it is never implied',
  [zeroInterval, shrinking, zeroFrom].every(r => /exponential growth/.test(r.assumption)));
check('a refusal reports no number at all',
  [zeroInterval, backwards, shrinking, unchanged, zeroFrom, zeroTo]
    .every(r => r.days === null));

/* Same study date inside a real lesion: no rate across a zero interval. */
const sameDay = lesionOf('Same-day pair', [observation(D1, 8), observation(D1, 9)]);
const sd = K.summarise(sameDay);
check('two observations on one date still compute a difference',
  sd.steps[0].absolute === 1, sd.steps[0].absolute);
check('but no doubling time', sd.steps[0].doubling.ok === false, sd.steps[0].doubling.why);
check('and the summary notes the shared date',
  sd.flags.some(f => /share a date/i.test(f.what)), sd.flags.map(f => f.what).join(' | '));

/* =================================================================== */
console.log('\n4. Observations come back in date order, not insertion order');
const jumbled = lesionOf('Out of order',
  [observation(D3, V3), observation(D1, V1), observation(D2, V2)]);
const j = K.summarise(jumbled);
check('sorted oldest first',
  j.observations.map(o => o.value).join(',') === [V1, V2, V3].join(','),
  j.observations.map(o => K.formatDate(o.studyDate) + '=' + o.value).join(' '));
check('so the growth reads forwards, not backwards',
  j.total.absolute === 14 && j.steps[0].absolute === 6 && j.steps[1].absolute === 8,
  j.total.absolute);
check('and the summary matches the in-order lesion exactly',
  JSON.stringify(j.steps.map(s => [s.absolute, s.percent, s.days])) ===
  JSON.stringify(g.steps.map(s => [s.absolute, s.percent, s.days])));
/* An undated observation cannot be placed in the sequence. */
const undated = lesionOf('One undated',
  [observation(D3, V3), observation(D1, V1), (() => {
    const o = observation(D2, 99);
    o.studyDate = null;
    return o;
  })()]);
const u = K.summarise(undated);
check('an undated observation sorts last rather than being guessed at',
  u.observations[2].value === 99, u.observations.map(o => o.value).join(','));
check('and is flagged', u.flags.some(f => /no usable study date/i.test(f.what)),
  u.flags.map(f => f.what).join(' | '));
check('its interval is null, not zero',
  u.steps[1].days === null, u.steps[1].days);
check('and no doubling time is extrapolated across it',
  u.steps[1].doubling.ok === false, u.steps[1].doubling.why);

/* =================================================================== */
console.log('\n5. Mixed units refuse to be compared');
const mixedUnits = lesionOf('Mixed units',
  [observation(D1, 8), observation(D2, 14, { unit: 'px' })]);
const mu = K.summarise(mixedUnits);
check('both units are recorded', mu.units.sort().join(',') === 'mm,px', mu.units.join());
check('no shared unit is claimed', mu.unit === null, mu.unit);
check('the comparison is refused', mu.comparable === false);
check('there are no steps', mu.steps.length === 0, mu.steps.length);
check('there is no total', mu.total === null);
check('there is no doubling time', mu.doubling === null);
check('and it says why, naming both units',
  mu.blocked.some(b => /mixed units/i.test(b.what) && /mm/.test(b.what) && /px/.test(b.what)),
  mu.blocked.map(b => b.what).join(' | '));
check('and explains that px means the scale is unknown, not a smaller millimetre',
  mu.blocked.some(b => /Pixel Spacing/.test(b.detail) && /invent a size/.test(b.detail)),
  (mu.blocked[0] || {}).detail);
/* 14 px is not 14 mm, and 8 -> 14 must not appear anywhere in the text. */
const muText = K.format([], [mixedUnits]);
check('the text table refuses too, and prints no change',
  !/\+6\.0/.test(muText) && !/\+75\.0%/.test(muText) && /No change computed/.test(muText),
  muText.split('\n').filter(l => /No change/.test(l)).join(' '));

/* A lesion entirely in px is arithmetic, but says it is uncalibrated. */
const allPx = lesionOf('Uncalibrated',
  [observation(D1, 8, { unit: 'px' }), observation(D2, 14, { unit: 'px' })]);
const px = K.summarise(allPx);
check('all-px compares, because the unit is consistent', px.comparable === true);
check('but is flagged as uncalibrated',
  px.flags.some(f => f.level === 'warn' && /pixels/i.test(f.what)),
  px.flags.map(f => f.what).join(' | '));
check('and the flag says these are not millimetres',
  px.flags.some(f => /none of these numbers is a size in millimetres/.test(f.detail)),
  (px.flags[0] || {}).detail);

/* =================================================================== */
console.log('\n6. Mixed planes and mixed tools are flagged');
const mixedPlane = lesionOf('Axial then coronal',
  [observation(D1, 8), observation(D2, 14, { plane: 'coronal' })]);
const mp = K.summarise(mixedPlane);
check('both planes are recorded', mp.planes.sort().join(',') === 'axial,coronal',
  mp.planes.join());
check('the change is still computed', mp.comparable === true && mp.steps[0].absolute === 6,
  mp.steps[0].absolute);
check('but the plane difference is flagged',
  mp.flags.some(f => f.level === 'warn' && /different planes/i.test(f.what)),
  mp.flags.map(f => f.what).join(' | '));
check('and the step says it crossed planes', mp.steps[0].samePlane === false);
check('the flag names the reformat problem, not just the difference',
  mp.flags.some(f => /slice thickness/.test(f.detail) && /plane rather than the lesion/.test(f.detail)),
  (mp.flags[0] || {}).detail);

const mixedTool = lesionOf('Distance then ellipse',
  [observation(D1, 8), observation(D2, 14, { tool: 'ellipse' })]);
const mt = K.summarise(mixedTool);
check('both quantities are recorded, by name',
  mt.quantities.join(' / ') === 'point-to-point distance / ellipse major axis',
  mt.quantities.join(' / '));
check('the ellipse records its major axis, 2 x the larger radius',
  mt.observations[1].value === 14, mt.observations[1].value);
check('the change is still computed', mt.comparable === true && mt.steps[0].absolute === 6);
check('but the tool difference is flagged',
  mt.flags.some(f => f.level === 'warn' && /different tools/i.test(f.what)),
  mt.flags.map(f => f.what).join(' | '));
check('and says they are different quantities, not one measured twice',
  mt.flags.some(f => /different quantities/.test(f.detail)));
check('and the step says the tool changed', mt.steps[0].sameTool === false);
check('a single-tool lesion flags nothing', g.flags.length === 0);

/* What cannot be followed at all, and why. */
const angle = K.quantityFrom({ tool: 'angle' }, { raw: { angle: 30 } }, 'mm');
check('an angle cannot be followed as a lesion size', angle.ok === false);
check('and the refusal says what to do instead',
  /distance tool/.test(angle.why) && /ellipse/.test(angle.why), angle.why);
const probe = K.quantityFrom({ tool: 'point' }, { raw: { value: 180 } }, 'mm');
check('an HU probe cannot be followed either', probe.ok === false, probe.why);
const polygon = K.quantityFrom({ tool: 'polygon' }, { raw: { area: 50 } }, 'mm');
check('nor a polygon ROI, which has no single long axis', polygon.ok === false, polygon.why);
const noSlab = K.quantityFrom({ tool: 'distance' }, null, 'mm');
check('a measurement with no current value is refused', noSlab.ok === false);
check('and says its cut is not on screen', /not on screen/.test(noSlab.why), noSlab.why);
const noUnit = K.quantityFrom({ tool: 'distance' }, { raw: { distance: 8 } }, '');
check('a measurement with no unit is refused', noUnit.ok === false, noUnit.why);

/* The value comes out of the measurement engine, not out of its label. */
const W = 64, H = 64;
const slab = { data: new Int16Array(W * H), width: W, height: H, spacingX: 0.5, spacingY: 2.0 };
const cal = M.calibrationOf(slab, 'PixelSpacing');
const dist = M.createMeasurement(M.TOOLS.distance, 'axial', 12, [{ x: 0, y: 0 }, { x: 16, y: 0 }]);
dist.seriesUid = 'series-real';
const res = M.evaluate(dist, slab, cal);
const real = K.observationFrom(dist, res, cal.unit, { studyUid: 'study-real', studyDate: D1 });
check('a real measurement becomes an observation',
  real.ok === true && real.observation.unit === 'mm', real.why);
check('16 px at 0.5 mm/px is 8.0 mm, taken from raw and not parsed from "8.0 mm"',
  real.observation.value === 8, real.observation.value);
check('and it keeps the measurement id so it can be found again',
  real.observation.measurementId === dist.id, real.observation.measurementId);
/* With no provenance for the spacing, js/measure.js still scales by it but
   refuses to call the result millimetres. The tracker takes the unit it is
   given and records px — which is exactly what makes such a measurement
   incomparable with a calibrated one, below. */
const rawCal = M.calibrationOf(slab, null);
const rawRes = M.evaluate(dist, slab, rawCal);
const rawObs = K.observationFrom(dist, rawRes, rawCal.unit, { studyUid: 's', studyDate: D1 });
check('an uncalibrated series records px, never mm',
  rawObs.ok && rawObs.observation.unit === 'px',
  rawObs.observation.value + ' ' + rawObs.observation.unit);
check('and such an observation cannot be compared with the calibrated one',
  K.summarise(lesionOf('Mixed from real measurements',
    [real.observation, Object.assign({}, rawObs.observation,
      { studyDate: D2, seriesUid: 'series-uncalibrated' })]
  )).comparable === false);

/* =================================================================== */
console.log('\n7. The list: add, rename, remove, delete');
let lesions = K.empty();
check('a patient starts with nothing', lesions.length === 0);
const added = K.addLesion(lesions, '  RLL nodule  ');
check('a lesion can be added', added.ok === true, added.why);
check('and its name is trimmed', added.lesions[0].name === 'RLL nodule',
  JSON.stringify(added.lesions[0].name));
lesions = added.lesions;
check('an unnamed lesion is refused', K.addLesion(lesions, '   ').ok === false,
  K.addLesion(lesions, '  ').why);
const lid = lesions[0].id;
const o1 = observation(D1, V1);
const withOne = K.addObservation(lesions, lid, o1);
check('an observation can be added', withOne.ok === true, withOne.why);
check('adding it does not mutate the list it was given',
  lesions[0].observations.length === 0, lesions[0].observations.length);
lesions = withOne.lesions;
check('the same measurement cannot be added twice',
  K.addObservation(lesions, lid, o1).ok === false,
  K.addObservation(lesions, lid, o1).why);
const renamed = K.renameLesion(lesions, lid, 'RLL nodule, posterior');
check('a lesion can be renamed', renamed.ok && renamed.lesions[0].name === 'RLL nodule, posterior',
  renamed.lesions[0].name);
check('renaming keeps the observations', renamed.lesions[0].observations.length === 1);
check('renaming to nothing is refused', K.renameLesion(lesions, lid, ' ').ok === false);
check('renaming a lesion that is not there is refused',
  K.renameLesion(lesions, 999999, 'x').ok === false);
const dropped = K.removeObservation(lesions, lid, o1.id);
check('an observation can be removed', dropped.ok && dropped.lesions[0].observations.length === 0);
check('removing one that is not there is refused',
  K.removeObservation(lesions, lid, 999999).ok === false,
  K.removeObservation(lesions, lid, 999999).why);
const gone = K.deleteLesion(lesions, lid);
check('a lesion can be deleted', gone.ok && gone.lesions.length === 0);
check('deleting one that is not there is refused', K.deleteLesion(lesions, 999999).ok === false);
check('an over-long name is cut to the stated cap, not refused',
  K.addLesion(K.empty(), 'x'.repeat(400)).lesions[0].name.length === K.MAX_NAME,
  K.addLesion(K.empty(), 'x'.repeat(400)).lesions[0].name.length);
check('a name cannot smuggle a newline into the report table',
  K.addLesion(K.empty(), 'a\nb').lesions[0].name === 'a b',
  JSON.stringify(K.addLesion(K.empty(), 'a\nb').lesions[0].name));

/* =================================================================== */
console.log('\n8. Storage, keyed per patient');
store.clear();
const PKEY = 'id:FUP001';
check('the key is the patient, under the project prefix',
  K.storeKey(PKEY) === 'ctconsole.lesion.id:FUP001', K.storeKey(PKEY));
check('a patient with nothing stored loads as empty', K.load(PKEY).length === 0);
check('saving without a patient key is refused', K.save('', [grow]) === false);
check('loading without a patient key is empty', K.load(null).length === 0);
check('saving works', K.save(PKEY, [grow]) === true);
check('and the patient is listed', K.list().join() === PKEY, K.list().join());
const back = K.load(PKEY);
check('one lesion comes back', back.length === 1, back.length);
check('with its name', back[0].name === 'RLL nodule', back[0].name);
check('and all three observations', back[0].observations.length === 3,
  back[0].observations.length);
const bg = K.summarise(back[0]);
check('and the arithmetic is unchanged by the round trip',
  bg.total.absolute === 14 && near(bg.total.percent, 175, 1e-12) && bg.total.days === 923,
  bg.total.absolute + ' / ' + bg.total.days);
check('saving an empty list clears the record',
  K.save(PKEY, []) === true && K.load(PKEY).length === 0 && K.list().length === 0);

/* Two patients must never share a list. The prefix on the key is what
   keeps a patient *named* 12345 apart from one whose *ID* is 12345. */
K.save('id:12345', [lesionOf('By ID', [observation(D1, 8)])]);
K.save('name:12345', [lesionOf('By name', [observation(D1, 30)])]);
check('a patient id and a patient name that read the same are separate records',
  K.load('id:12345')[0].name === 'By ID' && K.load('name:12345')[0].name === 'By name',
  K.load('id:12345')[0].name + ' / ' + K.load('name:12345')[0].name);
store.clear();

console.log('\n   a hand-edited or corrupt record loads as empty, not half-restored');
const corrupt = [
  ['not JSON at all', '{"version":1,'],
  ['a JSON array where an object belongs', '[1,2,3]'],
  ['null', 'null'],
  ['no version', '{"lesions":[]}'],
  ['a version this build does not know', '{"version":99,"lesions":[{"id":1,"name":"x","observations":[]}]}'],
  ['lesions that are not an array', '{"version":1,"lesions":"nope"}'],
  ['a string', '"hello"'],
];
corrupt.forEach(([what, raw]) => {
  store.clear();
  store.set(K.storeKey(PKEY), raw);
  const got = K.load(PKEY);
  check('  ' + what + ' loads as empty', Array.isArray(got) && got.length === 0,
    JSON.stringify(got).slice(0, 60));
});

console.log('\n   junk entries are dropped and the good ones kept');
store.clear();
const good = K.serialise(grow).observations;
store.set(K.storeKey(PKEY), JSON.stringify({
  version: 1,
  lesions: [
    /* A lesion with no name cannot be told from any other: dropped whole. */
    { id: 7, name: '', observations: [good[0]] },
    /* No id: dropped whole. */
    { name: 'No id', observations: [good[0]] },
    /* Observations that are not an array: dropped whole. */
    { id: 8, name: 'Bad list', observations: 'nope' },
    null,
    'a string',
    /* The good one, with junk mixed into its observation list. */
    {
      id: 9,
      name: 'RLL nodule',
      created: '2024-03-11T00:00:00.000Z',
      observations: [
        good[0],
        null,
        { value: 'fourteen', tool: 'distance', plane: 'axial', unit: 'mm', studyUid: 's' },
        Object.assign({}, good[1], { unit: {} }),
        Object.assign({}, good[1], { plane: 'vr' }),
        Object.assign({}, good[1], { tool: 'constructor' }),
        Object.assign({}, good[1], { studyUid: '' }),
        good[1],
        42,
        good[2],
      ],
    },
  ],
}));
const salvaged = K.load(PKEY);
check('only the lesion this build understands is restored', salvaged.length === 1,
  salvaged.map(l => l.name).join(' | '));
check('and it is the right one', salvaged[0].name === 'RLL nodule', salvaged[0].name);
check('its three good observations are kept', salvaged[0].observations.length === 3,
  salvaged[0].observations.length);
check('and they are the right three, with the right values',
  salvaged[0].observations.map(o => o.value).sort((a, b) => a - b).join(',') === '8,14,22',
  salvaged[0].observations.map(o => o.value).join(','));
const sg = K.summarise(salvaged[0]);
check('so the growth table is the same one, not a shorter one that still adds up',
  sg.count === 3 && sg.total.absolute === 14 && sg.total.days === 923,
  sg.count + ' obs, ' + sg.total.absolute);
check('a tool name that is a property of every object is not a tool',
  salvaged[0].observations.every(o => o.tool === 'distance'),
  salvaged[0].observations.map(o => o.tool).join(','));
/* A stored quantity is re-derived from the tool, never trusted. */
store.clear();
store.set(K.storeKey(PKEY), JSON.stringify({
  version: 1,
  lesions: [{ id: 1, name: 'Relabelled', observations:
    [Object.assign({}, good[0], { quantity: 'ellipse major axis' })] }],
}));
check('a record that mislabels what its number is gets the label its tool implies',
  K.load(PKEY)[0].observations[0].quantity === 'point-to-point distance',
  K.load(PKEY)[0].observations[0].quantity);
store.clear();

/* =================================================================== */
console.log('\n9. The text table');
const header = [['Patient', 'ROY, ANITA'], ['Patient ID', 'FUP001']];
const text = K.format(header, [grow]);
check('carries the header', /^Patient: ROY, ANITA$/m.test(text));
check('names the lesion', /LESION — RLL NODULE/.test(text));
check('says what was measured, and on which plane',
  /point-to-point distance · axial · in mm/.test(text),
  text.split('\n').find(l => /point-to-point/.test(l)));
['2024-03-11', '2025-06-02', '2026-09-20'].forEach((d) => {
  check('has the date ' + d, text.indexOf(d) >= 0);
});
['8.0 mm', '14.0 mm', '22.0 mm'].forEach((v) => {
  check('has the value ' + v, text.indexOf(v) >= 0);
});
check('has each step change, signed', /\+6\.0 mm/.test(text) && /\+8\.0 mm/.test(text));
check('has each step percentage', /\+75\.0%/.test(text) && /\+57\.1%/.test(text));
check('has each interval in days', /448 days/.test(text) && /475 days/.test(text));
check('has the total', /Total: \+14\.0 mm \(\+175\.0%\)/.test(text),
  text.split('\n').find(l => /Total:/.test(l)));
check('over the whole interval', /over 923 days/.test(text));
check('has the doubling time', /Doubling time, first to last: 632 days/.test(text),
  text.split('\n').find(l => /Doubling/.test(l)));
check('which states the exponential assumption on the same line',
  /632 days — assumes exponential growth/.test(text),
  text.split('\n').find(l => /Doubling/.test(l)));
check('and says the lesion was never matched anatomically',
  /matched anatomy between studies/.test(text),
  text.split('\n').find(l => /matched anatomy/.test(l)));
check('the columns line up — every data row is the same width',
  (() => {
    const rows = text.split('\n').filter(l => /^\s{2}\d{4}-\d{2}-\d{2}/.test(l));
    return rows.length === 3 && rows.every(r => r.length === rows[0].length);
  })(),
  text.split('\n').filter(l => /^\s{2}\d{4}/.test(l)).map(r => r.length).join(','));
check('ends with exactly one newline',
  text.slice(-1) === '\n' && text.slice(-2) !== '\n\n');
check('has no trailing whitespace on any line',
  !/[ \t]+$/m.test(text), (text.split('\n').find(l => /[ \t]+$/.test(l)) || '').length);
/* A shrinking lesion prints a minus, and no doubling time. */
const shText = K.format([], [shrink]);
check('a shrinking lesion prints a signed decrease', /−8\.0 mm/.test(shText),
  shText.split('\n').find(l => /8\.0 mm/.test(l) && /−/.test(l)));
check('and refuses a doubling time in the text, with the reason',
  /Doubling time: not computed/.test(shText) && /shrinking/.test(shText),
  shText.split('\n').find(l => /Doubling/.test(l)));
/* One observation is a size, not a change. */
const lone = K.format([], [lesionOf('Single', [observation(D1, 8)])]);
check('one observation prints the size but no change',
  /8\.0 mm/.test(lone) && /No change computed/.test(lone) && !/Total:/.test(lone),
  lone.split('\n').find(l => /No change/.test(l)));
check('an empty tracker says so', /No lesions are being followed/.test(K.format(header, [])));
/* Several lesions in one table. */
const many = K.format(header, [grow, shrink]);
check('several lesions print in one table',
  /RLL NODULE/.test(many) && /TREATED NODE/.test(many));
check('with the caveats printed once, at the end',
  many.split('HOW TO READ THIS').length === 2 &&
  many.indexOf('HOW TO READ THIS') > many.indexOf('TREATED NODE'));

/* =================================================================== */
console.log('\n10. The vocabulary this must not use');
/* Response-criteria wording carries rules this does not implement — target
   selection, short-axis measurement of nodes, confirmation intervals — so
   it must not appear in anything a reader sees. */
const FORBIDDEN = /recist|partial response|progressive disease|stable disease|complete response/i;
const everyString = [
  K.format(header, [grow, shrink, mixedUnits, mixedPlane, mixedTool, allPx, sameDay, undated]),
  K.CAVEATS.join(' '),
  [grow, shrink, mixedUnits, mixedPlane, mixedTool, allPx, sameDay, undated]
    .map(K.summarise)
    .map(s => [
      s.blocked.map(b => b.what + ' ' + b.detail).join(' '),
      s.flags.map(f => f.what + ' ' + f.detail).join(' '),
      s.caveats.join(' '),
      (s.doubling ? (s.doubling.why || '') + ' ' + s.doubling.assumption : ''),
      s.steps.map(st => (st.doubling.why || '') + ' ' + st.doubling.assumption).join(' '),
    ].join(' ')).join(' '),
  [angle, probe, polygon, noSlab, noUnit].map(r => r.why).join(' '),
  Object.keys(K.QUANTITIES).map(k => K.QUANTITIES[k]).join(' '),
].join('\n');
check('none of it appears in any text this module produces',
  !FORBIDDEN.test(everyString),
  (everyString.match(FORBIDDEN) || []).join());
/* And not in the source outside the comments either, so a later edit cannot
   reintroduce it in a string that only some lesions reach. */
const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'tracker.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
check('nor anywhere in the module outside its comments', !FORBIDDEN.test(source),
  (source.match(FORBIDDEN) || []).join());
check('the module never claims to have matched a lesion',
  !/\b(auto|automatic|detect|register|match)(ed|s)?\s+(the\s+)?lesion/i.test(everyString));

console.log(fails ? `\n${fails} FAILED` : '\nAll lesion-tracker checks passed.');
process.exit(fails ? 1 : 0);
