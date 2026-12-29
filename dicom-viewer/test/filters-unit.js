/* Ground-truth checks for the 2D display filters.
 *
 * Every expected number below is computed by hand in the comment beside it.
 * A test that only checks the filter ran would pass against a kernel with
 * the wrong weights, which is the one bug that matters here: a filter that
 * is slightly wrong still looks like a filter.
 */
global.window = global;
require(require('path').join(__dirname, '..', 'js', 'filters.js'));
var F = window.CTFilters;
var fails = 0;
function check(name, ok, extra) {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   [' + extra + ']' : ''));
  if (!ok) fails++;
}
function near(a, b, tol) { return Math.abs(a - b) <= (tol === undefined ? 1e-9 : tol); }

/* A slab the way volume.extractPlane() builds one. Spacing is deliberately
   anisotropic — 0.5 mm across, 2.0 mm down — because isotropic test data
   hides every spacing bug there is, and because this module's whole claim
   about pixel space has to be visible in what it returns. */
function makeSlab(w, h, fill) {
  var data = new Float32Array(w * h);
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) data[y * w + x] = fill(x, y);
  }
  return { data: data, width: w, height: h, spacingX: 0.5, spacingY: 2.0,
           samples: 7, from: 10, to: 16 };
}
function at(slab, x, y) { return slab.data[y * slab.width + x]; }
function snapshot(slab) { return Array.prototype.slice.call(slab.data); }
function sameAs(slab, snap) {
  if (slab.data.length !== snap.length) return false;
  for (var i = 0; i < snap.length; i++) if (slab.data[i] !== snap[i]) return false;
  return true;
}
function every(slab, pred) {
  for (var y = 0; y < slab.height; y++) {
    for (var x = 0; x < slab.width; x++) if (!pred(at(slab, x, y), x, y)) return false;
  }
  return true;
}
function total(slab) {
  var s = 0;
  for (var i = 0; i < slab.data.length; i++) s += slab.data[i];
  return s;
}

/* ---- the declared kernel sums, which everything else rests on ---------- */

check('smooth sums to 1', F.kernelSum(F.FILTERS.smooth.matrix, F.FILTERS.smooth.divisor) === 1,
  F.kernelSum(F.FILTERS.smooth.matrix, F.FILTERS.smooth.divisor));
check('sharpen sums to 1', F.kernelSum(F.FILTERS.sharpen.matrix, F.FILTERS.sharpen.divisor) === 1);
check('sharpenStrong sums to 1',
  F.kernelSum(F.FILTERS.sharpenStrong.matrix, F.FILTERS.sharpenStrong.divisor) === 1);
check('laplacian sums to 0',
  F.kernelSum(F.FILTERS.laplacian.matrix, F.FILTERS.laplacian.divisor) === 0);
check('Sobel gx sums to 0', F.kernelSum(F.FILTERS.edge.matrixX, 1) === 0);
check('Sobel gy sums to 0', F.kernelSum(F.FILTERS.edge.matrixY, 1) === 0);
/* Each record's declared `sum` must match its own matrix, or the comment in
   the module and the maths in it have drifted apart. */
check('declared sums match the matrices', F.ORDER.every(function (k) {
  var d = F.FILTERS[k];
  if (d.kind === 'gradient') {
    return d.sum === F.kernelSum(d.matrixX, d.divisor) &&
           d.sum === F.kernelSum(d.matrixY, d.divisor);
  }
  return d.sum === F.kernelSum(d.matrix, d.divisor);
}));

/* ---- a uniform field survives every preserving kernel, border included -- */

var flat = makeSlab(6, 5, function () { return -1000; });
var flatSnap = snapshot(flat);
['smooth', 'sharpen', 'sharpenStrong'].forEach(function (k) {
  var out = F.apply(flat, k);
  check('uniform -1000 HU is unchanged by ' + k + ' (border included)',
    every(out, function (v) { return v === -1000; }),
    'corner ' + at(out, 0, 0) + ', centre ' + at(out, 3, 2));
});
check('uniform field gives no Sobel response',
  every(F.apply(flat, 'edge'), function (v) { return v === 0; }));
check('uniform field gives no Laplacian response',
  every(F.apply(flat, 'laplacian'), function (v) { return v === 0; }));
check('the uniform slab was not mutated', sameAs(flat, flatSnap));

/* ---- a single bright pixel on a flat field ----------------------------- */
/* 160 at (4,3) on a field of 0, two pixels clear of every border so the
   whole 3x3 footprint lands inside and nothing is lost to the clamp. */

var impulse = makeSlab(9, 7, function (x, y) { return (x === 4 && y === 3) ? 160 : 0; });
var impulseSnap = snapshot(impulse);

