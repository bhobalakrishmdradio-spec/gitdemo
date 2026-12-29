/* ==========================================================================
   CT Console — 2D display filters.

   Sharpen, smooth and edge enhancement over a reconstructed slab, for a
   reader who wants a crisper rendering to judge a margin or a trabecular
   pattern, or a smoothed one to see a low-contrast lesion through noise,
   without leaving the window they are reading at.

   READ THIS BEFORE USING THE OUTPUT ANYWHERE NEAR A NUMBER
   -------------------------------------------------------
   This module is the one place in the viewer that produces an array of
   values the scanner never measured. Everything here follows from that:

     · The array returned by apply() is **for display only**. It is the
       kernel's output, not the acquisition's values. An ROI over it would
       report the mean of a convolution — on the sharpened slab, several
       hundred HU away from the tissue's real attenuation, and on the edge
       slab a gradient magnitude that is not in HU at all.

     · So a filtered slab is marked. The returned object carries
       `filtered: true` and `filter: "<name>"`, and the application must
       refuse to measure, probe or report from any slab for which
       isFiltered() is true. The raw slab is never modified and never
       replaced: the intended wiring filters only the array handed to the
       windowing code, leaving the measurement path pointed at the
       untouched slab (see the wiring note at the foot of this file).

     · Sharpening raises the apparent contrast of noise exactly as readily
       as that of a real edge. A 3x3 Laplacian has most of its gain at the
       highest spatial frequency in the image, which on a thin slice is
       mostly quantum noise. An edge that appears only with sharpening on
       is not evidence of an edge, and the UI must say so where the reader
       can see it.

     · The edge filters report a *gradient*, in units of value-per-step of
       the pixel grid scaled by the kernel. That is not HU, it is not
       comparable between studies, and it is not comparable between two
       planes of the same study with different pixel spacing.

   WHAT THE KERNELS ARE
   --------------------
   Standard, textbook 3x3 operators, chosen because a reader who has used
   another workstation has seen these outputs before:

     smooth         Gaussian-approximating binomial kernel [1 2 1; 2 4 2;
                    1 2 1]/16 (sigma ~0.85 px), rather than a 3x3 box mean.
                    A box mean has negative lobes in its frequency response
                    and can invert fine detail; the binomial kernel is
                    monotone, which is what "smooth" should mean.
     sharpen        Unsharp mask built on the 4-neighbour Laplacian:
                    identity - Laplacian = [0 -1 0; -1 5 -1; 0 -1 0].
     sharpenStrong  The same with the 8-neighbour Laplacian, which lifts
                    diagonal detail too: [-1 -1 -1; -1 9 -1; -1 -1 -1].
     edge           Sobel gradient magnitude, sqrt(gx^2 + gy^2) from the
                    usual pair. Non-linear in the two responses, so it is
                    not one matrix.
     laplacian      The signed 4-neighbour Laplacian [0 1 0; 1 -4 1;
                    0 1 0], whose zero crossings sit on edges. Kept beside
                    Sobel because it answers a different question: Sobel
                    says how steep, the Laplacian says which side.

   Every smoothing and sharpening kernel sums to exactly 1, which is what
   makes a uniform region come back unchanged — a filter that brightened
   flat liver would be reporting with its appearance. The two edge kernels
   sum to 0, so flat regions come back as nothing, which is the same
   property stated for a derivative.

   The 3x3 pass is a *correlation*, with no 180-degree kernel flip. Every
   kernel above is symmetric under that rotation except the Sobel pair,
   whose magnitude is unchanged by it, so the distinction cannot move a
   single pixel here. It is named rather than left for a reader to infer.

   EDGE HANDLING: CLAMP (REPLICATE)
   --------------------------------
   Samples outside the slab are taken from the nearest in-bounds pixel.
   Of the three usual conventions this is the only one that behaves:

     · Zero padding would fabricate a step from air to tissue around the
       whole border — on the edge filters a bright frame, and under
       sharpening a bright rim on anatomy that touches the edge of a
       reformat, which is precisely the kind of false margin a reader
       would otherwise be judging.
     · Leaving the border unfiltered would leave a one-pixel seam of
       different rendering around the image, visible as a ring and
       dishonest at exactly the place a reformatted plane often puts the
       body wall.
     · Clamping makes a uniform field come back uniform *including its
       border*, which the unit test asserts.

   PIXEL SPACE, NOT PHYSICAL SPACE
   -------------------------------
   The kernel steps one pixel at a time over the slab's grid, and takes no
   account of pixel spacing. This is deliberate and it has a consequence
   worth stating plainly.

   It is deliberate because a display filter acts on the rendering, which
   is a grid of pixels: the reader is asking for the image on the screen to
   look sharper, and a kernel resampled into millimetres would answer a
   different question, need interpolation, and change its own behaviour
   whenever spacing metadata is absent or wrong. Every workstation this is
   modelled on does the same.

   The consequence is that on an anisotropic slab — a coronal reformat at
   0.5 mm in plane against 2.0 mm between slices, say — the filter is
   anisotropic in millimetres. One vertical step is four times the physical
   distance of one horizontal step, so the smoothing blurs four times
   further vertically in the patient, and the edge filters respond more
   strongly to horizontal structure than to vertical structure of the same
   physical steepness. Do not read directionality off an edge image of an
   anisotropic reformat, and do not compare an edge magnitude between two
   planes with different spacing. The returned slab carries the input's
   spacing through unchanged, so the viewer's own geometry and the scale
   bar remain correct; it is the kernel, not the geometry, that is in
   pixels.
   ========================================================================== */
