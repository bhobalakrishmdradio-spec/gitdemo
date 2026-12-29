/* ==========================================================================
   CT Console — lesion tracker.

   One lesion, measured once per study, and what it did between them.
   "8 mm in February, 14 mm in August, 22 mm now" is the sentence a
   follow-up report is built around, and working it out by hand from three
   panes is where the mistakes happen.

   WHAT THIS DOES NOT DO, stated first because it is the thing most likely to
   be assumed:

     · Nothing here identifies a lesion as the same lesion. There is no
       registration, no matching, no detection and no anatomical reasoning
       of any kind in this file. A lesion is a named bucket, and a
       measurement is in it because the reader put it there. Every number
       below is arithmetic over measurements the reader asserted belong
       together — if that assertion is wrong, the growth rate is wrong, and
       this module has no way to know.

     · Formal response-criteria systems are not implemented. Target-lesion
       selection, short-axis measurement of nodes, sums across several
       lesions and the confirmation intervals those systems require are all
       absent, so none of their vocabulary appears in anything this module
       prints. This is a growth table for one lesion, not a response
       assessment.

   Three rules follow from that, and are enforced rather than documented:

     · Only measurements in the same unit are compared. A lesion holding one
       measurement in millimetres and one in pixels — an uncalibrated series
       — refuses to compute a change and says why. Treating px as mm would
       produce a plausible, wrong growth rate.

     · The plane and the tool travel with every observation. A long axis on
       an axial cut and a long axis on a coronal reformat are not the same
       measurement of the same thing, and neither are a distance and an
       ellipse's major axis. Where they differ across a lesion, the summary
       says so; it does not quietly average over the difference.

     · A doubling time from two points is an extrapolation from two points.
       It assumes exponential growth, says so everywhere it appears, and is
       refused outright for a zero-length interval, a lesion that is not
       growing, or a value of zero.

   Storage is this browser's localStorage, so a tracked lesion stays on this
   device and is readable by anyone with access to this browser profile.
   Records are keyed per patient — see storeKey() for why, and for what that
   key discloses.
   ========================================================================== */
