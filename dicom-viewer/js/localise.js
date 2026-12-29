/* ==========================================================================
   CT Console — locale-aware formatting, and the viewer's intended use.

   Two of this viewer's outputs are read by someone who was not sitting at
   it: the exported report, and a saved screenshot. Both get sent across
   borders. "03/04/2026" is the third of April to most of the world and the
   fourth of March in the United States, and there is no way for the reader
   to tell which one the writer meant. In a radiology report that is not a
   cosmetic problem — it is the difference between a baseline and a
   follow-up, and between a study done before an operation and one done
   after it.

   So this module exists to make one decision once, in one place, instead of
   leaving forty call sites each to pick a format:

     · Dates and times are written in ISO order, always. A numeric date
       printed by this viewer is YYYY-MM-DD and nothing else.

     · Where there is room, the ISO date is followed by a spelled month in
       brackets — 2026-04-15 (15 Apr 2026). The spelled month is built from
       a table in this file, not from Intl.DateTimeFormat. That is
       deliberate: Intl output depends on the reader's browser locale and on
       which ICU data that browser shipped with, so the same report would
       come out differently for the sender and the receiver. Two readers
       disagreeing about what a report says is the exact failure this
       module is here to stop. A caller with a translated interface can pass
       its own month names in; the ISO part never moves.

     · Numbers use a full stop for the decimal separator, everywhere, with
       no thousands separator at all. See `number` for why.

   It also holds the viewer's intended-use statement, as structured data, so
   the About panel, the screenshot footer and the exported report all say
   the same thing rather than three drifting copies of it.

   Nothing here reads the DOM, the clock or storage. Everything is a pure
   function of its arguments, so the tests can assert exact strings.
   ========================================================================== */
