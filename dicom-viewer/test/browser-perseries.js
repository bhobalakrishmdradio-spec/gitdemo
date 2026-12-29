/* What a pane says, when the pane is not showing the current series.

   Every readout in this viewer used to resolve its units and its calibration
   from whichever series was "current". In a single-pane layout those are the
   same thing, which is why it survived so long. With a comparison pane open
   they are not, and the consequences were the worst this program can
   produce: an ROI on an MR prior reported "1802.4 ± 26.3 HU" — on screen and
   in the report — because the CT on the other side of the window was the
   current one. A sentence that cannot be true, about a patient.

   This suite holds the per-series rule, and the state that must not outlive
   what it describes. Two fixtures exist for it alone:

     · series-nospacing — a CT with no Pixel Spacing at all, so "mm" is a
       claim the data cannot support.
     · series-mixed     — one slice of a different matrix, which the volume
       builder excludes, so the volume is a slice shorter than the series.
       Each slice carries a disc of (100 + its own file number) HU, so the
       pixels on screen say which file is being displayed and the tag panel
       can be checked against them rather than against itself. */
const { chromium } = require('playwright');
const UI = require('./ui');
const fs = require('fs'), path = require('path');
const SP = process.env.CT_FIXTURES || path.join(__dirname, 'fixtures');
let fails = 0;
const check = (n, ok, x) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + n + (x ? '   [' + x + ']' : '')); if (!ok) fails++; };
const dcm = (dir) => fs.readdirSync(path.join(SP, dir)).filter(f => f.endsWith('.dcm'))
  .sort().map(f => path.join(SP, dir, f));

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium',
    args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
  page.on('dialog', async d => { await d.accept(); });

  /* A pane bound to a second series, with a measurement drawn on it. */
  const bindAndMeasure = (tool, pts) => page.evaluate(async (args) => {
    const C = window.__ctConsole;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    C.setLayout('1x2'); await wait(600);
    const other = C.state.seriesOrder.find(u => u !== C.state.currentSeriesUID);
    C.setCellSeries(1, other); await wait(1500);
    C.state.cells[1].plane = 'axial'; C.renderAll(); await wait(600);
    const g = C.cellGeom(1);
    const m = window.CTMeasure.createMeasurement(args.tool, 'axial',
      C.cellIndex(C.state.cells[1]), args.pts, { seriesUid: g.uid });
    C.state.measurements = [m];
    C.renderAll(); await wait(500);
    const cur = C.state.seriesMap[C.state.currentSeriesUID];
    const pane = C.state.seriesMap[g.uid];
    return {
      currentDescription: cur.description, paneDescription: pane.description,
      currentModality: cur.modality, paneModality: pane.modality,
      calibration: C.calibrationFor('axial', g.slab, g.uid),
      currentCalibration: C.calibrationFor('axial', g.slab, C.state.currentSeriesUID),
      bar: C.scaleBarFor(g) ? C.scaleBarFor(g).label : null,
      report: C.measurementLines(),
    };
  }, { tool: tool, pts: pts });

  /* =================================================================== */
  console.log('\n1. A pane with no Pixel Spacing is not reported in millimetres');
  // The viewer states what it is and is not, unprompted, the first time it is
  // opened in a browser profile — and every Playwright run is a fresh profile.
  // Declare it seen before any page script runs, so the panel does not sit over
  // the viewport intercepting the first click of every suite.
  await page.addInitScript(function () {
    try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
  });
  await page.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
  await page.setInputFiles('#fileInput', dcm('phantom').concat(dcm('series-nospacing')));
  await page.waitForFunction(() => window.__ctConsole && window.__ctConsole.state.volume,
    null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  const nospace = await bindAndMeasure('distance', [{ x: 20, y: 40 }, { x: 60, y: 40 }]);
  check('the current series is the calibrated one',
    nospace.currentCalibration.unit === 'mm', nospace.currentCalibration.unit);
  check('and the pane is bound to the uncalibrated one',
    /No pixel spacing/.test(nospace.paneDescription), nospace.paneDescription);
  /* The whole point. */
  check('the pane\'s own calibration says px, not mm',
    nospace.calibration.unit === 'px' && nospace.calibration.calibrated === false,
    JSON.stringify(nospace.calibration));
  check('the report quotes px, not a millimetre it cannot know',
    /\bpx\b/.test(nospace.report[0]) && !/\bmm\b/.test(nospace.report[0]),
    nospace.report[0]);
  /* The scale bar always knew. The two now agree, which is the fix: they
     were two copies of one rule and only one of them was right. */
  check('and the scale bar still refuses to draw on that pane',
    nospace.bar === null, String(nospace.bar));

  /* =================================================================== */
  console.log('\n2. An MR pane is not labelled HU because a CT is current');
  // The viewer states what it is and is not, unprompted, the first time it is
  // opened in a browser profile — and every Playwright run is a fresh profile.
  // Declare it seen before any page script runs, so the panel does not sit over
  // the viewport intercepting the first click of every suite.
  await page.addInitScript(function () {
    try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
  });
  await page.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
  await page.setInputFiles('#fileInput', dcm('phantom').concat(dcm('series-mr')));
  await page.waitForFunction(() => window.__ctConsole && window.__ctConsole.state.volume,
    null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const mr = await bindAndMeasure('ellipse', [{ x: 30, y: 30 }, { x: 60, y: 60 }]);
  check('a CT is current and the pane holds the MR',
    mr.currentModality === 'CT' && mr.paneModality === 'MR',
    mr.currentModality + ' / ' + mr.paneModality);
  check('the MR ROI carries no HU label, on screen or in the report',
    !/\bHU\b/.test(mr.report[0]), mr.report[0]);
  check('and it still reports a value — the units are dropped, not the number',
    /\d/.test(mr.report[0]), mr.report[0]);
  const unitPerSeries = await page.evaluate(() => {
    const C = window.__ctConsole;
    const g = C.cellGeom(1);
    return { pane: C.intensityUnit(g.uid), current: C.intensityUnit(C.state.currentSeriesUID) };
  });
  check('the unit is resolved per series: HU for the CT, nothing for the MR',
    unitPerSeries.current === 'HU' && unitPerSeries.pane === '',
    JSON.stringify(unitPerSeries));

  /* =================================================================== */
  console.log('\n3. Opening a single-image series does not wedge the viewer');
  /* calibrationFor dereferenced state.volume, which a single-image series
     leaves null. The throw happened inside the load, before the busy overlay
     came down — so the viewer froze behind a "Reconstructing volume…"
     spinner and only a reload got it back, losing the layout and the window
     with it. Opening the scout of a study you are reading is an everyday
     click. */
  // The viewer states what it is and is not, unprompted, the first time it is
  // opened in a browser profile — and every Playwright run is a fresh profile.
  // Declare it seen before any page script runs, so the panel does not sit over
  // the viewport intercepting the first click of every suite.
  await page.addInitScript(function () {
    try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
  });
  await page.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
  errors.length = 0;
  await page.setInputFiles('#fileInput', dcm('phantom').concat(dcm('series-single')));
  await page.waitForFunction(() => window.__ctConsole && window.__ctConsole.state.volume,
    null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  const wedge = await page.evaluate(async () => {
    const C = window.__ctConsole;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    C.setLayout('1x2'); await wait(600);
    /* A measurement on a cross-plane cut is what reaches the calibration. */
    C.state.cells[1].plane = 'coronal'; C.renderAll(); await wait(600);
    const g = C.cellGeom(1);
    C.state.measurements = [window.CTMeasure.createMeasurement('distance', 'coronal',
      C.cellIndex(C.state.cells[1]), [{ x: 20, y: 20 }, { x: 60, y: 40 }],
      { seriesUid: g.uid })];
    C.renderAll(); await wait(400);
    const single = C.state.seriesOrder.find(u => C.state.seriesMap[u].slices.length === 1);
    C.selectSeries(single); await wait(2000);
    return { busyHidden: document.getElementById('busy').hidden,
             status: document.getElementById('statusText').textContent,
             volume: !!C.state.volume };
  });
  check('the busy overlay came down', wedge.busyHidden === true);
  check('and it says why there is no volume',
    /single-slice/i.test(wedge.status), wedge.status);
  check('with no page error', errors.length === 0, errors.slice(0, 2).join(' | '));
  const alive = await page.evaluate(async () => {
    const C = window.__ctConsole;
    await new Promise(r => setTimeout(r, 200));
    C.setLayout('quad');
    await new Promise(r => setTimeout(r, 700));
    return C.state.cells.length;
  });
  check('and the viewer still answers — the layout changes', alive === 4, String(alive));

  /* =================================================================== */
  console.log('\n4. The tag panel names the image that is on screen');
  // The viewer states what it is and is not, unprompted, the first time it is
  // opened in a browser profile — and every Playwright run is a fresh profile.
  // Declare it seen before any page script runs, so the panel does not sit over
  // the viewport intercepting the first click of every suite.
  await page.addInitScript(function () {
    try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
  });
  await page.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
  await page.setInputFiles('#fileInput', dcm('series-mixed'));
  await page.waitForFunction(() => window.__ctConsole && window.__ctConsole.state.volume,
    null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  const tags = await page.evaluate(async () => {
    const C = window.__ctConsole;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    C.setLayout('axial'); await wait(600);
    const g = C.state.seriesMap[C.state.currentSeriesUID];
    const out = { seriesSlices: g.slices.length, volumeDepth: C.state.volume.depth, rows: [] };
    for (const idx of [0, 3, 5, 8, 10]) {
      C.setCellIndex(0, idx); await wait(320);
      const slab = C.getPlaneData('axial');
      let peak = -9999;
      for (let i = 0; i < slab.data.length; i++) if (slab.data[i] > peak) peak = slab.data[i];
      const txt = document.getElementById('metaTable').textContent;
      out.rows.push({ idx: idx, pixelHU: Math.round(peak),
                      file: (txt.match(/s0\d\d\.dcm/) || ['?'])[0] });
    }
    return out;
  });
  check('the volume really is a slice shorter than the series',
    tags.volumeDepth === tags.seriesSlices - 1,
    tags.volumeDepth + ' of ' + tags.seriesSlices);
  /* The pixels encode their own file number, so this compares the panel
     against the image rather than against the index it was built from. */
  const mismatched = tags.rows.filter(r => r.pixelHU !== 100 + Number(r.file.slice(1, 4)));
  check('every slice\'s tag panel names the file whose pixels are displayed',
    mismatched.length === 0,
    tags.rows.map(r => r.idx + ': ' + r.pixelHU + ' HU vs ' + r.file).join('  ·  '));
  check('including the slices after the excluded one',
    tags.rows.some(r => r.idx > 5) && mismatched.length === 0,
    tags.rows.filter(r => r.idx > 5).map(r => r.idx + '→' + r.file).join(', '));

  /* =================================================================== */
  console.log('\n5. State does not outlive what it describes');
  const dup = await page.evaluate(() => window.__ctConsole.state.duplicateCount);
  await page.setInputFiles('#fileInput', dcm('series-mixed'));
  await page.waitForTimeout(2500);
  const dupAgain = await page.evaluate(() => ({
    n: window.__ctConsole.state.duplicateCount,
    toast: document.getElementById('toast').textContent }));
  await page.setInputFiles('#fileInput', dcm('series-single'));
  await page.waitForTimeout(2500);
  const dupFresh = await page.evaluate(() => ({
    n: window.__ctConsole.state.duplicateCount,
    toast: document.getElementById('toast').textContent }));
  check('re-opening the same folder reports its duplicates',
    dupAgain.n === 12 && /duplicate/.test(dupAgain.toast), JSON.stringify(dupAgain));
  /* It was never reset, so the next load — which ignored nothing — still
     announced the previous load's count, and a reader told "12 duplicates
     ignored" has to work out whether 12 images are missing. */
  check('and a later load that had none says nothing about duplicates',
    dupFresh.n === 0 && !/duplicate/.test(dupFresh.toast), JSON.stringify(dupFresh));

  const lifetime = await page.evaluate(async () => {
    const C = window.__ctConsole;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    C.setLayout('axial'); await wait(600);
    /* The last load in this section was the single-image series, which has
       no volume and therefore no geometry to place a shutter in. Come back
       to a reconstructable series first. */
    const stack = C.state.seriesOrder.find(u => C.state.seriesMap[u].slices.length > 2);
    C.selectSeries(stack); await wait(1800);
    C.setShutter(0, { x: 20, y: 20 }, { x: 70, y: 70 });
    C.state.cells[0].wl = { ww: 1500, wc: -600, preset: 'lung' };
    C.renderAll(); await wait(400);
    const before = { shutter: !!C.state.cells[0].shutter, wl: !!C.state.cells[0].wl };
    const other = C.state.seriesOrder.find(u => u !== C.state.currentSeriesUID);
    C.selectSeries(other); await wait(1800);
    const afterSeries = { shutter: !!C.state.cells[0].shutter, wl: !!C.state.cells[0].wl };
    C.setShutter(0, { x: 20, y: 20 }, { x: 70, y: 70 });
    C.renderAll(); await wait(300);
    return { before: before, afterSeries: afterSeries };
  });
  check('a shutter and a per-pane window were set', lifetime.before.shutter &&
    lifetime.before.wl, JSON.stringify(lifetime.before));
  /* The rectangle was framed in the old series' plane coordinates. On a
     96×96 series a rectangle drawn on a 128×128 one blacked out 85% of the
     image, and the pane said only "shutter". */
  check('changing the current series drops the shutter',
    lifetime.afterSeries.shutter === false, JSON.stringify(lifetime.afterSeries));
  /* A per-pane window is deliberately per-pane, and it survives a series
     change on purpose. It must not survive clearing the viewer: a new
     patient's abdomen CT at a lung window is a near-black image. */
  check('but keeps the per-pane window, which is per-pane on purpose',
    lifetime.afterSeries.wl === true, JSON.stringify(lifetime.afterSeries));
  /* Cleared through the menu, because that is the only way a reader can do
     it — the handler is not reachable from outside the event wiring. */
  await UI.pickOpen(page, 'clear');
  await page.waitForTimeout(900);
  const afterClear = await page.evaluate(() => ({
    shutter: !!window.__ctConsole.state.cells[0].shutter,
    wl: !!window.__ctConsole.state.cells[0].wl,
    series: window.__ctConsole.state.seriesOrder.length,
  }));
  check('Open → Clear really cleared the viewer', afterClear.series === 0,
    JSON.stringify(afterClear));
  check('and it drops both the shutter and the per-pane window',
    afterClear.shutter === false && afterClear.wl === false,
    JSON.stringify(afterClear));

  /* =================================================================== */
  console.log('\n6. A shutter has to enclose something');
  // The viewer states what it is and is not, unprompted, the first time it is
  // opened in a browser profile — and every Playwright run is a fresh profile.
  // Declare it seen before any page script runs, so the panel does not sit over
  // the viewport intercepting the first click of every suite.
  await page.addInitScript(function () {
    try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
  });
  await page.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
  await page.setInputFiles('#fileInput', dcm('phantom'));
  await page.waitForFunction(() => window.__ctConsole && window.__ctConsole.state.volume,
    null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  const guard = await page.evaluate(async () => {
    const C = window.__ctConsole;
    await new Promise(r => setTimeout(r, 200));
    C.setLayout('axial');
    await new Promise(r => setTimeout(r, 600));
    C.clearShutters();
    /* Both corners of this drag are outside the image, so both clamp to the
       same edge: a zero-width rectangle, which blacked out 100% of the
       picture. A pane that is entirely black is not a shutter. */
    const degenerate = C.setShutter(0, { x: -40, y: 10 }, { x: -5, y: 90 });
    const tiny = C.setShutter(0, { x: 40, y: 40 }, { x: 41, y: 41 });
    const real = C.setShutter(0, { x: 30, y: 30 }, { x: 70, y: 70 });
    return { degenerate: degenerate, tiny: tiny, real: real,
             shutter: C.state.cells[0].shutter };
  });
  check('a drag that collapses to no width is refused',
    guard.degenerate === false, String(guard.degenerate));
  check('so is one a few pixels across', guard.tiny === false, String(guard.tiny));
  check('a real rectangle is accepted', guard.real === true &&
    guard.shutter.x1 - guard.shutter.x0 === 40, JSON.stringify(guard.shutter));

  /* =================================================================== */
  console.log('\n7. A file it cannot read is described in words');
  const junk = path.join(require('os').tmpdir(), 'ct-perseries-junk');
  fs.rmSync(junk, { recursive: true, force: true });
  fs.mkdirSync(junk, { recursive: true });
  /* A real DICOM cut short. The parser throws a plain { exception, dataSet }
     with no `message`, so String(err) was the literal "[object Object]" —
     which is what the status bar of this viewer showed — and the branch that
     says "truncated or corrupt", which matches the parser's own wording,
     could never fire for the commonest corruption there is. */
  fs.writeFileSync(path.join(junk, 'cut.dcm'),
    fs.readFileSync(dcm('phantom')[0]).subarray(0, 400));
  fs.writeFileSync(path.join(junk, 'notes.txt'), Buffer.from('not a DICOM file'));
  // The viewer states what it is and is not, unprompted, the first time it is
  // opened in a browser profile — and every Playwright run is a fresh profile.
  // Declare it seen before any page script runs, so the panel does not sit over
  // the viewport intercepting the first click of every suite.
  await page.addInitScript(function () {
    try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
  });
  await page.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
  await page.setInputFiles('#fileInput',
    [path.join(junk, 'cut.dcm'), path.join(junk, 'notes.txt')]);
  await page.waitForTimeout(2500);
  const why = await page.textContent('#toast');
  check('a truncated file is called truncated',
    /truncated or corrupt/.test(why), why);
  check('a foreign file is called foreign', /not a DICOM file/.test(why), why);
  check('and no JavaScript artefact reaches the status bar',
    !/\[object Object\]/.test(why) && !/\[object Object\]/.test(
      await page.textContent('#statusText')), why);
  fs.rmSync(junk, { recursive: true, force: true });

  /* =================================================================== */
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nAll per-series checks passed.');
  process.exit(fails ? 1 : 0);
})();
