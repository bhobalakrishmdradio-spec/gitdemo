/* ==========================================================================
   CT Console — report drafting.

   Findings and impression against the study on screen, saved locally so a
   draft survives a reload.

   Two rules from the base plan shape this:

     · A report is bound to one Study Instance UID. Changing study must never
       leave the previous study's text attached to the new one, so the draft
       is keyed on the study and swapped whenever the study does.

     · Drafts are the radiologist's words, not image data. They are kept
       apart from the DICOM objects and can be deleted independently.

   Storage is the browser's localStorage, which means the draft stays on this
   device and is readable by anyone with access to this browser profile. That
   is appropriate for a personal tool and is stated plainly in the UI.
   ========================================================================== */
(function (global) {
  "use strict";

  var PREFIX = "ctconsole.report.";
  /* 2: records carry a revision number, an attribution and a history. A
     version 1 record still loads — every new field is optional and defaults
     to the unsigned state, which is what an old draft was. */
  var VERSION = 2;

  /* How many superseded revisions one record keeps. A report amended more
     than this many times is not a storage problem worth solving here; the
     oldest is dropped and the UI says the history is truncated. */
  var MAX_HISTORY = 20;

  /* What a typed attribution may be. Long enough for "Dr A. B. Surname,
     FRCR, Consultant Radiologist", short enough not to be a paragraph. */
  var MAX_SIGNATURE = 120;

  /*
   * The three states a report can be in.
   *
   *   draft     — editable, never signed.
   *   final     — signed, and the text is locked. Pressing Amend reopens it.
   *   amending  — a signed report reopened for amendment. The last signed
   *               revision is in the history and still readable; the live
   *               text is the amendment in progress.
   *
   * "Amended" is not a fourth state: it is a final report whose history is
   * not empty, which is the same thing and cannot drift out of step with it.
   */
  var STATUSES = ["draft", "final", "amending"];

  /** Section order is the order a report is read in. */
  var SECTIONS = [
    { key: "history", label: "Clinical history" },
    { key: "technique", label: "Technique" },
    // Comparison is its own section because the imported templates have one,
    // and folding it into Findings buries the single line that says whether
    // a prior was looked at.
    { key: "comparison", label: "Comparison" },
    { key: "findings", label: "Findings" },
    { key: "impression", label: "Impression" },
  ];

  /**
   * Templates live in their own module: the imported collection carries
   * third-party copyright and its own licence, which does not belong mixed
   * into this file's storage code.
   */
  function templates() {
    return (global.CTTemplates && global.CTTemplates.TEMPLATES) || {};
  }

  function key(studyUid) { return PREFIX + studyUid; }

  /** Does this record hold a signature or a history? */
  function hasSignedWork(data) {
    if (!data) return false;
    return (typeof data.rev === "number" && data.rev > 0) ||
      (Array.isArray(data.revisions) && data.revisions.length > 0);
  }

  /**
   * May `live` replace what is stored under this study, or would that throw
   * away work it never saw?
   *
   * Nothing in this viewer used to ask. A save wrote, and an empty report
   * removed the record outright, so the last tab to touch a study won with
   * whatever it happened to be holding. Two tabs is not an exotic case for
   * one reader — a prior opened beside a current study is two tabs — and the
   * failures were the worst this module has:
   *
   *   - A tab opened BEFORE a report was signed holds an empty draft bound to
   *     that study. Signing in the other tab stored a final report. Closing
   *     or reloading the first tab ran its flush, found its own report empty,
   *     and DELETED the signed one. No confirmation and no toast, while the
   *     tab that signed it still read "Final · v1".
   *   - One keystroke in that same stale tab replaced the signed report with
   *     an unsigned draft holding different wording and no history.
   *
   * So a write that would discard a signature or a revision history, coming
   * from a report carrying neither, is refused. The rule is deliberately
   * narrow: it does not merge, and it never blocks a report with signed work
   * of its own — amending, re-signing and discarding all still write. It
   * stops a blank erasing a signature, and nothing else.
   */
  function mayReplace(stored, live) {
    if (!hasSignedWork(stored)) return { ok: true, why: "" };
    if (hasSignedWork(live)) return { ok: true, why: "" };
    return {
      ok: false,
      why: "A signed report" + (stored.rev ? " (v" + stored.rev + ")" : "") +
        " is already stored for this study, and this tab never saw it. " +
        "Nothing has been overwritten. Reload to read it.",
    };
  }

  /**
   * A timestamp a reader in another country can rely on.
   *
   * These were `new Date(x).toLocaleString()`, which renders differently in
   * every browser for the same instant in the same file, and carries no time
   * zone at all — so a report signed at 23:40 in Delhi and read at 19:10 in
   * London looked as though it had been read before it was written. The
   * stored value stays ISO-8601 UTC, which is the right thing to store; only
   * the display of it changes.
   */
  function stamp(iso, opts) {
    if (global.CTLocale) return global.CTLocale.formatStamp(iso, opts);
    return new Date(iso).toISOString();
  }

  function empty() {
    var out = {
      version: VERSION,
      status: "draft",
      keyImages: [],
      // Attribution for any template inserted, so a report built from
      // third-party wording carries its credit into the exported text.
      credits: [],
      updated: null,
      // Signing. `rev` is the number of the last signed revision: 0 means
      // never signed, so a draft and a first final are never confused.
      rev: 0,
      signedBy: null,
      signedAt: null,
      // Named `revisions`, not `history`: "history" is already a SECTION key
      // (Clinical history), and a record field sharing a section's name is
      // overwritten by the loop below — which is how the first draft of this
      // code replaced the clinical history with an array of revisions.
      revisions: [],
    };
    SECTIONS.forEach(function (s) { out[s.key] = ""; });
    return out;
  }

  /** A superseded revision, stripped to what is worth keeping. */
  function snapshot(data) {
    var out = {
      rev: data.rev,
      signedBy: data.signedBy || null,
      signedAt: data.signedAt || null,
      keyImageCount: (data.keyImages || []).length,
      creditCount: (data.credits || []).length,
    };
    SECTIONS.forEach(function (s) { out[s.key] = data[s.key] || ""; });
    return out;
  }

  /** Read one superseded revision back from storage, defensively. */
  function readRevision(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.rev !== "number" || !isFinite(raw.rev) || raw.rev < 1) return null;
    var out = {
      rev: Math.floor(raw.rev),
      signedBy: typeof raw.signedBy === "string"
        ? raw.signedBy.slice(0, MAX_SIGNATURE) : null,
      signedAt: typeof raw.signedAt === "string" ? raw.signedAt.slice(0, 40) : null,
      keyImageCount: typeof raw.keyImageCount === "number" &&
        isFinite(raw.keyImageCount) ? Math.max(0, Math.floor(raw.keyImageCount)) : 0,
    };
    SECTIONS.forEach(function (s) {
      out[s.key] = typeof raw[s.key] === "string" ? raw[s.key] : "";
    });
    return out;
  }

  /**
   * Read the draft for one study. Returns a blank draft rather than null, so
   * a caller can never accidentally show another study's text.
   */
  function load(studyUid) {
    if (!studyUid) return empty();
    try {
      var raw = global.localStorage.getItem(key(studyUid));
      if (!raw) return empty();
      var parsed = JSON.parse(raw);
      var out = empty();
      SECTIONS.forEach(function (s) {
        if (typeof parsed[s.key] === "string") out[s.key] = parsed[s.key];
      });
      out.status = STATUSES.indexOf(parsed.status) >= 0 ? parsed.status : "draft";
      out.keyImages = readKeyImages(parsed.keyImages);
      out.credits = (Array.isArray(parsed.credits) ? parsed.credits : [])
        .filter(function (c) { return typeof c === "string"; }).slice(0, 40);
      out.updated = parsed.updated || null;
      out.rev = typeof parsed.rev === "number" && isFinite(parsed.rev) && parsed.rev > 0
        ? Math.floor(parsed.rev) : 0;
      out.signedBy = typeof parsed.signedBy === "string"
        ? parsed.signedBy.slice(0, MAX_SIGNATURE) : null;
      out.signedAt = typeof parsed.signedAt === "string"
        ? parsed.signedAt.slice(0, 40) : null;
      out.revisions = (Array.isArray(parsed.revisions) ? parsed.revisions : [])
        .map(readRevision)
        .filter(Boolean)
        .slice(-MAX_HISTORY);
      /*
       * A record claiming to be signed with nothing to show for it is not
       * trusted into the signed states: it would print an attribution line
       * with no name in it.
       *
       * The two states need different evidence, and conflating them was a
       * bug. A `final` record must carry a revision number AND a name. An
       * `amending` one must NOT be required to carry a name, because amend()
       * deliberately clears it — the signature belongs to the revision now in
       * the history, not to the amendment being written. Requiring one
       * demoted every amending record the moment it was read back: the
       * revision counter reset to zero, "Discard amendment" vanished, and
       * signing again issued a second document also called v1. What an
       * amendment must show for itself is the revision it supersedes, and
       * that is in the history.
       */
      var backed = out.status === "amending"
        ? out.rev > 0 && out.revisions.length > 0
        : out.rev > 0 && !!out.signedBy;
      if ((out.status === "final" || out.status === "amending") && !backed) {
        out.status = "draft";
        out.rev = 0;
        out.signedBy = null;
        out.signedAt = null;
      }
      return out;
    } catch (err) {
      // A corrupt or blocked store must not take the viewer down with it.
      return empty();
    }
  }

  /** How many captures one report may hold; see readKeyImages(). */
  var MAX_KEY_IMAGES = 24;

  /**
   * Read key images back from storage, defensively.
   *
   * Everything here came out of localStorage, which is not a trust
   * boundary: anything running on this origin can write it, and a
   * hand-edited or corrupted store is ordinary. The thumbnail is then put
   * into an <img src>, so a value like `x" onerror="…` would be script
   * execution rather than a broken image. Only a bounded data: URL for an
   * image is accepted, and the caption is forced to a string.
   */
  function readKeyImages(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length && out.length < MAX_KEY_IMAGES; i++) {
      var k = raw[i];
      if (!k || typeof k.thumb !== "string") continue;
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(k.thumb)) continue;
      if (k.thumb.length > 2 * 1024 * 1024) continue;
      out.push({
        thumb: k.thumb,
        caption: typeof k.caption === "string" ? k.caption.slice(0, 200) : "",
      });
    }
    return out;
  }

  function save(studyUid, data) {
    if (!studyUid) return false;
    var record = {
      version: VERSION,
      status: STATUSES.indexOf(data.status) >= 0 ? data.status : "draft",
      keyImages: (data.keyImages || []).slice(0, MAX_KEY_IMAGES),
      credits: data.credits || [],
      updated: new Date().toISOString(),
      rev: data.rev || 0,
      signedBy: data.signedBy || null,
      signedAt: data.signedAt || null,
      revisions: (data.revisions || []).slice(-MAX_HISTORY),
    };
    SECTIONS.forEach(function (s) { record[s.key] = data[s.key] || ""; });
    try {
      global.localStorage.setItem(key(studyUid), JSON.stringify(record));
      return record.updated;
    } catch (err) {
      // Quota exhausted, or storage blocked. The caller has to say so: a
      // report that silently stops saving is the one failure here that
      // costs work rather than convenience.
      return false;
    }
  }

  function remove(studyUid) {
    try { global.localStorage.removeItem(key(studyUid)); return true; }
    catch (err) { return false; }
  }

  /** Study UIDs that have a stored draft. */
  function list() {
    var out = [];
    try {
      for (var i = 0; i < global.localStorage.length; i++) {
        var k = global.localStorage.key(i);
        if (k && k.indexOf(PREFIX) === 0) out.push(k.slice(PREFIX.length));
      }
    } catch (err) { /* storage unavailable */ }
    return out;
  }

  /** True when there is anything worth keeping. */
  function isEmpty(data) {
    return SECTIONS.every(function (s) { return !(data[s.key] || "").trim(); }) &&
      !(data.keyImages && data.keyImages.length);
  }

  /* ----------------------------------------------------------------------
   * Signing, amending, and the history
   *
   * What this is, stated plainly because the words "sign" and "signature"
   * carry weight this cannot support: a name typed on this device, stored
   * in this browser alongside the text. It is an attribution, not an
   * identity check and not a cryptographic signature. Anyone who can open
   * this browser profile can edit the stored record, history included, and
   * deleting the draft deletes the history with it. So it is a record of
   * what the reader did, useful to the reader; it is not an audit trail and
   * must never be described as one.
   *
   * What it does buy, and the reason it exists: once a report is signed the
   * text is locked, so it cannot be changed by accident. Changing it takes
   * an explicit amendment, which keeps the superseded wording readable. A
   * signed report that can be silently edited is worse than an unsigned
   * one, because its signature means nothing.
   * -------------------------------------------------------------------- */

  /** Is this report locked against editing? */
  function isLocked(data) {
    return !!data && data.status === "final";
  }

  /** Has this report ever been signed? */
  function isSigned(data) {
    return !!data && data.rev > 0 && !!data.signedBy;
  }

  /** The label a reader should see for the state this report is in. */
  function statusLabel(data) {
    if (!data) return "No report";
    if (data.status === "final") {
      return (data.revisions && data.revisions.length ? "Amended" : "Final") +
        " · v" + data.rev;
    }
    if (data.status === "amending") {
      return "Amendment in progress · v" + data.rev + " is the last signed";
    }
    return isSigned(data) ? "Draft" : "Draft — not signed";
  }

  /**
   * Sign the report as it stands.
   *
   * Returns { ok: true, data } or { ok: false, why }. Refuses an empty
   * report and refuses an empty name: an attribution with no name in it is
   * worse than none, because it looks like one.
   */
  function finalise(data, by) {
    if (!data) return { ok: false, why: "There is no report to sign." };
    if (isLocked(data)) {
      return { ok: false, why: "This report is already signed. Amend it to make a change." };
    }
    if (isEmpty(data)) {
      return { ok: false, why: "There is nothing in this report to sign." };
    }
    var name = String(by == null ? "" : by).trim().slice(0, MAX_SIGNATURE);
    if (!name) {
      return { ok: false, why: "A signed report needs the name of the reader signing it." };
    }
    var out = clone(data);
    out.rev = (data.rev || 0) + 1;
    out.status = "final";
    out.signedBy = name;
    out.signedAt = new Date().toISOString();
    return { ok: true, data: out };
  }

  /**
   * Reopen a signed report for amendment.
   *
   * The signed revision goes into the history first, so the wording that was
   * issued stays readable next to the wording that replaces it. That is the
   * whole point of an amendment: the reader who acted on v1 needs to be able
   * to see what v1 said.
   */
  function amend(data) {
    if (!data) return { ok: false, why: "There is no report to amend." };
    if (!isLocked(data)) {
      return { ok: false, why: "Only a signed report can be amended." };
    }
    var out = clone(data);
    out.revisions = (data.revisions || []).concat([snapshot(data)]).slice(-MAX_HISTORY);
    out.status = "amending";
    // The previous signature belongs to the revision now in the history, not
    // to the text being edited. Leaving it in place would show the amendment
    // as already signed by whoever signed the version before it.
    out.signedBy = null;
    out.signedAt = null;
    return { ok: true, data: out };
  }

  /** Abandon an amendment and go back to the revision that was signed. */
  function discardAmendment(data) {
    if (!data || data.status !== "amending") {
      return { ok: false, why: "No amendment is in progress." };
    }
    var prev = (data.revisions || [])[(data.revisions || []).length - 1];
    if (!prev) {
      return { ok: false, why: "The signed revision is no longer in this record." };
    }
    var out = clone(data);
    out.revisions = data.revisions.slice(0, -1);
    out.status = "final";
    out.rev = prev.rev;
    out.signedBy = prev.signedBy;
    out.signedAt = prev.signedAt;
    SECTIONS.forEach(function (s) { out[s.key] = prev[s.key] || ""; });

    /*
     * Anything attached during the abandoned amendment goes with it.
     *
     * This used to restore only the text, so a key image or a template
     * credit added while amending survived the discard: the report went back
     * to reading "Final · v1" but exported evidence that was never part of
     * v1. The escape hatch has to put back the document that was issued, not
     * a hybrid of it. The count is what the snapshot records, so images
     * added after it are dropped from the end; a reader who both removed and
     * added one during the amendment is told how many went.
     */
    var kept = typeof prev.keyImageCount === "number" ? prev.keyImageCount : 0;
    var had = (out.keyImages || []).length;
    out.keyImages = (out.keyImages || []).slice(0, kept);
    out.credits = typeof prev.creditCount === "number"
      ? (out.credits || []).slice(0, prev.creditCount)
      : (out.credits || []);
    return {
      ok: true,
      data: out,
      dropped: Math.max(0, had - kept),
    };
  }

  function clone(data) {
    var out = {};
    Object.keys(data).forEach(function (k) {
      out[k] = Array.isArray(data[k]) ? data[k].slice() : data[k];
    });
    return out;
  }

  /* ----------------------------------------------------------------------
   * The advisor
   *
   * A short list of things worth a second look before a report is signed.
   * Every check is specific enough to act on and says what it looked at,
   * because a warning a reader cannot verify is one they learn to dismiss —
   * and a checker that cries wolf is worse than no checker, since it trains
   * the reader to click through the one that mattered.
   *
   * It warns. It does not block, and it is not a second opinion: none of
   * these look at the images. The reader is the authority on the report.
   * -------------------------------------------------------------------- */

  var SIDES = [
    { word: "right", re: /\bright\b/gi },
    { word: "left", re: /\bleft\b/gi },
  ];

  function countOf(text, re) {
    var m = String(text || "").match(re);
    return m ? m.length : 0;
  }

  /**
   * Which templates' wording a section still carries verbatim.
   *
   * The README's own warning: "a template inserted and signed unread is a
   * normal report on an abnormal study". This is the check for exactly that,
   * and it is an equality test rather than a guess — a section is only
   * flagged when it is character-for-character what the template put there.
   */
  function uneditedTemplateSections(data) {
    var tpls = templates();
    var out = [];
    SECTIONS.forEach(function (sec) {
      var text = (data[sec.key] || "").trim();
      if (!text) return;
      // One finding per section, not one per template that happens to match.
      // Several templates share the same Technique and Comparison wording,
      // so the first draft of this reported the same unedited section eight
      // times over and buried the other advice under it.
      var hits = Object.keys(tpls).filter(function (k) {
        var tplText = (tpls[k] && tpls[k][sec.key] || "").trim();
        return tplText && tplText === text;
      });
      if (!hits.length) return;
      out.push({
        section: sec.label,
        template: tpls[hits[0]].label,
        shared: hits.length,
      });
    });
    return out;
  }

  /**
   * Advice on a report. `context` is optional and carries what this module
   * cannot see: { measurements: <how many exist in the study now> }.
   *
   * Each item is { level: "warn" | "note", what, detail }. "warn" is
   * something to resolve before signing; "note" is for information.
   */
  function advise(data, context) {
    var out = [];
    if (!data) return out;
    var ctx = context || {};

    var open = global.CTTemplates ? global.CTTemplates.placeholders(data, SECTIONS) : [];
    if (open.length) {
      out.push({
        level: "warn",
        what: open.length + " placeholder" + (open.length === 1 ? "" : "s") +
          " still unfilled",
        detail: open.slice(0, 6).map(function (h) {
          return h.section + ": " + h.text;
        }).join("  ·  ") + (open.length > 6 ? "  ·  and " + (open.length - 6) + " more" : ""),
      });
    }

    var findings = (data.findings || "").trim();
    var impression = (data.impression || "").trim();
    if (!findings) {
      out.push({ level: "warn", what: "Findings are empty",
                 detail: "Nothing has been written in the Findings section." });
    }
    if (findings && !impression) {
      out.push({ level: "warn", what: "Impression is empty",
                 detail: "There are findings but no impression. The impression is " +
                   "the part most referrers read." });
    }

    uneditedTemplateSections(data).forEach(function (hit) {
      out.push({
        level: "warn",
        what: hit.section + " is still the template's wording, unchanged",
        detail: "Character for character what the \"" + hit.template + "\" template " +
          "inserted" + (hit.shared > 1 ? " (and " + (hit.shared - 1) + " other" +
            (hit.shared > 2 ? "s" : "") + " that word it the same)" : "") +
          ". Templates state normal findings by default, so this reads as a " +
          "normal study whether or not it is one.",
      });
    });

    /* Laterality. Only flagged where the two sections contradict each other:
       counting sides across the whole report would fire on every study of a
       paired organ.

       A report that says it covers both sides is not contradicting itself,
       however each section then emphasises one. "Bilateral pleural
       effusions, larger on the right" against "Bilateral pleural effusions.
       Left basal atelectasis." is two correct statements about a bilateral
       finding, and it used to warn — the commonest chest and renal phrasing
       in practice, which is exactly the warning that trains a reader to
       click through the one that mattered. */
    var bilateral = /\b(bilateral|bilaterally|both\s+(sides|lungs|kidneys|breasts|hips|knees|shoulders|adnexa|lobes))\b/i;
    var saysBoth = bilateral.test(findings) || bilateral.test(impression);
    var fSides = SIDES.filter(function (s) { return countOf(findings, s.re) > 0; });
    var iSides = SIDES.filter(function (s) { return countOf(impression, s.re) > 0; });
    if (!saysBoth &&
        fSides.length === 1 && iSides.length === 1 && fSides[0].word !== iSides[0].word) {
      out.push({
        level: "warn",
        what: "The findings and the impression name different sides",
        detail: "Findings say \"" + fSides[0].word + "\"; the impression says \"" +
          iSides[0].word + "\". One of them is wrong, or the report covers both " +
          "and should say so.",
      });
    }

    /* Measurements quoted in the text that no longer exist in the study.
       Only fires when the text carries the line shape that "Insert
       measurements" writes and there is now nothing to back it. */
    /* The impression is scanned too. It is the part most referrers read —
       which this module argues two checks earlier — and a size quoted only
       there used to pass unremarked. */
    var sizeRe = /^\s*[-·•]?\s*\S.*\b\d+(\.\d+)?\s*(mm|cm|mm²|cm²|HU)\b/mi;
    var sized = sizeRe.test(findings) ? "findings"
      : (sizeRe.test(impression) ? "impression" : "");
    if (ctx.measurements === 0 && sized) {
      out.push({
        level: "warn",
        what: "The " + sized + (sized === "findings" ? " quote" : " quotes") +
          " a size, but the study holds no measurement",
        detail: "There is a number with units in the " + sized + " and nothing " +
          "measured on the images to back it. Either it was measured and then " +
          "deleted, or it was typed from somewhere else.",
      });
    }

    if (!(data.keyImages || []).length) {
      out.push({ level: "note", what: "No key images attached",
                 detail: "Nothing to show alongside the text." });
    }
    if (data.status === "amending") {
      out.push({ level: "note", what: "This is an amendment to v" + data.rev,
                 detail: "Signing it will issue v" + ((data.rev || 0) + 1) +
                   "; v" + data.rev + " stays readable in the history." });
    }
    return out;
  }

  /** How many of the advisor's items are worth resolving before signing. */
  function warningCount(advice) {
    return (advice || []).filter(function (a) { return a.level === "warn"; }).length;
  }

  /**
   * Render a report as plain text, ready to paste into a reporting system.
   * `header` carries the study identity; sections with no text are omitted
   * rather than printed as empty headings.
   */
  function format(header, data, opts) {
    var lines = [];
    (header || []).forEach(function (row) {
      if (row[1]) lines.push(row[0] + ": " + row[1]);
    });
    if (lines.length) lines.push("");

    SECTIONS.forEach(function (s) {
      var text = (data[s.key] || "").trim();
      if (!text) return;
      lines.push(s.label.toUpperCase());
      lines.push(text);
      lines.push("");
    });

    if (data.keyImages && data.keyImages.length) {
      lines.push("KEY IMAGES");
      data.keyImages.forEach(function (img, i) {
        lines.push("  " + (i + 1) + ". " + img.caption);
      });
      lines.push("");
    }

    // Unfilled placeholders are called out in the exported text as well as
    // on screen: a report is most dangerous once it has left the viewer.
    var open = (global.CTTemplates ? global.CTTemplates.placeholders(data, SECTIONS) : []);
    if (open.length) {
      lines.push("UNFILLED PLACEHOLDERS (" + open.length + ")");
      open.forEach(function (h) { lines.push("  " + h.section + ": " + h.text); });
      lines.push("");
    }

    lines.push("[" + statusLabel(data) + "]");
    if (isSigned(data) && data.status === "final") {
      lines.push("Reported by: " + data.signedBy);
      if (data.signedAt) {
        lines.push("Signed: " + stamp(data.signedAt, { seconds: true }));
      }
      // Said in the exported text as well as on screen, because the export
      // is what leaves the building and gets read by someone who never saw
      // the viewer.
      lines.push("This attribution is a name typed into a local tool, not a " +
        "verified electronic signature.");
    }
    if (data.revisions && data.revisions.length) {
      lines.push("");
      lines.push("AMENDMENT HISTORY");
      data.revisions.slice().reverse().forEach(function (h) {
        lines.push("  v" + h.rev + " — " + (h.signedBy || "unsigned") +
          (h.signedAt ? ", " + stamp(h.signedAt) : "") +
          " (superseded)");
      });
    }
    if (data.updated) lines.push("Last edited: " + stamp(data.updated));

    if (data.credits && data.credits.length) {
      lines.push("");
      data.credits.forEach(function (c) { lines.push(c); });
    }
    /* One line, in every export, saying what produced it. The export is what
       leaves the building and is read by someone who never saw the viewer,
       so the one thing they cannot work out for themselves travels with it.
       The full statement is in the viewer under More -> Help. */
    if (global.CTLocale && opts && opts.build !== undefined) {
      lines.push("");
      lines.push(global.CTLocale.intendedUseFooter(opts.build));
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  /** The plain text of one superseded revision, for reading it back. */
  function formatRevision(header, rev) {
    var data = empty();
    SECTIONS.forEach(function (s) { data[s.key] = rev[s.key] || ""; });
    data.status = "final";
    data.rev = rev.rev;
    data.signedBy = rev.signedBy;
    data.signedAt = rev.signedAt;
    data.revisions = [];
    return format(header, data);
  }

  global.CTReport = {
    SECTIONS: SECTIONS,
    STATUSES: STATUSES,
    MAX_KEY_IMAGES: MAX_KEY_IMAGES,
    MAX_HISTORY: MAX_HISTORY,
    hasSignedWork: hasSignedWork,
    mayReplace: mayReplace,
    MAX_SIGNATURE: MAX_SIGNATURE,
    isLocked: isLocked,
    isSigned: isSigned,
    statusLabel: statusLabel,
    finalise: finalise,
    amend: amend,
    discardAmendment: discardAmendment,
    advise: advise,
    warningCount: warningCount,
    uneditedTemplateSections: uneditedTemplateSections,
    snapshot: snapshot,
    formatRevision: formatRevision,
    readKeyImages: readKeyImages,
    templates: templates,
    empty: empty,
    load: load,
    save: save,
    remove: remove,
    list: list,
    isEmpty: isEmpty,
    format: format,
  };
})(typeof window !== "undefined" ? window : globalThis);
