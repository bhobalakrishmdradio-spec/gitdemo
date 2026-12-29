/* The toolbar at seven widths.
   This began as a probe that only printed — including the word UNREACHABLE —
   so `run.js`, which judges a suite by its exit status, counted it as a pass
   whatever it found. It prints the same table and now also asserts, because
   a check that cannot fail is worse than no check: it occupies the line in
   the summary where a failure would have gone. */
const { chromium } = require('playwright');
let fails = 0;
const check = (n, ok, x) => {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + n + (x ? '   [' + x + ']' : ''));
  if (!ok) fails++;
};
/* The documented contract: one row from 1100 px up. Below that the bar may
   wrap — but every button must still be reachable by a real cursor at every
   width, which is the failure this probe exists to catch. */
const SINGLE_ROW_FROM = 1100;
(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium',
    args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader'] });
  /* Dense around the band edges. The two windows that wrapped — 1401 to
     1465, and 1521 to 1679 — both fell between the old sample points, so
     every threshold is now sampled on each side of itself. */
  for (const w of [900, 1100, 1240, 1241, 1380, 1400, 1410, 1440, 1465, 1466,
                   1470, 1520, 1540, 1600, 1640, 1679, 1680, 1700, 1760, 1761,
                   1765, 1770, 1771, 1780, 1800, 1920, 2560]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 } });
    // The viewer states what it is and is not, unprompted, the first time it is
    // opened in a browser profile — and every Playwright run is a fresh profile.
    // Declare it seen before any page script runs: while that dialog is up its
    // backdrop covers the viewport, so the hit test below would report every
    // button unreachable at every width, masking the layout problem it exists
    // to catch.
    await p.addInitScript(function () {
      try { localStorage.setItem('ctconsole.aboutSeen', '1'); } catch (e) { /* blocked */ }
    });
    await p.goto('http://localhost:8412/index.html', { waitUntil: 'networkidle' });
    const r = await p.evaluate(() => {
      const bar = document.querySelector('.toolbar');
      const kids = [...bar.children].map(c => c.getBoundingClientRect());
      // Real wrapping shows as groups on genuinely different lines, not as
      // a pixel of difference between a select and a button.
      const lines = new Set(kids.map(k => Math.round(k.top / 12)));
      // Every toolbar button must be clickable by a real cursor.
      const unreachable = [...bar.querySelectorAll('button')].filter(btn => {
        const q = btn.getBoundingClientRect();
        if (q.width === 0) return false;
        const hit = document.elementFromPoint(q.left + q.width/2, q.top + q.height/2);
        return !(hit && (btn.contains(hit) || btn === hit));
      }).map(btn => btn.id || btn.textContent.trim());
      return { rows: lines.size, h: Math.round(bar.getBoundingClientRect().height),
               scrollW: bar.scrollWidth, clientW: bar.clientWidth, unreachable };
    });
    console.log(`${w}px  rows=${r.rows}  height=${r.h}px  scroll=${r.scrollW}/${r.clientW}` +
      (r.unreachable.length ? `  UNREACHABLE: ${r.unreachable.join(',')}` : ''));
    check(`${w}px: every toolbar button is reachable by a cursor`,
      r.unreachable.length === 0, r.unreachable.join(', '));
    if (w >= SINGLE_ROW_FROM) {
      check(`${w}px: the toolbar is a single row`, r.rows === 1 && r.h < 60,
        `rows=${r.rows} height=${r.h}px`);
    }
    await p.close();
  }
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nAll toolbar probes passed.');
  process.exit(fails ? 1 : 0);
})();