var sm = F.apply(impulse, 'smooth');
/* 160 * 4/16 = 40 at the centre, 160 * 2/16 = 20 orthogonally,
   160 * 1/16 = 10 diagonally, 0 everywhere else. */
check('smoothed impulse centre = 160 * 4/16 = 40', at(sm, 4, 3) === 40, at(sm, 4, 3));
check('smoothed impulse orthogonal neighbour = 160 * 2/16 = 20',
  at(sm, 3, 3) === 20 && at(sm, 5, 3) === 20 && at(sm, 4, 2) === 20 && at(sm, 4, 4) === 20,
  at(sm, 3, 3) + '/' + at(sm, 4, 2));
check('smoothed impulse diagonal neighbour = 160 * 1/16 = 10',
  at(sm, 3, 2) === 10 && at(sm, 5, 4) === 10, at(sm, 3, 2));
check('smoothing conserves total intensity (160)', near(total(sm), 160, 1e-4), total(sm));
var spread = 0;
every(sm, function (v) { if (v !== 0) spread++; return true; });
check('smoothing spreads the impulse over exactly the 3x3 footprint', spread === 9, spread);
check('outside the footprint the smoothed field is still 0',
  at(sm, 2, 3) === 0 && at(sm, 6, 3) === 0 && at(sm, 4, 1) === 0 && at(sm, 0, 0) === 0);

var sh = F.apply(impulse, 'sharpen');
/* 160 * 5 = 800 at the centre; each orthogonal neighbour 160 * -1 = -160,
   which is below the flat field it sits in. */
check('sharpened impulse centre = 160 * 5 = 800', at(sh, 4, 3) === 800, at(sh, 4, 3));
check('sharpened centre is higher than the input', at(sh, 4, 3) > at(impulse, 4, 3));
check('sharpened surround = -160, below the input there',
  at(sh, 3, 3) === -160 && at(sh, 5, 3) === -160 &&
  at(sh, 4, 2) === -160 && at(sh, 4, 4) === -160 &&
  at(sh, 3, 3) < at(impulse, 3, 3), at(sh, 3, 3));
check('sharpen leaves the diagonals of a 4-neighbour Laplacian alone',
  at(sh, 3, 2) === 0, at(sh, 3, 2));

var shs = F.apply(impulse, 'sharpenStrong');
/* 160 * 9 = 1440 at the centre, 160 * -1 = -160 at all eight neighbours. */
check('strong sharpened centre = 160 * 9 = 1440', at(shs, 4, 3) === 1440, at(shs, 4, 3));
check('strong sharpen darkens the diagonals too', at(shs, 3, 2) === -160, at(shs, 3, 2));

check('the impulse slab was not mutated', sameAs(impulse, impulseSnap));

/* ---- a straight step edge ---------------------------------------------- */
/* 0 for x < 5, 100 for x >= 5: a vertical step between columns 4 and 5. */

var step = makeSlab(10, 6, function (x) { return x < 5 ? 0 : 100; });
var stepSnap = snapshot(step);

var ed = F.apply(step, 'edge');
/* Sobel gx at x = 4 reads column 5 (100) against column 3 (0) with weights
   summing to 4 on each side: 4 * 100 - 4 * 0 = 400. gy is 0 because every
   row is identical, so the magnitude is exactly 400. x = 5 reads column 6
   (100) against column 4 (0): the same 400. Every other column reads two
   equal columns, so 0. The clamp makes that true on the top and bottom
   rows too. */
check('Sobel at the step = 4 * (100 - 0) = 400, on every row',
  every(ed, function (v, x) { return (x === 4 || x === 5) ? v === 400 : true; }),
  at(ed, 4, 0) + ' / ' + at(ed, 5, 3));
check('Sobel is exactly 0 in both flat regions',
  every(ed, function (v, x) { return (x === 4 || x === 5) ? true : v === 0; }));
check('Sobel peaks only at the step', every(ed, function (v) { return v <= 400; }));

var lap = F.apply(step, 'laplacian');
/* At (4,y): neighbours 0 (left), 100 (right), 0, 0, centre 0 -> +100.
   At (5,y): neighbours 0 (left), 100 (right), 100, 100, centre 100
   -> 300 - 400 = -100. The two sides of the step, with the zero crossing
   between them. */
check('Laplacian = +100 on the low side of the step',
  every(lap, function (v, x) { return x === 4 ? v === 100 : true; }), at(lap, 4, 2));
check('Laplacian = -100 on the high side of the step',
  every(lap, function (v, x) { return x === 5 ? v === -100 : true; }), at(lap, 5, 2));
check('Laplacian is 0 away from the step',
  every(lap, function (v, x) { return (x === 4 || x === 5) ? true : v === 0; }));