(function (global) {
  "use strict";

  /* Bumped only when a stored record stops being readable by this code.
     A record claiming a *higher* version is dropped rather than read with
     this build's assumptions: a newer build may have changed what a field
     means, and half-reading it is how a 14 mm observation becomes a 14 px
     one. */
  var VERSION = 1;

  var STORE_PREFIX = "ctconsole.lesion.";

  var MAX_NAME = 60;            // "Right lower lobe nodule, posterior" and stop
  var MAX_LESIONS = 40;         // per patient
  var MAX_OBSERVATIONS = 40;    // per lesion
  var MAX_UNIT = 8;             // "mm", "px"
  var MAX_UID = 128;            // a DICOM UID is 64; allow slack, refuse essays
  var MAX_TEXT = 120;           // series description, note

  /**
   * The quantity each tool measures, by name.
   *
   * A lesion is tracked by one length. These are the tools that produce
   * one, and the words below are what the summary calls them — a distance
   * and an ellipse's major axis are different quantities and are never
   * described as the same one.
   *
   * Deliberately absent: angles (not a length), the HU probe (not a size),
   * and the area ROIs' areas (an area in mm² is a different quantity from a
   * length in mm, and the unit guard would refuse to compare them anyway —
   * which is correct, but a reader is better served by being told to
   * measure the long axis than by a lesion that will not add up).
   */
  var QUANTITIES = {
    distance: "point-to-point distance",
    polyline: "summed path length",
    circle: "circle diameter",
    ellipse: "ellipse major axis",
    rect: "rectangle longer side",
  };

  /* The planes a measurement can be drawn on, matching js/measure.js. An
     observation from anywhere else is not a plane this can label. */
  var PLANES = ["axial", "coronal", "sagittal"];

  /**
   * The caveats that must travel with any number this module produces.
   *
   * Exported so the panel and the pasted text share one wording: a warning
   * worded two ways is a warning one of whose versions is out of date.
   */
  var CAVEATS = [
    "Observations are grouped into a lesion because the reader put them " +
      "there. Nothing here matched anatomy between studies.",
    "A doubling time assumes exponential growth between two measurements " +
      "and nothing else. It is an extrapolation from two points.",
    "Measurement error of a millimetre or two between studies is ordinary; " +
      "a small change may be the measuring and not the lesion.",
  ];

  /* ---------------------------------------------------------------------
   * Ids
   *
   * One counter for lesions and observations alike, so an observation id
   * can never be mistaken for a lesion id. Re-seeded from whatever came out
   * of storage, the same way js/measure.js seeds measurement ids.
   * ------------------------------------------------------------------- */

  var nextId = 1;

  function newId() { return nextId++; }

  function seedIds(lesions) {
    (lesions || []).forEach(function (l) {
      if (typeof l.id === "number" && l.id >= nextId) nextId = l.id + 1;
      (l.observations || []).forEach(function (o) {
        if (typeof o.id === "number" && o.id >= nextId) nextId = o.id + 1;
      });
    });
  }

  /* ---------------------------------------------------------------------
   * Small helpers
   * ------------------------------------------------------------------- */

  function isNum(v) { return typeof v === "number" && isFinite(v); }

  /**
   * A string safe to put in a report line.
   *
   * Control characters are stripped rather than escaped: these strings are
   * pasted into a plain-text report, where a stray newline would split one
   * row of the table into two and a tab would knock the columns apart.
   */
  function clean(s, max) {
    if (typeof s !== "string") return "";
    return s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  }

  function uniq(list) {
    var out = [];
    list.forEach(function (v) { if (v && out.indexOf(v) < 0) out.push(v); });
    return out;
  }

  function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }

  /** A value with its unit. One decimal: a lesion is measured, not counted. */
  function formatValue(v, unit) {
    if (!isNum(v)) return "—";
    return v.toFixed(1) + " " + (unit || "");
  }

  /** A signed difference, so "+6.0 mm" and "−2.0 mm" read as what they are. */
  function formatDelta(v, unit) {
    if (!isNum(v)) return "—";
    var sign = v > 0 ? "+" : v < 0 ? "−" : "";
    return sign + Math.abs(v).toFixed(1) + " " + (unit || "");
  }

  function formatPercent(v) {
    if (!isNum(v)) return "—";
    var sign = v > 0 ? "+" : v < 0 ? "−" : "";
    return sign + Math.abs(v).toFixed(1) + "%";
  }

  /* ---------------------------------------------------------------------
   * Dates
   *
   * Study dates arrive as DICOM Study Date, "YYYYMMDD". ISO "YYYY-MM-DD" is
   * accepted too, because that is what a hand-edited record tends to hold.
   *
   * Everything is anchored to UTC midnight. An interval computed from local
   * midnights crosses a daylight-saving boundary at some point in any real
   * follow-up series and comes back 448.96 days, which then rounds to 449 in
   * one direction and 448 in the other depending on the hemisphere.
   * ------------------------------------------------------------------- */

  var DAY_MS = 86400000;

  /** A study date as UTC-midnight milliseconds, or null if unusable. */
  function parseDate(d) {
    if (typeof d !== "string") return null;
    var s = d.trim();
    var m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
    if (!m) return null;
    var y = +m[1], mo = +m[2], day = +m[3];
    if (mo < 1 || mo > 12 || day < 1 || day > 31) return null;
    var t = Date.UTC(y, mo - 1, day);
    var back = new Date(t);
    // Rejects 2025-02-30, which Date.UTC would roll forward to 2 March.
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 ||
        back.getUTCDate() !== day) return null;
    return t;
  }

  /** "20240311" or "2024-03-11" as "2024-03-11"; anything else as given. */
  function formatDate(d) {
    var t = parseDate(d);
    if (t === null) return clean(d, 20) || "no date";
    var iso = new Date(t).toISOString();
    return iso.slice(0, 10);
  }

  /** Whole days from one study date to another, or null if either is absent. */
  function daysBetween(a, b) {
    var t0 = parseDate(a), t1 = parseDate(b);
    if (t0 === null || t1 === null) return null;
    return Math.round((t1 - t0) / DAY_MS);
  }

  /* ---------------------------------------------------------------------
   * The arithmetic
   * ------------------------------------------------------------------- */

  /**
   * Change from v0 to v1.
   *
   * The percentage is against the earlier value, which is the only baseline
   * that makes "grew by 75%" mean anything. A baseline of zero has no
   * percentage — not an infinite one — so it is refused with a reason
   * rather than reported as Infinity or NaN.
   */
  function change(v0, v1) {
    if (!isNum(v0) || !isNum(v1)) {
      return { absolute: null, percent: null,
               why: "One of the two measurements has no numeric value." };
    }
    var abs = v1 - v0;
    if (v0 === 0) {
      return { absolute: abs, percent: null,
               why: "The earlier measurement is zero, so there is no " +
                 "baseline to take a percentage of." };
    }
    return { absolute: abs, percent: (abs / v0) * 100, why: null };
  }

  /**
   * Doubling time, in days, assuming exponential growth.
   *
   *     v1 = v0 · 2^(t / Td)   ⇒   Td = t · ln2 / ln(v1 / v0)
   *
   * Refused rather than reported in the four cases where the formula has no
   * meaning. Each refusal says which one, because "—" in a growth column is
   * the kind of thing a reader fills in from memory.
   *
   * `assumption` is returned alongside the number and not only alongside the
   * refusals: a doubling time printed without it is read as a property of
   * the lesion rather than of two measurements and a model.
   */
  var DOUBLING_ASSUMPTION =
    "assumes exponential growth between these two measurements";

  function doublingTime(v0, v1, days) {
    var out = { ok: false, days: null, why: null,
                assumption: DOUBLING_ASSUMPTION };
    if (!isNum(v0) || !isNum(v1) || !isNum(days)) {
      out.why = "Needs two numeric measurements and the interval between them.";
      return out;
    }
    if (v0 <= 0 || v1 <= 0) {
      out.why = "A doubling time needs two measurements greater than zero.";
      return out;
    }
    if (days <= 0) {
      out.why = days === 0
        ? "Both measurements are from the same date, so there is no interval " +
          "over which anything could double."
        : "The two measurements are out of order in time.";
      return out;
    }
    if (v1 === v0) {
      out.why = "The lesion has not changed, so it is not doubling.";
      return out;
    }
    if (v1 < v0) {
      out.why = "The lesion is smaller than it was. A doubling time describes " +
        "growth and says nothing about a lesion that is shrinking.";
      return out;
    }
    out.ok = true;
    out.days = (days * Math.LN2) / Math.log(v1 / v0);
    return out;
  }

  /* ---------------------------------------------------------------------
   * Lesions and observations
   * ------------------------------------------------------------------- */

  /** A patient with nothing tracked yet. */
  function empty() { return []; }

  function createLesion(name) {
    return {
      id: newId(),
      name: clean(name, MAX_NAME),
      created: new Date().toISOString(),
      observations: [],
    };
  }

  function lesionById(lesions, id) {
    var found = (lesions || []).filter(function (l) { return l.id === id; });
    return found.length ? found[0] : null;
  }

  /** A shallow copy deep enough that callers cannot mutate the original. */
  function cloneLesion(l) {
    return {
      id: l.id,
      name: l.name,
      created: l.created,
      observations: l.observations.map(function (o) {
        var c = {};
        Object.keys(o).forEach(function (k) { c[k] = o[k]; });
        return c;
      }),
    };
  }

  function cloneAll(lesions) { return (lesions || []).map(cloneLesion); }

  /** Replace one lesion in a copied list, leaving the rest alone. */
  function withLesion(lesions, id, fn) {
    var hit = false;
    var out = (lesions || []).map(function (l) {
      if (l.id !== id) return cloneLesion(l);
      hit = true;
      var copy = cloneLesion(l);
      fn(copy);
      return copy;
    });
    return hit ? out : null;
  }

  function addLesion(lesions, name) {
    var list = lesions || [];
    var clean_ = clean(name, MAX_NAME);
    if (!clean_) {
      return { ok: false, why: "A lesion needs a name, so the reader can tell " +
        "which one it is in three studies' time." };
    }
    if (list.length >= MAX_LESIONS) {
      return { ok: false, why: "This patient already has " +
        plural(MAX_LESIONS, "tracked lesion") + "." };
    }
    var lesion = createLesion(clean_);
    return { ok: true, why: null, lesions: cloneAll(list).concat([lesion]),
             lesion: lesion };
  }

  function renameLesion(lesions, id, name) {
    var clean_ = clean(name, MAX_NAME);
    if (!clean_) return { ok: false, why: "A lesion needs a name." };
    var out = withLesion(lesions, id, function (l) { l.name = clean_; });
    if (!out) return { ok: false, why: "No such lesion." };
    return { ok: true, why: null, lesions: out };
  }

  function deleteLesion(lesions, id) {
    var list = lesions || [];
    if (!lesionById(list, id)) return { ok: false, why: "No such lesion." };
    return { ok: true, why: null,
             lesions: cloneAll(list).filter(function (l) { return l.id !== id; }) };
  }

  /**
   * Can this measurement be tracked as a lesion size, and as what?
   *
   * `result` is what CTMeasure.evaluate() returned; `unit` is the
   * calibration's unit ("mm" or "px"). The value is taken from `result.raw`,
   * which is the number the measurement engine computed, never parsed back
   * out of the formatted string.
   */
  function quantityFrom(measurement, result, unit) {
    var bad = function (why) { return { ok: false, why: why }; };
    if (!measurement || typeof measurement.tool !== "string") {
      return bad("That is not a measurement.");
    }
    var tool = measurement.tool;
    if (!Object.prototype.hasOwnProperty.call(QUANTITIES, tool)) {
      return bad((/^[aeiou]/.test(tool) ? "An " : "A ") + tool +
        " measurement has no single length to follow " +
        "between studies. Measure the lesion's long axis with the distance " +
        "tool, or draw an ellipse across it.");
    }
    if (!result || !result.raw) {
      return bad("That measurement has no value right now — its cut is not on " +
        "screen, so there is nothing to record.");
    }
    var raw = result.raw, value = null;
    if (tool === "distance" || tool === "polyline") {
      value = raw.distance;
    } else if (tool === "circle" || tool === "ellipse") {
      // regionStats reports radii in physical units; the long axis is the
      // larger diameter. For a circle the two radii are equal by
      // construction, so this is its diameter.
      if (isNum(raw.radiusX) && isNum(raw.radiusY)) {
        value = 2 * Math.max(raw.radiusX, raw.radiusY);
      }
    } else if (tool === "rect") {
      if (isNum(raw.width) && isNum(raw.height)) {
        value = Math.max(raw.width, raw.height);
      }
    }
    if (!isNum(value)) {
      return bad("That measurement did not produce a length.");
    }
    if (value <= 0) {
      return bad("A measurement of zero length is not a lesion size.");
    }
    var u = clean(unit, MAX_UNIT);
    if (!u) return bad("That measurement has no unit, so it cannot be compared.");
    return { ok: true, why: null, value: value, unit: u,
             tool: tool, quantity: QUANTITIES[tool] };
  }

  /**
   * Turn one measurement into an observation of a lesion in one study.
   *
   * `study` carries what the measurement itself cannot know: which study it
   * was made in and when that study was acquired. The measurement's own id
   * is kept so the reader can find it again on the images.
   */
  function observationFrom(measurement, result, unit, study) {
    var q = quantityFrom(measurement, result, unit);
    if (!q.ok) return { ok: false, why: q.why, observation: null };
    var s = study || {};
    var studyUid = clean(s.studyUid, MAX_UID);
    if (!studyUid) {
      return { ok: false, observation: null,
               why: "An observation has to say which study it came from." };
    }
    var plane = PLANES.indexOf(measurement.plane) >= 0 ? measurement.plane : null;
    if (!plane) {
      return { ok: false, observation: null,
               why: "A measurement can only be followed from a plane this " +
                 "build can label — axial, coronal or sagittal." };
    }
    return {
      ok: true,
      why: null,
      observation: {
        id: newId(),
        measurementId: isNum(measurement.id) ? measurement.id : null,
        seriesUid: clean(measurement.seriesUid, MAX_UID) || null,
        studyUid: studyUid,
        // Kept exactly as the header gave it; formatted only for display.
        studyDate: clean(s.studyDate, 20) || null,
        seriesDescription: clean(s.seriesDescription, MAX_TEXT) || null,
        tool: q.tool,
        quantity: q.quantity,
        plane: plane,
        sliceIndex: isNum(measurement.sliceIndex) ? measurement.sliceIndex
          : (typeof measurement.sliceIndex === "string"
             ? clean(measurement.sliceIndex, MAX_TEXT) : null),
        value: q.value,
        unit: q.unit,
        note: clean(s.note, MAX_TEXT) || null,
        added: new Date().toISOString(),
      },
    };
  }

  function addObservation(lesions, lesionId, observation) {
    var lesion = lesionById(lesions || [], lesionId);
    if (!lesion) return { ok: false, why: "No such lesion." };
    if (!observation || !isNum(observation.value)) {
      return { ok: false, why: "That is not an observation." };
    }
    if (lesion.observations.length >= MAX_OBSERVATIONS) {
      return { ok: false, why: "This lesion already holds " +
        plural(MAX_OBSERVATIONS, "observation") + "." };
    }
    var dup = lesion.observations.filter(function (o) {
      return observation.measurementId !== null &&
        o.measurementId === observation.measurementId &&
        o.seriesUid === observation.seriesUid;
    });
    if (dup.length) {
      return { ok: false, why: "That measurement is already in this lesion." };
    }
    var out = withLesion(lesions, lesionId, function (l) {
      l.observations = l.observations.concat([observation]);
    });
    return { ok: true, why: null, lesions: out };
  }

  function removeObservation(lesions, lesionId, obsId) {
    var lesion = lesionById(lesions || [], lesionId);
    if (!lesion) return { ok: false, why: "No such lesion." };
    if (!lesion.observations.some(function (o) { return o.id === obsId; })) {
      return { ok: false, why: "No such observation in this lesion." };
    }
    var out = withLesion(lesions, lesionId, function (l) {
      l.observations = l.observations.filter(function (o) { return o.id !== obsId; });
    });
    return { ok: true, why: null, lesions: out };
  }

  /**
   * Observations oldest first.
   *
   * By study date, not by the order the reader added them: a prior is often
   * tracked after the current study, and a growth table assembled in
   * insertion order reads the growth backwards. Undated observations sort
   * last — they cannot be placed in the sequence, and guessing a position
   * for them is exactly the mistake this is here to prevent.
   */
  function sortedObservations(lesion) {
    var list = ((lesion && lesion.observations) || []).map(function (o, i) {
      return { o: o, i: i, t: parseDate(o.studyDate) };
    });
    list.sort(function (a, b) {
      if (a.t === null && b.t === null) return a.i - b.i;
      if (a.t === null) return 1;
      if (b.t === null) return -1;
      if (a.t !== b.t) return a.t - b.t;
      return a.i - b.i;                       // stable within one date
    });
    return list.map(function (e) { return e.o; });
  }

  /* ---------------------------------------------------------------------
   * The summary
   * ------------------------------------------------------------------- */

  /**
   * Everything that can honestly be said about one lesion.
   *
   * `comparable` is the gate: when it is false there are no steps, no total
   * and no doubling time, and `blocked` says why. The UI must not fill that
   * gap with a number of its own.
   *
   * `flags` are differences that do not stop the arithmetic but change what
   * it means — a mixed plane, a mixed tool, two observations on one date.
   * They are reported next to the numbers, not instead of them.
   */
  function summarise(lesion) {
    var obs = sortedObservations(lesion);
    var out = {
      id: lesion ? lesion.id : null,
      name: (lesion && lesion.name) || "",
      observations: obs,
      count: obs.length,
      unit: null,
      units: uniq(obs.map(function (o) { return o.unit; })),
      planes: uniq(obs.map(function (o) { return o.plane; })),
      tools: uniq(obs.map(function (o) { return o.tool; })),
      quantities: uniq(obs.map(function (o) { return o.quantity; })),
      comparable: false,
      blocked: [],
      steps: [],
      total: null,
      doubling: null,
      flags: [],
      caveats: CAVEATS.slice(),
    };

    if (!obs.length) {
      out.blocked.push({
        what: "Nothing measured yet",
        detail: "Add a measurement from a study to start following this lesion.",
      });
      return out;
    }
    if (obs.length === 1) {
      out.blocked.push({
        what: "One observation",
        detail: "A single measurement is a size, not a change. Measure the " +
          "same lesion on another study to compare.",
      });
    }

    /* The unit gate. mm and px are not the same quantity on two different
       scales — px is the viewer saying it does not know the scale — so a
       lesion holding both is refused outright rather than converted. */
    if (out.units.length > 1) {
      out.blocked.push({
        what: "Mixed units: " + out.units.join(" and "),
        detail: "These measurements are not in the same unit, so the change " +
          "between them is not a number. A measurement in px comes from a " +
          "series with no usable Pixel Spacing — the viewer does not know how " +
          "big a pixel is there, and treating it as a millimetre would " +
          "invent a size. Re-measure on a calibrated series.",
      });
    } else {
      out.unit = out.units[0] || null;
    }

    if (out.unit === "px") {
      out.flags.push({
        level: "warn",
        what: "Uncalibrated: every measurement here is in pixels",
        detail: "The series has no usable Pixel Spacing, so these are pixel " +
          "counts. The percentage change between them is still arithmetic, " +
          "but none of these numbers is a size in millimetres.",
      });
    }

    var undated = obs.filter(function (o) { return parseDate(o.studyDate) === null; });
    if (undated.length) {
      out.flags.push({
        level: "warn",
        what: plural(undated.length, "observation") + " with no usable study date",
        detail: "They are listed last and take no part in any interval, " +
          "percentage per unit time or doubling time, because where they fall " +
          "in the sequence is not knowable from the data.",
      });
    }

    if (out.planes.length > 1) {
      out.flags.push({
        level: "warn",
        what: "Measured on different planes: " + out.planes.join(", "),
        detail: "A long axis on one plane and a long axis on another are not " +
          "the same measurement of the same thing. On a reformatted plane the " +
          "slice thickness of the source stack sets how well the lesion's " +
          "edge can even be seen. Part of the change recorded here may be the " +
          "plane rather than the lesion.",
      });
    }

    if (out.tools.length > 1) {
      out.flags.push({
        level: "warn",
        what: "Measured with different tools: " + out.quantities.join(", "),
        detail: "These are different quantities, not one quantity measured " +
          "twice. The change recorded here is the difference between them, " +
          "and includes whatever the two tools disagree about.",
      });
    }

    var sameDay = [];
    for (var i = 1; i < obs.length; i++) {
      if (daysBetween(obs[i - 1].studyDate, obs[i].studyDate) === 0) {
        sameDay.push(formatDate(obs[i].studyDate));
      }
    }
    if (sameDay.length) {
      out.flags.push({
        level: "note",
        what: "Two or more observations share a date: " + uniq(sameDay).join(", "),
        detail: "The difference between them is a difference between two " +
          "measurements, not a change over time. No rate is computed across a " +
          "zero-length interval.",
      });
    }

    out.comparable = obs.length >= 2 && out.units.length === 1;
    if (!out.comparable) return out;

    /* Consecutive steps. */
    for (var k = 1; k < obs.length; k++) {
      var a = obs[k - 1], b = obs[k];
      var ch = change(a.value, b.value);
      var days = daysBetween(a.studyDate, b.studyDate);
      out.steps.push({
        from: a,
        to: b,
        days: days,
        absolute: ch.absolute,
        percent: ch.percent,
        percentWhy: ch.why,
        samePlane: a.plane === b.plane,
        sameTool: a.tool === b.tool,
        doubling: doublingTime(a.value, b.value, days),
      });
    }

    /* The whole series, first to last. */
    var first = obs[0], last = obs[obs.length - 1];
    var totalChange = change(first.value, last.value);
    var totalDays = daysBetween(first.studyDate, last.studyDate);
    out.total = {
      from: first,
      to: last,
      days: totalDays,
      absolute: totalChange.absolute,
      percent: totalChange.percent,
      percentWhy: totalChange.why,
    };
    out.doubling = doublingTime(first.value, last.value, totalDays);
    return out;
  }

  /** Every lesion of a patient, summarised. */
  function summariseAll(lesions) {
    return (lesions || []).map(summarise);
  }

  /* ---------------------------------------------------------------------
   * Plain text, for pasting into a report
   *
   * Same shape as CTReport.format: `header` rows first, then uppercase
   * section headings, then a trailing newline. Fixed-width columns, because
   * the destination is a plain-text reporting field where the only
   * alignment available is spaces.
   * ------------------------------------------------------------------- */

  function padLeft(s, n) {
    s = String(s);
    while (s.length < n) s = " " + s;
    return s;
  }

  function padRight(s, n) {
    s = String(s);
    while (s.length < n) s = s + " ";
    return s;
  }

  var COLS = { date: 12, value: 11, change: 11, percent: 10, interval: 12 };

  function row(date, value, delta, percent, interval) {
    return "  " + padRight(date, COLS.date) + padLeft(value, COLS.value) +
      padLeft(delta, COLS.change) + padLeft(percent, COLS.percent) +
      padLeft(interval, COLS.interval);
  }

  /** The table for one lesion, without the header rows. */
  function formatLesion(lesion) {
    var s = summarise(lesion);
    var lines = [];
    lines.push("LESION — " + (s.name || "unnamed").toUpperCase());

    var what = [];
    if (s.quantities.length) what.push(s.quantities.join(" / "));
    if (s.planes.length) what.push(s.planes.join(" / "));
    if (s.unit) what.push("in " + s.unit);
    else if (s.units.length > 1) what.push("in " + s.units.join(" and "));
    if (what.length) lines.push("  " + what.join(" · "));
    lines.push("");

    if (!s.count) {
      lines.push("  No measurements recorded.");
      lines.push("");
      return lines;
    }

    lines.push(row("Date", "Size", "Change", "Change %", "Interval"));
    var prev = null;
    s.observations.forEach(function (o) {
      var delta = "—", pct = "—", gap = "—";
      if (prev && s.comparable) {
        var ch = change(prev.value, o.value);
        delta = formatDelta(ch.absolute, o.unit);
        pct = ch.percent === null ? "n/a" : formatPercent(ch.percent);
        var d = daysBetween(prev.studyDate, o.studyDate);
        gap = d === null ? "—" : plural(d, "day");
      }
      lines.push(row(formatDate(o.studyDate), formatValue(o.value, o.unit),
        delta, pct, gap));
      /* Where this one came from. The plane and the quantity are repeated
         per row only where the lesion holds more than one of them: when
         they are the same throughout, the heading above already says so,
         and a column of identical text is what a reader stops reading just
         before the row where it changes. */
      var where = [];
      where.push((s.planes.length > 1 ? o.plane + " " : "") +
        (isNum(o.sliceIndex) ? "slice " + (o.sliceIndex + 1)
          : (o.sliceIndex ? "oblique cut" : "slice —")));
      if (o.seriesDescription) where.push(o.seriesDescription);
      if (s.quantities.length > 1) where.push(o.quantity);
      if (o.unit && s.units.length > 1) where.push("measured in " + o.unit);
      if (o.note) where.push(o.note);
      lines.push("    " + where.join(", "));
      prev = o;
    });
    lines.push("");

    if (!s.comparable) {
      s.blocked.forEach(function (b) {
        lines.push("  No change computed — " + b.what + ".");
        lines.push("  " + b.detail);
      });
      lines.push("");
    } else {
      var t = s.total;
      var totalLine = "  Total: " + formatDelta(t.absolute, s.unit) +
        (t.percent === null ? "" : " (" + formatPercent(t.percent) + ")") +
        " from " + formatValue(t.from.value, s.unit) + " to " +
        formatValue(t.to.value, s.unit);
      if (t.days !== null) totalLine += " over " + plural(t.days, "day");
      totalLine += ", across " + plural(s.count, "observation") + ".";
      lines.push(totalLine);
      if (t.percentWhy) lines.push("  " + t.percentWhy);
      if (s.doubling.ok) {
        lines.push("  Doubling time, first to last: " +
          Math.round(s.doubling.days) + " days — " + s.doubling.assumption +
          ", and on nothing else.");
      } else {
        lines.push("  Doubling time: not computed — " + s.doubling.why);
      }
      lines.push("");
    }

    if (s.flags.length) {
      s.flags.forEach(function (f) {
        lines.push("  " + (f.level === "warn" ? "!" : "·") + " " + f.what);
        lines.push("    " + f.detail);
      });
      lines.push("");
    }
    return lines;
  }

  /**
   * One or more lesions as plain text.
   *
   * The caveats are printed once, at the end, and are not optional: this
   * text leaves the viewer and is read by someone who never saw the panel
   * it came from, and the first of them is the whole basis on which these
   * numbers exist.
   */
  function format(header, lesions) {
    var list = Array.isArray(lesions) ? lesions : (lesions ? [lesions] : []);
    var lines = [];
    (header || []).forEach(function (r) {
      if (r[1]) lines.push(r[0] + ": " + r[1]);
    });
    if (lines.length) lines.push("");

    if (!list.length) {
      lines.push("No lesions are being followed.");
      return lines.join("\n").trim() + "\n";
    }

    list.forEach(function (l) {
      formatLesion(l).forEach(function (line) { lines.push(line); });
    });

    lines.push("HOW TO READ THIS");
    CAVEATS.forEach(function (c) { lines.push("  · " + c); });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+$/gm, "").trim() + "\n";
  }

  /* ---------------------------------------------------------------------
   * Persistence
   *
   * Keyed per *patient*, which is the only key a lesion can have: the whole
   * point of a lesion is that it spans studies, so a per-study or
   * per-series key — the keys the report and the measurements use — would
   * split the one thing being followed into the pieces it is being followed
   * across.
   *
   * The caller supplies the key, and should supply the viewer's existing
   * patient identity (app.js patientKeyOf): "id:<Patient ID>" when the
   * header carries one, else "name:<Patient Name>". That prefix is load
   * bearing and must not be dropped — without it a patient whose *name* is
   * "12345" and a patient whose *ID* is "12345" share a lesion list. When
   * neither tag is present there is no key, and this module refuses to
   * store anything rather than inventing one: lesions filed under a guessed
   * identity are lesions that turn up under the wrong patient.
   *
   * Two consequences, stated because they are not obvious:
   *
   *   · The key contains the Patient ID in clear, so the localStorage key
   *     list names the patient even though the record's contents are only
   *     numbers and UIDs. That is the same exposure the rest of this viewer
   *     already carries, and it is what makes a single patient's lesions
   *     findable and deletable; it is not a safe place for data that must
   *     not be read by whoever can open this browser profile, and the UI
   *     says so.
   *
   *   · A patient whose ID changes between studies — a merged record, a
   *     corrected ID — gets two lesion lists, and this module will not join
   *     them. That is the conservative failure: two lists are visibly two
   *     lists, where a joined list built on a guessed identity would look
   *     like one patient.
   * ------------------------------------------------------------------- */

  function storeKey(patientKey) { return STORE_PREFIX + patientKey; }

  /** Strip a lesion to what is worth saving, and can be trusted back. */
  function serialise(l) {
    return {
      id: l.id,
      name: l.name || "",
      created: l.created || null,
      observations: l.observations.map(function (o) {
        return {
          id: o.id,
          measurementId: isNum(o.measurementId) ? o.measurementId : null,
          seriesUid: o.seriesUid || null,
          studyUid: o.studyUid,
          studyDate: o.studyDate || null,
          seriesDescription: o.seriesDescription || null,
          tool: o.tool,
          quantity: o.quantity,
          plane: o.plane,
          sliceIndex: o.sliceIndex === undefined ? null : o.sliceIndex,
          value: o.value,
          unit: o.unit,
          note: o.note || null,
          added: o.added || null,
        };
      }),
    };
  }

  function save(patientKey, lesions) {
    if (!patientKey) return false;
    var list = (lesions || []).slice(0, MAX_LESIONS);
    try {
      if (!list.length) {
        global.localStorage.removeItem(storeKey(patientKey));
        return true;
      }
      global.localStorage.setItem(storeKey(patientKey), JSON.stringify({
        version: VERSION,
        saved: new Date().toISOString(),
        lesions: list.map(serialise),
      }));
      return true;
    } catch (err) {
      // Quota, private mode, blocked store. The caller has to say so: a
      // tracker that silently stops saving costs work rather than
      // convenience.
      return false;
    }
  }

  /**
   * Read one observation back from storage, defensively.
   *
   * Everything here came out of localStorage, which is not a trust boundary:
   * anything on this origin can write it and a hand-edited record is
   * ordinary. An observation is only accepted when every field the
   * arithmetic depends on is present and of the right type — a value that is
   * a string, a unit that is an object, a tool this build does not have.
   * Returning null drops that one observation and keeps the rest of the
   * lesion, because the reader's other measurements are still good.
   */
  function readObservation(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (!isNum(raw.value)) return null;
    if (!Object.prototype.hasOwnProperty.call(QUANTITIES, raw.tool)) return null;
    if (PLANES.indexOf(raw.plane) < 0) return null;
    var unit = clean(raw.unit, MAX_UNIT);
    if (!unit) return null;
    var studyUid = clean(raw.studyUid, MAX_UID);
    if (!studyUid) return null;
    var slice = null;
    if (isNum(raw.sliceIndex)) slice = raw.sliceIndex;
    else if (typeof raw.sliceIndex === "string") slice = clean(raw.sliceIndex, MAX_TEXT);
    return {
      id: isNum(raw.id) ? raw.id : newId(),
      measurementId: isNum(raw.measurementId) ? raw.measurementId : null,
      seriesUid: clean(raw.seriesUid, MAX_UID) || null,
      studyUid: studyUid,
      studyDate: clean(raw.studyDate, 20) || null,
      seriesDescription: clean(raw.seriesDescription, MAX_TEXT) || null,
      tool: raw.tool,
      // Re-derived from the tool rather than trusted: a stored record that
      // says a distance is an "ellipse major axis" would otherwise print a
      // quantity the number is not.
      quantity: QUANTITIES[raw.tool],
      plane: raw.plane,
      sliceIndex: slice,
      value: raw.value,
      unit: unit,
      note: clean(raw.note, MAX_TEXT) || null,
      added: typeof raw.added === "string" ? raw.added.slice(0, 40) : null,
    };
  }

  /** Read one lesion back, or null when it is not one this build understands. */
  function readLesion(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (!isNum(raw.id)) return null;
    var name = clean(raw.name, MAX_NAME);
    if (!name) return null;
    if (!Array.isArray(raw.observations)) return null;
    var obs = [];
    raw.observations.forEach(function (o) {
      if (obs.length >= MAX_OBSERVATIONS) return;
      var parsed = readObservation(o);
      if (parsed) obs.push(parsed);
    });
    return {
      id: Math.floor(raw.id),
      name: name,
      created: typeof raw.created === "string" ? raw.created.slice(0, 40) : null,
      observations: obs,
    };
  }

  /**
   * Read a patient's tracked lesions.
   *
   * Returns an empty list rather than null, so a caller can never show one
   * patient's lesions against another. A record that is corrupt, is not an
   * object, or claims a version this build does not know loads as empty: a
   * half-restored growth table is worse than none, because the missing
   * observation is invisible and the remaining ones still add up.
   */
  function load(patientKey) {
    if (!patientKey) return empty();
    var raw;
    try { raw = global.localStorage.getItem(storeKey(patientKey)); }
    catch (err) { return empty(); }
    if (!raw) return empty();
    var parsed;
    try { parsed = JSON.parse(raw); } catch (err) { return empty(); }
    if (!parsed || typeof parsed !== "object") return empty();
    if (!isNum(parsed.version) || parsed.version > VERSION) return empty();
    if (!Array.isArray(parsed.lesions)) return empty();
    var out = [];
    parsed.lesions.forEach(function (l) {
      if (out.length >= MAX_LESIONS) return;
      var lesion = readLesion(l);
      if (lesion) out.push(lesion);
    });
    seedIds(out);
    return out;
  }

  function remove(patientKey) {
    try { global.localStorage.removeItem(storeKey(patientKey)); return true; }
    catch (err) { return false; }
  }

  /** Patient keys that have tracked lesions stored. */
  function list() {
    var out = [];
    try {
      for (var i = 0; i < global.localStorage.length; i++) {
        var k = global.localStorage.key(i);
        if (k && k.indexOf(STORE_PREFIX) === 0) out.push(k.slice(STORE_PREFIX.length));
      }
    } catch (err) { /* storage unavailable */ }
    return out;
  }

  global.CTTracker = {
    VERSION: VERSION,
    STORE_PREFIX: STORE_PREFIX,
    QUANTITIES: QUANTITIES,
    PLANES: PLANES,
    CAVEATS: CAVEATS,
    MAX_NAME: MAX_NAME,
    MAX_LESIONS: MAX_LESIONS,
    MAX_OBSERVATIONS: MAX_OBSERVATIONS,
    DOUBLING_ASSUMPTION: DOUBLING_ASSUMPTION,

    empty: empty,
    createLesion: createLesion,
    lesionById: lesionById,
    addLesion: addLesion,
    renameLesion: renameLesion,
    deleteLesion: deleteLesion,

    quantityFrom: quantityFrom,
    observationFrom: observationFrom,
    addObservation: addObservation,
    removeObservation: removeObservation,
    sortedObservations: sortedObservations,

    parseDate: parseDate,
    formatDate: formatDate,
    daysBetween: daysBetween,
    change: change,
    doublingTime: doublingTime,
    summarise: summarise,
    summariseAll: summariseAll,

    formatValue: formatValue,
    formatDelta: formatDelta,
    formatPercent: formatPercent,
    formatLesion: formatLesion,
    format: format,

    storeKey: storeKey,
    serialise: serialise,
    save: save,
    load: load,
    remove: remove,
    list: list,
  };
})(typeof window !== "undefined" ? window : globalThis);