(function (global) {
  "use strict";

  /* Kernels are row-major, nine entries, index (ky + 1) * 3 + (kx + 1) for
     the offset (kx, ky). `divisor` scales the whole response; `sum` is the
     sum of the matrix over the divisor, declared here so the unit test can
     check the maths against the claim rather than against itself. */
  var FILTERS = {
    none: {
      key: "none",
      label: "Original",
      kind: "identity",
      matrix: null,
      divisor: 1,
      sum: 1,
      note: "No filter. The slab as reconstructed.",
    },
    smooth: {
      key: "smooth",
      label: "Smooth",
      kind: "convolve",
      matrix: [1, 2, 1,
               2, 4, 2,
               1, 2, 1],
      divisor: 16,
      sum: 1,
      note: "Gaussian-approximating 3x3 blur. Suppresses noise and small " +
            "detail together; a lesion margin will look softer than it is.",
    },
    sharpen: {
      key: "sharpen",
      label: "Sharpen",
      kind: "convolve",
      matrix: [0, -1, 0,
               -1, 5, -1,
               0, -1, 0],
      divisor: 1,
      sum: 1,
      note: "Unsharp mask. Raises the apparent contrast of noise as " +
            "readily as that of a real edge.",
    },
    sharpenStrong: {
      key: "sharpenStrong",
      label: "Sharpen (strong)",
      kind: "convolve",
      matrix: [-1, -1, -1,
               -1, 9, -1,
               -1, -1, -1],
      divisor: 1,
      sum: 1,
      note: "The same with diagonal detail included, and the same caveat " +
            "twice as loudly.",
    },
    edge: {
      key: "edge",
      label: "Edge (Sobel)",
      kind: "gradient",
      matrixX: [-1, 0, 1,
                -2, 0, 2,
                -1, 0, 1],
      matrixY: [-1, -2, -1,
                0, 0, 0,
                1, 2, 1],
      divisor: 1,
      sum: 0,
      note: "Gradient magnitude. The output is a rate of change, not an " +
            "attenuation: it is not in HU and cannot be measured.",
    },
    laplacian: {
      key: "laplacian",
      label: "Edge (Laplacian)",
      kind: "convolve",
      matrix: [0, 1, 0,
               1, -4, 1,
               0, 1, 0],
      divisor: 1,
      sum: 0,
      note: "Signed second derivative; its zero crossings lie on edges. " +
            "Not in HU and cannot be measured.",
    },
  };

  /* Menu order: no filter, then the two directions a reader asks for, then
     the derivative views, which are a different kind of looking. */
  var ORDER = ["none", "smooth", "sharpen", "sharpenStrong", "edge", "laplacian"];

  var DEFAULT = "none";

  /**
   * Is this a filter name this build actually has?
   *
   * An own-property test, not a plain lookup. Filter names reach this
   * module from stored view state and from per-series preferences, and
   * FILTERS["constructor"] is a function on every plain object — truthy,
   * so a stored name of "constructor" would otherwise be accepted and then
   * asked for a `.matrix` it does not have. "constructor" is not a filter;
   * neither is "__proto__" or "toString".
   */
  function has(name) {
    return typeof name === "string" &&
      Object.prototype.hasOwnProperty.call(FILTERS, name);
  }

  /** The record for a filter, falling back to "no filter" for anything else. */
  function info(name) {
    return has(name) ? FILTERS[name] : FILTERS.none;
  }

  /** Human label for a filter name; unknown names read as "Original". */
  function label(name) {
    return info(name).label;
  }

  /** The caveat the UI should carry while this filter is on. */
  function note(name) {
    return info(name).note;
  }

  /** True when a name selects an actual kernel rather than "no filter". */
  function isActive(name) {
    return has(name) && FILTERS[name].kind !== "identity";
  }

  /**
   * True when this slab's values came out of a kernel rather than out of
   * the reconstruction. The measurement path must refuse any slab for
   * which this is true — that is the whole reason the flag exists.
   */
  function isFiltered(slab) {
    return !!(slab && slab.filtered);
  }

  /** The filter a slab was produced by, or null for a raw slab. */
  function filterOf(slab) {
    return isFiltered(slab) && typeof slab.filter === "string" ? slab.filter : null;
  }

  /** Sum of a kernel's entries over its divisor — 1 to preserve, 0 to differentiate. */
  function kernelSum(matrix, divisor) {
    if (!matrix) return 1;
    var s = 0;
    for (var i = 0; i < matrix.length; i++) s += matrix[i];
    return s / (divisor || 1);
  }

  /** Does this object look like a slab we can filter at all? */
  function isSlab(slab) {
    return !!slab && !!slab.data && typeof slab.data.length === "number" &&
      slab.width > 0 && slab.height > 0 &&
      slab.data.length >= slab.width * slab.height;
  }

  /** One sample with the clamp (replicate) convention described above. */
  function sampleClamped(data, width, height, x, y) {
    if (x < 0) x = 0; else if (x >= width) x = width - 1;
    if (y < 0) y = 0; else if (y >= height) y = height - 1;
    return data[y * width + x];
  }

  /** 3x3 correlation of one matrix over the whole slab. */
  function convolve(slab, matrix, divisor) {
    var w = slab.width, h = slab.height, src = slab.data;
    var out = new Float32Array(w * h);
    var inv = 1 / (divisor || 1);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var acc = 0, k = 0;
        for (var ky = -1; ky <= 1; ky++) {
          for (var kx = -1; kx <= 1; kx++) {
            var weight = matrix[k++];
            if (weight !== 0) {
              acc += weight * sampleClamped(src, w, h, x + kx, y + ky);
            }
          }
        }
        out[y * w + x] = acc * inv;
      }
    }
    return out;
  }

  /** Magnitude of the response to a pair of matrices (Sobel). */
  function gradient(slab, mx, my, divisor) {
    var w = slab.width, h = slab.height, src = slab.data;
    var out = new Float32Array(w * h);
    var inv = 1 / (divisor || 1);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var gx = 0, gy = 0, k = 0;
        for (var ky = -1; ky <= 1; ky++) {
          for (var kx = -1; kx <= 1; kx++) {
            var v = sampleClamped(src, w, h, x + kx, y + ky);
            gx += mx[k] * v;
            gy += my[k] * v;
            k++;
          }
        }
        out[y * w + x] = Math.sqrt(gx * gx + gy * gy) * inv;
      }
    }
    return out;
  }

  /**
   * Wrap a filtered array in a slab-shaped object.
   *
   * Every own property of the input is carried through — width, height,
   * spacingX, spacingY, samples, and the `from`/`to` slab bounds the
   * volume module attaches — so the result is a slab in every respect the
   * geometry code cares about. Only the values differ, and the marking
   * says so. The copy is shallow, which is sufficient because a slab holds
   * one typed array and otherwise numbers.
   */
  function wrap(slab, data, def) {
    var out = {};
    Object.keys(slab).forEach(function (k) { out[k] = slab[k]; });
    out.data = data;
    out.filtered = true;              // sticky: derived values stay derived
    out.filter = def.key;
    out.filterLabel = def.label;
    return out;
  }

  /**
   * Apply a display filter, returning a NEW slab-shaped object. The input
   * is never modified.
   *
   * Returns the input object itself, unchanged and unmarked, for "none",
   * for a name this build does not have, and for anything that is not a
   * slab. Two reasons for that choice over throwing:
   *
   *   · A display filter must never be able to take a reader's image away.
   *     An unrecognised name means "no filter", which is the safe reading
   *     of a stale stored preference from a build that had one more
   *     kernel than this one.
   *   · Returning the input means the result is not marked `filtered`, and
   *     so stays measurable — which is correct, because nothing was
   *     filtered. A fabricated empty slab would have had to lie one way or
   *     the other.
   *
   * A UI should therefore ask has() before offering a name, rather than
   * relying on apply() to report a typo; apply() will not.
   */
  function apply(slab, name) {
    if (!isSlab(slab)) return slab;
    var def = has(name) ? FILTERS[name] : null;
    if (!def || def.kind === "identity") return slab;
    if (def.kind === "gradient") {
      return wrap(slab, gradient(slab, def.matrixX, def.matrixY, def.divisor), def);
    }
    return wrap(slab, convolve(slab, def.matrix, def.divisor), def);
  }

  /** Every filter in menu order, for building a control. */
  function list() {
    return ORDER.map(function (k) { return FILTERS[k]; });
  }

  global.CTFilters = {
    FILTERS: FILTERS,
    ORDER: ORDER,
    DEFAULT: DEFAULT,
    list: list,
    has: has,
    info: info,
    label: label,
    note: note,
    isActive: isActive,
    isFiltered: isFiltered,
    filterOf: filterOf,
    kernelSum: kernelSum,
    apply: apply,
  };
})(typeof window !== "undefined" ? window : globalThis);

/* --------------------------------------------------------------------------
   Wiring note, for whoever connects this to the application.

   In js/app.js, renderCell() is where a slab becomes pixels: it calls
   getPlaneData(), then windowToCanvas(slab.data, ...), then stores the slab
   on rec.geom. Filter the array passed to windowToCanvas and nothing else:

       var shown = CTFilters.apply(slab, state.filter);
       var img = windowToCanvas(shown.data, shown.width, shown.height, ...);

   rec.geom.slab must keep pointing at the unfiltered `slab`, because
   geom.slab is what every measurement, the HU readout, the ROI statistics
   and the report read from. Leave that line alone and the honesty property
   holds by construction; assign `shown` to it and every number in the
   viewer becomes the kernel's opinion.
   -------------------------------------------------------------------------- */