check('the step slab was not mutated', sameAs(step, stepSnap));

/* ---- the documented edge convention: clamp, not zero padding ------------ */
/* Column 0 is 80, everything else 0. Smoothing at (0,y) replicates column
   0 into the off-image column, so the left and centre columns both read
   80 with weights 4 and 8: (80*4 + 80*8 + 0*4)/16 = 960/16 = 60.
   Zero padding would have given (80*8)/16 = 40, so this number tells the
   two conventions apart. */

var rim = makeSlab(5, 4, function (x) { return x === 0 ? 80 : 0; });
var rsm = F.apply(rim, 'smooth');
check('clamped border: smoothed (0,y) = 60, not the 40 zero padding gives',
  at(rsm, 0, 1) === 60 && at(rsm, 0, 2) === 60, at(rsm, 0, 1));
check('clamped corner: smoothed (0,0) = 60 as well',
  at(rsm, 0, 0) === 60 && at(rsm, 0, 3) === 60, at(rsm, 0, 0));
check('one pixel in = (80*4)/16 = 20', at(rsm, 1, 1) === 20, at(rsm, 1, 1));
check('two pixels in the column is no longer felt', at(rsm, 2, 1) === 0, at(rsm, 2, 1));

/* ---- names that are not filters ---------------------------------------- */

check("has('smooth') is true", F.has('smooth') === true);
check("has('constructor') is false", F.has('constructor') === false);
check("has('__proto__') is false", F.has('__proto__') === false);
check("has('toString') is false", F.has('toString') === false);
check('has(undefined) is false', F.has(undefined) === false);
check("label('constructor') falls back to Original", F.label('constructor') === 'Original');
/* The documented choice: an unknown name is "no filter", and apply returns
   the input object itself rather than throwing or inventing a slab. */
check("apply(slab, 'nonsense') returns the input object itself",
  F.apply(flat, 'nonsense') === flat);
check("apply(slab, 'constructor') returns the input object itself",
  F.apply(flat, 'constructor') === flat);
check("apply(slab, 'none') returns the input object itself",
  F.apply(flat, 'none') === flat);
check('an unfiltered slab is not marked filtered', F.isFiltered(flat) === false);

/* ---- the marking that keeps a filtered slab out of the report ----------- */

check('a filtered slab is marked', F.isFiltered(sm) === true && sm.filter === 'smooth' &&
  sm.filterLabel === 'Smooth', sm.filter);
check('filterOf names the kernel', F.filterOf(sm) === 'smooth' && F.filterOf(flat) === null);
check('a filtered slab is a different object from its input', sm !== impulse);
check('the marking is sticky: "none" over a filtered slab stays filtered',
  F.isFiltered(F.apply(sm, 'none')) === true);
check('isActive distinguishes a kernel from no filter',
  F.isActive('smooth') === true && F.isActive('none') === false &&
  F.isActive('nonsense') === false);
check('every filter carries a caveat or a note for the UI',
  F.list().every(function (d) { return typeof d.note === 'string' && d.note.length > 10; }));

/* ---- anisotropic geometry is carried through untouched ------------------ */

check('spacing survives the filter unchanged',
  sm.spacingX === 0.5 && sm.spacingY === 2.0, sm.spacingX + ' x ' + sm.spacingY);
check('width, height and samples survive the filter unchanged',
  sm.width === impulse.width && sm.height === impulse.height && sm.samples === 7,
  sm.width + 'x' + sm.height + ' n=' + sm.samples);
check('the slab bounds from the volume module survive too',
  sm.from === 10 && sm.to === 16, sm.from + '..' + sm.to);
check('the filtered data is its own array, not the input one',
  sm.data !== impulse.data && sm.data.length === impulse.data.length);

/* A 1-pixel-wide slab is all border: every sample clamps to the one column,
   so a preserving kernel must return it unchanged rather than run off the
   end of the array. */
var sliver = makeSlab(1, 4, function (x, y) { return 10 * y; });
var slsm = F.apply(sliver, 'smooth');
/* (10*0 * 4 + 10*0 * 8 ... ) — at (0,1) the rows are 0, 10, 20 and each row
   is replicated across three columns: (0*4 + 10*8 + 20*4)/16 = 160/16 = 10. */
check('a one-pixel-wide slab is handled by the clamp', at(slsm, 0, 1) === 10, at(slsm, 0, 1));
check('a one-pixel-wide slab keeps its shape',
  slsm.width === 1 && slsm.height === 4);

console.log(fails ? '\n' + fails + ' check(s) failed'
                  : '\nAll display filter checks passed');
process.exit(fails ? 1 : 0);