(function (global) {
  "use strict";

  /* What a missing, unparseable or non-finite value prints as. An em dash,
     matching the measurement engine, because a reader skims past a dash and
     stops at "NaN" — and "NaN" in a report looks like a defect in the study
     rather than an absent number. */
  var MISSING = "—";

  /* The viewer's interface is in English, so these are the month names the
     report is written in anyway. Overridable per call via opts.months. */
  var MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var MM_PER_INCH = 25.4;
  var PT_PER_INCH = 72;

  function mmToPt(mm) { return (mm / MM_PER_INCH) * PT_PER_INCH; }

  function isDigits(s) { return /^[0-9]+$/.test(s); }

  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function monthsOf(opts) {
    var m = opts && opts.months;
    return (m && m.length === 12) ? m : MONTHS_SHORT;
  }

  /* ----------------------------------------------------------------------
   * Dates
   *
   * A DICOM date (VR DA) is YYYYMMDD. In practice files also carry YYYY and
   * YYYYMM, because the sender did not have the day, and files carry
   * rubbish, because something upstream wrote rubbish. None of those three
   * is allowed to throw, and none of them is allowed to turn into a day the
   * file never stated. A viewer that renders "2026" as "2026-01-01" has
   * invented the first of January.
   * -------------------------------------------------------------------- */

  /** Days in a month, so 20260431 can be rejected rather than rolled over. */
  function daysInMonth(y, m) {
    if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
    return (m === 4 || m === 6 || m === 9 || m === 11) ? 30 : 31;
  }

  /**
   * Parse a DICOM date into everything a caller might want from it.
   *
   * Returns:
   *   raw        the string as it came out of the file
   *   valid      true only when the whole string was understood
   *   precision  "day" | "month" | "year" | "none" | "invalid"
   *   iso        "2026-04-15" / "2026-04" / "2026" / ""
   *   year, month, day   numbers, or null where the file did not say
   *   implausible  true for a date that parses but is not a believable
   *                study date. Informational only: the string still
   *                formats, because a 1900 birth date in a header is the
   *                file's statement, not this viewer's to correct.
   */
  function parseDate(value) {
    var raw = value == null ? "" : String(value).trim();
    var out = {
      raw: raw, valid: false, precision: "none", iso: "",
      year: null, month: null, day: null, implausible: false,
    };
    if (!raw) return out;
    if (!isDigits(raw) || (raw.length !== 4 && raw.length !== 6 && raw.length !== 8)) {
      out.precision = "invalid";
      return out;
    }
    var y = parseInt(raw.slice(0, 4), 10);
    if (!(y >= 1 && y <= 9999)) { out.precision = "invalid"; return out; }
    out.year = y;
    out.iso = raw.slice(0, 4);
    out.precision = "year";

    if (raw.length >= 6) {
      var m = parseInt(raw.slice(4, 6), 10);
      if (!(m >= 1 && m <= 12)) {
        return { raw: raw, valid: false, precision: "invalid", iso: "",
                 year: null, month: null, day: null, implausible: false };
      }
      out.month = m;
      out.iso += "-" + pad2(m);
      out.precision = "month";
    }
    if (raw.length === 8) {
      var d = parseInt(raw.slice(6, 8), 10);
      if (!(d >= 1 && d <= daysInMonth(y, out.month))) {
        return { raw: raw, valid: false, precision: "invalid", iso: "",
                 year: null, month: null, day: null, implausible: false };
      }
      out.day = d;
      out.iso += "-" + pad2(d);
      out.precision = "day";
    }
    out.valid = true;
    /* A year outside this range is real enough to print but is almost
       certainly a typo or a placeholder, and a caller may want to say so. */
    out.implausible = y < 1920 || y > 2100;
    return out;
  }

  /**
   * The numeric date, ISO order. This is what goes anywhere space is tight:
   * a table cell, a series card, the info panel.
   *
   * A partial date keeps its own precision — "2026-04", "2026" — so the
   * reader can see that the file did not state a day. A date that could not
   * be understood prints as the file wrote it, so the reader can see the
   * actual contents of the header rather than a dash that hides them.
   */
  function formatDate(value, opts) {
    var p = parseDate(value);
    if (p.precision === "none") return (opts && opts.empty !== undefined) ? opts.empty : "";
    if (!p.valid) return p.raw;
    return p.iso;
  }

  /**
   * The date with its month spelled out alongside, for a report header, the
   * About panel, or anywhere a sentence is being read rather than scanned.
   *
   * The ISO form comes first and is always there; the bracketed form is a
   * courtesy, not the record. A year-only date gets no bracket, because
   * "2026 (2026)" is noise.
   */
  function formatDateLong(value, opts) {
    var p = parseDate(value);
    if (p.precision === "none") return (opts && opts.empty !== undefined) ? opts.empty : "";
    if (!p.valid) return p.raw;
    var months = monthsOf(opts);
    if (p.precision === "year") return p.iso;
    if (p.precision === "month") return p.iso + " (" + months[p.month - 1] + " " + p.year + ")";
    return p.iso + " (" + p.day + " " + months[p.month - 1] + " " + p.year + ")";
  }

  /* ----------------------------------------------------------------------
   * Times
   *
   * A DICOM time (VR TM) is HHMMSS.FFFFFF, and like a date it is routinely
   * truncated: "14", "1432", "143205". Fractional seconds are dropped — no
   * report has ever needed a microsecond, and printing one implies the
   * scanner's clock was that good.
   * -------------------------------------------------------------------- */

  function parseTime(value) {
    var raw = value == null ? "" : String(value).trim();
    var out = { raw: raw, valid: false, precision: "none", text: "",
                hour: null, minute: null, second: null };
    if (!raw) return out;
    var m = /^([0-9]{2})(?:([0-9]{2})(?:([0-9]{2})(?:\.([0-9]+))?)?)?$/.exec(raw);
    if (!m) { out.precision = "invalid"; return out; }
    var h = parseInt(m[1], 10);
    if (h > 23) { out.precision = "invalid"; return out; }
    out.hour = h;
    out.text = pad2(h);
    out.precision = "hour";
    if (m[2] !== undefined) {
      var mi = parseInt(m[2], 10);
      if (mi > 59) { out.precision = "invalid"; out.hour = null; out.text = ""; return out; }
      out.minute = mi;
      out.text += ":" + pad2(mi);
      out.precision = "minute";
    }
    if (m[3] !== undefined) {
      /* 60 is a leap second. It is legal and it is not worth rejecting a
         whole timestamp over. */
      var s = parseInt(m[3], 10);
      if (s > 60) { out.precision = "invalid"; out.hour = null; out.minute = null; out.text = ""; return out; }
      out.second = s;
      out.text += ":" + pad2(s);
      out.precision = "second";
    }
    out.valid = true;
    return out;
  }

  /** 24-hour clock, colon-separated. No am/pm: "12:00 AM" is read wrong by
      enough people often enough that a 24-hour clock is the safer default,
      and it is what every DICOM header is already in. */
  function formatTime(value, opts) {
    var p = parseTime(value);
    if (p.precision === "none") return (opts && opts.empty !== undefined) ? opts.empty : "";
    if (!p.valid) return p.raw;
    return p.text;
  }

  /** A DICOM date and a DICOM time from two separate tags, joined. */
  function formatDateTime(dateValue, timeValue, opts) {
    var d = formatDate(dateValue, opts);
    var t = formatTime(timeValue, opts);
    if (!d) return t;
    if (!t) return d;
    return d + " " + t;
  }

  /**
   * A DICOM datetime (VR DT): YYYYMMDDHHMMSS.FFFFFF±ZZXX, any tail absent.
   *
   * The offset is kept and printed, because that is the one piece of a
   * timestamp that tells a reader in another country which clock it was on.
   */
  function parseDateTime(value) {
    var raw = value == null ? "" : String(value).trim();
    var out = { raw: raw, valid: false, text: "", date: null, time: null, offset: null };
    if (!raw) return out;
    var m = /^([0-9]{4,14})(\.[0-9]+)?(?:([+-])([0-9]{2})([0-9]{2}))?$/.exec(raw);
    if (!m || m[1].length % 2 !== 0) { out.text = raw; return out; }
    var digits = m[1];
    var d = parseDate(digits.slice(0, Math.min(8, digits.length)));
    if (!d.valid) { out.text = raw; return out; }
    var t = digits.length > 8 ? parseTime(digits.slice(8)) : null;
    if (t && !t.valid) { out.text = raw; return out; }
    out.date = d;
    out.time = t;
    out.text = d.iso + (t ? " " + t.text : "");
    if (m[3]) {
      var oh = parseInt(m[4], 10), om = parseInt(m[5], 10);
      if (oh <= 14 && om <= 59) {
        out.offset = m[3] + pad2(oh) + ":" + pad2(om);
        out.text += " (UTC" + out.offset + ")";
      } else {
        out.text = raw;
        return out;
      }
    }
    out.valid = true;
    return out;
  }

  function formatDicomDateTime(value, opts) {
    var p = parseDateTime(value);
    if (!p.raw) return (opts && opts.empty !== undefined) ? opts.empty : "";
    return p.text;
  }

  /* ----------------------------------------------------------------------
   * Age
   *
   * VR AS: three digits and a unit — 047Y, 018M, 003W, 012D. The leading
   * zeros are padding, not precision, and the unit letter alone is not
   * obvious to every reader: "18M" has been read as 18 minutes.
   * -------------------------------------------------------------------- */

  var AGE_UNITS = { Y: "y", M: "mo", W: "wk", D: "d" };

  function formatAge(value, opts) {
    var raw = value == null ? "" : String(value).trim().toUpperCase();
    if (!raw) return (opts && opts.empty !== undefined) ? opts.empty : "";
    var m = /^([0-9]{1,3})([YMWD])$/.exec(raw);
    if (!m) return raw;
    var n = parseInt(m[1], 10);
    return n + " " + AGE_UNITS[m[2]];
  }

  /* ----------------------------------------------------------------------
   * A wall-clock stamp for something this viewer did
   *
   * Report timestamps are the viewer's own, not the scanner's: when a draft
   * was last edited, when it was signed. `new Date(...).toLocaleString()`
   * is what the code did before, and it produces "4/15/2026, 2:32:05 PM" in
   * one browser and "15.04.2026, 14:32:05" in another, for the same instant
   * in the same exported file.
   *
   * The offset is printed because a signing time with no zone on it is not
   * a time: a report signed at 23:40 in Delhi and read at 19:10 in London
   * looks as though it was read before it was written.
   *
   * `offsetMinutes` is a parameter so this stays a pure function and the
   * tests can pin it. Callers normally leave it out, and then the device's
   * own offset is used.
   */
  function formatStamp(when, opts) {
    opts = opts || {};
    var d = (when instanceof Date) ? when : new Date(when);
    if (!d || isNaN(d.getTime())) return MISSING;
    var off = opts.offsetMinutes;
    if (off === undefined || off === null) off = -d.getTimezoneOffset();
    off = Math.round(off);
    var shifted = new Date(d.getTime() + off * 60000);
    var text =
      shifted.getUTCFullYear() + "-" + pad2(shifted.getUTCMonth() + 1) + "-" +
      pad2(shifted.getUTCDate()) + " " +
      pad2(shifted.getUTCHours()) + ":" + pad2(shifted.getUTCMinutes());
    if (opts.seconds) text += ":" + pad2(shifted.getUTCSeconds());
    var sign = off < 0 ? "-" : "+";
    var abs = Math.abs(off);
    return text + " (UTC" + sign + pad2(Math.floor(abs / 60)) + ":" + pad2(abs % 60) + ")";
  }

  /* ----------------------------------------------------------------------
   * Numbers
   *
   * THE DECIMAL SEPARATOR IS A FULL STOP, EVERYWHERE, AND IS NOT
   * NEGOTIABLE BY LOCALE.
   *
   * The reason is not tidiness. "153,3 mm" rendered for a German reader and
   * pasted into a report read in the United States is read as two numbers,
   * 153 and 3, or as 1533 with a thousands separator in it. A measurement
   * that changes value depending on who opens the file is worse than one
   * that looks foreign. The same argument kills the thousands separator in
   * either direction: "1,234" is one thousand two hundred and thirty-four
   * to one reader and 1.234 to another, and "1 234" survives one
   * copy-paste out of three. So: a full stop for the decimal point, no
   * grouping at all, and a measurement that means the same thing in every
   * country it is read in.
   *
   * The interface language can be translated. The numbers cannot.
   * -------------------------------------------------------------------- */

  /* Above this, toFixed starts returning exponential notation on its own
     and a long run of digits stops being readable anyway. */
  var BIG = 1e15;

  /** Matches the measurement engine: a tenth below 100, whole above it. */
  function autoDecimals(n) { return Math.abs(n) >= 100 ? 0 : 1; }

  /**
   * Format a number for a reader.
   *
   * opts.decimals  fixed decimal places; omitted, the rule above applies
   * opts.unit      appended after a single space
   * opts.missing   what a non-finite or absent value prints as
   * opts.plus      prefix a "+" on positives (for a change since a prior)
   *
   * NaN, Infinity and -Infinity all become the missing marker. They arrive
   * here from a divide by zero on an ROI with no pixels in it, or from a
   * spacing tag of "0", and the one thing they must never do is reach a
   * reader as the word "NaN" inside a report.
   */
  function number(v, opts) {
    opts = opts || {};
    var missing = opts.missing === undefined ? MISSING : opts.missing;
    if (v === null || v === undefined || v === "") return missing;
    var n = typeof v === "number" ? v : Number(v);
    if (typeof n !== "number" || !isFinite(n)) return missing;

    var dp = (opts.decimals === undefined || opts.decimals === null)
      ? autoDecimals(n) : Math.max(0, Math.min(20, opts.decimals | 0));
    var unit = opts.unit ? " " + opts.unit : "";
    var neg = n < 0;
    var abs = Math.abs(n);
    var body;

    if (abs >= BIG) {
      /* Not a measurement any more — a voxel count or a corrupt tag. Say so
         in a form that cannot be mistaken for a plausible millimetre
         figure, rather than printing twenty-two digits. */
      body = abs.toExponential(Math.max(1, dp));
    } else {
      body = abs.toFixed(dp);
      if (parseFloat(body) === 0 && abs > 0) {
        /* Rounds away to nothing at this precision. "0.0" for a 40 micron
           measurement is a statement that it was zero, which it was not. */
        var floor = dp === 0 ? "1" : "0." + new Array(dp).join("0") + "1";
        return (neg ? "> -" : "< ") + floor + unit;
      }
      if (parseFloat(body) === 0) neg = false;   /* never print "-0.0" */
    }
    var sign = neg ? "-" : (opts.plus && parseFloat(body) !== 0 ? "+" : "");
    return sign + body + unit;
  }

  /** A fixed number of decimals, for callers that know what they want. */
  function fixed(v, decimals, opts) {
    var o = {};
    for (var k in (opts || {})) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    o.decimals = decimals;
    return number(v, o);
  }

  /** An integer count. Plain digits, no grouping, for the reasons above. */
  function integer(v, opts) { return fixed(v, 0, opts); }

  /* ----------------------------------------------------------------------
   * Paper
   *
   * This matters for one concrete reason: a PDF or a print laid out for US
   * Letter and printed on A4 loses 18 mm off the bottom of the page, which
   * in an exported report is the signature line and the amendment history.
   * The other way round, A4 content on Letter loses the right-hand margin.
   * Either way the page looks finished and is not, and the reader has no
   * way to know a line is missing. So the size is an explicit choice with a
   * stated default, not whatever the print dialog last had.
   *
   * Points are derived from the millimetre figures rather than typed in
   * twice, so the two can never drift apart. Letter comes out at exactly
   * 612 x 792 pt; A4 at 595.28 x 841.89 pt.
   * -------------------------------------------------------------------- */

  function paperSize(id, label, widthMm, heightMm) {
    return {
      id: id,
      label: label,
      widthMm: widthMm,
      heightMm: heightMm,
      widthPt: mmToPt(widthMm),
      heightPt: mmToPt(heightMm),
      /* 15 mm all round: wide enough to clear the unprintable edge of every
         domestic printer worth naming, narrow enough not to waste a line. */
      marginMm: 15,
      marginPt: mmToPt(15),
    };
  }

  var PAPER = {
    a4: paperSize("a4", "A4", 210, 297),
    letter: paperSize("letter", "US Letter", 215.9, 279.4),
  };

  /* A4 is the default because it is the paper in every country this viewer
     is used for telereporting from or to, bar one. A reader in the US who
     wants Letter changes it once; a reader anywhere else never has to. */
  var DEFAULT_PAPER = "a4";

  /** Look up a paper size. An unknown name falls back to the default rather
      than returning nothing, because a missing page size cannot be laid out
      at all and silently using A4 is better than an exception mid-export. */
  function paper(id) {
    var key = String(id == null ? "" : id).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (key === "usletter") key = "letter";
    return PAPER[key] || PAPER[DEFAULT_PAPER];
  }

  /** "A4 · 210 × 297 mm" — for the export dialog. */
  function paperLabel(id) {
    var p = paper(id);
    return p.label + " · " + number(p.widthMm, { decimals: 0 }) + " × " +
      number(p.heightMm, { decimals: 0 }) + " mm";
  }

  /* ----------------------------------------------------------------------
   * The intended-use statement
   *
   * Written in the same register as the note on signing in report.js: a
   * reader writing down the limits of their own tool, for themselves and
   * for whoever gets the report. Not a disclaimer. The test for every line
   * here is whether it tells the reader something they could act on. "The
   * authors accept no liability" tells them nothing. "Clearing site data
   * deletes your reports" tells them to export the ones they care about.
   *
   * It is returned as structure, not prose, because the same words have to
   * appear in three places — the About panel, a screenshot footer, the
   * exported report — and three hand-maintained copies would be three
   * different statements within a month.
   *
   * The build identifier is a parameter. This file does not know the
   * version, the date, who made it or where, and it must not invent any of
   * them: a made-up version on a document that states what a tool is not
   * cleared for is the one place a fabrication would do real harm.
   * -------------------------------------------------------------------- */

  function buildLabel(build) {
    var s = build == null ? "" : String(build).trim();
    return s || "build not stated";
  }

  function intendedUse(build) {
    var id = buildLabel(build);
    return {
      title: "What this viewer is and is not",
      build: id,
      sections: [
        {
          key: "purpose",
          heading: "What it is for",
          lines: [
            "Viewing and measuring DICOM images on your own machine.",
            "It is written for a qualified reader — someone who can already read the study in front of them and knows what the numbers mean.",
            "Files are opened and rendered locally. Nothing is uploaded.",
          ],
        },
        {
          key: "status",
          heading: "Not a medical device",
          lines: [
            "This viewer is not cleared, certified or registered as a medical device in any jurisdiction.",
            "It carries no CE mark, no FDA clearance and no CDSCO licence.",
            "No part of it has been through a regulatory review.",
          ],
        },
        {
          key: "limits",
          heading: "Not validated for",
          lines: [
            "Primary diagnosis in place of a validated workstation.",
            "Mammography.",
            "Radiotherapy planning.",
            "Dose reporting.",
            "Anonymisation of any kind. The redaction tool covers one rectangle of one screenshot; it does not read the image and it does not touch the files or their headers.",
          ],
        },
        {
          key: "measurement",
          heading: "What a measurement here rests on",
          lines: [
            "Millimetres come from the Pixel Spacing the file carries. Where it is missing, measurements are reported in pixels and say so.",
            "A measurement is only as good as the metadata behind it. If a header is wrong, the number is wrong, and the viewer has no way to tell.",
            "Oblique and reconstructed planes inherit the spacing of the volume they were built from, so the same caveat reaches them too.",
          ],
        },
        {
          key: "storage",
          heading: "Where your reports and measurements live",
          lines: [
            "In one browser profile, on one device. They are not synced and they are not backed up.",
            "Clearing site data for this page deletes them, history included.",
            "Anyone who can open this browser profile can read them and change them.",
            "Export anything you need to keep.",
          ],
        },
        {
          key: "build",
          heading: "Build",
          lines: [id],
        },
      ],
    };
  }

  /**
   * One line, for the footer of a saved screenshot. A screenshot travels
   * further than the viewer does and arrives with no context at all, so it
   * carries the two facts that change how it should be read.
   */
  function intendedUseFooter(build) {
    return "Not a medical device — not validated for primary diagnosis · " + buildLabel(build);
  }

  /**
   * The whole statement as plain text, for the About panel's fallback and
   * for appending to an exported report.
   *
   * opts.bullet   marker for each line (default "- "); pass "" for none
   * opts.title    include the title line (default true)
   */
  function intendedUseText(build, opts) {
    opts = opts || {};
    var bullet = opts.bullet === undefined ? "- " : opts.bullet;
    var doc = intendedUse(build);
    var out = [];
    if (opts.title !== false) { out.push(doc.title); out.push(""); }
    doc.sections.forEach(function (s, i) {
      if (i) out.push("");
      out.push(s.heading);
      s.lines.forEach(function (l) { out.push(bullet + l); });
    });
    return out.join("\n");
  }

  /** The statement as report-ready lines, to push into CTReport.format's
      output without the caller knowing its shape. */
  function intendedUseLines(build) {
    return intendedUseText(build, { title: false, bullet: "  " }).split("\n");
  }

  global.CTLocale = {
    MISSING: MISSING,
    MONTHS_SHORT: MONTHS_SHORT,
    PAPER: PAPER,
    DEFAULT_PAPER: DEFAULT_PAPER,

    parseDate: parseDate,
    formatDate: formatDate,
    formatDateLong: formatDateLong,
    parseTime: parseTime,
    formatTime: formatTime,
    formatDateTime: formatDateTime,
    parseDateTime: parseDateTime,
    formatDicomDateTime: formatDicomDateTime,
    formatAge: formatAge,
    formatStamp: formatStamp,

    number: number,
    fixed: fixed,
    integer: integer,

    mmToPt: mmToPt,
    paper: paper,
    paperLabel: paperLabel,

    intendedUse: intendedUse,
    intendedUseText: intendedUseText,
    intendedUseLines: intendedUseLines,
    intendedUseFooter: intendedUseFooter,
  };
})(typeof window !== "undefined" ? window : globalThis);
