/* ==========================================================================
   CT Console — a client-side DICOM viewer and MPR / 3D workstation.

   Everything runs in the browser: files are parsed, reconstructed and
   rendered locally and nothing is ever uploaded. Built on the open-source
   `dicom-parser` library (vendored in js/vendor/), with the volume engine in
   volume.js and the WebGL2 volume renderer in vr.js.
   ========================================================================== */
(function () {
  "use strict";

  var V = window.CTVolume;
  var VR = window.CTVolumeRenderer;
  var MEAS = window.CTMeasure;
  var CODECS = window.CTCodecs;
  var FILTERS = window.CTFilters;
  var TRACK = window.CTTracker;
  var PDF = window.CTPdf;
  var LOC = window.CTLocale;
  var REPORT = window.CTReport;
  var TPL = window.CTTemplates;

  /* ---------------------------------------------------------------------
   * Constants
   * ------------------------------------------------------------------- */
  var UNCOMPRESSED_TRANSFER_SYNTAXES = {
    "1.2.840.10008.1.2": "implicit-little-endian",
    "1.2.840.10008.1.2.1": "explicit-little-endian",
    "1.2.840.10008.1.2.2": "explicit-big-endian",
  };

  var PRESETS = {
    lung: { ww: 1500, wc: -600, label: "Lung" },
    bone: { ww: 2000, wc: 480, label: "Bone" },
    brain: { ww: 80, wc: 40, label: "Brain" },
    soft: { ww: 400, wc: 40, label: "Soft" },
    abdomen: { ww: 400, wc: 50, label: "Abdomen" },
    mediastinum: { ww: 350, wc: 50, label: "Mediast." },
    angio: { ww: 600, wc: 150, label: "Angio" },
  };


  /**
   * Every pop-up menu, by its dom key.
   *
   * They live outside the toolbar as fixed-position siblings: the toolbar
   * scrolls horizontally, and a menu nested inside a scrolling container is
   * clipped — it can look perfectly visible while being unclickable.
   */
  var MENUS = ["openMenu", "orientMenu", "resetMenu", "toolMenu",
               "windowMenu", "moreMenu", "layoutMenu", "stackMenu",
               "compareMenu", "syncMenu"];
  var MPR_PLANES = ["axial", "coronal", "sagittal"];

  /*
   * The build, set by hand at each release. There is no build system here to
   * stamp one in, so this is it: a date, changed when the files change. The
   * About panel and the exported report quote it verbatim, and say "build not
   * stated" rather than invent one if it is ever left empty.
   */
  var BUILD = "2026-12-29";

  /**
   * A dictionary with no prototype, for anything keyed by untrusted text.
   *
   * Every key in these maps comes out of a DICOM header or out of local
   * storage, and a plain {} answers truthily for "__proto__", "constructor"
   * and "toString" whether or not anything was ever stored under them. A
   * real file whose Series Instance UID is the string "__proto__" was
   * therefore read as an already-loaded series and then used as one, which
   * threw and lost the file; and had the write been reached,
   * `map["__proto__"] = group` would have replaced the map's prototype
   * rather than adding a key. Object.create(null) has neither an inherited
   * key nor a __proto__ setter, so such a UID becomes an ordinary entry.
   */
  function dict(from) {
    var d = Object.create(null);
    if (from) Object.keys(from).forEach(function (k) { d[k] = from[k]; });
    return d;
  }

  // The 3D texture is packed once over the full diagnostic HU range so the
  // transfer-function presets can be expressed in real Hounsfield Units.
  var VR_WINDOW_LOW = -1024;
  var VR_WINDOW_HIGH = 3071;

  /* Window/level drag response.
   *
   * A fixed number of HU per pixel cannot work across the windows CT
   * actually uses: the same step that is barely perceptible on a lung window
   * (W1500) swings a brain window (W80) past its own width in a twitch. So
   * the width moves multiplicatively and the level steps in proportion to
   * the current width, which makes the gesture scale-invariant — it feels
   * identical wherever you start.
   */
  var WL_WIDTH_DOUBLE_PX = 160;   // drag this far right to double the width
  var WL_LEVEL_SPAN_PX = 250;     // drag this far down to shift level by one width
  var WL_MIN_WIDTH = 1;
  var WL_MAX_WIDTH = 20000;

  var MIN_ZOOM = 0.2;
  var MAX_ZOOM = 12;
  /*
   * A drag may not shrink the image below MIN_ZOOM: a slip of the hand that
   * loses the image entirely is a bad outcome. An explicit 1:1 is not a
   * slip — on a small matrix in a large pane, true pixel size really is a
   * long way below the zoom that fits, and refusing to go there would make
   * the mode a lie — so it gets its own floor.
   */
  var MIN_ZOOM_EXACT = 0.02;
  var ZOOM_DOUBLE_PX = 200;       // drag this far up to double the zoom
  var SCROLL_SLICE_PX = 8;        // drag this far down to advance one slice

  /* Viewport layouts.
   *
   * A layout is a grid plus the planes its panes start out showing. Panes are
   * reassignable afterwards, so the fill is only a starting point — but only
   * one pane may hold the 3D view, since that is a single WebGL context.
   * `fill: null` means "cycle the MPR planes", used by the larger grids.
   */
  var LAYOUTS = {
    quad: { label: "2×2", glyph: "▦", cols: 2, rows: 2,
            fill: ["axial", "coronal", "sagittal", "vr"] },
    axial: { label: "1×1", glyph: "▢", cols: 1, rows: 1, fill: ["axial"] },
    // `fixed` layouts are defined by which planes they show, so a whole-grid
    // plane choice does not apply to them.
    mpr: { label: "MPR", glyph: "▤", cols: 3, rows: 1,
           fill: ["axial", "coronal", "sagittal"], fixed: true },
    vr: { label: "3D", glyph: "◈", cols: 1, rows: 1, fill: ["vr"], fixed: true },
    "1x2": { label: "1×2", glyph: "▯▯", cols: 2, rows: 1, fill: ["axial", "coronal"] },
    "2x1": { label: "2×1", glyph: "▤▤", cols: 1, rows: 2, fill: ["axial", "coronal"] },
    "1x3": { label: "1×3", glyph: "▯▯▯", cols: 3, rows: 1, fill: ["axial", "coronal", "sagittal"] },
    "3x1": { label: "3×1", glyph: "☰", cols: 1, rows: 3, fill: ["axial", "coronal", "sagittal"] },
    "2x3": { label: "2×3", glyph: "▦▦", cols: 3, rows: 2, fill: null },
    "3x3": { label: "3×3", glyph: "▦▦▦", cols: 3, rows: 3, fill: null },
  };

  /**
   * Planes a layout's panes start on.
   *
   * With a single plane chosen, every pane shows it, which is what turns a
   * grid into a filmstrip: sixteen consecutive axial slices that page
   * together. "Mixed" keeps each layout's own arrangement of the three
   * planes plus the 3D view.
   */
  function layoutFill(key) {
    var def = LAYOUTS[key] || LAYOUTS.quad;
    var total = def.cols * def.rows;

    if (!def.fixed && state.planeFill && state.planeFill !== "mix" &&
        state.planeFill !== "seq") {
      var same = [];
      for (var k = 0; k < total; k++) same.push(state.planeFill);
      return same;
    }

    if (def.fill) return def.fill.slice(0, total);
    var out = [];
    for (var i = 0; i < total; i++) out.push(MPR_PLANES[i % MPR_PLANES.length]);
    // One 3D pane, in the fourth slot, where the 2x2 layout also puts it.
    if (total >= 4) out[3] = "vr";
    return out;
  }

  /**
   * Point every pane at one plane, at one sequence each, or back to the
   * layout's own mixture.
   *
   * "seq" is the MR reading layout: one *series* per pane, each shown in the
   * plane it was acquired in. Reformatting a 4 mm sagittal T2 into a coronal
   * image is technically possible and diagnostically useless, so the sections
   * a sequence was taken in are what the grid lays out, not reconstructions
   * of them.
   */
  function setPlaneFill(fill) {
    state.planeFill = fill;
    var def = LAYOUTS[state.layout] || LAYOUTS.quad;
    if (def.fixed || fill === "mix") {
      applyLayout(state.layout);          // rebuild the layout's own arrangement
      syncPlaneFill();
      return;
    }
    if (fill === "seq") { fillWithSequences(); return; }

    state.cells.forEach(function (cell) {
      cell.plane = fill;
      cell.seriesUid = null;
      cell.pinned = false;
      cell.offset = 0;
      cell.shutter = null;                   // see setCellPlane
    });
    restack();
    rebuildCells();
    syncPlaneFill();
  }

  /** Series in this study that can be reconstructed, current one first. */
  function stackableSeries() {
    var current = getCurrentGroup();
    var study = current && current.slices.length
      ? current.slices[0].instance.studyUID : null;
    return state.seriesOrder.filter(function (uid) {
      var g = state.seriesMap[uid];
      if (!g || g.slices.length < 2) return false;
      if (!study) return true;
      return g.slices[0].instance.studyUID === study;
    }).sort(function (a, b) {
      // The series on screen leads, so the pane you were reading stays first.
      if (a === state.currentSeriesUID) return -1;
      if (b === state.currentSeriesUID) return 1;
      return 0;
    });
  }

  /** The plane a series was acquired in, or null when it cannot be told. */
  function nativePlaneOf(uid) {
    var vol = uid === state.currentSeriesUID ? state.volume : state.volumes[uid];
    if (!vol) return null;
    var hit = V.acquisitionPlane(vol);
    return hit ? hit.plane : null;
  }

  /**
   * Give each pane its own sequence.
   *
   * Volumes are built on demand and one at a time, because reconstructing
   * six MR series at once on a laptop is a long freeze with no feedback.
   */
  function fillWithSequences() {
    var uids = stackableSeries();
    if (!uids.length) {
      showToast("Load a study with more than one series first.", true);
      state.planeFill = "mix";
      syncPlaneFill();
      return;
    }
    var want = uids.slice(0, state.cells.length);
    var missing = want.filter(function (u) {
      return u !== state.currentSeriesUID && !state.volumes[u];
    });

    var assign = function () {
      state.cells.forEach(function (cell, i) {
        var uid = want[i % want.length];
        cell.seriesUid = uid === state.currentSeriesUID ? null : uid;
        cell.plane = nativePlaneOf(uid) || cell.plane || "axial";
        cell.pinned = false;
        cell.offset = 0;
      });
      restack();
      rebuildCells();
      syncPlaneFill();
      var n = Math.min(want.length, state.cells.length);
      setStatus("Showing " + n + " sequence" + (n === 1 ? "" : "s") +
        ", each in the plane it was acquired in.");
    };

    if (!missing.length) return assign();

    setBusy(true, "Reconstructing " + missing.length + " series…");
    var at = 0;
    var step = function () {
      if (at >= missing.length) { setBusy(false); assign(); return; }
      var uid = missing[at++];
      var group = state.seriesMap[uid];
      setBusy(true, "Reconstructing " + (group.description || "series") +
        " (" + at + " of " + missing.length + ")…");
      afterPaint(function () {
        try { rememberVolume(uid, V.build(group.slices, decodeForVolume)); }
        catch (err) { /* a series that will not build is simply skipped */ }
        step();
      });
    };
    step();
  }

  /**
   * Reflect what the panes actually show, not what was last clicked — a
   * pane changed on its own makes the grid mixed again.
   */
  function syncPlaneFill() {
    var def = LAYOUTS[state.layout] || LAYOUTS.quad;
    var planes = state.cells.map(function (c) { return c.plane; });
    // One sequence per pane is a choice about *series*, so it cannot be
    // inferred from the planes — two sagittal sequences look like "all
    // sagittal". It holds until something else is picked.
    var bySeries = state.cells.length > 1 && state.cells.some(function (c) {
      return c.seriesUid;
    });
    if (state.planeFill === "seq" && bySeries) {
      syncLayoutControls();
      return;
    }
    // A single-pane layout is trivially "uniform", but inferring a whole-grid
    // plane choice from it would silently turn 1x1 into "All axial" and cost
    // the 3D pane on the way back to 2x2.
    if (planes.length > 1) {
      var uniform = planes.every(function (p) { return p === planes[0]; });
      state.planeFill = uniform && planes[0] !== "vr" ? planes[0] : "mix";
    }
    syncLayoutControls();
  }

  /**
   * Every layout choice lives behind one button, so the button has to say
   * what is currently chosen — a menu that hides the active state makes the
   * layout the only setting on the toolbar you cannot read off it.
   */
  function syncLayoutControls() {
    var def = LAYOUTS[state.layout] || LAYOUTS.quad;
    if (dom.layoutBtn) {
      dom.layoutBtn.textContent = (def.glyph || "▦") + " " + def.label + " ▾";
      dom.layoutBtn.title = "Layout: " + def.label + " — click to change";
    }
    if (dom.layoutMenu) {
      Array.prototype.forEach.call(dom.layoutMenu.querySelectorAll("[data-layout]"), function (b) {
        b.classList.toggle("on", b.dataset.layout === state.layout);
      });
    }
    if (!dom.planeSeg) return;
    var oneSeries = stackableSeries().length < 2;
    Array.prototype.forEach.call(dom.planeSeg.querySelectorAll(".seg-btn"), function (b) {
      var seq = b.dataset.fill === "seq";
      // A layout that defines its own panes cannot be filled with one plane;
      // and one sequence per pane needs more than one sequence. Offering
      // either as choosable when it cannot work would be a lie.
      b.disabled = !!def.fixed || (seq && oneSeries);
      b.classList.toggle("active", !def.fixed && b.dataset.fill === state.planeFill);
      b.title = def.fixed
        ? "The " + def.label + " layout defines its own planes"
        : seq
          ? (oneSeries
              ? "Only one series in this study — nothing to lay out"
              : "One sequence per pane, each in the plane it was acquired in")
          : b.dataset.fill === "mix"
            ? "Each layout's own arrangement of planes"
            : "Fill every pane with " + b.dataset.fill + " slices";
    });
  }

  var PLANE_LABELS = { axial: "Axial", coronal: "Coronal", sagittal: "Sagittal", vr: "3D" };

  /* Oblique MPR reslicing frames.
   *
   * Each plane carries an orthonormal triple in volume-axis space:
   *   u — the output's +column direction
   *   v — the output's +row direction
   *   n — the direction the plane's slice index advances along
   *
   * At rest these are the volume axes, and reslicing takes the fast
   * axis-aligned path. Rotating the crosshair in one plane rotates the other
   * two frames about that plane's normal, which tilts their cuts while
   * leaving the plane you dragged in untouched — the three frames stay
   * mutually orthogonal, so the slice indices still decompose a single point.
   */
  var BASE_FRAMES = {
    axial: { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] },
    coronal: { u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] },
    sagittal: { u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] },
  };

  /* ---------------------------------------------------------------------
   * State
   * ------------------------------------------------------------------- */
  var state = {
    seriesOrder: [],
    seriesMap: dict(),
    currentSeriesUID: null,
    duplicateCount: 0,

    volume: null,                 // the current series' volume
    volumes: dict(),              // seriesUid -> volume, for comparison panes
    seriesIndex: dict(),          // seriesUid -> { axial, coronal, sagittal }
    // What is linked across panes bound to *different* series. Three
    // separate switches, because they answer different questions: position
    // is the one that is nearly always wanted, and window/level is the one
    // that is nearly always not — a lung window beside a soft-tissue window
    // is the point of putting two panes up.
    link: true,                   // slice position, matched in patient millimetres
    linkZoom: false,              // zoom and pan
    linkWindow: false,            // window/level
    geometryWarnings: [],
    index: { axial: 0, coronal: 0, sagittal: 0 },
    frames: null,                 // set from BASE_FRAMES on init / reset

    // One entry per pane in the current layout. Each pane carries its own
    // view transform, its own window/level override and its own slice when
    // unlinked, so two panes on the same plane are not redundant.
    cells: [],
    activeCell: 0,
    measureCell: 0,             // pane the in-progress measurement started in

    tool: "none",
    measurements: [],
    pendingMeasure: null,
    selectedMeasurement: null,
    showAnnotations: true,        // hide every marker without deleting one
    textTarget: null,             // caption being typed, if any

    // Measurements are saved per series so they survive a reload. The flag
    // exists so a test, or a shared machine, can turn that off.
    measurePersist: true,
    measureStoredUids: [],        // series with a saved record, for clean-up
    measureLoaded: dict(),        // series already restored this session

    windowWidth: 400,
    windowCenter: 40,
    colourMap: "grey",            // display only; see COLOUR_MAPS
    lesions: [],                  // followed lesions, per patient
    lesionPatientKey: null,       // whose lesions those are
    displayFilter: "none",        // display only; see js/filters.js
    magnifier: 3,                 // loupe magnification, x the pane's scale
    loupe: null,                  // { cell, x, y, p } while the loupe is held
    windowPreset: null,         // which named preset the current W/L matches
    invert: false,

    thicknessMm: 0,
    projectionMode: "average",

    boneCut: false,
    boneThreshold: 200,
    boneMaskVersion: 0,
    sculptRadius: 8,            // brush radius in millimetres
    sculptUndo: [],             // strokes, newest last

    cine: { playing: false, fps: 12, reverse: false, loop: true },

    vrMode: "vr",
    vrPreset: "bone",
    vrOpacity: 1,

    // 3D crop box, as fractions 0..1 along the volume's own three axes
    // (columns, rows, slices — not patient axes; see cropAxisLabels).
    draggingSeries: null,      // series UID being dragged onto a pane
    skipReasons: [],           // why files were refused on the last open
    // The Tools panel follows the armed tool. Turning this off pins every
    // section on screen at once, which is what you want while setting a
    // study up and in the way while reading it.
    toolsShowAll: false,
    toolsContext: null,        // a context asked for by name, until the tool changes

    vrCropLo: [0, 0, 0],
    vrCropHi: [1, 1, 1],

    // One anatomical point every pane is asked to show. See the Focus
    // section: stored in patient millimetres when the series says where it
    // is, so comparison series can be brought to the same anatomy.
    // Annotation history. Snapshots, not inverse operations: a measurement
    // can be moved, reshaped, retyped, hidden and deleted, and getting an
    // inverse right for each of those is far more code to get subtly wrong
    // than storing the short list they all act on.
    measureUndo: [],
    measureRedo: [],

    focusPoint: null,
    focusPick: false,

    // Screenshots. Identity is never added unless asked for, and the
    // burned-in warning is shown once per session rather than every time.
    screenshotIdentity: false,
    burnedInAcknowledged: false,

    huProbe: true,              // live value readout under the cursor
    freeRotate: false,          // drag rotates the pane to any angle
    seriesFilter: "",
    layout: "quad",
    planeFill: "mix",           // "mix" | "axial" | "coronal" | "sagittal"

    // Slices between one pane and the next on the same plane. 0 makes every
    // pane show the same slice; 1 makes a grid a filmstrip.
    stackStep: 1,
    crosshair: true,

    drag: null,

    // The report is bound to one study; see swapReportToStudy().
    reportStudyUid: null,
    report: null,
    reportSaveFailed: false,
    reportClobberWarned: false,  // said once, not on every keystroke
    // Signing with warnings outstanding takes two presses; this is the
    // first one, and it lapses.
    signArmed: false,
    signArmedOn: null,   // which study, and which text, press 1 consented to
    signArmTimer: null,      // storage refused the last write
  };

  var dom = {};
  var cellEls = [];             // DOM for each pane, parallel to state.cells
  var toastTimer = null;
  var renderer = null;          // CTVolumeRenderer.Renderer
  var vrDirty = true;           // texture needs re-upload
  var planeCache = dict();      // request key -> extracted plane
  var planeCacheKeys = [];      // insertion order, for trimming
  var cineTimer = null;
  var volumeOrder = [];         // reconstruction order, for evicting
  var MAX_CACHED_VOLUMES = 3;   // current study plus a prior or two
  var seriesNodes = dict();     // uid -> { wrapper, sliceCount }

  /* ---------------------------------------------------------------------
   * DOM
   * ------------------------------------------------------------------- */
  // The grid layout to return to when a pane is un-expanded.
  var lastGridLayout = "quad";

  function cacheDom() {
    dom.fileInput = byId("fileInput");
    dom.folderInput = byId("folderInput");
    dom.openBtn = byId("openBtn");
    dom.openMenu = byId("openMenu");
    dom.windowBtn = byId("windowBtn");
    dom.windowMenu = byId("windowMenu");
    dom.windowPresets = byId("windowPresets");
    dom.moreBtn = byId("moreBtn");
    dom.shotBtn = byId("shotBtn");
    dom.moreMenu = byId("moreMenu");
    dom.navBtn = byId("navBtn");
    dom.layoutBtn = byId("layoutBtn");
    dom.layoutMenu = byId("layoutMenu");
    dom.orientBtn = byId("orientBtn");
    dom.orientMenu = byId("orientMenu");
    dom.crosshairBtn = byId("crosshairBtn");
    dom.viewToolBtns = {};
    Array.prototype.forEach.call(document.querySelectorAll("[data-view-tool]"), function (btn) {
      dom.viewToolBtns[btn.dataset.viewTool] = btn;
    });
    dom.focusBtn = byId("focusBtn");
    dom.focusGoBtn = byId("focusGoBtn");
    dom.focusNote = byId("focusNote");
    dom.focusPickBtn = byId("focusPickBtn");
    dom.focusClearBtn = byId("focusClearBtn");
    dom.linkBtn = byId("linkBtn");
    dom.syncMenu = byId("syncMenu");
    dom.huReadout = byId("huReadout");
    dom.resetMenu = byId("resetMenu");
    dom.resetBtn = byId("resetBtn");
    dom.measureList = byId("measureList");
    dom.clearMeasureBtn = byId("clearMeasureBtn");
    dom.roiHistogram = byId("roiHistogram");
    dom.histogramNote = byId("histogramNote");
    dom.toolMenu = byId("toolMenu");
    dom.emptyFolderBtn = byId("emptyFolderBtn");
    dom.emptyFilesBtn = byId("emptyFilesBtn");
    dom.scoutSection = byId("scoutSection");
    dom.scoutCanvas = byId("scoutCanvas");
    dom.scoutNote = byId("scoutNote");
    dom.toolsScroll = byId("toolsScroll");
    dom.toolsTitle = byId("toolsTitle");
    dom.toolsAllBtn = byId("toolsAllBtn");
    dom.helpModal = byId("helpModal");
    dom.helpBody = byId("helpBody");
    dom.helpCloseBtn = byId("helpCloseBtn");
    dom.undoMeasureBtn = byId("undoMeasureBtn");
    dom.redoMeasureBtn = byId("redoMeasureBtn");
    dom.menuUndoBtn = byId("menuUndoBtn");
    dom.menuRedoBtn = byId("menuRedoBtn");
    dom.toolMoreBtn = byId("toolMoreBtn");
    dom.annotInput = byId("annotInput");
    dom.annotField = byId("annotField");
    dom.annotOk = byId("annotOk");
    dom.annotCancel = byId("annotCancel");
    dom.calibrationNote = byId("calibrationNote");
    dom.planeSeg = byId("planeSeg");
    dom.compareBtn = byId("compareBtn");
    dom.compareMenu = byId("compareMenu");
    dom.stackBtn = byId("stackBtn");
    dom.stackMenu = byId("stackMenu");
    dom.stackNote = byId("stackNote");
    dom.obliqueInfo = byId("obliqueInfo");
    dom.obliqueReset = byId("obliqueResetBtn");
    dom.geometryWarnings = byId("geometryWarnings");
    dom.tagSearch = byId("tagSearch");
    dom.seriesFilter = byId("seriesFilter");
    dom.seriesToggleBtn = byId("seriesToggleBtn");
    dom.panelToggleBtn = byId("panelToggleBtn");
    dom.reportToggleBtn = byId("reportToggleBtn");
    dom.reportPanel = byId("reportPanel");
    dom.reportHeader = byId("reportHeader");
    dom.reportStatus = byId("reportStatus");
    dom.reportTemplate = byId("reportTemplate");
    dom.reportNote = byId("reportNote");
    dom.reportSigner = byId("reportSigner");
    dom.lesionList = byId("lesionList");
    dom.lesionNote = byId("lesionNote");
    dom.reportAdvice = byId("reportAdvice");
    dom.reportVersions = byId("reportVersions");
    dom.reportRev = byId("reportRev");
    dom.templateCredit = byId("templateCredit");
    dom.placeholderWarn = byId("placeholderWarn");
    dom.reportKeyList = byId("reportKeyList");
    dom.reportFields = {};
    REPORT.SECTIONS.forEach(function (sec) {
      dom.reportFields[sec.key] = byId("report" + sec.key.charAt(0).toUpperCase() + sec.key.slice(1));
    });

    dom.seriesPanel = byId("seriesPanel");
    dom.toolsPanel = byId("toolsPanel");
    dom.dropHint = byId("dropHint");
    dom.seriesList = byId("seriesList");
    dom.viewGrid = byId("viewGrid");
    dom.viewportEmpty = byId("viewportEmpty");

    dom.windowWidthInput = byId("windowWidth");
    dom.windowCenterInput = byId("windowCenter");
    dom.thicknessRange = byId("thicknessRange");
    dom.thicknessValue = byId("thicknessValue");
    dom.projectionMode = byId("projectionMode");
    dom.boneCutToggle = byId("boneCutToggle");
    dom.boneThreshold = byId("boneThreshold");
    dom.boneThresholdValue = byId("boneThresholdValue");
    dom.boneCutStatus = byId("boneCutStatus");
    dom.sculptRadius = byId("sculptRadius");
    dom.sculptRadiusValue = byId("sculptRadiusValue");
    dom.cineBtn = byId("cineBtn");
    dom.cineSpeed = byId("cineSpeed");
    dom.cineDirBtn = byId("cineDirBtn");
    dom.cineLoopBtn = byId("cineLoopBtn");
    dom.vrMode = byId("vrMode");
    dom.vrPreset = byId("vrPreset");
    dom.vrOpacity = byId("vrOpacity");
    dom.vrCropState = byId("vrCropState");
    dom.vrCropReset = byId("vrCropReset");
    dom.cropLo = [];
    dom.cropHi = [];
    dom.cropName = [];
    dom.cropValue = [];
    for (var ci = 0; ci < 3; ci++) {
      dom.cropLo.push(document.querySelector('input.crop-lo[data-axis="' + ci + '"]'));
      dom.cropHi.push(document.querySelector('input.crop-hi[data-axis="' + ci + '"]'));
      dom.cropName.push(byId("vrCropName" + ci));
      dom.cropValue.push(byId("vrCropValue" + ci));
    }
    dom.studyInfo = byId("studyInfo");
    dom.volumeInfo = byId("volumeInfo");
    dom.metaTable = byId("metaTable");
    dom.statusText = byId("statusText");
    dom.toast = byId("toast");
    dom.busy = byId("busy");
    dom.busyText = byId("busyText");

  }

  /* ---------------------------------------------------------------------
   * Panes
   *
   * The grid is built from state.cells rather than from fixed markup, so a
   * layout can hold any number of panes and a pane can be reassigned to a
   * different plane without disturbing the others.
   * ------------------------------------------------------------------- */

  function newCell(plane) {
    return {
      plane: plane,
      seriesUid: null,      // null = whatever series is current
      offset: 0,            // slices ahead of the shared cut for this plane
      index: 0,             // absolute slice, used only while pinned
      pinned: false,        // true = hold this slice, ignore scrolling
      view: { zoom: 1, panX: 0, panY: 0, rotation: 0, flipH: false, flipV: false },
      wl: null,             // own window/level; null while following the global one
    };
  }

  /** Which series a pane draws from. */
  function cellSeriesUid(cell) {
    return cell.seriesUid || state.currentSeriesUID || null;
  }

  /** The volume a pane draws from, which may not be the current one. */
  function cellVolume(cell) {
    if (!cell) return null;
    var uid = cellSeriesUid(cell);
    if (uid && state.volumes[uid]) return state.volumes[uid];
    return cell.seriesUid ? null : state.volume;
  }

  /**
   * Slice indices for one series.
   *
   * Comparison panes show a different series with its own slice count, so
   * one shared index would be meaningless. Each series keeps its own,
   * centred when first seen.
   */
  function indexRecord(uid) {
    if (!uid) return state.index;
    if (uid === state.currentSeriesUID) return state.index;
    if (!state.seriesIndex[uid]) {
      var vol = state.volumes[uid];
      var rec = { axial: 0, coronal: 0, sagittal: 0 };
      if (vol) {
        MPR_PLANES.forEach(function (p) {
          rec[p] = Math.floor(V.planeCount(vol, p) / 2);
        });
      }
      state.seriesIndex[uid] = rec;
    }
    return state.seriesIndex[uid];
  }

  /**
   * The slice a pane is showing.
   *
   * Panes track the shared cut at a fixed offset, so scrolling anywhere moves
   * the whole stack together and a grid reads as a run of consecutive images
   * rather than one image repeated. A pinned pane opts out and holds still.
   */
  function cellIndex(cell) {
    var vol = cellVolume(cell);
    if (!vol || cell.plane === "vr") return 0;
    var count = V.planeCount(vol, cell.plane);
    var rec = indexRecord(cellSeriesUid(cell));
    var i = cell.pinned ? cell.index : rec[cell.plane] + (cell.offset || 0);
    return Math.max(0, Math.min(count - 1, i));
  }

  /**
   * Spread the panes of each plane across consecutive slices.
   *
   * Without this a grid of repeated planes is the same image several times
   * over, and scrolling it gains you nothing. Pinned panes are left alone.
   */
  function restack() {
    var seen = dict();   // keyed by header text; see dict()
    state.cells.forEach(function (cell) {
      if (cell.plane === "vr") return;
      // Panes on different series are separate runs: a shared offset would
      // mean different distances in each.
      var key = cellSeriesUid(cell) + "|" + cell.plane;
      var k = seen[key] || 0;
      seen[key] = k + 1;
      if (!cell.pinned) cell.offset = k * state.stackStep;
    });
  }

  /** The window a pane draws with: its own override, or the global one. */
  /**
   * The window a pane is being displayed with.
   *
   * A pane's own setting wins. Otherwise a pane bound to a different series
   * uses that series' own window from its header, because the toolbar's
   * window belongs to the study being read and a prior chest CT at
   * W1500/L-600 rendered at the current abdomen's W400/L40 is a white
   * rectangle. Turning on Sync → Window/level puts them back together.
   */
  function cellWindow(cell) {
    if (cell.wl) return cell.wl;
    if (cell.seriesUid && !state.linkWindow) {
      var own = seriesOwnWindow(cell.seriesUid);
      if (own) return own;
    }
    return { ww: state.windowWidth, wc: state.windowCenter };
  }

  /** A series' own Window Width/Center, as its header states it. */
  function seriesOwnWindow(uid) {
    var group = state.seriesMap[uid];
    var inst = group && group.slices.length ? group.slices[0].instance : null;
    if (!inst) return null;
    var ww = wwOf(inst), wc = wcOf(inst);
    return typeof ww === "number" && typeof wc === "number" ? { ww: ww, wc: wc } : null;
  }

  function activeCell() {
    return state.cells[state.activeCell] || state.cells[0] || null;
  }

  /**
   * Only one pane may hold the 3D view — it is a single WebGL context.
   * `keep` names the pane that just claimed it, if any; otherwise the first
   * 3D pane wins and the rest fall back to axial.
   */
  function enforceSingleVR(keep) {
    var winner = -1;
    state.cells.forEach(function (cell, i) {
      if (cell.plane !== "vr") return;
      if (winner === -1 || i === keep) {
        if (winner !== -1) state.cells[winner].plane = "axial";
        winner = i;
      } else {
        cell.plane = "axial";
      }
    });
  }

  /** Apply a layout: fresh panes on the layout's starting planes. */
  function applyLayout(key) {
    state.layout = LAYOUTS[key] ? key : "quad";
    state.cells = layoutFill(state.layout).map(newCell);
    enforceSingleVR();
    restack();
    state.activeCell = 0;
    rebuildCells();
  }

  /** Rebuild the pane DOM from state.cells, keeping their state. */
  function rebuildCells() {
    // The panes are about to be replaced, so a loupe pointing at one of them
    // is pointing at nothing.
    if (state.loupe) state.loupe = null;
    var def = LAYOUTS[state.layout] || LAYOUTS.quad;
    dom.viewGrid.style.gridTemplateColumns = "repeat(" + def.cols + ", minmax(0, 1fr))";
    dom.viewGrid.style.gridTemplateRows = "repeat(" + def.rows + ", minmax(0, 1fr))";

    // The 3D renderer holds a canvas, so it cannot outlive a rebuild.
    var camera = renderer ? { rotX: renderer.rotX, rotY: renderer.rotY, distance: renderer.distance } : null;
    if (renderer) { renderer.dispose(); renderer = null; vrDirty = true; }

    cellEls.forEach(function (rec) {
      if (rec.root.parentNode) rec.root.parentNode.removeChild(rec.root);
    });
    cellEls = state.cells.map(buildCellEl);

    if (camera) {
      var r = ensureRenderer();
      if (r) { r.rotX = camera.rotX; r.rotY = camera.rotY; r.distance = camera.distance; }
    }
    setActiveCell(Math.min(state.activeCell, state.cells.length - 1));
    syncOrientMenu();
    syncPlaneFill();
    syncCellControls();
    syncSliders();
    updateStackNote();
    requestAnimationFrame(renderAll);
  }

  function buildCellEl(cell, i) {
    var root = document.createElement("section");
    root.className = "vp" + (cell.plane === "vr" ? " vp-3d" : "");
    root.dataset.cell = String(i);

    var canvas = mk("canvas", "vp-canvas");
    var cross = mk("canvas", "vp-cross");
    var tl = mk("div", "vp-overlay vp-tl"), tr = mk("div", "vp-overlay vp-tr");
    var bl = mk("div", "vp-overlay vp-bl"), br = mk("div", "vp-overlay vp-br");

    var bar = mk("div", "vp-bar");
    var planeSel = mk("select", "vp-plane");
    planeSel.title = "Which view this pane shows";
    ["axial", "coronal", "sagittal", "vr"].forEach(function (p) {
      var o = document.createElement("option");
      o.value = p; o.textContent = PLANE_LABELS[p];
      planeSel.appendChild(o);
    });
    planeSel.value = cell.plane;
    bar.appendChild(planeSel);

    // Which series this pane draws from. Only worth showing once there is
    // more than one to choose between.
    var seriesSel = null;
    if (cell.plane !== "vr" && state.seriesOrder.length > 1) {
      seriesSel = mk("select", "vp-series");
      seriesSel.title = "Which series this pane shows";
      bar.appendChild(seriesSel);
    }

    var wlSel = null, linkBtn = null, slider = null;
    if (cell.plane !== "vr") {
      wlSel = mk("select", "vp-wl");
      wlSel.title = "Window for this pane";
      var g = document.createElement("option");
      g.value = ""; g.textContent = "W/L: global";
      wlSel.appendChild(g);
      Object.keys(PRESETS).forEach(function (key) {
        var o = document.createElement("option");
        o.value = key; o.textContent = PRESETS[key].label || key;
        wlSel.appendChild(o);
      });
      bar.appendChild(wlSel);

      linkBtn = mk("button", "vp-link");
      linkBtn.type = "button";
      bar.appendChild(linkBtn);

      slider = document.createElement("input");
      slider.type = "range"; slider.className = "vp-slider";
      slider.min = "0"; slider.max = "0"; slider.value = "0"; slider.step = "1";
    }

    root.appendChild(canvas);
    root.appendChild(tl); root.appendChild(tr); root.appendChild(bl); root.appendChild(br);
    root.appendChild(bar);
    root.appendChild(cross);
    if (slider) root.appendChild(slider);

    var empty = null;
    if (cell.plane === "vr") {
      empty = mk("div", "vp-empty");
      empty.innerHTML = "3D volume rendering<br /><span class='muted small'>needs a multi-slice series</span>";
      root.appendChild(empty);
    }

    dom.viewGrid.insertBefore(root, dom.viewportEmpty);

    var rec = {
      root: root, canvas: canvas, cross: cross, tl: tl, tr: tr, bl: bl, br: br,
      bar: bar, planeSel: planeSel, seriesSel: seriesSel,
      wlSel: wlSel, linkBtn: linkBtn, slider: slider,
      empty: empty, geom: null,
      // A 2D context on the 3D pane's canvas would lock WebGL out of it.
      ctx: cell.plane === "vr" ? null : canvas.getContext("2d"),
    };
    wireCell(i, rec);
    return rec;
  }

  function mk(tag, className) {
    var el = document.createElement(tag);
    el.className = className;
    return el;
  }

  /**
   * Bind a pane to a specific series, for comparing a study with a prior.
   *
   * The volume is reconstructed on demand and cached. A pane on another
   * series keeps its own slice position; linked scrolling lines the two up
   * by patient position, which is not the same as registering them.
   */
  function setCellSeries(i, uid) {
    var cell = state.cells[i];
    if (!cell) return;
    cell.seriesUid = uid || null;
    cell.pinned = false;
    cell.offset = 0;
    cell.shutter = null;                     // see setCellPlane

    if (!uid || state.volumes[uid]) {
      restack();
      rebuildCells();
      return;
    }
    var group = state.seriesMap[uid];
    if (!group || group.slices.length < 2) {
      showToast("That series has too few images to reconstruct.", true);
      cell.seriesUid = null;
      rebuildCells();
      return;
    }
    setBusy(true, "Reconstructing " + (group.description || "series") + "…");
    afterPaint(function () {
      try {
        rememberVolume(uid, V.build(group.slices, decodeForVolume));
      } catch (err) {
        showToast("Couldn't build that series: " + err.message, true);
        cell.seriesUid = null;
      }
      setBusy(false);
      // Start the comparison series at the position the current one is on.
      if (cell.seriesUid && state.link) {
        linkOthersTo(state.currentSeriesUID, state.index.axial);
      }
      restack();
      rebuildCells();
    });
  }

  /** Point a pane at a different view. */
  function setCellPlane(i, plane) {
    var cell = state.cells[i];
    if (!cell || cell.plane === plane) return;
    cell.plane = plane;
    cell.pinned = false;
    cell.offset = 0;
    // The shutter is a rectangle in this plane's own coordinates. On another
    // plane the same numbers frame different anatomy, so it goes rather than
    // silently reframing the image around the wrong thing.
    cell.shutter = null;
    if (plane === "vr") enforceSingleVR(i);
    restack();
    planeCacheTrim();
    rebuildCells();
  }

  /** Push pane state back into its controls. */
  function syncCellControls() {
    syncCropControls();
    state.cells.forEach(function (cell, i) {
      var rec = cellEls[i];
      if (!rec) return;
      if (rec.planeSel) rec.planeSel.value = cell.plane;
      if (rec.seriesSel) {
        fillOptions(rec.seriesSel, [["", "Current series"]].concat(
          state.seriesOrder.map(function (uid) {
            var g = state.seriesMap[uid];
            var inst = g.slices.length ? g.slices[0].instance : null;
            return [uid, (inst && inst.modality ? inst.modality + " · " : "") +
              (g.description || "Series") + " (" + g.slices.length + ")"];
          })));
        rec.seriesSel.value = cell.seriesUid || "";
        rec.seriesSel.classList.toggle("other", !!cell.seriesUid);
      }
      if (rec.wlSel) rec.wlSel.value = cell.wl && cell.wl.preset ? cell.wl.preset : "";
      if (rec.linkBtn) {
        rec.linkBtn.textContent = "📌";
        rec.linkBtn.title = cell.pinned
          ? "Pinned to slice " + (cell.index + 1) + " — click to rejoin the stack"
          : "Scrolling with the stack" +
            (cell.offset ? " at +" + cell.offset + " slices" : "") +
            " — click to pin this slice";
        rec.linkBtn.classList.toggle("on", !!cell.pinned);
      }
    });
  }

  function byId(id) { return document.getElementById(id); }

  function showToast(message, isError) {
    dom.toast.textContent = message;
    dom.toast.classList.toggle("error", !!isError);
    dom.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { dom.toast.hidden = true; }, 3600);
  }

  function setStatus(text) { dom.statusText.textContent = text; }

  function setBusy(on, text) {
    dom.busyText.textContent = text || "Working…";
    dom.busy.hidden = !on;
  }

  /** Let the browser paint before starting a long synchronous job. */
  function afterPaint(fn) {
    requestAnimationFrame(function () { requestAnimationFrame(fn); });
  }

  /* ---------------------------------------------------------------------
   * DICOM tag helpers
   * ------------------------------------------------------------------- */
  function str(dataSet, tag, fallback) {
    var v = dataSet.string(tag);
    return v === undefined || v === null || v === "" ? fallback : v;
  }
  function num(dataSet, tag, fallback) {
    var el = dataSet.elements[tag];
    if (!el) return fallback;
    var v = dataSet.floatString(tag, 0);
    return isNaN(v) ? fallback : v;
  }
  function uint16(dataSet, tag, fallback) {
    var v = dataSet.uint16(tag);
    return v === undefined ? fallback : v;
  }
  function formatPersonName(pn) {
    if (!pn) return "";
    return pn.split("^").filter(function (s) { return s.length > 0; }).join(" ").trim() || pn;
  }
  /*
   * Delegated to js/localise.js, which parses rather than slices. This used
   * to return "" for anything shorter than eight characters — so a study
   * dated "2026" or "202604" showed no date at all — and it sliced blindly,
   * so a corrupt "20261345" was displayed as the date "2026-13-45". Both now
   * come back as what the file actually says.
   */
  function formatDicomDate(d) { return LOC.formatDate(d); }

  /**
   * Whether this instance's rescaled values can honestly be called
   * Hounsfield Units. CT with an explicit HU Rescale Type is unambiguous;
   * CT with a rescale slope/intercept but no Rescale Type is the common
   * real-world case and is accepted. Anything else reports plain values.
   */
  function huUnitOf(instance) {
    var type = (instance.rescaleType || "").toUpperCase().trim();
    if (type === "HU") return "HU";
    if (type && type !== "US") return type;           // e.g. OD, MGML
    if (instance.modality === "CT") return "HU";
    return "";                                        // unitless stored value
  }

  /**
   * The series a number belongs to, as a group.
   *
   * Every readout in this viewer used to resolve its units from whatever
   * series was "current". In a single-pane layout those are the same thing.
   * With a comparison pane open they are not, and the consequences were as
   * bad as they get here: an ROI on an MR prior reported "1802.4 ± 26.3 HU",
   * on screen and in the report, because the CT on the other side of the
   * window was the current one. A sentence that cannot be true, about a
   * patient. Units are resolved per series now, and the fallback to the
   * current one is only for the toolbar's own readouts, which have no
   * series of their own.
   */
  function groupFor(uid) {
    return (uid && state.seriesMap[uid]) || getCurrentGroup();
  }

  /** Label for intensity readouts, honest about unknown units. */
  function intensityUnit(uid) {
    var group = groupFor(uid);
    if (!group || !group.slices.length) return "";
    return huUnitOf(group.slices[0].instance);
  }

  /** True when anything is being removed from view: threshold or sculpting. */
  function cutActive(vol) {
    return !!(state.boneCut || V.hasSculpt(vol || state.volume));
  }

  /* ---------------------------------------------------------------------
   * Hand sculpting
   *
   * A Hounsfield threshold cannot tell the skull from the opacified vessel
   * lying against it. This lets the reader cut the rest away by hand, on
   * any plane, with the 3D view following.
   * ------------------------------------------------------------------- */

  /** Paint one brush stamp at a pane point, recording it for undo. */
  function sculptAt(i, clientX, clientY, stroke) {
    var cell = state.cells[i];
    var rec = cellEls[i], geom = rec && rec.geom;
    var vol = cellVolume(cell);
    if (!geom || !vol || cell.plane === "vr") return;
    var p = eventToCell(i, clientX, clientY);
    if (!p) return;
    var world = planeToWorld(geom.plane, geom.slab, p.x, p.y, geom.index, vol);
    var changed = V.sculptSphere(vol, world, state.sculptRadius, false);
    if (!changed.length) return;
    if (stroke) stroke.push.apply(stroke, changed);
    planeCache = dict(); planeCacheKeys = [];
    vrDirty = true;
  }

  function undoSculpt() {
    var last = state.sculptUndo.pop();
    if (!last) return showToast("Nothing to undo.", true);
    V.undoSculpt(last.volume, last.indices, false);
    planeCache = dict(); planeCacheKeys = [];
    vrDirty = true;
    renderAll();
    updateBoneStatus();
    showToast("Undid one sculpt stroke.");
  }

  function clearSculpt() {
    var any = false;
    Object.keys(state.volumes).forEach(function (uid) {
      if (V.hasSculpt(state.volumes[uid])) { V.clearSculpt(state.volumes[uid]); any = true; }
    });
    if (state.volume && V.hasSculpt(state.volume)) { V.clearSculpt(state.volume); any = true; }
    state.sculptUndo = [];
    if (!any) return;
    planeCache = dict(); planeCacheKeys = [];
    vrDirty = true;
    renderAll();
    updateBoneStatus();
    showToast("Sculpting cleared.");
  }

  /* ---------------------------------------------------------------------
   * Cine
   * ------------------------------------------------------------------- */

  function setCine(playing) {
    state.cine.playing = playing;
    if (cineTimer) { clearInterval(cineTimer); cineTimer = null; }
    if (playing) {
      cineTimer = setInterval(cineStep, Math.max(20, 1000 / state.cine.fps));
    }
    dom.cineBtn.textContent = playing ? "⏸" : "▶";
    dom.cineBtn.classList.toggle("active", playing);
  }

  /** Advance the active pane's series by one slice. */
  function cineStep() {
    var i = state.activeCell;
    if (!state.cells[i] || state.cells[i].plane === "vr") {
      i = state.cells.findIndex(function (c) { return c.plane !== "vr"; });
    }
    var cell = state.cells[i];
    var vol = cellVolume(cell);
    if (!cell || !vol) return setCine(false);

    var count = V.planeCount(vol, cell.plane);
    var at = cellIndex(cell);
    var next = at + (state.cine.reverse ? -1 : 1);
    if (next < 0 || next >= count) {
      if (!state.cine.loop) return setCine(false);
      next = state.cine.reverse ? count - 1 : 0;
    }
    setCellIndex(i, next);
  }

  /** True when the loaded series really is on a Hounsfield scale. */
  function isHounsfield() {
    return intensityUnit() === "HU";
  }

  /**
   * The value range the 3D texture is packed over.
   *
   * CT is packed over the diagnostic HU range so the transfer functions can
   * be written in Hounsfield Units. MR numbers are arbitrary signal with no
   * fixed scale, so the volume's own range is used and its presets are
   * expressed as fractions of it.
   */
  function vrRange() {
    if (isHounsfield() || !state.volume) return [VR_WINDOW_LOW, VR_WINDOW_HIGH];
    var lo = state.volume.minHU, hi = state.volume.maxHU;
    if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return [VR_WINDOW_LOW, VR_WINDOW_HIGH];
    return [lo, hi];
  }

  /**
   * How to label an intensity read off a plane.
   *
   * Once a slab is thicker than one voxel the samples are a projection —
   * the maximum, minimum or mean along the slab — not the value of any one
   * voxel. Calling a 10 mm MIP reading "HU" overstates it by however much
   * the brightest voxel in the slab exceeds the one on the centre slice, so
   * the projection is named instead.
   */
  function intensitySuffix(slab, uid) {
    var unit = intensityUnit(uid);
    var parts = [];
    if (unit) parts.push(unit);
    if (slab && slab.samples > 1) parts.push("(" + modeLabel(state.projectionMode) + ")");
    if (state.boneCut) parts.push("(threshold mask)");
    return parts.join(" ");
  }

  // A Window Center of 0 is a legitimate value, so these can't use `||`.
  function wwOf(instance) {
    var v = instance.fileWW;
    return v != null && isFinite(v) && v > 0 ? v : 400;
  }
  function wcOf(instance) {
    var v = instance.fileWC;
    return v != null && isFinite(v) ? v : 40;
  }

  /* ---------------------------------------------------------------------
   * Parsing a File into an "instance" record
   * ------------------------------------------------------------------- */
  function parseFile(file, arrayBuffer) {
    var byteArray = new Uint8Array(arrayBuffer);
    var dataSet = dicomParser.parseDicom(byteArray);

    var transferSyntax = str(dataSet, "x00020010", "1.2.840.10008.1.2.1");
    var syntaxKind = UNCOMPRESSED_TRANSFER_SYNTAXES[transferSyntax] ||
      (CODECS.codecFor(transferSyntax) ? "encapsulated" : null);

    var rows = uint16(dataSet, "x00280010", 0);
    var columns = uint16(dataSet, "x00280011", 0);

    // Pixel Spacing is what makes millimetre measurements legitimate; track
    // whether it was actually present rather than silently defaulting to 1.
    var pixelSpacingRow = 1, pixelSpacingCol = 1;
    var hasPixelSpacing = false;
    if (dataSet.elements.x00280030) {
      var psr = num(dataSet, "x00280030", NaN);
      var psc = dataSet.floatString("x00280030", 1);
      if (isFinite(psr) && psr > 0) {
        pixelSpacingRow = psr;
        pixelSpacingCol = isFinite(psc) && psc > 0 ? psc : psr;
        hasPixelSpacing = true;
      }
    }

    // Image Orientation (Patient): row and column direction cosines.
    var orientation = null;
    if (dataSet.elements.x00200037) {
      var o = [];
      for (var oi = 0; oi < 6; oi++) o.push(dataSet.floatString("x00200037", oi));
      if (o.every(function (v) { return isFinite(v); })) orientation = o;
    }

    var instanceNumber = parseInt(str(dataSet, "x00200013", ""), 10);
    var sliceLocation = parseFloat(str(dataSet, "x00201041", ""));
    var imagePositionZ = NaN;
    var imagePosition = null;
    if (dataSet.elements.x00200032) {
      // The full vector, not just Z: lining two series up in-plane needs the
      // patient origin, and Z alone can only match the slice level.
      var ipp = [];
      for (var pi = 0; pi < 3; pi++) ipp.push(dataSet.floatString("x00200032", pi));
      if (ipp.every(function (v) { return isFinite(v); })) imagePosition = ipp;
      var z = dataSet.floatString("x00200032", 2);
      if (!isNaN(z)) imagePositionZ = z;
    }

    return {
      file: file,
      fileName: file.name,
      dataSet: dataSet,
      byteArray: byteArray,
      transferSyntax: transferSyntax,
      syntaxKind: syntaxKind,
      pixelDataElement: dataSet.elements.x7fe00010,

      rows: rows,
      columns: columns,
      // Acquisition dimensions: a spatial stack must not mix echoes or time
      // points, which occupy the same physical space.
      echoNumber: str(dataSet, "x00180086", ""),
      temporalPosition: str(dataSet, "x00200100", ""),
      acquisitionNumber: str(dataSet, "x00200012", ""),

      bitsAllocated: uint16(dataSet, "x00280100", 16),
      // Bits Stored decides how many of the decoded bits are real samples,
      // which matters once a codec hands back values modulo 2**16.
      bitsStored: uint16(dataSet, "x00280101", uint16(dataSet, "x00280100", 16)),
      pixelRepresentation: uint16(dataSet, "x00280103", 0),
      samplesPerPixel: uint16(dataSet, "x00280002", 1),
      photometric: str(dataSet, "x00280004", "MONOCHROME2"),
      numberOfFrames: parseInt(str(dataSet, "x00280008", "1"), 10) || 1,
      planarConfiguration: uint16(dataSet, "x00280006", 0),

      rescaleSlope: num(dataSet, "x00281053", 1),
      rescaleIntercept: num(dataSet, "x00281052", 0),
      rescaleType: str(dataSet, "x00281054", ""),
      fileWW: num(dataSet, "x00281051", null),
      fileWC: num(dataSet, "x00281050", null),
      pixelSpacingRow: pixelSpacingRow,
      pixelSpacingCol: pixelSpacingCol,
      hasPixelSpacing: hasPixelSpacing,
      sliceThickness: num(dataSet, "x00180050", null),
      imageOrientation: orientation,
      frameOfReferenceUID: str(dataSet, "x00200052", ""),

      instanceNumber: isNaN(instanceNumber) ? null : instanceNumber,
      sliceLocation: isNaN(sliceLocation) ? null : sliceLocation,
      imagePositionZ: isNaN(imagePositionZ) ? null : imagePositionZ,
      imagePosition: imagePosition,

      studyUID: str(dataSet, "x0020000d", "(no study UID)"),
      studyDescription: str(dataSet, "x00081030", ""),
      studyDate: str(dataSet, "x00080020", ""),
      seriesUID: str(dataSet, "x0020000e", file.name),
      seriesNumber: parseInt(str(dataSet, "x00200011", ""), 10),
      seriesDescription: str(dataSet, "x0008103e", ""),
      modality: str(dataSet, "x00080060", ""),
      // Acquisition facts a reader uses to tell two reconstructions of the
      // same anatomy apart, and which belong on the pane rather than buried
      // in the tag browser: a 1 mm B70f lung kernel and a 5 mm B30f soft
      // kernel look like the same series in a list.
      convolutionKernel: str(dataSet, "x00181210", ""),
      kvp: str(dataSet, "x00180060", ""),
      exposure: str(dataSet, "x00181152", ""),
      tubeCurrent: str(dataSet, "x00181151", ""),
      contrastAgent: str(dataSet, "x00180010", ""),
      imageType: str(dataSet, "x00080008", ""),
      patientBirthDate: str(dataSet, "x00100030", ""),
      patientSex: str(dataSet, "x00100040", ""),
      patientAge: str(dataSet, "x00101010", ""),
      bodyPart: str(dataSet, "x00180015", ""),
      // (0028,0301) Burned In Annotation. "YES" means the scanner wrote text
      // into the pixels. Absence proves nothing — plenty of equipment that
      // burns text in never sets it.
      burnedIn: str(dataSet, "x00280301", "").toUpperCase(),
      sopInstanceUID: str(dataSet, "x00080018", ""),

      _frameCache: dict(),
    };
  }

  /* ---------------------------------------------------------------------
   * Pixel decoding: raw stored values -> real-world (rescaled) values
   * ------------------------------------------------------------------- */
  function decodeFrameRealValues(instance, frameIndex) {
    var cached = instance._frameCache[frameIndex];
    if (cached) return cached;

    if (!instance.syntaxKind) throw new Error(unsupportedSyntaxMessage(instance.transferSyntax));
    if (!instance.pixelDataElement) throw new Error("File has no Pixel Data element.");

    var rows = instance.rows, cols = instance.columns;
    var samplesPerPixel = instance.samplesPerPixel;
    var raw = instance.syntaxKind === "encapsulated"
      ? decodeCompressedFrame(instance, frameIndex)
      : readNativeFrame(instance, frameIndex);

    var out = new Float32Array(rows * cols);
    var slope = instance.rescaleSlope, intercept = instance.rescaleIntercept;
    if (samplesPerPixel >= 3) {
      for (var p = 0; p < rows * cols; p++) {
        var r = raw[p * samplesPerPixel], g = raw[p * samplesPerPixel + 1], b = raw[p * samplesPerPixel + 2];
        out[p] = (0.299 * r + 0.587 * g + 0.114 * b) * slope + intercept;
      }
    } else {
      for (var j = 0; j < out.length; j++) out[j] = raw[j] * slope + intercept;
    }

    var min = Infinity, max = -Infinity;
    for (var k = 0; k < out.length; k++) {
      if (out[k] < min) min = out[k];
      if (out[k] > max) max = out[k];
    }

    var result = { values: out, min: min, max: max };
    instance._frameCache[frameIndex] = result;
    return result;
  }

  /** Pixel samples straight out of an uncompressed Pixel Data element. */
  function readNativeFrame(instance, frameIndex) {
    var samplesPerPixel = instance.samplesPerPixel;
    var bytesPerSample = instance.bitsAllocated <= 8 ? 1 : 2;
    var pixelsPerFrame = instance.rows * instance.columns * samplesPerPixel;
    var bytesPerFrame = pixelsPerFrame * bytesPerSample;

    var baseOffset = instance.pixelDataElement.dataOffset + frameIndex * bytesPerFrame;
    var buffer = instance.byteArray.buffer;
    var byteOffset = instance.byteArray.byteOffset + baseOffset;

    if (bytesPerSample === 1) return new Uint8Array(buffer, byteOffset, pixelsPerFrame);
    if (instance.syntaxKind === "explicit-big-endian") {
      // Rare (retired in modern DICOM) — byte-swap explicitly.
      var swapped = new Uint16Array(pixelsPerFrame);
      var dv = new DataView(buffer, byteOffset, pixelsPerFrame * 2);
      for (var i = 0; i < pixelsPerFrame; i++) swapped[i] = dv.getUint16(i * 2, false);
      return instance.pixelRepresentation === 1 ? new Int16Array(swapped.buffer) : swapped;
    }
    if (instance.pixelRepresentation === 1) return new Int16Array(buffer, byteOffset, pixelsPerFrame);
    return new Uint16Array(buffer, byteOffset, pixelsPerFrame);
  }

  /**
   * Pull one frame out of encapsulated (compressed) Pixel Data and decode it.
   *
   * Compressed frames are carried as fragments after a Basic Offset Table.
   * When that table is present it says where each frame starts; when it is
   * absent the common case is one fragment per frame, which is what the
   * fallback assumes.
   */
  function decodeCompressedFrame(instance, frameIndex) {
    var element = instance.pixelDataElement;
    var bytes;
    try {
      bytes = element.basicOffsetTable && element.basicOffsetTable.length
        ? dicomParser.readEncapsulatedImageFrame(instance.dataSet, element, frameIndex)
        : dicomParser.readEncapsulatedPixelDataFromFragments(instance.dataSet, element, frameIndex);
    } catch (err) {
      throw new Error("Could not read compressed frame " + (frameIndex + 1) + ": " + err.message);
    }
    return CODECS.decodeFrame(instance.transferSyntax, bytes, {
      rows: instance.rows,
      columns: instance.columns,
      samplesPerPixel: instance.samplesPerPixel,
      bitsAllocated: instance.bitsAllocated,
      bitsStored: instance.bitsStored,
      pixelRepresentation: instance.pixelRepresentation,
    });
  }

  /** Name the transfer syntax and say what to do about it. */
  function unsupportedSyntaxMessage(transferSyntax) {
    var name = CODECS.describeSyntax(transferSyntax);
    var what = name ? name + " (" + transferSyntax + ")" : "transfer syntax " + transferSyntax;
    return "This file uses " + what + ", which this viewer cannot decode. " +
      "It reads uncompressed DICOM, RLE Lossless and JPEG Lossless. " +
      "Re-export the study as uncompressed, or convert it first with " +
      "dcmdjpeg (DCMTK), gdcmconv --raw, or dcm2niix.";
  }

  /** Decode helper shaped for the volume builder. */
  function decodeForVolume(instance, frameIndex) {
    return decodeFrameRealValues(instance, frameIndex).values;
  }

  /* ---------------------------------------------------------------------
   * Windowing: real values -> grayscale canvas
   * ------------------------------------------------------------------- */
  /* ---------------------------------------------------------------------
   * Display colour maps
   *
   * Greyscale is the default, and is what a CT or MR should be reported
   * from: the eye reads shades of grey as one ordered scale, and a colour
   * ramp does not preserve that order — two adjacent hues can look further
   * apart than two distant greys, which invents contrast that is not in the
   * data. A ramp earns its place anyway, because it separates a narrow band
   * of values the eye cannot split in grey at all: a subtle fluid/fat
   * difference, a perfusion or ADC map, a PET series.
   *
   * None of them touch a number. Every value this viewer reports — the
   * readout under the cursor, every ROI, every measurement — is taken from
   * the slab, never from what is painted, so a colour map cannot move a
   * result. What it can do is mislead someone looking at a screenshot, so
   * the pane names the map whenever it is not greyscale.
   * ------------------------------------------------------------------- */

  /** A channel that climbs from 0 to 255 over one third of the range. */
  function thirdRamp(g, offset) {
    var v = (g - offset) * 3;
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  var COLOUR_MAPS = {
    grey: { label: "Greyscale" },
    // Hot iron: black through red and orange to white. The classic nuclear
    // medicine ramp, and the one most readers have seen before.
    hot: { label: "Hot iron", ramp: function (g) {
      return [thirdRamp(g, 0), thirdRamp(g, 85), thirdRamp(g, 170)];
    } },
    // The same ramp with the channels reversed: black through blue and cyan
    // to white.
    cool: { label: "Cool", ramp: function (g) {
      return [thirdRamp(g, 170), thirdRamp(g, 85), thirdRamp(g, 0)];
    } },
    // Blue to red through cyan, green and yellow, fading to black at the
    // bottom so that "nothing" still reads as nothing.
    rainbow: { label: "Rainbow", ramp: function (g) {
      var h = (1 - g / 255) * 4;            // 4 = blue .. 0 = red, in sixths
      var v = Math.min(1, g / 24);          // the darkest values stay dark
      var i = Math.floor(h), f = h - i;
      var rgb = [[1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]][i] ||
                [0, 0, 1];
      var next = [[1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 1]][i] ||
                 [0, 0, 1];
      return [0, 1, 2].map(function (c) {
        return Math.round((rgb[c] + (next[c] - rgb[c]) * f) * 255 * v);
      });
    } },
  };

  var colourMapTables = dict();

  /** The 256-entry RGB table for a map, built once. */
  function colourTable(name) {
    var def = Object.prototype.hasOwnProperty.call(COLOUR_MAPS, name)
      ? COLOUR_MAPS[name] : null;
    if (!def || !def.ramp) return null;                 // greyscale needs none
    if (colourMapTables[name]) return colourMapTables[name];
    var t = new Uint8Array(768);
    for (var g = 0; g < 256; g++) {
      var rgb = def.ramp(g);
      t[g * 3] = rgb[0]; t[g * 3 + 1] = rgb[1]; t[g * 3 + 2] = rgb[2];
    }
    colourMapTables[name] = t;
    return t;
  }

  function colourMapLabel(name) {
    return Object.prototype.hasOwnProperty.call(COLOUR_MAPS, name)
      ? COLOUR_MAPS[name].label : COLOUR_MAPS.grey.label;
  }

  function windowToCanvas(values, width, height, ww, wc, invert, monochrome1, map) {
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext("2d");
    var imageData = ctx.createImageData(width, height);
    var data = imageData.data;

    var widthSafe = ww <= 0 ? 1 : ww;
    var lower = wc - widthSafe / 2;
    var scale = 255 / widthSafe;
    var lut = colourTable(map);

    for (var i = 0, n = values.length; i < n; i++) {
      var v = values[i];
      var g;
      if (v <= lower) g = 0;
      else if (v >= lower + widthSafe) g = 255;
      else g = (v - lower) * scale;

      // MONOCHROME1 is inherently "0 = white"; invert unless the user has
      // already toggled invert (the double negative cancels out).
      if (monochrome1) g = 255 - g;
      if (invert) g = 255 - g;

      var idx = i * 4;
      if (lut) {
        var e = (g & 255) * 3;
        data[idx] = lut[e]; data[idx + 1] = lut[e + 1]; data[idx + 2] = lut[e + 2];
      } else {
        data[idx] = data[idx + 1] = data[idx + 2] = g;
      }
      data[idx + 3] = 255;
    }

    ctx.putImageData(imageData, 0, 0);
    return canvas;
  }

  function buildWindowedCanvas(instance, frameIndex, ww, wc, invert) {
    var decoded = decodeFrameRealValues(instance, frameIndex);
    return windowToCanvas(
      decoded.values, instance.columns, instance.rows,
      ww, wc, invert, instance.photometric === "MONOCHROME1"
    );
  }

  /* ---------------------------------------------------------------------
   * Series management
   * ------------------------------------------------------------------- */
  /**
   * Key a stack by series *and* acquisition dimension.
   *
   * A multi-echo or dynamic series carries several images at the same
   * physical location. Stacking them together produces a volume with
   * duplicate slice positions and reconstructions that interleave two
   * different contrasts, so each echo and time point is its own stack.
   */
  function stackKey(instance) {
    var extra = [instance.echoNumber, instance.temporalPosition].join("/");
    return extra === "/" ? instance.seriesUID : instance.seriesUID + "#" + extra;
  }

  function addInstance(instance) {
    var uid = stackKey(instance);
    var group = state.seriesMap[uid];
    if (!group) {
      group = {
        uid: uid,
        baseSeriesUID: instance.seriesUID,
        echoNumber: instance.echoNumber,
        temporalPosition: instance.temporalPosition,
        studyUID: instance.studyUID,
        studyDescription: instance.studyDescription,
        studyDate: instance.studyDate,
        seriesNumber: isNaN(instance.seriesNumber) ? null : instance.seriesNumber,
        description: instance.seriesDescription || "(no series description)",
        modality: instance.modality || "",
        sliceThickness: instance.sliceThickness,
        kernel: instance.convolutionKernel,
        bodyPart: instance.bodyPart,
        imageType: instance.imageType,
        contrastAgent: instance.contrastAgent,
        instances: [],
        seenSopUids: dict(),
      };
      state.seriesMap[uid] = group;
      state.seriesOrder.push(uid);
    }
    // Opening the same folder twice shouldn't double the stack.
    var key = instance.sopInstanceUID;
    if (key) {
      if (group.seenSopUids[key]) {
        state.duplicateCount++;
        return;
      }
      group.seenSopUids[key] = true;
    }
    group.instances.push(instance);
  }

  /**
   * Say which echo or time point a stack is, but only when the series
   * actually split — an unqualified single-echo series needs no label.
   */
  function labelSplitStacks() {
    var byBase = dict();   // keyed by header text; see dict()
    state.seriesOrder.forEach(function (uid) {
      var g = state.seriesMap[uid];
      var base = g.baseSeriesUID || uid;
      (byBase[base] = byBase[base] || []).push(g);
    });
    Object.keys(byBase).forEach(function (base) {
      var groups = byBase[base];
      if (groups.length < 2 || groups[0].splitLabelled) return;
      groups.forEach(function (g) {
        var bits = [];
        if (g.echoNumber) bits.push("Echo " + g.echoNumber);
        if (g.temporalPosition) bits.push("Time " + g.temporalPosition);
        if (bits.length) g.description += " · " + bits.join(", ");
        g.splitLabelled = true;
      });
    });
  }

  /** Series grouped under their Study, in load order. */
  function studyGroups() {
    var studies = [], byUid = dict();   // keyed by header text; see dict()
    state.seriesOrder.forEach(function (uid) {
      var group = state.seriesMap[uid];
      var sUid = group.studyUID || "(no study UID)";
      if (!byUid[sUid]) {
        byUid[sUid] = {
          uid: sUid,
          description: group.studyDescription || "",
          date: group.studyDate || "",
          series: [],
        };
        studies.push(byUid[sUid]);
      }
      byUid[sUid].series.push(group);
    });
    studies.forEach(function (s) {
      s.series.sort(function (a, b) {
        if (a.seriesNumber != null && b.seriesNumber != null && a.seriesNumber !== b.seriesNumber) {
          return a.seriesNumber - b.seriesNumber;
        }
        return 0;
      });
    });
    return studies;
  }

  function sortSeriesInstances(group) {
    group.instances.sort(function (a, b) {
      if (a.imagePositionZ !== null && b.imagePositionZ !== null && a.imagePositionZ !== b.imagePositionZ) {
        return a.imagePositionZ - b.imagePositionZ;
      }
      if (a.sliceLocation !== null && b.sliceLocation !== null && a.sliceLocation !== b.sliceLocation) {
        return a.sliceLocation - b.sliceLocation;
      }
      if (a.instanceNumber !== null && b.instanceNumber !== null && a.instanceNumber !== b.instanceNumber) {
        return a.instanceNumber - b.instanceNumber;
      }
      return a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0;
    });
  }

  function expandMultiFrame(group) {
    var expanded = [];
    group.instances.forEach(function (inst) {
      for (var f = 0; f < inst.numberOfFrames; f++) expanded.push({ instance: inst, frameIndex: f });
    });
    group.slices = expanded;
  }

  function getCurrentGroup() {
    return state.currentSeriesUID ? state.seriesMap[state.currentSeriesUID] : null;
  }

  /* ---------------------------------------------------------------------
   * Loading
   * ------------------------------------------------------------------- */
  function loadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    var pending = files.length, loaded = 0, skipped = 0, firstNewSeriesUID = null;
    state.skipReasons = [];
    // Reset beside the skip reasons, for the same reason. Left running, it
    // reported "36 duplicate(s) ignored" on a later load that had ignored
    // nothing, and a reader told that has to work out whether 36 images of
    // the study they just opened are missing.
    state.duplicateCount = 0;
    setBusy(true, "Reading " + files.length + " file" + (files.length === 1 ? "" : "s") + "…");

    files.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var instance = parseFile(file, reader.result);
          // The stack key, not the raw Series UID: a multi-echo series splits
          // into several stacks and the raw UID matches none of them.
          if (firstNewSeriesUID === null) firstNewSeriesUID = stackKey(instance);
          addInstance(instance);
          loaded++;
        } catch (err) {
          // Keep why. A file refused because it is not DICOM and a file
          // refused because this viewer threw on it look identical to a
          // reader otherwise, and the second is a bug to be told about.
          skipped++;
          noteSkip(file.name, errorText(err), file.size);
        } finally {
          if (--pending === 0) onAllFilesProcessed(loaded, skipped, firstNewSeriesUID);
        }
      };
      reader.onerror = function () {
        skipped++;
        noteSkip(file.name, "the browser could not read the file", null);
        if (--pending === 0) onAllFilesProcessed(loaded, skipped, firstNewSeriesUID);
      };
      reader.readAsArrayBuffer(file);
    });
  }

  /**
   * The text of a thrown value.
   *
   * dicomParser throws a plain `{ exception, dataSet }` with no `message`,
   * so `String(err)` was the literal "[object Object]" — which is what the
   * status bar of this viewer showed for a truncated file, and which also
   * meant the "truncated or corrupt" branch below, matching on the parser's
   * own wording, could never fire for the commonest real corruption there
   * is.
   */
  function errorText(err) {
    if (!err) return "unknown error";
    if (typeof err === "string") return err;
    if (err.message) return String(err.message);
    if (err.exception) return String(err.exception);
    return String(err);
  }

  /**
   * The parser's own words, in a reader's.
   *
   * Only for messages whose cause is unambiguous; anything else is passed
   * through verbatim rather than guessed at, because a wrong explanation is
   * worse than a technical one.
   */
  function plainSkipReason(why, size) {
    if (/DICM prefix not found/i.test(why)) return "not a DICOM file";
    // A Part 10 file begins with a 128-byte preamble and the four bytes
    // "DICM", so anything shorter cannot be one — and the parser runs off
    // the end while still reading that header, which would otherwise read
    // as a truncated image rather than a file of some other kind.
    if (size != null && size < 132) return "not a DICOM file";
    // "buffer overrun" is the parser's wording for a file that ends inside an
    // element; "past end of buffer" is its wording for one that ends inside a
    // string. Both mean the same thing to a reader, and a 400-byte truncation
    // produces the first, which this used to pass through verbatim.
    if (/past end of buffer|buffer overrun|underflow|out of range/i.test(why)) {
      return "the file is truncated or corrupt";
    }
    if (/no Pixel Data/i.test(why)) return "no image data in the file";
    if (/transfer syntax/i.test(why)) return why;     // already names the codec
    return why;
  }

  /** Remember why one file was refused, bounded so a bad folder cannot grow. */
  function noteSkip(name, why, size) {
    if (!state.skipReasons) state.skipReasons = [];
    if (state.skipReasons.length < 40) {
      state.skipReasons.push({
        file: String(name).slice(0, 120),
        why: plainSkipReason(String(why), size).slice(0, 200),
      });
    }
  }

  /**
   * The distinct reasons files were refused, most common first.
   *
   * Grouped rather than listed: a folder of two hundred JPEGs should say
   * one thing, not two hundred.
   */
  function skipSummary() {
    var reasons = state.skipReasons || [];
    if (!reasons.length) return "no reason recorded";
    var counts = dict();
    reasons.forEach(function (r) { counts[r.why] = (counts[r.why] || 0) + 1; });
    var keys = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    return keys.slice(0, 2).map(function (k) {
      return counts[k] > 1 ? k + " (×" + counts[k] + ")" : k;
    }).join("; ") + (keys.length > 2 ? "; and " + (keys.length - 2) + " more" : "");
  }

  function onAllFilesProcessed(loaded, skipped, firstNewSeriesUID) {
    state.seriesOrder.forEach(function (uid) {
      var group = state.seriesMap[uid];
      sortSeriesInstances(group);
      expandMultiFrame(group);
    });

    setBusy(false);
    if (!loaded) {
      showToast("Couldn't read any DICOM files from the selection. " +
        skipSummary(), true);
      setStatus("Nothing loaded — " + skipSummary());
      return;
    }

    labelSplitStacks();
    renderSeriesList();
    var parts = [loaded + " image" + (loaded === 1 ? "" : "s") + " loaded"];
    if (skipped) parts.push(skipped + " skipped — " + skipSummary());
    if (state.duplicateCount) parts.push(state.duplicateCount + " duplicate(s) ignored");
    showToast(parts.join(", ") + ".");

    // Show what was just opened. Loading a study and seeing nothing change
    // reads as a failure; the previous series is one click away in the panel.
    //
    // A localizer is almost always series 1 and almost never the series
    // anyone wants to read, so opening onto it is opening onto nothing.
    var opening = preferDiagnostic(firstNewSeriesUID);
    if (opening && opening !== state.currentSeriesUID) {
      selectSeries(opening);
    } else if (!state.currentSeriesUID) {
      selectSeries(preferDiagnostic(state.seriesOrder[0]) || state.seriesOrder[0]);
    } else {
      renderSeriesList();
      syncLayoutControls();
      syncCompareMenu();
    }
  }

  /* ---------------------------------------------------------------------
   * Series list UI
   * ------------------------------------------------------------------- */
  /**
   * Free-text worklist filter.
   *
   * Matches across patient name and ID, accession, study date and
   * description, modality and series description, so one box covers the
   * ways a reader actually looks for a study.
   */
  function seriesHaystack(group) {
    if (group._haystack) return group._haystack;
    var inst = group.slices && group.slices.length ? group.slices[0].instance
      : (group.instances && group.instances[0]);
    var ds = inst && inst.dataSet;
    var bits = [
      group.description, group.modality, group.studyDescription,
      formatDicomDate(group.studyDate), group.studyDate,
      inst && inst.modality,
      ds && formatPersonName(str(ds, "x00100010", "")),
      ds && str(ds, "x00100020", ""),
      ds && str(ds, "x00080050", ""),
      group.seriesNumber !== null && group.seriesNumber !== undefined
        ? "series " + group.seriesNumber : "",
    ];
    group._haystack = bits.filter(Boolean).join(" ").toLowerCase();
    return group._haystack;
  }

  function seriesMatchesFilter(group) {
    var q = (state.seriesFilter || "").trim().toLowerCase();
    if (!q) return true;
    var hay = seriesHaystack(group);
    // Every word must appear, so "ct chest" narrows rather than widens.
    return q.split(/\s+/).every(function (word) { return hay.indexOf(word) >= 0; });
  }

  function renderSeriesList() {
    dom.dropHint.style.display = state.seriesOrder.length ? "none" : "block";

    Object.keys(seriesNodes).forEach(function (uid) {
      if (state.seriesMap[uid]) return;
      var stale = seriesNodes[uid].wrapper;
      if (stale.parentNode) stale.parentNode.removeChild(stale);
      delete seriesNodes[uid];
    });

    var studies = studyGroups();
    var showStudyHeaders = studies.length > 1 || (studies[0] && studies[0].description);

    studies.forEach(function (study) {
      var headerNode = null;
      if (showStudyHeaders) {
        var headerId = "study-" + study.uid;
        if (seriesNodes[headerId]) headerNode = seriesNodes[headerId].wrapper;
        if (!seriesNodes[headerId]) {
          var head = document.createElement("div");
          head.className = "study-header";
          head.innerHTML =
            "<span>" + escapeHtml(study.description || "Study") + "</span>" +
            '<span class="study-date">' + escapeHtml(formatDicomDate(study.date)) + "</span>";
          dom.seriesList.appendChild(head);
          seriesNodes[headerId] = { wrapper: head, sliceCount: -1 };
          headerNode = head;
        }
      }

      var visible = study.series.filter(seriesMatchesFilter);
      if (headerNode && showStudyHeaders) headerNode.style.display = visible.length ? "" : "none";
      study.series.forEach(function (group) {
        var uid = group.uid;
        var cached = seriesNodes[uid];
        if (!seriesMatchesFilter(group)) {
          if (cached && cached.wrapper.parentNode) {
            cached.wrapper.parentNode.removeChild(cached.wrapper);
            delete seriesNodes[uid];
          }
          return;
        }
        if (cached && cached.sliceCount === group.slices.length) {
          cached.wrapper.classList.toggle("active", uid === state.currentSeriesUID);
          return;
        }
        var wrapper = buildSeriesNode(group, uid);
        if (cached && cached.wrapper.parentNode) dom.seriesList.replaceChild(wrapper, cached.wrapper);
        else dom.seriesList.appendChild(wrapper);
        seriesNodes[uid] = { wrapper: wrapper, sliceCount: group.slices.length };
      });
    });

    reorderSeriesList(studies, showStudyHeaders);
  }

  /**
   * Put the panel back in study-then-series order.
   *
   * Nodes are appended as they appear during a progressive load, and a
   * study header only exists once the panel has a reason to show one — so
   * a header created on the third render was landing underneath the series
   * it belongs to. appendChild on an element already in the list moves it,
   * so re-appending in the right order each render is both the fix and
   * cheap.
   */
  function reorderSeriesList(studies, showStudyHeaders) {
    studies.forEach(function (study) {
      if (showStudyHeaders) {
        var head = seriesNodes["study-" + study.uid];
        if (head) dom.seriesList.appendChild(head.wrapper);
      }
      study.series.forEach(function (group) {
        var node = seriesNodes[group.uid];
        if (node) dom.seriesList.appendChild(node.wrapper);
      });
    });
  }

  /* ---------------------------------------------------------------------
   * The series browser
   *
   * One card per series, not one tile per slice. A chest CT is 300-odd
   * images; a grid of 300 near-identical tiles is not a browser, it is a
   * wall, and it says nothing about which of the four reconstructions in
   * front of you is the 1 mm lung kernel. The card carries what a reader
   * picks a series by — modality, number, description, thickness, count,
   * and the kernel and contrast agent when the file states them — and the
   * per-slice strip is still there, one click away, for the cases where
   * scrubbing tiles is genuinely what you want.
   *
   * Every string on the card comes out of a DICOM header, so every one of
   * them is escaped. See the hostile-header fixture in the test suite.
   * ------------------------------------------------------------------- */
  function buildSeriesNode(group, uid) {
    var wrapper = document.createElement("div");
    wrapper.className = "series-group" + (uid === state.currentSeriesUID ? " active" : "");
    wrapper.dataset.uid = uid;

    var card = document.createElement("div");
    card.className = "series-card";
    card.tabIndex = 0;
    card.title = seriesCardTitle(group);

    var shot = document.createElement("div");
    shot.className = "series-thumb";
    card.appendChild(shot);
    paintSeriesThumb(group, shot);

    var meta = document.createElement("div");
    meta.className = "series-meta";
    meta.innerHTML = seriesMetaHtml(group);
    card.appendChild(meta);

    // Dragging a series onto a pane is the fastest way to lay out a
    // comparison, and it is the gesture every workstation uses.
    card.draggable = true;
    card.addEventListener("dragstart", function (e) {
      e.dataTransfer.setData("text/x-ct-series", uid);
      e.dataTransfer.effectAllowed = "copy";
      state.draggingSeries = uid;
      document.body.classList.add("dragging-series");
    });
    card.addEventListener("dragend", function () {
      state.draggingSeries = null;
      document.body.classList.remove("dragging-series");
      clearDropTargets();
    });

    card.addEventListener("click", function () { selectSeries(uid); });
    card.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectSeries(uid); }
    });
    wrapper.appendChild(card);

    // The slice strip, built only when it is asked for: a 300-slice series
    // costs 300 decodes, which is not a price to pay for a panel nobody
    // opened.
    var strip = document.createElement("div");
    strip.className = "thumb-grid";
    strip.hidden = true;

    var toggle = document.createElement("button");
    toggle.className = "series-expand";
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.textContent = "⌄ " + group.slices.length + " images";
    toggle.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = strip.hidden;
      strip.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.textContent = (open ? "⌃ " : "⌄ ") + group.slices.length + " images";
      if (open && !strip.dataset.built) {
        strip.dataset.built = "1";
        buildThumbnailsAsync(group, strip, uid);
      }
      if (open) highlightActiveThumb();
    });
    wrapper.appendChild(toggle);
    wrapper.appendChild(strip);
    return wrapper;
  }

  /** A loaded series by UID, or null — safe against inherited keys. */
  function seriesByUid(uid) {
    return typeof uid === "string" &&
      Object.prototype.hasOwnProperty.call(state.seriesMap, uid)
      ? state.seriesMap[uid] : null;
  }

  function clearDropTargets() {
    cellEls.forEach(function (rec) {
      if (rec && rec.root) rec.root.classList.remove("drop-target");
    });
  }

  /**
   * Let a pane accept a series dragged from the browser.
   *
   * Wired per pane when the grid is built. The pane highlights only while a
   * series is genuinely over it, so the highlight is an answer to "will it
   * land here", not decoration.
   */
  function wireSeriesDrop(i, rec) {
    function carries(e) {
      return !!(e.dataTransfer && e.dataTransfer.types &&
        Array.prototype.indexOf.call(e.dataTransfer.types, "text/x-ct-series") >= 0);
    }
    rec.root.addEventListener("dragover", function (e) {
      if (!carries(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      rec.root.classList.add("drop-target");
    });
    rec.root.addEventListener("dragleave", function (e) {
      if (e.target !== rec.root && rec.root.contains(e.target)) return;
      rec.root.classList.remove("drop-target");
    });
    rec.root.addEventListener("drop", function (e) {
      if (!carries(e)) return;
      e.preventDefault();
      e.stopPropagation();
      rec.root.classList.remove("drop-target");
      var uid = e.dataTransfer.getData("text/x-ct-series");
      // The dragged id comes back through the drag payload, so it is
      // checked against the loaded series rather than trusted — with an own
      // -property test, because a plain lookup for "__proto__" or
      // "constructor" answers truthily on any object and would send a
      // string that is not a series UID into setCellSeries.
      if (!uid || !seriesByUid(uid)) {
        showToast("That series is no longer loaded.", true);
        return;
      }
      setActiveCell(i);
      if (state.cells[i] && state.cells[i].plane === "vr") {
        showToast("The 3D pane renders the current series. Drop onto a 2D pane instead.", true);
        return;
      }
      setCellSeries(i, uid);
      var g = seriesByUid(uid);
      showToast("Pane " + (i + 1) + ": " + (g.description || "series") + ".");
    });
  }

  /** Millimetres of slice thickness, as the file states it. */
  function seriesThicknessLabel(group) {
    var t = group.sliceThickness;
    return typeof t === "number" && isFinite(t) && t > 0 ? fmt(t) + " mm" : "";
  }

  /**
   * The acquisition facts the file actually carries.
   *
   * Deliberately not a guessed contrast phase. "Arterial" and "portal
   * venous" are almost never recorded in a tag; reading them out of the
   * series description would be re-displaying the description one line
   * lower while making it look like the viewer had determined something.
   * Contrast/Bolus Agent and Convolution Kernel are stated facts, so those
   * are what the card shows.
   */
  function seriesFactsLabel(group) {
    var bits = [];
    if (group.kernel) bits.push(group.kernel);
    if (group.contrastAgent) bits.push(group.contrastAgent);
    if (!bits.length && group.bodyPart) bits.push(group.bodyPart);
    return bits.join(" · ");
  }

  function seriesMetaHtml(group) {
    var head = (group.modality || "?") +
      (group.seriesNumber != null ? " · " + group.seriesNumber : "");
    var dims = [seriesThicknessLabel(group),
                group.slices.length + " img"].filter(Boolean).join(" · ");
    var facts = seriesFactsLabel(group);
    return '<span class="series-line series-id">' + escapeHtml(head) + "</span>" +
      '<span class="series-line series-desc">' + escapeHtml(group.description) + "</span>" +
      '<span class="series-line series-dims">' + escapeHtml(dims) + "</span>" +
      (facts ? '<span class="series-line series-facts">' + escapeHtml(facts) + "</span>" : "");
  }

  function seriesCardTitle(group) {
    var lines = [
      (group.modality || "?") +
        (group.seriesNumber != null ? " series " + group.seriesNumber : ""),
      group.description,
      seriesThicknessLabel(group),
      group.slices.length + " images",
      seriesFactsLabel(group),
    ].filter(Boolean);
    return lines.join("\n") + "\nClick to open · drag onto a pane";
  }

  /**
   * One representative image per series: the middle slice.
   *
   * The first slice of a chest CT is air above the lungs and the last is
   * the table — neither tells you what the series is. A failed decode says
   * so rather than leaving an empty box, because a blank thumbnail reads as
   * "this series is empty".
   */
  function paintSeriesThumb(group, host) {
    var slices = group.slices;
    if (!slices || !slices.length) { host.textContent = "—"; return; }
    var pick = slices[Math.floor(slices.length / 2)];
    try {
      host.appendChild(buildWindowedCanvas(
        pick.instance, pick.frameIndex,
        wwOf(pick.instance), wcOf(pick.instance), false
      ));
    } catch (err) {
      host.textContent = "⚠";
      host.title = "This series could not be decoded for a preview: " + err.message;
    }
  }

  /**
   * Fill the slice strip, a few tiles at a time.
   *
   * Yielding between batches keeps a 300-slice series from locking the page
   * while it decodes; the strip is only ever built for a series somebody
   * expanded.
   */
  function buildThumbnailsAsync(group, grid, uid) {
    var i = 0;
    function step() {
      var batchEnd = Math.min(i + 4, group.slices.length);
      for (; i < batchEnd; i++) {
        (function (index) {
          var slice = group.slices[index];
          var thumb = document.createElement("div");
          thumb.className = "thumb";
          thumb.title = "Slice " + (index + 1);
          thumb.dataset.uid = uid;
          thumb.dataset.index = String(index);
          try {
            thumb.appendChild(buildWindowedCanvas(
              slice.instance, slice.frameIndex, wwOf(slice.instance), wcOf(slice.instance), false
            ));
          } catch (err) {
            thumb.textContent = "⚠";
          }
          var idxLabel = document.createElement("span");
          idxLabel.className = "thumb-idx";
          idxLabel.textContent = String(index + 1);
          thumb.appendChild(idxLabel);
          thumb.addEventListener("click", function (e) {
            e.stopPropagation();
            if (uid !== state.currentSeriesUID) selectSeries(uid);
            setPlaneIndex("axial", index);
          });
          grid.appendChild(thumb);
        })(i);
      }
      if (i < group.slices.length) setTimeout(step, 0);
    }
    step();
  }

  function highlightActiveThumb() {
    var previous = dom.seriesList.querySelector(".thumb.active");
    if (previous) previous.classList.remove("active");
    if (!state.currentSeriesUID) return;
    var sel = '.thumb[data-uid="' + cssEscape(state.currentSeriesUID) + '"][data-index="' + state.index.axial + '"]';
    var current = dom.seriesList.querySelector(sel);
    if (current) {
      current.classList.add("active");
      if (current.scrollIntoView) current.scrollIntoView({ block: "nearest" });
    }
  }

  function cssEscape(value) {
    if (window.CSS && window.CSS.escape) return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ---------------------------------------------------------------------
   * Selecting a series -> build the volume
   * ------------------------------------------------------------------- */
  function selectSeries(uid) {
    state.currentSeriesUID = uid;
    var group = getCurrentGroup();
    if (!group || !group.slices.length) return;

    // Every pane that is not bound to a series of its own is about to show
    // different anatomy, so its shutter has to go: the rectangle was framed
    // in the old plane's coordinates, and on a 96×96 series a rectangle
    // drawn on a 128×128 one blacked out 85% of the image. setCellPlane and
    // setCellSeries already did this; the global switch did not, which was
    // the same leak through the one door nobody had shut.
    state.cells.forEach(function (cell) {
      if (!cell.seriesUid) cell.shutter = null;
    });

    var first = group.slices[0].instance;
    state.windowWidth = wwOf(first);
    state.windowCenter = wcOf(first);
    syncWindowControls();

    state.volume = null;
    planeCache = dict(); planeCacheKeys = [];
    vrDirty = true;
    renderSeriesList();

    // Already reconstructed: reuse it rather than rebuilding.
    if (state.volumes[uid]) {
      state.volume = state.volumes[uid];
      afterPaint(function () { finishSeriesLoad(group); });
      return;
    }

    setBusy(true, "Reconstructing volume from " + group.slices.length + " slices…");
    afterPaint(function () {
      try {
        state.volume = group.slices.length >= 2 ? V.build(group.slices, decodeForVolume) : null;
      } catch (err) {
        state.volume = null;
        showToast("Couldn't build a volume: " + err.message, true);
      }
      if (state.volume) rememberVolume(uid, state.volume);

      finishSeriesLoad(group);
    });
  }

  /**
   * Keep a bounded number of reconstructed volumes, so a comparison pane can
   * hold a second study without rebuilding it on every switch.
   */
  function rememberVolume(uid, volume) {
    state.volumes[uid] = volume;
    volumeOrder = volumeOrder.filter(function (u) { return u !== uid; });
    volumeOrder.push(uid);
    while (volumeOrder.length > MAX_CACHED_VOLUMES) {
      var drop = volumeOrder.shift();
      // Never evict a volume a pane is showing.
      var inUse = state.cells.some(function (c) { return c.seriesUid === drop; });
      if (drop === state.currentSeriesUID || inUse) { volumeOrder.push(drop); break; }
      delete state.volumes[drop];
      delete state.seriesIndex[drop];
    }
  }

  function finishSeriesLoad(group) {
    if (state.volume) {
      var rec = indexRecord(state.currentSeriesUID);
      // Start at the middle of each axis, which is where anatomy usually is.
      MPR_PLANES.forEach(function (plane) {
        if (!rec[plane]) rec[plane] = Math.floor(V.planeCount(state.volume, plane) / 2);
      });
      if (state.boneCut) recomputeBoneMask();
    }

    resetView();
    // Only the half-drawn shape is abandoned. Measurements now carry the
    // series they were drawn on and are filtered by it, so changing series
    // no longer needs to throw the previous one's work away — and anything
    // saved for this series comes back.
    cancelPending();
    restoreMeasurements(state.currentSeriesUID);
    renderMeasurementList();
    setBusy(false);
    updateVolumeInfo();
    swapReportToStudy();
    syncModalityControls();
    // Whether one sequence per pane is even possible depends on how many
    // series are loaded, so the plane buttons have to be refreshed when
    // that changes — not only when the layout does.
    syncLayoutControls();
    syncCompareMenu();
    updateObliqueInfo();
    updateGeometryWarnings();
    updateCalibrationNote();
    syncSliders();
    renderAll();
    highlightActiveThumb();
    setStatus(state.volume
      ? "Volume " + state.volume.cols + "×" + state.volume.rows + "×" + state.volume.depth +
        " · " + fmt(state.volume.spacingZ) + "mm slices"
      : "Single-slice series — MPR and 3D need a stack.");
  }

  /* ---------------------------------------------------------------------
   * Bone segmentation
   * ------------------------------------------------------------------- */
  function recomputeBoneMask() {
    if (!state.volume) return;
    V.computeBoneMask(state.volume, state.boneThreshold, 2);
    state.boneMaskVersion++;
    planeCache = dict(); planeCacheKeys = [];
    vrDirty = true;
  }

  /* ---------------------------------------------------------------------
   * MPR rendering
   * ------------------------------------------------------------------- */

  /* ---------------------------------------------------------------------
   * Oblique reslicing frames
   * ------------------------------------------------------------------- */

  function resetFrames() {
    state.frames = {
      axial: cloneFrame(BASE_FRAMES.axial),
      coronal: cloneFrame(BASE_FRAMES.coronal),
      sagittal: cloneFrame(BASE_FRAMES.sagittal),
    };
  }

  function cloneFrame(f) {
    return { u: f.u.slice(), v: f.v.slice(), n: f.n.slice() };
  }

  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  /** Angle, in degrees, between a plane's current cut and its resting one. */
  function tiltOf(plane) {
    var d = Math.abs(dot3(state.frames[plane].n, BASE_FRAMES[plane].n));
    return (Math.acos(Math.min(1, d)) * 180) / Math.PI;
  }

  /** True when this plane's own cut has been tilted off the volume axes. */
  function planeOblique(plane) {
    var f = state.frames[plane], b = BASE_FRAMES[plane];
    return Math.abs(dot3(f.n, b.n) - 1) > 1e-9 || Math.abs(dot3(f.u, b.u) - 1) > 1e-9;
  }

  /** True once any plane has been tilted off its resting orientation. */
  function obliqueActive() {
    return MPR_PLANES.some(planeOblique);
  }

  /**
   * Rotate the *other* two planes about this plane's normal.
   *
   * Leaving the acting plane's own frame alone is what makes the interaction
   * read correctly: the image you are dragging on holds still while its
   * crosshair arms — the intersection lines of the companion planes — swing
   * round, and those companion cuts tilt to follow.
   */
  function rotateOblique(plane, theta) {
    if (!theta) return;
    var f = state.frames[plane];
    var axis = V.cross(f.u, f.v);
    MPR_PLANES.forEach(function (other) {
      if (other === plane) return;
      var g = state.frames[other];
      state.frames[other] = V.orthonormalize({
        u: V.rotateAbout(g.u, axis, theta),
        v: V.rotateAbout(g.v, axis, theta),
        n: V.rotateAbout(g.n, axis, theta),
      });
    });
    planeCache = dict(); planeCacheKeys = [];
  }

  /** Pointer angle about the crosshair, in this plane's own u/v basis. */
  function obliqueAngleAt(i, clientX, clientY) {
    var rec = cellEls[i], geom = rec && rec.geom;
    if (!state.volume || !geom) return null;
    var p = eventToCell(i, clientX, clientY);
    if (!p) return null;
    var slab = geom.slab;
    var a = (p.x - slab.width / 2) * slab.spacingX;
    var b = (p.y - slab.height / 2) * slab.spacingY;
    if (!a && !b) return null;
    return Math.atan2(b, a);
  }

  /** Pointer angle about the pane's centre, on screen. */
  function screenAngleAt(i, clientX, clientY) {
    var rec = cellEls[i];
    if (!rec) return null;
    var r = rec.canvas.getBoundingClientRect();
    var dx = clientX - (r.x + r.width / 2);
    var dy = clientY - (r.y + r.height / 2);
    if (!dx && !dy) return null;
    return Math.atan2(dy, dx);
  }

  function resetOblique() {
    resetFrames();
    planeCache = dict(); planeCacheKeys = [];
    renderAll();
  }

  /* ---------------------------------------------------------------------
   * Plane <-> world (millimetre) geometry
   *
   * The three slice indices address a single point in the volume: each one
   * measures a distance along its own plane's normal, and those normals stay
   * mutually orthogonal however the frames are tilted.
   * ------------------------------------------------------------------- */

  function volumeCenterMm(vol) {
    var v = vol || state.volume;
    return [
      ((v.cols - 1) / 2) * v.spacingX,
      ((v.rows - 1) / 2) * v.spacingY,
      ((v.depth - 1) / 2) * v.spacingZ,
    ];
  }

  /** Signed distance of a plane's cut from the volume centre, in mm. */
  function planeOffsetMm(plane, vol, rec) {
    var v = vol || state.volume;
    var r = rec || state.index;
    var count = V.planeCount(v, plane);
    return (r[plane] - (count - 1) / 2) * V.normalSpacing(v, plane);
  }

  /** The crosshair point — where all three cuts meet — in millimetres. */
  function crosshairWorld(vol, rec) {
    var v = vol || state.volume;
    var r = rec || state.index;
    var c = volumeCenterMm(v);
    MPR_PLANES.forEach(function (plane) {
      var n = state.frames[plane].n;
      var off = planeOffsetMm(plane, v, r);
      c[0] += n[0] * off; c[1] += n[1] * off; c[2] += n[2] * off;
    });
    return c;
  }

  /** Inverse of crosshairWorld: nearest slice index on each plane. */
  function indicesFromWorld(w, vol) {
    var v = vol || state.volume;
    var vc = volumeCenterMm(v);
    var d = [w[0] - vc[0], w[1] - vc[1], w[2] - vc[2]];
    var out = {};
    MPR_PLANES.forEach(function (plane) {
      var count = V.planeCount(v, plane);
      var pitch = V.normalSpacing(v, plane);
      out[plane] = Math.round(dot3(d, state.frames[plane].n) / pitch + (count - 1) / 2);
    });
    return out;
  }

  /** World centre of a rendered plane. */
  function planeCenterWorld(plane, slab, index, vol) {
    if (slab && slab.oblique) return slab.center;
    var v = vol || state.volume;
    if (index === undefined || index === null) index = state.index[plane];
    var c = volumeCenterMm(v);
    var n = state.frames[plane].n;
    var count = V.planeCount(v, plane);
    var off = (index - (count - 1) / 2) * V.normalSpacing(v, plane);
    return [c[0] + n[0] * off, c[1] + n[1] * off, c[2] + n[2] * off];
  }

  function planeAxesOf(plane, slab) {
    if (slab && slab.oblique) return { u: slab.axisU, v: slab.axisV };
    return state.frames[plane];
  }

  /** Plane column/row -> millimetres. Valid for orthogonal and oblique alike. */
  function planeToWorld(plane, slab, px, py, index, vol) {
    var f = planeAxesOf(plane, slab);
    var c = planeCenterWorld(plane, slab, index, vol);
    var a = (px - slab.width / 2) * slab.spacingX;
    var b = (py - slab.height / 2) * slab.spacingY;
    return [
      c[0] + f.u[0] * a + f.v[0] * b,
      c[1] + f.u[1] * a + f.v[1] * b,
      c[2] + f.u[2] * a + f.v[2] * b,
    ];
  }

  /** Millimetres -> plane column/row (the in-plane part; exact inverse). */
  function worldToPlane(plane, slab, w, index, vol) {
    var f = planeAxesOf(plane, slab);
    var c = planeCenterWorld(plane, slab, index, vol);
    var d = [w[0] - c[0], w[1] - c[1], w[2] - c[2]];
    return {
      x: dot3(d, f.u) / slab.spacingX + slab.width / 2,
      y: dot3(d, f.v) / slab.spacingY + slab.height / 2,
    };
  }

  /**
   * Extract a plane, memoised so W/L drags don't re-slice the volume.
   *
   * `index` defaults to the shared cut, but unlinked panes ask for their own,
   * so the cache is keyed on the whole request and bounded rather than being
   * one slot per plane.
   */
  function getPlaneData(plane, index, vol, uid) {
    var volume = vol || state.volume;
    var seriesKey = uid || state.currentSeriesUID || "cur";
    if (index === undefined || index === null) index = state.index[plane];
    // Decided per plane: rotating in the axial view tilts coronal and
    // sagittal but leaves axial square, so axial keeps the fast path and its
    // full in-plane resolution.
    var oblique = planeOblique(plane);
    var frame = state.frames[plane];
    var key = [
      seriesKey, plane, index, state.thicknessMm, state.projectionMode,
      cutActive(volume) ? "cut" + state.boneMaskVersion + "." + (volume.sculptVersion || 0) : "raw",
      oblique ? frameKey(frame) + "|" + state.index.axial + "," +
        state.index.coronal + "," + state.index.sagittal : "ortho",
    ].join("|");

    if (planeCache[key]) return planeCache[key];

    var opts = {
      thicknessMm: state.thicknessMm,
      mode: state.projectionMode,
      boneCut: cutActive(volume),
    };
    // The axis-aligned path is a plain blit, so keep using it while the frames
    // are at rest; only a genuine tilt pays for trilinear resampling.
    var result = oblique
      ? V.extractOblique(volume, obliqueCenterFor(plane, index, volume), frame.u, frame.v, opts)
      : V.extractPlane(volume, plane, index, opts);

    planeCache[key] = result;
    planeCacheKeys.push(key);
    planeCacheTrim();
    return result;
  }

  /** Keep the reslice cache to a handful of panes' worth of planes. */
  function planeCacheTrim() {
    var limit = Math.max(8, state.cells.length * 2);
    while (planeCacheKeys.length > limit) {
      delete planeCache[planeCacheKeys.shift()];
    }
  }

  /**
   * Centre of an oblique cut. The crosshair fixes where the three planes
   * meet; an unlinked pane slides from there along its own normal.
   */
  function obliqueCenterFor(plane, index, vol) {
    var v = vol || state.volume;
    var c = crosshairWorld(v);
    var delta = (index - state.index[plane]) * V.normalSpacing(v, plane);
    if (!delta) return c;
    var nv = state.frames[plane].n;
    return [c[0] + nv[0] * delta, c[1] + nv[1] * delta, c[2] + nv[2] * delta];
  }

  function frameKey(f) {
    return f.u.concat(f.v).map(function (x) { return x.toFixed(6); }).join(",");
  }

  function renderAll() {
    var hasVolume = !!state.volume;
    dom.viewportEmpty.style.display = hasVolume || getCurrentGroup() ? "none" : "flex";

    state.cells.forEach(function (cell, i) {
      if (cell.plane === "vr") renderVRCell(i);
      else renderCell(i);
    });
    updateObliqueInfo();
    updateMetadata();
    renderStudyInfo();
    // The scout marks where the panes are, so it is part of a full redraw.
    // Leaving it to renderAllOverlays() alone meant a study that has a
    // localizer showed none until the reader happened to arm a tool.
    renderScout();
  }

  function renderCell(i) {
    var cell = state.cells[i], rec = cellEls[i];
    if (!cell || !rec || !rec.ctx) return;
    var vol = cellVolume(cell);
    var ctx = rec.ctx;
    resizeCanvas(rec.canvas);
    resizeCanvas(rec.cross);

    var cw = rec.canvas.width, ch = rec.canvas.height;
    // A small pane leaves little room, so the patient banner and the letters
    // step aside rather than covering the image.
    rec.root.classList.toggle("compact", rec.root.clientWidth < 320 || rec.root.clientHeight < 250);

    ctx.save();
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, cw, ch);

    if (!vol) {
      ctx.restore();
      clearOverlays(i);
      rec.geom = null;
      drawAnnotations(i, null);
      return;
    }

    var index = cellIndex(cell);
    var slab = getPlaneData(cell.plane, index, vol, cellSeriesUid(cell));
    var win = cellWindow(cell);
    /* A display filter applies to the pixels and to nothing else. `shown` is
       the filtered copy that becomes the image; `slab` is what goes on
       rec.geom below, and every measurement, the readout under the cursor,
       every ROI statistic and the report read from that one. Assigning the
       filtered array there would turn every number in this viewer into the
       kernel's opinion. */
    var shown = FILTERS.apply(slab, state.displayFilter);
    var img = windowToCanvas(
      shown.data, shown.width, shown.height, win.ww, win.wc, state.invert, false,
      state.colourMap
    );

    var t = planeTransform(cell, slab, cw, ch);

    // Canvas composes right-to-left, so this applies flip, then rotation,
    // then the translate — matching planeToCanvas() exactly.
    ctx.imageSmoothingEnabled = true;
    ctx.translate(t.tx, t.ty);
    ctx.rotate(t.rot);
    ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1);
    var drawW = t.physW * t.scale, drawH = t.physH * t.scale;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    rec.geom = {
      t: t, cw: cw, ch: ch, slab: slab, index: index, plane: cell.plane,
      vol: vol, uid: cellSeriesUid(cell),
      // Kept so the loupe can redraw this slab at a higher magnification
      // rather than blowing up the pane's pixels, which would only make the
      // same screen pixels bigger.
      img: img,
    };
    updateOverlays(i, slab);
    drawAnnotations(i, rec.geom);
  }

  /* ---------------------------------------------------------------------
   * Plane <-> canvas transform
   *
   * Measurements are stored in plane (column/row) coordinates, so the view
   * transform has to be invertible: zooming, panning, rotating or flipping
   * moves the drawing but must not move a measurement off the anatomy.
   * ------------------------------------------------------------------- */
  function planeTransform(cell, slab, cw, ch) {
    var view = cell.view;
    var physW = slab.width * slab.spacingX;
    var physH = slab.height * slab.spacingY;
    var rot = ((view.rotation || 0) * Math.PI) / 180;

    // Fit the *rotated* bounding box so a 90° rotation still fits the pane.
    var c = Math.abs(Math.cos(rot)), s = Math.abs(Math.sin(rot));
    var boundW = physW * c + physH * s;
    var boundH = physW * s + physH * c;
    var scale = Math.min(cw / boundW, ch / boundH) * view.zoom;

    return {
      physW: physW, physH: physH, scale: scale, rot: rot,
      flipH: !!view.flipH, flipV: !!view.flipV,
      tx: cw / 2 + view.panX, ty: ch / 2 + view.panY,
      width: slab.width, height: slab.height,
      spacingX: slab.spacingX, spacingY: slab.spacingY,
    };
  }

  /** Plane column/row -> canvas device pixels. */
  function planeToCanvas(t, px, py) {
    var x = (px - t.width / 2) * t.spacingX;
    var y = (py - t.height / 2) * t.spacingY;
    if (t.flipH) x = -x;
    if (t.flipV) y = -y;
    var cos = Math.cos(t.rot), sin = Math.sin(t.rot);
    return {
      x: t.tx + (x * cos - y * sin) * t.scale,
      y: t.ty + (x * sin + y * cos) * t.scale,
    };
  }

  /** Canvas device pixels -> plane column/row (inverse of the above). */
  function canvasToPlane(t, cx, cy) {
    var rx = (cx - t.tx) / t.scale;
    var ry = (cy - t.ty) / t.scale;
    var cos = Math.cos(-t.rot), sin = Math.sin(-t.rot);
    var x = rx * cos - ry * sin;
    var y = rx * sin + ry * cos;
    if (t.flipH) x = -x;
    if (t.flipV) y = -y;
    return { x: x / t.spacingX + t.width / 2, y: y / t.spacingY + t.height / 2 };
  }

  /** Mouse event -> canvas device pixels within a pane. */
  function eventToCanvas(i, clientX, clientY) {
    var rec = cellEls[i];
    if (!rec) return null;
    var rect = rec.canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    return { x: (clientX - rect.left) * dpr, y: (clientY - rect.top) * dpr };
  }

  /** Mouse event -> plane coordinates within a pane. */
  function eventToCell(i, clientX, clientY) {
    var rec = cellEls[i];
    if (!rec || !rec.geom) return null;
    var rect = rec.canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    return canvasToPlane(rec.geom.t, (clientX - rect.left) * dpr, (clientY - rect.top) * dpr);
  }

  function resizeCanvas(canvas) {
    var rect = canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  /* ---------------------------------------------------------------------
   * Crosshair: shows where the other two planes cut through this one
   * ------------------------------------------------------------------- */

  /**
   * Overlay layer: crosshair, orientation markers and measurements.
   * Drawn on a separate canvas so it can be refreshed without re-windowing
   * the image underneath.
   */
  function drawAnnotations(i, geom) {
    var rec = cellEls[i];
    if (!rec) return;
    var ctx = rec.cross.getContext("2d");
    ctx.clearRect(0, 0, rec.cross.width, rec.cross.height);
    if (!geom || !geom.vol) return;

    var dpr = window.devicePixelRatio || 1;
    // The shutter goes down before anything else: it is the edge of what is
    // being looked at, and a measurement or a crosshair arm drawn outside it
    // would be a marker floating in a black field with no image under it.
    drawShutter(ctx, i, geom);
    // Redaction goes down next, so nothing drawn afterwards can be covered
    // by it — and so a crosshair arm crossing a redacted box is still
    // visible, which is how you can tell the box is a box and not a hole.
    drawRedactions(ctx, geom, rec, dpr);
    if (state.crosshair) drawCrosshair(ctx, geom, dpr);
    drawFocus(ctx, geom, dpr);
    if (!rec.root.classList.contains("compact")) {
      drawOrientationMarkers(ctx, geom, dpr);
      drawScaleBar(ctx, geom, dpr);
    }
    drawMeasurements(ctx, geom, dpr);
    // The loupe is last, because it is meant to sit on top of everything —
    // including the markers, which it magnifies nothing of and would
    // otherwise be drawn over by.
    drawLoupe(ctx, i, geom, dpr);
  }

  /* ---------------------------------------------------------------------
   * Shutter
   *
   * Blacks out everything outside a rectangle, which is what a collimator
   * does on a plain film: it stops light from the parts of the image you are
   * not reading reaching your eye, and a dark surround makes a low-contrast
   * lesion easier to see. Here it is display only and per pane — the stored
   * pixels are untouched, the readout under the cursor still answers outside
   * the rectangle, and an ROI already drawn still reports the same numbers.
   *
   * It is kept in plane coordinates, not pane coordinates, so it stays on
   * the same anatomy when the pane is zoomed, panned, rotated or flipped.
   * ------------------------------------------------------------------- */
  function drawShutter(ctx, i, geom) {
    var cell = state.cells[i];
    if (!cell || !cell.shutter || !geom || !geom.t) return;
    var sh = cell.shutter;
    var t = geom.t;
    var corners = [[sh.x0, sh.y0], [sh.x1, sh.y0], [sh.x1, sh.y1], [sh.x0, sh.y1]]
      .map(function (c) { return planeToCanvas(t, c[0], c[1]); });
    ctx.save();
    ctx.beginPath();
    // Outer path is the whole pane, inner path the shutter: filled together
    // with the even-odd rule, the inner one is a hole.
    ctx.rect(0, 0, geom.cw, geom.ch);
    ctx.moveTo(corners[0].x, corners[0].y);
    for (var k = 1; k < 4; k++) ctx.lineTo(corners[k].x, corners[k].y);
    ctx.closePath();
    ctx.fillStyle = "#000";
    ctx.fill("evenodd");
    ctx.restore();
  }

  /** The shutter rectangle a drag has defined, in plane coordinates. */
  /* A shutter has to enclose something. Both corners are clamped into the
     image, so a drag that happens entirely in the black margin beside the
     image collapsed to zero width — and a zero-width rectangle blacks out
     100% of the picture. */
  var MIN_SHUTTER_PX = 4;

  function setShutter(i, p0, p1) {
    var cell = state.cells[i];
    var geom = cellEls[i] && cellEls[i].geom;
    if (!cell || !geom || !p0 || !p1) return false;
    var w = geom.slab.width, h = geom.slab.height;
    var clamp = function (v, hi) { return Math.max(0, Math.min(hi, v)); };
    var box = {
      x0: clamp(Math.min(p0.x, p1.x), w), y0: clamp(Math.min(p0.y, p1.y), h),
      x1: clamp(Math.max(p0.x, p1.x), w), y1: clamp(Math.max(p0.y, p1.y), h),
    };
    if (box.x1 - box.x0 < MIN_SHUTTER_PX || box.y1 - box.y0 < MIN_SHUTTER_PX) {
      return false;
    }
    cell.shutter = box;
    return true;
  }

  /** True when any pane is shuttered. */
  function shutterIsActive() {
    return state.cells.some(function (c) { return !!c.shutter; });
  }

  function clearShutters() {
    state.cells.forEach(function (c) { c.shutter = null; });
  }

  /* ---------------------------------------------------------------------
   * Magnifier
   *
   * A loupe over the cursor, drawn from the slab rather than from the pane,
   * so it is a real magnification and not the pane's own pixels enlarged.
   * The point under the cursor does not move, which is the whole trick: you
   * put the cursor on a nodule and it grows in place rather than sliding out
   * from under you.
   * ------------------------------------------------------------------- */
  function drawLoupe(ctx, i, geom, dpr) {
    var l = state.loupe;
    if (!l || l.cell !== i || !geom || !geom.img || !geom.t) return;
    var t = geom.t;
    var f = state.magnifier;
    var radius = Math.min(120 * dpr, Math.min(geom.cw, geom.ch) * 0.32);
    if (radius < 24 * dpr) return;            // a pane with no room for one

    // Shift the transform so the plane point under the cursor lands back
    // under the cursor at f times the scale.
    var q = planeToCanvas(t, l.p.x, l.p.y);
    var m = {
      tx: l.x - (q.x - t.tx) * f, ty: l.y - (q.y - t.ty) * f,
      rot: t.rot, flipH: t.flipH, flipV: t.flipV,
      physW: t.physW, physH: t.physH, scale: t.scale * f,
    };

    ctx.save();
    ctx.beginPath();
    ctx.arc(l.x, l.y, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.translate(m.tx, m.ty);
    ctx.rotate(m.rot);
    ctx.scale(m.flipH ? -1 : 1, m.flipV ? -1 : 1);
    var dw = m.physW * m.scale, dh = m.physH * m.scale;
    // Nearest-neighbour: at this magnification smoothing invents edges that
    // are not in the data, and a reader judging a margin needs the voxels.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(geom.img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = "rgba(216, 240, 255, 0.85)";
    ctx.lineWidth = Math.max(1, 1.5 * dpr);
    ctx.beginPath();
    ctx.arc(l.x, l.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    // A tick at the centre, so the magnified point is identifiable.
    ctx.beginPath();
    ctx.moveTo(l.x - 5 * dpr, l.y); ctx.lineTo(l.x + 5 * dpr, l.y);
    ctx.moveTo(l.x, l.y - 5 * dpr); ctx.lineTo(l.x, l.y + 5 * dpr);
    ctx.stroke();
    ctx.font = "bold " + Math.round(11 * dpr) + "px 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = "rgba(216, 240, 255, 0.9)";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("×" + f, l.x, l.y + radius + 4 * dpr);
    ctx.restore();
  }

  /* ---------------------------------------------------------------------
   * Scale bar
   *
   * How big something is on screen is the one thing a reader judges without
   * measuring it, and zoom destroys that judgement: a 4 mm nodule filling a
   * quarter of the pane looks like a mass. A bar of known length restores it.
   *
   * It is drawn only when the millimetre is real. Pixel Spacing missing, or
   * slice spacing that cannot be trusted on a cut that samples across
   * slices, means the viewer does not know how big anything is — and a bar
   * labelled "50 mm" that is not 50 mm is worse than no bar at all, because
   * it would be measured off the screen with a ruler and believed.
   * ------------------------------------------------------------------- */

  /* 1-2-5, the usual sequence for a graduated scale. */
  var SCALE_STEPS = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];

  /**
   * The calibration of the series a pane is actually showing.
   *
   * One line, because calibrationFor() now resolves the series too. These
   * were two copies of the same rule and they disagreed: this one was right
   * and the other was reporting millimetres for an uncalibrated pane.
   */
  function paneCalibration(geom) {
    return calibrationFor(geom.plane, geom.slab, geom.uid);
  }

  /**
   * The longest round number of millimetres that fits in a third of the pane.
   *
   * `t.scale` is canvas pixels per millimetre: the slab is drawn at its
   * physical size, so the factor is the same along both axes and is left
   * alone by rotation and flipping. Returns null rather than a bar whenever
   * the length would be a guess.
   */
  function scaleBarFor(geom) {
    if (!geom || !geom.t || !geom.slab || geom.plane === "vr") return null;
    var cal = paneCalibration(geom);
    if (!cal.calibrated) return null;
    var pxPerMm = geom.t.scale;
    if (!isFinite(pxPerMm) || pxPerMm <= 0) return null;
    var maxPx = geom.cw / 3;
    var mm = 0;
    for (var i = SCALE_STEPS.length - 1; i >= 0; i--) {
      if (SCALE_STEPS[i] * pxPerMm <= maxPx) { mm = SCALE_STEPS[i]; break; }
    }
    if (!mm) return null;             // zoomed in past the shortest step
    return { mm: mm, px: mm * pxPerMm, label: fmt(mm) + " mm" };
  }

  function drawScaleBar(ctx, geom, dpr) {
    var bar = scaleBarFor(geom);
    if (!bar) return;
    var y = geom.ch - 46 * dpr;
    var x0 = geom.cw / 2 - bar.px / 2, x1 = x0 + bar.px;
    var tick = 4 * dpr;
    ctx.save();
    ctx.strokeStyle = "rgba(216, 240, 255, 0.92)";
    ctx.fillStyle = "rgba(216, 240, 255, 0.92)";
    ctx.lineWidth = Math.max(1, 1.5 * dpr);
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 3 * dpr;
    ctx.beginPath();
    ctx.moveTo(x0, y - tick); ctx.lineTo(x0, y + tick);
    ctx.moveTo(x0, y); ctx.lineTo(x1, y);
    ctx.moveTo(x1, y - tick); ctx.lineTo(x1, y + tick);
    ctx.stroke();
    ctx.font = "bold " + Math.round(11 * dpr) + "px 'Segoe UI', Roboto, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(bar.label, (x0 + x1) / 2, y - 4 * dpr);
    ctx.restore();
  }

  /**
   * Each arm is the line where a companion plane cuts this one, solved in
   * millimetres rather than read off the slice indices — so it stays correct
   * once the frames are tilted, and reduces to the axis-aligned lines when
   * they are not.
   */
  function crosshairArm(geom, other) {
    var plane = geom.plane;
    var slab = geom.slab;
    var vol = geom.vol || state.volume;
    var rec = indexRecord(geom.uid);
    var f = planeAxesOf(plane, slab);
    var cp = planeCenterWorld(plane, slab, geom.index, vol);
    var cq = planeCenterWorld(other, null, rec[other], vol);
    var nq = state.frames[other].n;

    // Points on this plane are cp + u*a + v*b; the companion plane is
    // (W - cq)·nq = 0. Substituting gives a line A*a + B*b + C = 0 in mm.
    var A = dot3(f.u, nq), B = dot3(f.v, nq);
    var C = dot3([cp[0] - cq[0], cp[1] - cq[1], cp[2] - cq[2]], nq);
    var denom = A * A + B * B;
    if (denom < 1e-12) return null;          // parallel: no intersection line

    var a0 = (-C * A) / denom, b0 = (-C * B) / denom;
    var dirA = -B / Math.sqrt(denom), dirB = A / Math.sqrt(denom);
    var reach = Math.hypot(slab.width * slab.spacingX, slab.height * slab.spacingY);

    return {
      at: function (t) {
        var a = a0 + dirA * t * reach, b = b0 + dirB * t * reach;
        return { x: a / slab.spacingX + slab.width / 2, y: b / slab.spacingY + slab.height / 2 };
      },
      centre: { x: a0 / slab.spacingX + slab.width / 2, y: b0 / slab.spacingY + slab.height / 2 },
    };
  }

  function drawCrosshair(ctx, geom, dpr) {
    var t = geom.t;
    var others = MPR_PLANES.filter(function (p) { return p !== geom.plane; });
    var tilted = obliqueActive();

    ctx.save();
    ctx.strokeStyle = "rgba(255, 210, 74, 0.75)";
    ctx.lineWidth = Math.max(1, dpr);
    ctx.setLineDash([6 * dpr, 5 * dpr]);
    ctx.beginPath();
    others.forEach(function (other) {
      var arm = crosshairArm(geom, other);
      if (!arm) return;
      var a = planeToCanvas(t, arm.at(-1).x, arm.at(-1).y);
      var b = planeToCanvas(t, arm.at(1).x, arm.at(1).y);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    });
    ctx.stroke();

    // Rotation handles: only shown once the arms can actually be grabbed,
    // i.e. when a volume is loaded and the crosshair is live.
    var arm0 = crosshairArm(geom, others[0]);
    if (arm0) {
      ctx.setLineDash([]);
      ctx.fillStyle = tilted ? "rgba(110, 242, 160, 0.9)" : "rgba(255, 210, 74, 0.55)";
      [0.72, -0.72].forEach(function (k) {
        var h = arm0.at(k);
        var c = planeToCanvas(t, h.x, h.y);
        ctx.beginPath();
        ctx.arc(c.x, c.y, 4 * dpr, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // The grip at the intersection. Drawn at the size it is hit-tested at,
    // so what can be grabbed is exactly what is shown — an invisible
    // draggable region is a feature nobody finds.
    var grip = crosshairCanvasPoint(geom);
    if (grip) {
      ctx.setLineDash([]);
      ctx.lineWidth = Math.max(1.4, 1.4 * dpr);
      ctx.strokeStyle = tilted ? "rgba(110, 242, 160, 0.95)" : "rgba(255, 210, 74, 0.95)";
      ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
      ctx.beginPath();
      ctx.arc(grip.x, grip.y, CROSSHAIR_GRIP_PX * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Anatomical direction letters on each edge. They are derived from the
   * plane's patient axes and pushed through the *same* transform as the
   * image, so they stay correct after rotation and flipping.
   */
  function drawOrientationMarkers(ctx, geom, dpr) {
    var labels = orientationLabels(geom.plane);
    if (!labels) return;
    var t = geom.t;

    // Edge midpoints in plane space: left, right, top, bottom. The top edge
    // is inset further so the letter clears the plane-name badge.
    var edges = [
      { p: planeToCanvas(t, 0, t.height / 2), text: labels.left, ax: 1, ay: 0, inset: 14 },
      { p: planeToCanvas(t, t.width, t.height / 2), text: labels.right, ax: -1, ay: 0, inset: 14 },
      { p: planeToCanvas(t, t.width / 2, 0), text: labels.top, ax: 0, ay: 1, inset: 32 },
      { p: planeToCanvas(t, t.width / 2, t.height), text: labels.bottom, ax: 0, ay: -1, inset: 30 },
    ];

    ctx.save();
    ctx.font = "bold " + Math.round(12 * dpr) + "px 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = "rgba(216, 240, 255, 0.92)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 3 * dpr;
    edges.forEach(function (e) {
      if (!e.text) return;
      var inset = e.inset * dpr;
      var margin = 14 * dpr;
      var x = Math.max(margin, Math.min(geom.cw - margin, e.p.x + e.ax * inset));
      var y = Math.max(32 * dpr, Math.min(geom.ch - 30 * dpr, e.p.y + e.ay * inset));
      ctx.fillText(e.text, x, y);
    });
    ctx.restore();
  }

  /**
   * Patient-direction letters for each plane edge.
   *
   * The volume is built by stacking slices along the patient Z axis, so the
   * plane axes map onto patient axes directly. Returns null when the source
   * orientation is missing or non-axial, since guessing would be worse than
   * showing nothing.
   */
  function orientationLabels(plane) {
    var group = getCurrentGroup();
    if (!group || !group.slices.length) return null;
    var o = group.slices[0].instance.imageOrientation;
    if (!o) return null;

    // Only label when the acquisition is (near) axial: row along +x, col
    // along +y in patient space.
    var rowIsX = Math.abs(o[0]) > 0.9, colIsY = Math.abs(o[4]) > 0.9;
    if (!rowIsX || !colIsY) return null;

    var rowPos = o[0] > 0 ? "L" : "R";   // increasing column -> patient left
    var rowNeg = o[0] > 0 ? "R" : "L";
    var colPos = o[4] > 0 ? "P" : "A";   // increasing row -> patient posterior
    var colNeg = o[4] > 0 ? "A" : "P";

    // Letters for each volume-axis direction, so an arbitrarily tilted frame
    // can be labelled by projecting its axes onto them.
    var letters = {
      px: rowPos, nx: rowNeg,          // +/- volume X
      py: colPos, ny: colNeg,          // +/- volume Y
      pz: "F", nz: "H",                // +/- slice order: away from / toward the head
    };

    function letterFor(vec) {
      var ax = Math.abs(vec[0]), ay = Math.abs(vec[1]), az = Math.abs(vec[2]);
      var m = Math.max(ax, ay, az);
      // Near 45 degrees between two axes no single letter is honest.
      if (m < 0.75) return "";
      if (m === ax) return vec[0] > 0 ? letters.px : letters.nx;
      if (m === ay) return vec[1] > 0 ? letters.py : letters.ny;
      return vec[2] > 0 ? letters.pz : letters.nz;
    }

    var f = (state.frames && state.frames[plane]) || BASE_FRAMES[plane];
    var neg = function (v) { return [-v[0], -v[1], -v[2]]; };
    return {
      left: letterFor(neg(f.u)), right: letterFor(f.u),
      top: letterFor(neg(f.v)), bottom: letterFor(f.v),
    };
  }

  /** Map a viewport click to indices on the two companion planes. */
  /**
   * Where this pane draws the crosshair intersection, in canvas pixels.
   * Null when there is nothing to draw.
   */
  function crosshairCanvasPoint(geom) {
    if (!geom || !geom.vol || geom.plane === "vr") return null;
    var world = crosshairWorld(geom.vol, indexRecord(geom.uid));
    var pp = worldToPlane(geom.plane, geom.slab, world, geom.index, geom.vol);
    if (!pp || !isFinite(pp.x) || !isFinite(pp.y)) return null;
    return planeToCanvas(geom.t, pp.x, pp.y);
  }

  /**
   * Is the cursor on this pane's crosshair grip?
   *
   * Only the intersection counts, and only within a small radius. The arms
   * were tried and are wrong: they run the full width and height of the
   * pane, so accepting them turns a cross-shaped band through the middle of
   * the image into a region where a window/level drag silently moves the
   * crosshair instead, and where a measurement handle sitting under an arm
   * cannot be picked up at all.
   *
   * The radius is in screen pixels, so the grip stays the same size to the
   * hand at any zoom.
   */
  var CROSSHAIR_GRIP_PX = 11;

  function hitTestCrosshair(i, clientX, clientY) {
    if (!state.crosshair) return null;
    var rec = cellEls[i], geom = rec && rec.geom;
    if (!geom) return null;
    var centre = crosshairCanvasPoint(geom);
    if (!centre) return null;
    var rect = rec.canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var cx = (clientX - rect.left) * dpr, cy = (clientY - rect.top) * dpr;
    return Math.hypot(centre.x - cx, centre.y - cy) <= CROSSHAIR_GRIP_PX * dpr
      ? { centre: true } : null;
  }

  function crosshairFromPoint(i, clientX, clientY) {
    if (!state.volume) return;
    var rec = cellEls[i], geom = rec && rec.geom;
    if (!geom) return;
    var p = eventToCell(i, clientX, clientY);
    if (!p) return;
    var t = geom.t;
    if (p.x < 0 || p.x > t.width || p.y < 0 || p.y > t.height) return;

    // Go through millimetres so the click lands correctly on a tilted plane.
    var world = planeToWorld(geom.plane, geom.slab, p.x, p.y, geom.index, geom.vol);
    var want = indicesFromWorld(world, geom.vol);
    var idx = indexRecord(geom.uid);
    MPR_PLANES.forEach(function (q) {
      if (q === geom.plane) return;    // clicking in-plane must not move this cut
      var count = V.planeCount(geom.vol, q);
      idx[q] = Math.max(0, Math.min(want[q], count - 1));
    });
    // Every other loaded sequence follows to the same place in the patient,
    // which is the point of moving the crosshair at all: one gesture, and
    // every section on screen is showing the same anatomy.
    if (state.link) linkSeriesToLocal(geom.uid, geom.vol, world);
    renderAll();
    syncSliders();
  }

  /**
   * Bring every other loaded series to a point given in one series' own
   * millimetres.
   *
   * Shared by the crosshair and the focus point.
   *
   * The mapping goes through patient coordinates, which makes it exact for
   * *any* pair of orientations: a point picked on an axial T2 expressed in
   * a sagittal T1's own axes is still the same place in the patient. An
   * earlier version required the two series to have been acquired the same
   * way round, which was simply wrong — and the wrong way: it quietly
   * demoted a sagittal sequence to slice-level matching by a Z that, for a
   * sagittal stack, is the same on every slice and so locates nothing.
   *
   * The genuine fallback is narrower: a series with no Image Position /
   * Orientation (Patient) at all. There, matching the axial level by Z is
   * the most that can honestly be done.
   */
  function linkSeriesToLocal(fromUid, fromVol, local) {
    var patient = V.toPatient(fromVol, local);
    if (!patient) return;
    Object.keys(state.volumes).forEach(function (uid) {
      if (uid === fromUid) return;
      var vol = state.volumes[uid];
      if (!vol || vol === fromVol) return;
      if (V.hasPatientFrame(vol)) {
        applyLocalTo(uid, vol, V.fromPatient(vol, patient));
      } else {
        var hit = V.sliceNearestZ(vol, patient[2]);
        if (hit) indexRecord(uid).axial = hit.index;
      }
    });
  }



  /* ---------------------------------------------------------------------
   * Compare with a prior
   *
   * Everything needed to read an old scan beside a new one already
   * existed — the 1x2 layout, per-pane series binding, linking by patient
   * position — but it took five steps to assemble, in an order you had to
   * know. This is that sequence behind one button.
   *
   * It is deliberately conservative about what it calls the same patient:
   * two studies are only offered together when they share a Patient ID, or
   * a patient name when neither carries an ID. Putting the wrong patient's
   * prior on screen beside the current study is the worst thing this
   * feature could do.
   * ------------------------------------------------------------------- */

  /** What identifies the patient a series belongs to, or null. */
  function patientKeyOf(group) {
    var inst = group && group.slices && group.slices.length
      ? group.slices[0].instance
      : (group && group.instances && group.instances.length ? group.instances[0] : null);
    if (!inst || !inst.dataSet) return null;
    var id = str(inst.dataSet, "x00100020", "").trim();
    if (id) return "id:" + id.toUpperCase();
    var name = str(inst.dataSet, "x00100010", "").trim();
    return name ? "name:" + name.toUpperCase() : null;
  }

  /** Human-readable patient label for a series group. */
  function patientLabelOf(group) {
    var inst = group && group.slices && group.slices.length
      ? group.slices[0].instance : null;
    if (!inst || !inst.dataSet) return "";
    var name = formatPersonName(str(inst.dataSet, "x00100010", ""));
    var id = str(inst.dataSet, "x00100020", "");
    return name || (id ? "ID " + id : "");
  }

  /**
   * Studies of the patient on screen, other than the one on screen.
   *
   * Sorted newest first, so the most recent prior is the obvious default.
   * A study with no date sorts last rather than being guessed at.
   */
  function priorStudies() {
    var current = getCurrentGroup();
    if (!current) return [];
    var key = patientKeyOf(current);
    if (!key) return [];
    var currentStudy = current.studyUID;

    var out = [];
    studyGroups().forEach(function (study) {
      if (study.uid === currentStudy) return;
      var usable = study.series.filter(function (g) {
        return g.instances.length >= 2 && patientKeyOf(g) === key;
      });
      if (!usable.length) return;
      out.push({
        uid: study.uid,
        date: study.date || "",
        description: study.description || "",
        series: usable,
      });
    });
    out.sort(function (a, b) {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return b.date.localeCompare(a.date);        // newest first
    });
    return out;
  }

  /**
   * Which series of a prior study to show beside the current one.
   *
   * Same modality first, because a CT beside an MR is rarely the
   * comparison anyone wants; then the closest description, so an axial T2
   * lands beside an axial T2; then the longest stack, which is usually the
   * diagnostic series rather than a scout or a localiser.
   */
  function matchingSeries(study, reference) {
    var refMod = reference ? (reference.modality || "") : "";
    var refDesc = (reference ? reference.description || "" : "").toLowerCase();
    var refWords = refDesc.split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2; });

    var scored = study.series.map(function (g) {
      var score = 0;
      if (refMod && g.modality === refMod) score += 1000;
      var desc = (g.description || "").toLowerCase();
      refWords.forEach(function (w) { if (desc.indexOf(w) >= 0) score += 40; });
      score += Math.min(30, g.instances.length / 10);
      return { group: g, score: score };
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.length ? scored[0].group : null;
  }

  /**
   * Put the current study and one prior side by side.
   *
   * The left pane keeps whatever is on screen; the right takes the prior.
   * Both are shown in the plane the current series was acquired in, so a
   * sagittal MR is compared sagittally rather than reformatted.
   */
  function compareWithPrior(studyUid) {
    var current = getCurrentGroup();
    if (!current) return showToast("Open a study first.", true);

    var priors = priorStudies();
    if (!priors.length) {
      return showToast(
        "No other study for this patient is loaded. Open the prior scan as well, " +
        "then press Compare.", true);
    }
    var prior = studyUid
      ? priors.filter(function (p) { return p.uid === studyUid; })[0]
      : priors[0];
    if (!prior) return showToast("That study is no longer loaded.", true);

    var pick = matchingSeries(prior, current);
    if (!pick) return showToast("That study has no series long enough to reconstruct.", true);

    // Position linking is the point of a comparison. Window/level stays
    // unlinked, so the prior keeps its own — which is what lets a lung
    // window sit beside a soft-tissue one.
    state.link = true;
    syncSyncMenu();
    applyLayout("1x2");

    var plane = nativePlaneOf(state.currentSeriesUID) || "axial";
    state.planeFill = plane;
    state.cells.forEach(function (cell) {
      cell.plane = plane;
      cell.pinned = false;
      cell.offset = 0;
      cell.seriesUid = null;
      cell.shutter = null;                   // see setCellPlane
    });
    restack();
    rebuildCells();
    syncPlaneFill();

    setCellSeries(1, pick.uid);
    setActiveCell(0);

    var when = function (d) { return d ? formatDicomDate(d) : "undated"; };
    setStatus("Comparing " + patientLabelOf(current) + ": " +
      (current.description || "current") + " (" + when(current.studyDate) + ") " +
      "beside " + (pick.description || prior.description || "prior") +
      " (" + when(prior.date) + "). Scrolling either pane moves both.");
    showToast("Prior from " + when(prior.date) + " opened on the right.");
    return true;
  }

  /**
   * Fill the Compare menu with this patient's other studies.
   *
   * Dates and descriptions are shown because "prior" is not always the
   * newest other study — a reader may want the one before that.
   */
  function syncCompareMenu() {
    if (!dom.compareMenu) return;
    var priors = priorStudies();
    var current = getCurrentGroup();
    if (dom.compareBtn) {
      dom.compareBtn.disabled = !current;
      dom.compareBtn.title = !current ? "Open a study first"
        : priors.length ? "Compare with " + patientLabelOf(current) + "'s prior scan"
        : "No other study for this patient is loaded";
    }
    if (!priors.length) {
      dom.compareMenu.innerHTML = current
        ? '<div class="menu-head">Compare</div>' +
          '<div class="menu-note">No other study for this patient is loaded.<br>' +
          'Open the prior scan too, then press Compare.</div>'
        : '<div class="menu-head">Compare</div>' +
          '<div class="menu-note">Open a study first.</div>';
      return;
    }
    var html = '<div class="menu-head">' +
      escapeHtml(patientLabelOf(current) || "This patient") + "'s other studies</div>";
    priors.forEach(function (p) {
      var n = p.series.reduce(function (a, g) { return a + g.instances.length; }, 0);
      html += '<button data-prior="' + escapeHtml(p.uid) + '">' +
        escapeHtml(p.date ? formatDicomDate(p.date) : "Undated") +
        "<span>" + escapeHtml(p.description || "no description") +
        " · " + p.series.length + " series, " + n + " images</span></button>";
    });
    html += '<div class="menu-head">Then</div>' +
      '<div class="menu-note">Scrolling either pane moves both, matched by ' +
      'position in the patient. Press 🎯 and click a finding to put every ' +
      'pane on it.</div>';
    dom.compareMenu.innerHTML = html;
  }

  /* ---------------------------------------------------------------------
   * Focus point
   *
   * One anatomical point that every pane is made to show. Clicking it in
   * any pane moves all three planes to the cut that contains it, pulls the
   * other loaded series to the same place in the patient, and pans each
   * pane so the point sits in the middle — so scrolling, stacking and the
   * comparison panes all end up pointing at the same finding rather than
   * at the same slice number.
   *
   * The point is stored in *patient* millimetres when the series says where
   * it is, because that is the only frame two series share. Without Image
   * Position / Orientation (Patient) it falls back to the clicked series'
   * own voxel frame and says so, rather than inventing an alignment.
   * ------------------------------------------------------------------- */

  /** Turn a click into a focus point and move everything to it. */
  function focusFromPoint(i, clientX, clientY) {
    var rec = cellEls[i], geom = rec && rec.geom;
    if (!geom || !geom.vol) return false;
    var p = eventToCell(i, clientX, clientY);
    if (!p) return false;
    var t = geom.t;
    if (p.x < 0 || p.x > t.width || p.y < 0 || p.y > t.height) return false;

    var local = planeToWorld(geom.plane, geom.slab, p.x, p.y, geom.index, geom.vol);
    var patient = V.toPatient(geom.vol, local);
    state.focusPoint = {
      uid: geom.uid,
      local: local,
      patient: patient,
      label: geom.plane + " " + (geom.index + 1),
    };
    goToFocus(true);
    return true;
  }

  /**
   * Move every pane to the focus point.
   *
   * @param {boolean} centre  also pan each pane so the point is in the middle
   */
  function goToFocus(centre) {
    var f = state.focusPoint;
    if (!f) return false;

    // 1. The series the point was picked in: all three planes, exactly.
    var home = volumeFor(f.uid);
    if (home) applyLocalTo(f.uid, home, f.local);

    // 2. Every other loaded series, if linking is on.
    if (state.link && home) linkSeriesToLocal(f.uid, home, f.local);

    // 3. Pinned panes hold their own slice, so they have to be told directly.
    state.cells.forEach(function (cell) {
      if (!cell.pinned || cell.plane === "vr") return;
      var uid = cellSeriesUid(cell);
      var r = indexRecord(uid);
      if (r && typeof r[cell.plane] === "number") cell.index = r[cell.plane];
    });

    renderAll();
    syncSliders();
    if (centre) centrePanesOnFocus();
    updateFocusStatus();
    return true;
  }

  /** Set one series' three plane indices from a point in its own frame. */
  function applyLocalTo(uid, vol, local) {
    var want = indicesFromWorld(local, vol);
    var r = indexRecord(uid);
    MPR_PLANES.forEach(function (q) {
      var count = V.planeCount(vol, q);
      r[q] = Math.max(0, Math.min(want[q], count - 1));
    });
  }

  /** The volume behind a series UID, current or comparison. */
  function volumeFor(uid) {
    if (!uid) return state.volume;
    if (uid === state.currentSeriesUID) return state.volume;
    return state.volumes[uid] || null;
  }

  /**
   * Pan each pane so the focus point lands in the middle of it.
   *
   * Done after a render, because it needs each pane's live transform: the
   * correction is the vector from where the point currently draws to the
   * pane's centre, which survives zoom, rotation and flipping without any
   * special cases.
   */
  function centrePanesOnFocus() {
    var f = state.focusPoint;
    if (!f) return;
    var moved = false;
    state.cells.forEach(function (cell, i) {
      if (cell.plane === "vr") return;
      var rec = cellEls[i], geom = rec && rec.geom;
      if (!geom || !geom.vol) return;
      var local = localForCell(f, geom);
      if (!local) return;
      var pp = worldToPlane(geom.plane, geom.slab, local, geom.index, geom.vol);
      if (!pp) return;
      var here = planeToCanvas(geom.t, pp.x, pp.y);
      cell.view.panX += geom.cw / 2 - here.x;
      cell.view.panY += geom.ch / 2 - here.y;
      moved = true;
    });
    if (moved) renderAll();
  }

  /** The focus point in one pane's own volume frame, or null. */
  function localForCell(f, geom) {
    if (geom.uid === f.uid) return f.local;
    if (!f.patient || !V.hasPatientFrame(geom.vol)) return null;
    return V.fromPatient(geom.vol, f.patient);
  }

  function clearFocus() {
    state.focusPoint = null;
    setFocusPick(false);
    updateFocusStatus();
    renderAll();
  }

  function setFocusPick(on) {
    state.focusPick = !!on;
    if (dom.focusBtn) dom.focusBtn.classList.toggle("active", state.focusPick);
    if (state.focusPick) {
      setStatus("Focus: click the point you want every pane to show.");
    }
    updateFocusStatus();
  }

  /** Keep the Go button and the status line telling the truth. */
  function updateFocusStatus() {
    if (dom.focusGoBtn) dom.focusGoBtn.disabled = !state.focusPoint;
    syncMoreMenu();
    if (!dom.focusNote) return;
    var f = state.focusPoint;
    if (!f) {
      dom.focusNote.textContent = "No focus point. Turn on 🎯 and click the finding you " +
        "want every pane, every plane and every comparison series to show.";
      return;
    }
    var where = f.patient
      ? "patient " + f.patient.map(function (v) { return v.toFixed(1); }).join(", ") + " mm"
      : "this series only — no Image Position (Patient), so other series cannot be lined up";
    var others = [];
    var home = volumeFor(f.uid);
    Object.keys(state.volumes).forEach(function (uid) {
      var vol = state.volumes[uid];
      if (uid === f.uid || !vol || !home || vol === home) return;
      var how = !f.patient ? "not linked"
        : V.hasPatientFrame(vol)
          ? (V.sameFrame(home, vol) ? "in-plane match"
             : "matched in patient coordinates (" +
               (V.acquisitionPlane(vol) || {}).plane + " acquisition)")
          : "slice level only (no Image Position/Orientation)";
      // Snapping to the nearest slice always succeeds, even when the other
      // series does not reach this level at all. Saying only "match" there
      // would be the most misleading thing on the screen.
      var gap = focusGapFor(uid, vol);
      if (gap !== null && gap > 1.0) {
        how = "nearest slice is " + gap.toFixed(1) + " mm away — outside this series";
      }
      others.push(seriesShortName(uid) + ": " + how);
    });
    dom.focusNote.textContent = "Focused on " + where +
      (others.length ? " · " + others.join(" · ") : "");
  }

  /**
   * How far a series' current cut actually is from the focus point, in
   * millimetres, or null when it cannot be told.
   *
   * Measured from where the series ended up rather than from where it was
   * asked to go, so clamping at the end of a short stack shows up.
   */
  function focusGapFor(uid, vol) {
    var f = state.focusPoint;
    if (!f || !f.patient || !vol || !V.hasPatientFrame(vol)) return null;
    var at = V.toPatient(vol, crosshairWorld(vol, indexRecord(uid)));
    if (!at) return null;
    return Math.hypot(at[0] - f.patient[0], at[1] - f.patient[1], at[2] - f.patient[2]);
  }

  /**
   * Draw the focus point on a pane.
   *
   * A solid ring means the point is on this cut. A dashed ring with an
   * arrow means it is off to one side, and which way to scroll to reach
   * it — an unmarked pane that simply is not showing the finding is the
   * thing worth avoiding.
   */
  function drawFocus(ctx, geom, dpr) {
    var f = state.focusPoint;
    if (!f) return;
    var local = localForCell(f, geom);
    if (!local) return;
    var pp = worldToPlane(geom.plane, geom.slab, local, geom.index, geom.vol);
    if (!pp) return;

    // How far off this cut the point is, along the plane's normal.
    var centre = planeCenterWorld(geom.plane, geom.slab, geom.index, geom.vol);
    var n = state.frames[geom.plane].n;
    var away = dot3([local[0] - centre[0], local[1] - centre[1], local[2] - centre[2]], n);
    var half = Math.max(V.normalSpacing(geom.vol, geom.plane), state.thicknessMm) / 2;
    var onCut = Math.abs(away) <= half + 1e-6;

    var c = planeToCanvas(geom.t, pp.x, pp.y);
    var r = 9 * dpr;
    ctx.save();
    ctx.strokeStyle = onCut ? "#ff7ad9" : "rgba(255,122,217,0.55)";
    ctx.lineWidth = Math.max(1.5, 1.6 * dpr);
    if (!onCut) ctx.setLineDash([3 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(c.x - r - 4 * dpr, c.y); ctx.lineTo(c.x - r + 2 * dpr, c.y);
    ctx.moveTo(c.x + r - 2 * dpr, c.y); ctx.lineTo(c.x + r + 4 * dpr, c.y);
    ctx.moveTo(c.x, c.y - r - 4 * dpr); ctx.lineTo(c.x, c.y - r + 2 * dpr);
    ctx.moveTo(c.x, c.y + r - 2 * dpr); ctx.lineTo(c.x, c.y + r + 4 * dpr);
    ctx.stroke();
    if (!onCut) {
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(255,122,217,0.9)";
      ctx.font = Math.round(11 * dpr) + "px 'Segoe UI', Roboto, sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText((away > 0 ? "▲ " : "▼ ") + Math.abs(away).toFixed(1) + " mm off cut",
        c.x + r + 5 * dpr, c.y - r);
    }
    ctx.restore();
  }

  /* ---------------------------------------------------------------------
   * Measurements
   * ------------------------------------------------------------------- */

  /**
   * Calibration for a plane, carrying provenance so units stay honest.
   *
   * `uid` is the series the plane was cut from. Without it this read the
   * current series, so a measurement on a comparison pane bound to a series
   * with no Pixel Spacing was reported in millimetres — 19.2 mm for what was
   * 19.2 pixels of unknown size — while the scale bar on the very same pane
   * refused to draw, because that part of the code knew better.
   */
  function calibrationFor(plane, slab, uid) {
    var group = groupFor(uid);
    var inst = group && group.slices.length ? group.slices[0].instance : null;
    var source = inst && inst.hasPixelSpacing ? "PixelSpacing" : null;
    // Anything that samples across slices — coronal, sagittal, or any oblique
    // cut — also depends on the slice spacing being trustworthy. The volume
    // that decides that is the one this plane came from, and it may not exist
    // at all: opening a single-image series leaves state.volume null, and
    // dereferencing it here threw inside the load, before the busy overlay
    // came down, wedging the viewer behind a spinner until a reload.
    var crossesSlices = plane !== "axial" || (slab && slab.oblique);
    var vol = (uid ? volumeFor(uid) : null) || state.volume;
    if (source && crossesSlices && !(vol && vol.spacingZReliable)) source = null;
    return MEAS.calibrationOf(slab, source);
  }

  /**
   * Identity of the cut currently shown in a plane.
   *
   * A measurement is anchored to the slice it was drawn on. While the frames
   * are at rest that is just the slice index; once a plane is tilted the cut
   * is defined by its orientation too, so the key carries the frame. Tilting
   * therefore hides measurements taken on the old cut rather than redrawing
   * them over different anatomy.
   */
  function sliceKeyFor(plane, index) {
    if (index === undefined || index === null) index = state.index[plane];
    if (!planeOblique(plane)) return index;
    return "obl:" + index + ":" + state.index.axial + "," + state.index.coronal + "," +
      state.index.sagittal + ":" + frameKey(state.frames[plane]);
  }

  function sliceLabel(m) {
    return typeof m.sliceIndex === "number" ? String(m.sliceIndex + 1) : "obl";
  }

  /**
   * Measurements that belong to the cut currently shown.
   *
   * The series has to match as well as the plane and the slice. Two studies
   * open side by side both have an "axial slice 40"; an ROI drawn on one of
   * them must not appear over the other patient's anatomy.
   */
  function measurementsFor(plane, index, uid) {
    var key = sliceKeyFor(plane, index);
    return state.measurements.filter(function (m) {
      return m.plane === plane && m.sliceIndex === key &&
        (uid === undefined || m.seriesUid === uid) && !m.hidden;
    });
  }

  /* ---------------------------------------------------------------------
   * Persistence
   * ------------------------------------------------------------------- */

  /**
   * Write every touched series' measurements to local storage.
   *
   * Series that *used* to have measurements are saved too, so deleting the
   * last ROI on a series clears its stored record instead of leaving a
   * stale one to reappear on the next reload.
   */
  function persistMeasurements() {
    if (!state.measurePersist) return;
    var uids = dict();   // keyed by header text; see dict()
    state.measureStoredUids.forEach(function (u) { uids[u] = true; });
    state.measurements.forEach(function (m) { if (m.seriesUid) uids[m.seriesUid] = true; });

    var kept = [];
    Object.keys(uids).forEach(function (u) {
      MEAS.saveFor(u, state.measurements);
      if (state.measurements.some(function (m) { return m.seriesUid === u; })) kept.push(u);
    });
    state.measureStoredUids = kept;
  }

  /** Pull a series' saved measurements back in, once, when it is opened. */
  function restoreMeasurements(uid) {
    if (!uid || !state.measurePersist || state.measureLoaded[uid]) return;
    state.measureLoaded[uid] = true;
    var saved = MEAS.loadFor(uid);
    if (!saved.length) return;
    // Guard against a double restore if the same series is opened twice.
    var have = dict();   // keyed by header text; see dict()
    state.measurements.forEach(function (m) { if (m.seriesUid === uid) have[m.id] = true; });
    var added = saved.filter(function (m) { return !have[m.id]; });
    if (!added.length) return;
    state.measurements = state.measurements.concat(added);
    if (state.measureStoredUids.indexOf(uid) < 0) state.measureStoredUids.push(uid);
    // Opening a series is a boundary, not an edit. The snapshots taken
    // before it do not contain what was just restored, so undoing across it
    // would quietly throw that series' saved work away.
    forgetMeasureHistory();
    renderMeasurementList();
    renderAllOverlays();
  }

  /* ---------------------------------------------------------------------
   * Drawing
   * ------------------------------------------------------------------- */

  var MEASURE_COLOUR = "#4ad6ff";
  var MEASURE_SELECTED = "#6ef2a0";
  var MEASURE_PENDING = "#ffd24a";
  var ANNOT_COLOUR = "#ffb14a";

  function drawMeasurements(ctx, geom, dpr) {
    if (!state.showAnnotations) return;
    var plane = geom.plane;
    var list = measurementsFor(plane, geom.index, geom.uid);
    var pending = state.pendingMeasure &&
      state.pendingMeasure.plane === plane &&
      state.pendingMeasure.seriesUid === geom.uid &&
      state.pendingMeasure.sliceIndex === sliceKeyFor(plane, geom.index)
      ? state.pendingMeasure : null;
    if (!list.length && !pending) return;

    var t = geom.t;
    var cal = calibrationFor(plane, geom.slab, geom.uid);

    ctx.save();
    ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.font = Math.round(12 * dpr) + "px 'Segoe UI', Roboto, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 3 * dpr;

    list.forEach(function (m) {
      var colour = m.id === state.selectedMeasurement ? MEASURE_SELECTED
        : MEAS.isAnnotation(m.tool) ? ANNOT_COLOUR : MEASURE_COLOUR;
      drawOne(m, colour, false);
    });
    if (pending) drawOne(pending, MEASURE_PENDING, true);
    ctx.restore();

    function drawOne(m, colour, isPending) {
      var pts = m.points.map(function (p) { return planeToCanvas(t, p.x, p.y); });
      ctx.strokeStyle = colour;
      ctx.fillStyle = colour;
      var tool = m.tool, T = MEAS.TOOLS;

      if (tool === T.redact) {
        // The mosaic and its outline are drawn by drawRedactions(), which
        // runs first so nothing can be painted over it. Nothing to add but
        // the handles, below.
      } else if (tool === T.point) {
        // A crosshair tick rather than a blob, so the pixel stays visible.
        var c0 = pts[0], arm = 7 * dpr;
        ctx.beginPath();
        ctx.moveTo(c0.x - arm, c0.y); ctx.lineTo(c0.x - 2 * dpr, c0.y);
        ctx.moveTo(c0.x + 2 * dpr, c0.y); ctx.lineTo(c0.x + arm, c0.y);
        ctx.moveTo(c0.x, c0.y - arm); ctx.lineTo(c0.x, c0.y - 2 * dpr);
        ctx.moveTo(c0.x, c0.y + 2 * dpr); ctx.lineTo(c0.x, c0.y + arm);
        ctx.stroke();
      } else if (tool === T.text) {
        drawCaption(pts[0], m.text || "…", colour, dpr);
      } else if (tool === T.rect && pts.length >= 2) {
        // Drawn through the transform so it rotates with the image.
        var rc = planeToCanvas(t, (m.points[0].x + m.points[1].x) / 2,
          (m.points[0].y + m.points[1].y) / 2);
        var rw = Math.abs(m.points[1].x - m.points[0].x) * t.spacingX * t.scale;
        var rh = Math.abs(m.points[1].y - m.points[0].y) * t.spacingY * t.scale;
        ctx.save();
        ctx.translate(rc.x, rc.y);
        ctx.rotate(t.rot);
        ctx.strokeRect(-rw / 2, -rh / 2, rw, rh);
        ctx.restore();
      } else if ((tool === T.ellipse || tool === T.circle) && pts.length >= 2) {
        // Both are drawn from the same radii the statistics use, so what is
        // outlined is exactly what was measured.
        var e = MEAS.ellipseRadii(m, cal);
        if (e) {
          var c = planeToCanvas(t, e.cx, e.cy);
          ctx.save();
          ctx.translate(c.x, c.y);
          ctx.rotate(t.rot);
          ctx.beginPath();
          ctx.ellipse(0, 0, e.rx * t.spacingX * t.scale, e.ry * t.spacingY * t.scale,
            0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      } else if (tool === T.cobb && pts.length >= 2) {
        // Two independent lines, plus a dashed hint of where they would meet.
        // Below two points there is no line yet, and nothing to draw.
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y);
        if (pts.length >= 4) { ctx.moveTo(pts[2].x, pts[2].y); ctx.lineTo(pts[3].x, pts[3].y); }
        ctx.stroke();
        if (pts.length >= 4) {
          var meet = lineIntersection(pts[0], pts[1], pts[2], pts[3]);
          if (meet) {
            ctx.save();
            ctx.setLineDash([4 * dpr, 4 * dpr]);
            ctx.globalAlpha = 0.55;
            ctx.beginPath();
            ctx.moveTo(pts[1].x, pts[1].y); ctx.lineTo(meet.x, meet.y);
            ctx.moveTo(pts[3].x, pts[3].y); ctx.lineTo(meet.x, meet.y);
            ctx.stroke();
            ctx.restore();
          }
        }
      } else if (tool === T.arrow && pts.length >= 2) {
        drawArrow(ctx, pts[0], pts[1], dpr);
      } else if (pts.length >= 2) {
        // Distance, polyline, angle, polygon and the freehand shapes.
        var closed = tool === T.polygon || tool === T.freehandRoi;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        if (closed && !isPending) ctx.closePath();
        ctx.stroke();
      }

      // Handles. A traced shape has hundreds of points, so it shows only its
      // ends — a dot on every point would bury the anatomy underneath.
      if (tool !== T.point && tool !== T.text) {
        var handles = MEAS.isTrace(tool) ? [pts[0], pts[pts.length - 1]] : pts;
        handles.forEach(function (pp) {
          ctx.beginPath();
          ctx.arc(pp.x, pp.y, 3.5 * dpr, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // The move grip: drag it to shift the whole object without reshaping it.
      if (!isPending && m.id === state.selectedMeasurement && pts.length > 1) {
        var g = moveGripCanvas(m, t);
        ctx.save();
        ctx.setLineDash([]);
        ctx.strokeStyle = colour;
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.beginPath();
        ctx.rect(g.x - 4.5 * dpr, g.y - 4.5 * dpr, 9 * dpr, 9 * dpr);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      if (isPending) return;
      if (tool === T.text) return;                 // its caption is the label
      if (tool === T.redact) return;               // its own outline says enough

      var res = MEAS.evaluate(m, geom.slab, cal);
      if (res.annotation && !m.text) return;       // an arrow with nothing to say
      var unit = MEAS.reportsIntensity(tool)
        ? (" " + intensitySuffix(geom.slab, geom.uid)).trimEnd() : "";
      var label = res.primary + unit;
      var anchor = labelAnchor(pts, tool);
      ctx.fillText(label, anchor.x + 8 * dpr, anchor.y - 6 * dpr);
    }

    /** Where a shape's readout sits: clear of the shape, but attached to it. */
    function labelAnchor(pts, tool) {
      if (!MEAS.isRoi(tool)) return pts[pts.length - 1];
      var top = pts[0];
      pts.forEach(function (p) { if (p.y < top.y || (p.y === top.y && p.x > top.x)) top = p; });
      return top;
    }

    function drawCaption(at, text, colour, d) {
      var pad = 4 * d;
      var w = ctx.measureText(text).width;
      var h = 14 * d;
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(0,0,0,0.6)";
      ctx.fillRect(at.x, at.y - h - pad, w + pad * 2, h + pad * 1.4);
      ctx.strokeStyle = colour;
      ctx.lineWidth = Math.max(1, d);
      ctx.strokeRect(at.x, at.y - h - pad, w + pad * 2, h + pad * 1.4);
      ctx.fillStyle = colour;
      ctx.fillText(text, at.x + pad, at.y);
      ctx.restore();
    }
  }

  /* ---------------------------------------------------------------------
   * Redaction
   *
   * Burned-in text is the only patient identity that can be in a
   * screenshot: the patient banner is DOM text above the canvas, not pixels
   * in it. Some scanners write the name, ID and date into the pixel data
   * itself, and DICOM says so in Burned In Annotation (0028,0301) — but
   * only when the scanner bothered to set it, so absence proves nothing.
   *
   * What is drawn is a mosaic, not a blur. A Gaussian blur of small text is
   * partly invertible; averaging a block down to one value throws the
   * information away. And it is drawn on screen as well as in the
   * screenshot, so what gets saved is what was checked.
   * ------------------------------------------------------------------- */

  /** Redaction boxes belonging to the cut a pane is showing. */
  function redactionsFor(geom) {
    return state.measurements.filter(function (m) {
      return m.tool === MEAS.TOOLS.redact && !m.hidden &&
        m.plane === geom.plane && m.seriesUid === geom.uid &&
        m.sliceIndex === sliceKeyFor(geom.plane, geom.index);
    });
  }

  /**
   * Cover each redaction box with a mosaic of the pixels underneath.
   *
   * Sampled from the rendered image canvas, so it covers whatever is
   * actually on screen — including a 3D view, where there is no slab to
   * read from.
   */
  function drawRedactions(ctx, geom, rec, dpr) {
    if (!state.showAnnotations) return;
    var list = redactionsFor(geom);
    if (!list.length || !rec.canvas) return;

    /*
     * Size the mosaic cell in *source* pixels, not screen pixels.
     *
     * A fixed screen-pixel cell is worthless: at 7x zoom one screen cell of
     * 9 px covers 1.2 source pixels, so averaging it changes nothing and
     * the burned-in name stays perfectly readable in the saved file. The
     * cell has to be coarse relative to the data underneath, whatever the
     * zoom — so it is derived from how many device pixels one source pixel
     * currently occupies.
     */
    var perSourceX = Math.abs(geom.t.scale * geom.t.spacingX) || 1;
    var perSourceY = Math.abs(geom.t.scale * geom.t.spacingY) || 1;
    var SOURCE_PX_PER_CELL = 10;
    var blockX = Math.max(12, Math.round(SOURCE_PX_PER_CELL * perSourceX));
    var blockY = Math.max(12, Math.round(SOURCE_PX_PER_CELL * perSourceY));

    ctx.save();
    list.forEach(function (m) {
      // The box is axis-aligned in plane coordinates; on a rotated pane its
      // screen shape is a quadrilateral, so cover the bounding box of the
      // four transformed corners rather than assuming it stays a rectangle.
      var p0 = m.points[0], p1 = m.points[1];
      var corners = [
        planeToCanvas(geom.t, p0.x, p0.y), planeToCanvas(geom.t, p1.x, p0.y),
        planeToCanvas(geom.t, p1.x, p1.y), planeToCanvas(geom.t, p0.x, p1.y),
      ];
      var lo = { x: Infinity, y: Infinity }, hi = { x: -Infinity, y: -Infinity };
      corners.forEach(function (c) {
        lo.x = Math.min(lo.x, c.x); hi.x = Math.max(hi.x, c.x);
        lo.y = Math.min(lo.y, c.y); hi.y = Math.max(hi.y, c.y);
      });
      var x = Math.max(0, Math.floor(lo.x)), y = Math.max(0, Math.floor(lo.y));
      var w = Math.min(rec.canvas.width, Math.ceil(hi.x)) - x;
      var h = Math.min(rec.canvas.height, Math.ceil(hi.y)) - y;
      if (w < 2 || h < 2) return;

      // Down-sample then draw back with smoothing off: each output cell is
      // one averaged colour, and the detail is gone rather than smeared.
      // At least one cell, and never so many that the text survives: a box
      // narrower than one cell collapses to a single averaged colour, which
      // is the safe direction to fail in.
      var small = document.createElement("canvas");
      small.width = Math.max(1, Math.floor(w / blockX));
      small.height = Math.max(1, Math.floor(h / blockY));
      var sctx = small.getContext("2d");
      sctx.imageSmoothingEnabled = true;
      sctx.drawImage(rec.canvas, x, y, w, h, 0, 0, small.width, small.height);

      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, small.width, small.height, x, y, w, h);
      ctx.imageSmoothingEnabled = true;

      ctx.strokeStyle = "rgba(255, 93, 93, 0.85)";
      ctx.lineWidth = Math.max(1, dpr);
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    });
    ctx.restore();
  }

  function drawArrow(ctx, from, to, dpr) {
    var ang = Math.atan2(to.y - from.y, to.x - from.x);
    var head = 11 * dpr;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(ang - 0.4), to.y - head * Math.sin(ang - 0.4));
    ctx.lineTo(to.x - head * Math.cos(ang + 0.4), to.y - head * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
  }

  /** Where two infinite lines cross, or null when they are parallel. */
  function lineIntersection(a0, a1, b0, b1) {
    var d1x = a1.x - a0.x, d1y = a1.y - a0.y;
    var d2x = b1.x - b0.x, d2y = b1.y - b0.y;
    var den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-9) return null;
    var t = ((b0.x - a0.x) * d2y - (b0.y - a0.y) * d2x) / den;
    return { x: a0.x + d1x * t, y: a0.y + d1y * t };
  }

  /** The move grip, in plane coordinates. */
  function moveGrip(m) {
    if (m.tool === MEAS.TOOLS.circle) return { x: m.points[0].x, y: m.points[0].y };
    return MEAS.centroid(m.points);
  }

  function moveGripCanvas(m, t) {
    var g = moveGrip(m);
    return planeToCanvas(t, g.x, g.y);
  }

  /* ---------------------------------------------------------------------
   * Placing measurements
   * ------------------------------------------------------------------- */

  /** Stamp a new measurement with where it belongs and keep it. */
  function commitMeasurement(m) {
    pushUndo("adding " + measureName(m));
    state.measurements.push(m);
    state.selectedMeasurement = m.id;
    state.pendingMeasure = null;
    persistMeasurements();
    renderMeasurementList();
  }

  /** Handle a click while a measurement tool is active. */
  function measureClick(i, clientX, clientY) {
    var rec = cellEls[i], geom = rec && rec.geom;
    if (!geom) return;
    var p = eventToCell(i, clientX, clientY);
    if (!p) return;
    var tool = state.tool;
    // Only the measurement tools place points. The others — Navigate, the
    // crosshair, sculpt, pan, zoom, scroll — are handled before this is
    // reached; the guard is here so that stays true if that order changes.
    if (tool === MEAS.TOOLS.none || tool === "sculpt" || tool === "crosshair" ||
        isViewTool(tool)) {
      return;
    }

    var key = sliceKeyFor(geom.plane, geom.index);
    var pending = state.pendingMeasure;
    var sameCut = pending && pending.plane === geom.plane &&
      pending.seriesUid === geom.uid && pending.sliceIndex === key;

    // Starting somewhere else abandons the half-finished shape rather than
    // stretching it across two different cuts.
    if (!sameCut) {
      pending = state.pendingMeasure =
        MEAS.createMeasurement(tool, geom.plane, key, [p], { seriesUid: geom.uid });
      state.measureCell = i;
      if (MEAS.isVariable(tool)) { renderAllOverlays(); return; }
      if (pending.points.length >= MEAS.pointsNeeded(tool)) finishFixed(pending);
      renderAllOverlays();
      return;
    }

    if (MEAS.isVariable(tool)) {
      // Clicking the first vertex again closes the shape.
      var first = pending.points[0];
      if (pending.points.length >= MEAS.minPoints(tool) &&
          Math.hypot(p.x - first.x, p.y - first.y) * geom.slab.spacingX < 3) {
        finishPending();
        return;
      }
      pending.points.push({ x: p.x, y: p.y });
      renderAllOverlays();
      return;
    }

    pending.points.push({ x: p.x, y: p.y });
    if (pending.points.length >= MEAS.pointsNeeded(tool)) finishFixed(pending);
    renderAllOverlays();

    function finishFixed(m) {
      if (MEAS.wantsText(m.tool)) { commitMeasurement(m); promptForText(m); return; }
      commitMeasurement(m);
    }
  }

  /** Close a variable-point or traced shape, if it has enough points. */
  function finishPending() {
    var pending = state.pendingMeasure;
    if (!pending) return false;
    if (pending.points.length < MEAS.minPoints(pending.tool)) {
      state.pendingMeasure = null;
      renderAllOverlays();
      return false;
    }
    commitMeasurement(pending);
    renderAllOverlays();
    return true;
  }

  function cancelPending() {
    if (!state.pendingMeasure) return false;
    state.pendingMeasure = null;
    renderAllOverlays();
    return true;
  }

  /** Live preview of the in-progress measurement as the mouse moves. */
  function measureHover(i, clientX, clientY) {
    var pending = state.pendingMeasure;
    var geom = cellEls[i] && cellEls[i].geom;
    if (!pending || !geom || pending.plane !== geom.plane) return;
    if (MEAS.isTrace(pending.tool)) return;      // traced shapes follow the drag
    var p = eventToCell(i, clientX, clientY);
    if (!p) return;
    var saved = pending.points;
    var preview;
    if (MEAS.isVariable(pending.tool)) {
      preview = saved.concat([p]);               // rubber-band to the cursor
    } else {
      preview = saved.slice(0, MEAS.pointsNeeded(pending.tool) - 1).concat([p]);
    }
    pending.points = preview;
    renderCellOverlay(i);
    pending.points = saved;
  }

  /* ---------------------------------------------------------------------
   * Editing an existing measurement
   * ------------------------------------------------------------------- */

  /**
   * What lies under the cursor: a vertex to reshape, or the move grip.
   *
   * The tolerance is in screen pixels, so a handle stays equally easy to
   * grab whether the pane is zoomed in or out.
   */
  function hitTestMeasurement(i, clientX, clientY) {
    if (!state.showAnnotations) return null;
    if (state.pendingMeasure) return null;      // finish the shape first
    // Handles are live only while Navigate is the active tool. The rule
    // lives here rather than in the caller so there is one place that
    // decides it, and one place to test.
    if (state.tool !== MEAS.TOOLS.none) return null;
    var rec = cellEls[i], geom = rec && rec.geom;
    if (!geom) return null;
    var rect = rec.canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var cx = (clientX - rect.left) * dpr, cy = (clientY - rect.top) * dpr;
    var tol = 9 * dpr;
    var list = measurementsFor(geom.plane, geom.index, geom.uid);

    // Newest first, so a shape drawn on top of another is the one grabbed.
    for (var k = list.length - 1; k >= 0; k--) {
      var m = list[k];
      if (m.id === state.selectedMeasurement && m.points.length > 1) {
        var g = moveGripCanvas(m, geom.t);
        if (Math.hypot(g.x - cx, g.y - cy) <= tol) return { m: m, move: true };
      }
      // A traced shape has too many vertices to reshape one at a time.
      if (MEAS.isTrace(m.tool)) {
        var ends = [0, m.points.length - 1];
        for (var e = 0; e < ends.length; e++) {
          var pe = planeToCanvas(geom.t, m.points[ends[e]].x, m.points[ends[e]].y);
          if (Math.hypot(pe.x - cx, pe.y - cy) <= tol) return { m: m, move: true };
        }
        continue;
      }
      for (var v = 0; v < m.points.length; v++) {
        var pc = planeToCanvas(geom.t, m.points[v].x, m.points[v].y);
        if (Math.hypot(pc.x - cx, pc.y - cy) <= tol) return { m: m, vertex: v };
      }
    }
    return null;
  }

  /** Apply a drag to the measurement it grabbed. */
  function dragMeasurement(drag, clientX, clientY) {
    var p = eventToCell(drag.cell, clientX, clientY);
    if (!p) return;
    if (drag.move) {
      MEAS.translate(drag.m, p.x - drag.last.x, p.y - drag.last.y);
      drag.last = { x: p.x, y: p.y };
    } else {
      drag.m.points[drag.vertex].x = p.x;
      drag.m.points[drag.vertex].y = p.y;
    }
    renderAllOverlays();
    renderMeasurementList();
  }

  /** Redraw just the annotation layer for one pane. */
  function renderCellOverlay(i) {
    var rec = cellEls[i];
    if (rec && rec.geom) drawAnnotations(i, rec.geom);
  }

  function renderAllOverlays() {
    cellEls.forEach(function (rec, i) {
      if (!rec.geom) return;
      drawAnnotations(i, rec.geom);
      // The corners name the live tool, so they go stale the moment one is
      // armed — and a pane that says "Window/Level" while Pan is armed is
      // worse than one that says nothing.
      if (rec.geom.slab) updateOverlays(i, rec.geom.slab);
    });
    renderScout();
  }

  /* ---------------------------------------------------------------------
   * Typed captions
   * ------------------------------------------------------------------- */

  /**
   * Open the inline caption editor over a measurement.
   *
   * A text annotation with no text is nothing at all, so cancelling a brand
   * new one deletes it rather than leaving an invisible marker behind.
   */
  function promptForText(m) {
    var box = dom.annotInput;
    if (!box) return;
    var rec = cellEls[state.measureCell];
    var geom = rec && rec.geom;
    var wasNew = !m.text;
    box.hidden = false;
    dom.annotField.value = m.text || "";

    if (geom) {
      var rect = rec.canvas.getBoundingClientRect();
      var dpr = window.devicePixelRatio || 1;
      var at = planeToCanvas(geom.t, m.points[0].x, m.points[0].y);
      box.style.left = Math.round(rect.left + at.x / dpr) + "px";
      box.style.top = Math.round(rect.top + at.y / dpr + 6) + "px";
    }
    dom.annotField.focus();
    dom.annotField.select();

    // Remember how deep the history was: cancelling a brand-new caption
    // should leave no step behind at all, not an "adding" step followed by
    // a "deleting" one.
    state.textTarget = { m: m, wasNew: wasNew, undoDepth: state.measureUndo.length };
  }

  function commitText(keep) {
    var target = state.textTarget;
    dom.annotInput.hidden = true;
    state.textTarget = null;
    if (!target) return;
    var text = dom.annotField.value.trim();
    if (!keep || (!text && target.wasNew)) {
      if (target.wasNew) {
        deleteMeasurement(target.m.id, true);
        dropUndoTo(target.undoDepth - 1);
      }
      renderAllOverlays();
      return;
    }
    if (!target.wasNew && target.m.text !== text) {
      pushUndo("retyping " + measureName(target.m));
    }
    target.m.text = text;
    persistMeasurements();
    renderMeasurementList();
    renderAllOverlays();
  }

  /* ---------------------------------------------------------------------
   * The measurement list
   * ------------------------------------------------------------------- */

  /** The slab of a visible pane showing this measurement's cut, if any. */
  function visibleSlabFor(m) {
    for (var i = 0; i < state.cells.length; i++) {
      var rec = cellEls[i], geom = rec && rec.geom;
      if (!geom || geom.plane !== m.plane || geom.uid !== m.seriesUid) continue;
      if (sliceKeyFor(geom.plane, geom.index) === m.sliceIndex) return geom.slab;
    }
    return null;
  }

  /** Short name of the series a measurement belongs to. */
  function seriesShortName(uid) {
    var group = state.seriesMap[uid];
    if (!group) return "—";
    return group.description || ("Series " + (group.number || "?"));
  }

  function renderMeasurementList() {
    var list = state.measurements;
    if (!list.length) {
      dom.measureList.innerHTML = '<p class="muted small">No measurements yet.</p>';
      renderHistogram();
      return;
    }
    var html = "";
    list.forEach(function (m) {
      var slab = visibleSlabFor(m);
      var res = slab ? MEAS.evaluate(m, slab, calibrationFor(m.plane, slab, m.seriesUid)) : null;
      var value;
      if (MEAS.isRedaction(m.tool)) {
        value = res ? res.primary : "Redacted";
      } else if (MEAS.isAnnotation(m.tool)) {
        value = m.text || MEAS.label(m.tool);
      } else if (res) {
        var unit = MEAS.reportsIntensity(m.tool) ? intensitySuffix(slab, m.seriesUid) : "";
        value = res.primary + (unit ? " " + unit : "");
      } else {
        value = "—";
      }
      var detail = res && res.detail &&
        (!MEAS.isAnnotation(m.tool) || MEAS.isRedaction(m.tool))
        ? res.detail : seriesShortName(m.seriesUid);
      html +=
        '<div class="measure-row' + (m.id === state.selectedMeasurement ? " selected" : "") +
        (m.hidden ? " hidden-row" : "") + '" data-id="' + m.id + '">' +
        '<span class="measure-kind" title="' + escapeHtml(MEAS.label(m.tool)) + '">' +
        escapeHtml(MEAS.glyph(m.tool)) + "</span>" +
        '<span class="measure-main">' + escapeHtml(value) +
        '<span class="measure-detail">' + escapeHtml(detail || "") + "</span>" +
        "</span>" +
        '<span class="measure-loc">' + escapeHtml(String(m.plane).slice(0, 3)) +
          " " + escapeHtml(sliceLabel(m)) + "</span>" +
        '<button class="measure-eye" data-eye="' + m.id + '" title="' +
        (m.hidden ? "Show" : "Hide") + '">' + (m.hidden ? "◌" : "◉") + "</button>" +
        '<button class="measure-eye" data-track="' + m.id +
          '" title="Add this measurement to a lesion">＋</button>' +
        '<button class="measure-del" data-del="' + m.id + '" title="Delete">×</button>' +
        "</div>";
    });
    dom.measureList.innerHTML = html;
    renderHistogram();
  }

  /** One measurement by id, or null. */
  function measurementById(id) {
    if (!id) return null;
    for (var i = 0; i < state.measurements.length; i++) {
      if (state.measurements[i].id === id) return state.measurements[i];
    }
    return null;
  }

  /** The selected measurement, or null. */
  function selectedMeasurement() {
    var id = state.selectedMeasurement;
    if (!id) return null;
    for (var i = 0; i < state.measurements.length; i++) {
      if (state.measurements[i].id === id) return state.measurements[i];
    }
    return null;
  }

  /**
   * Distribution of the values inside the selected ROI.
   *
   * Drawn from the same pixels the ROI's mean came from, so the two can
   * never disagree — and labelled with the same units qualifier, so a slab
   * projection is not passed off as a thin-slice measurement.
   */
  function renderHistogram() {
    var canvas = dom.roiHistogram;
    if (!canvas) return;
    var m = selectedMeasurement();
    var slab = m && MEAS.isRoi(m.tool) ? visibleSlabFor(m) : null;
    var hist = slab
      ? MEAS.histogramOf(m, slab, calibrationFor(m.plane, slab, m.seriesUid), 48) : null;

    if (!hist) {
      canvas.hidden = true;
      dom.histogramNote.textContent = m && MEAS.isRoi(m.tool)
        ? "Bring the ROI's slice back on screen to see its histogram."
        : "Select a circle, ellipse, rectangle, polygon or freehand ROI to see its histogram.";
      return;
    }
    canvas.hidden = false;
    resizeCanvas(canvas);
    var ctx = canvas.getContext("2d");
    var w = canvas.width, h = canvas.height;
    var dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0b0d10";
    ctx.fillRect(0, 0, w, h);

    var n = hist.counts.length;
    var bw = w / n;
    ctx.fillStyle = "#4ad6ff";
    for (var i = 0; i < n; i++) {
      var bh = hist.peak ? (hist.counts[i] / hist.peak) * (h - 14 * dpr) : 0;
      ctx.fillRect(i * bw, h - bh, Math.max(1, bw - 0.5), bh);
    }
    // Mean marker, so the bar chart and the reported number line up visibly.
    var mx = ((hist.stats.mean - hist.min) / (hist.max - hist.min)) * w;
    ctx.strokeStyle = "#ffd24a";
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(mx, 0); ctx.lineTo(mx, h);
    ctx.stroke();

    var unit = intensitySuffix(slab, m && m.seriesUid) || "";
    dom.histogramNote.textContent =
      Math.round(hist.min) + " to " + Math.round(hist.max) + " " + unit +
      " · n=" + hist.total + " · mean " + hist.stats.mean.toFixed(1) +
      " (yellow line)";
  }

  /* ---------------------------------------------------------------------
   * View tools: zoom, pan, scroll
   *
   * All three were already reachable — Shift+wheel zooms, right-drag pans,
   * the wheel scrolls. That is not the same as having them. A modifier
   * chord is invisible: nothing on screen says it exists, and on a trackpad
   * or a tablet there may be no right button and no wheel at all. Each one
   * therefore also gets a button that arms it for a plain left-drag.
   *
   * They live in state.tool with the measurement tools, so arming one
   * disarms whatever was armed before: a reader who presses Pan should not
   * still be placing ROI points. The wheel and the modifiers keep working
   * whichever tool is armed — the buttons add a way in, they do not take
   * one away.
   * ------------------------------------------------------------------- */
  var VIEW_TOOLS = {
    pan: {
      label: "Pan",
      cursor: "grab",
      status: "Pan: drag to move the image inside its pane. " +
              "Middle-drag and Ctrl+drag pan whatever tool is armed.",
    },
    zoom: {
      label: "Zoom",
      cursor: "ns-resize",
      status: "Zoom: drag up to zoom in, down to zoom out. " +
              "Right-drag and Shift+wheel zoom whatever tool is armed.",
    },
    scroll: {
      label: "Scroll",
      cursor: "ns-resize",
      status: "Scroll: drag down to go further into the stack, up to come back. " +
              "The wheel still scrolls whatever tool is armed.",
    },
    magnify: {
      label: "Magnifier",
      cursor: "zoom-in",
      status: "Magnifier: hold the left button for a loupe at the cursor. " +
              "It enlarges the reconstructed slab, not the screen, so it is " +
              "sharper than zooming the pane — and it does not move the pane.",
    },
    shutter: {
      label: "Shutter",
      cursor: "crosshair",
      status: "Shutter: drag a rectangle to black out everything outside it. " +
              "Display only, per pane; click once without dragging to clear it.",
    },
  };

  function isViewTool(tool) {
    return Object.prototype.hasOwnProperty.call(VIEW_TOOLS, tool);
  }

  /** Arm a view tool, or disarm it if it is already the live one. */
  function toggleViewTool(tool) {
    setTool(state.tool === tool ? MEAS.TOOLS.none : tool);
  }

  function setTool(tool) {
    // Switching tools abandons anything half-drawn rather than finishing it
    // with the wrong shape's rules.
    cancelPending();
    closeLoupe();
    state.tool = tool;
    state.toolsContext = null;
    if (tool === MEAS.TOOLS.none) {
      setStatus("Navigate: drag a measurement's handle to reshape it, or its centre grip to move it.");
    } else if (tool === "crosshair") {
      // A crosshair you cannot see is one you cannot aim.
      if (!state.crosshair) { state.crosshair = true; renderAll(); }
      setStatus("Crosshair: drag anywhere to move the + — every plane, pane and " +
        "linked sequence follows it.");
    } else if (isViewTool(tool)) {
      setStatus(VIEW_TOOLS[tool].status);
    } else if (tool === "sculpt") setStatus("Sculpt: drag on any plane to cut tissue away.");
    else if (MEAS.isVariable(tool)) {
      setStatus(MEAS.label(tool) + ": click each point, then double-click, press Enter, " +
        "or click the first point again to close it.");
    } else if (MEAS.isTrace(tool)) {
      setStatus(MEAS.label(tool) + ": hold the left button and trace.");
    } else if (tool !== MEAS.TOOLS.none) {
      setStatus(MEAS.label(tool) + ": " + MEAS.pointsNeeded(tool) + " click" +
        (MEAS.pointsNeeded(tool) === 1 ? "" : "s") + ".");
    }
    syncToolControls();
    cellEls.forEach(function (rec, i) {
      if (state.cells[i] && state.cells[i].plane !== "vr") {
        rec.root.style.cursor = isViewTool(tool) ? VIEW_TOOLS[tool].cursor
          : tool === MEAS.TOOLS.none ? "crosshair" : "cell";
      }
    });
    renderAllOverlays();
  }

  /** Keep the toolbar buttons and the overflow menu showing the live tool. */
  function syncToolControls() {
    var navigating = state.tool === MEAS.TOOLS.none;
    // The crosshair has its own button, so the Measure button must not
    // borrow its state — nor fall back to "Navigate", which is what an
    // unknown tool name used to make it say while the crosshair was armed.
    // Zoom, pan and scroll have their own buttons too, so the Measure
    // button must not borrow their state either — MEAS.glyph("pan") is not
    // a measurement tool and would render as a blank button.
    var measuring = !navigating && state.tool !== "crosshair" && !isViewTool(state.tool);
    if (dom.navBtn) dom.navBtn.classList.toggle("active", navigating);
    if (dom.crosshairBtn) {
      dom.crosshairBtn.classList.toggle("active", state.tool === "crosshair");
    }
    var sculptBtn = byId("sculptBtn");
    if (sculptBtn) sculptBtn.classList.toggle("active", state.tool === "sculpt");
    if (dom.viewToolBtns) {
      Object.keys(dom.viewToolBtns).forEach(function (k) {
        dom.viewToolBtns[k].classList.toggle("active", state.tool === k);
      });
    }
    if (dom.toolMenu) {
      Array.prototype.forEach.call(dom.toolMenu.querySelectorAll("[data-tool]"), function (btn) {
        btn.classList.toggle("on", btn.dataset.tool === state.tool);
      });
    }
    syncToolsPanel();
    // The button names the tool it is holding. A menu that hides which tool
    // is armed is how a reader ends up drawing an ROI they meant to probe.
    if (dom.toolMoreBtn) {
      dom.toolMoreBtn.classList.toggle("active", measuring);
      dom.toolMoreBtn.textContent = measuring
        ? MEAS.glyph(state.tool) + " " + MEAS.label(state.tool) + " ▾" : "📏 Measure ▾";
      dom.toolMoreBtn.title = measuring
        ? "Active tool: " + MEAS.label(state.tool) : "Measure and annotate";
    }
  }

  /* ---------------------------------------------------------------------
   * Scout / localizer navigation
   *
   * A chest-abdomen CT is six hundred slices and a slider that spans them
   * all moves fifteen millimetres per pixel. The scout is the one image
   * that shows where you are in the patient, so it gets a line for the
   * current slice and a click that jumps there.
   *
   * Everything is computed in patient coordinates from the two tags that
   * define each image's plane — Image Position (Patient) and Image
   * Orientation (Patient). A scout acquired at any angle therefore works,
   * and one that states no geometry is shown without a line rather than
   * with a line drawn in the wrong place.
   * ------------------------------------------------------------------- */

  /**
   * The series to open on, given the first one that arrived.
   *
   * If that one is a localizer, prefer the longest non-localizer series of
   * the same study — which is the diagnostic stack in every study this has
   * been tried on. If the study is nothing but localizers, the localizer is
   * the right answer and is returned unchanged.
   */
  function preferDiagnostic(uid) {
    var group = uid && state.seriesMap[uid];
    if (!group || !isScoutGroup(group)) return uid;
    var best = null;
    state.seriesOrder.forEach(function (u) {
      var g = state.seriesMap[u];
      if (!g || g.studyUID !== group.studyUID || isScoutGroup(g)) return;
      if (!best || g.instances.length > best.instances.length) best = g;
    });
    return best ? best.uid : uid;
  }

  /** A localizer, as the file declares itself — not as we guess. */
  function isScoutGroup(group) {
    if (!group) return false;
    return /\bLOCALIZER\b/i.test(group.imageType || "");
  }

  /**
   * The localizer that belongs with one series — not with whichever series
   * happens to be "current".
   *
   * The pane being navigated is the one the line has to be drawn for, and
   * with two studies open that pane can be showing the other one. Taking
   * the scout from the current series instead put one patient's localizer
   * beside another patient's slice position and invited a click to jump
   * there; patient coordinates mean nothing across two patients.
   *
   * Same study, and — where both state one — the same Frame of Reference,
   * because that is the thing that makes two images' coordinates
   * comparable at all.
   */
  function scoutFor(group) {
    if (!group) return null;
    var ref = group.slices.length ? group.slices[0].instance.frameOfReferenceUID : "";
    for (var i = 0; i < state.seriesOrder.length; i++) {
      var g = state.seriesMap[state.seriesOrder[i]];
      if (!g || g.uid === group.uid) continue;
      if (g.studyUID !== group.studyUID) continue;
      if (!isScoutGroup(g) || !g.slices.length) continue;
      var scoutRef = g.slices[0].instance.frameOfReferenceUID;
      if (ref && scoutRef && ref !== scoutRef) continue;
      return g;
    }
    return null;
  }

  /** The localizer for whichever pane the scout is being drawn for. */
  function scoutForCurrent() {
    var cut = currentCutPlane();
    var uid = cut ? cellSeriesUid(cut.cell) : state.currentSeriesUID;
    return scoutFor(uid ? state.seriesMap[uid] : getCurrentGroup());
  }

  /** Geometry of one scout image, in patient millimetres. */
  function scoutGeometry(inst) {
    var iop = inst.imageOrientation;
    var ipp = inst.imagePosition;
    if (!iop || iop.length < 6 || !ipp || ipp.length < 3) return null;
    var row = [iop[0], iop[1], iop[2]];      // along increasing column
    var col = [iop[3], iop[4], iop[5]];      // along increasing row
    var sx = inst.pixelSpacingCol, sy = inst.pixelSpacingRow;
    if (!sx || !sy) return null;
    return { origin: ipp, row: row, col: col, sx: sx, sy: sy,
             cols: inst.columns, rows: inst.rows };
  }

  function scoutToPatient(geom, u, v) {
    return [
      geom.origin[0] + geom.row[0] * u * geom.sx + geom.col[0] * v * geom.sy,
      geom.origin[1] + geom.row[1] * u * geom.sx + geom.col[1] * v * geom.sy,
      geom.origin[2] + geom.row[2] * u * geom.sx + geom.col[2] * v * geom.sy,
    ];
  }

  /**
   * Where the current axial cut crosses the scout, as a line in scout pixels.
   *
   * The cut is the plane {P : (P - c)·n = 0}. A scout pixel is
   * P(u,v) = o + r·u·sx + c·v·sy, so substituting gives one linear equation
   * in u and v — a straight line, which is solved for whichever of the two
   * the plane is less parallel to so the result never blows up.
   */
  function scoutCutLine(geom, normal, through) {
    var d = [geom.origin[0] - through[0],
             geom.origin[1] - through[1],
             geom.origin[2] - through[2]];
    var k = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
    var a = (geom.row[0] * normal[0] + geom.row[1] * normal[1] +
             geom.row[2] * normal[2]) * geom.sx;
    var b = (geom.col[0] * normal[0] + geom.col[1] * normal[1] +
             geom.col[2] * normal[2]) * geom.sy;
    // k + a*u + b*v = 0
    if (Math.abs(b) >= Math.abs(a)) {
      if (Math.abs(b) < 1e-9) return null;      // the cut is parallel to the scout
      return [{ u: 0, v: -k / b },
              { u: geom.cols, v: -(k + a * geom.cols) / b }];
    }
    if (Math.abs(a) < 1e-9) return null;
    return [{ u: -k / a, v: 0 },
            { u: -(k + b * geom.rows) / a, v: geom.rows }];
  }

  /** Patient-space position of the cut the active pane is showing. */
  function currentCutPlane() {
    var cell = state.cells[state.activeCell] ||
      state.cells.filter(function (c) { return c.plane !== "vr"; })[0];
    if (!cell || cell.plane === "vr") return null;
    var vol = cellVolume(cell);
    if (!vol || !V.hasPatientFrame(vol)) return null;
    var f = vol.frame;
    var axis = cell.plane === "axial" ? f.sliceDir
      : cell.plane === "coronal" ? f.colDir : f.rowDir;
    var pitch = V.normalSpacing(vol, cell.plane);
    var local = cell.plane === "axial" ? [0, 0, cellIndex(cell) * pitch]
      : cell.plane === "coronal" ? [0, cellIndex(cell) * pitch, 0]
      : [cellIndex(cell) * pitch, 0, 0];
    return { normal: axis, through: V.toPatient(vol, local), vol: vol, cell: cell };
  }

  function renderScout() {
    if (!dom.scoutSection) return;
    // Availability and context are two different questions, and both decide
    // whether this section is on screen. syncToolsPanel() owns `hidden`;
    // this flag is how a section says it has nothing to show, so pressing
    // "Show all" on a study with no localizer does not reveal an empty
    // Scout heading over a blank canvas.
    var group = scoutForCurrent();
    var have = !!group;
    // Availability and context are two different questions and both decide
    // whether this section is on screen; syncToolsPanel() owns `hidden`.
    // The panel is only re-run when availability actually changes, because
    // this runs on every overlay redraw, which during cine is every frame —
    // and the previous value is kept here rather than read back out of the
    // DOM, so the very first render syncs too.
    if (have !== scoutAvailable) {
      scoutAvailable = have;
      if (have) delete dom.scoutSection.dataset.unavailable;
      else dom.scoutSection.dataset.unavailable = "1";
      syncToolsPanel();
    }
    if (!have) {
      dom.scoutSection.hidden = true;
      scoutState = null;
      return;
    }

    var pick = group.slices[Math.floor(group.slices.length / 2)];
    var inst = pick.instance;
    var geom = scoutGeometry(inst);
    var canvas = dom.scoutCanvas;
    var width = canvas.clientWidth || 240;
    var scale = width / inst.columns;
    canvas.width = Math.round(inst.columns * scale);
    canvas.height = Math.round(inst.rows * scale);

    var ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    try {
      var img = buildWindowedCanvas(inst, pick.frameIndex,
        wwOf(inst), wcOf(inst), state.invert);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } catch (err) {
      ctx.fillStyle = "#777";
      ctx.font = "12px sans-serif";
      ctx.fillText("scout could not be decoded", 8, 18);
      scoutState = null;
      dom.scoutNote.textContent = "This localizer could not be decoded.";
      return;
    }

    var cut = currentCutPlane();
    var line = geom && cut ? scoutCutLine(geom, cut.normal, cut.through) : null;
    if (line) {
      ctx.strokeStyle = "rgba(255, 210, 74, 0.95)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(line[0].u * scale, line[0].v * scale);
      ctx.lineTo(line[1].u * scale, line[1].v * scale);
      ctx.stroke();
    }

    scoutState = geom && cut
      ? { geom: geom, scale: scale, vol: cut.vol, cell: cut.cell, hasLine: !!line }
      : null;
    dom.scoutNote.textContent = !geom
      ? "This localizer states no position, so no level can be marked on it."
      : !cut ? "Open a series with patient positions to mark the level."
      : line ? "Click to jump to that level."
      : "The current cut runs parallel to this scout, so it has no line on it.";
  }

  var scoutState = null;
  // undefined until the first render, so that render always syncs the panel.
  var scoutAvailable;

  /** Jump the active pane to the level clicked on the scout. */
  function scoutClick(e) {
    if (!scoutState) return;
    // A scout parallel to the cut carries no information about where along
    // that axis a click is: every point on it has the same coordinate. The
    // arithmetic below would still produce an index, and it would be the
    // same one wherever you pressed.
    if (!scoutState.hasLine) {
      showToast("This scout lies in the same plane as the cut, so it cannot " +
        "say which level you picked.", true);
      return;
    }
    var rect = dom.scoutCanvas.getBoundingClientRect();
    var u = (e.clientX - rect.left) / scoutState.scale;
    var v = (e.clientY - rect.top) / scoutState.scale;
    var patient = scoutToPatient(scoutState.geom, u, v);
    var local = V.fromPatient(scoutState.vol, patient);
    if (!local) return;
    var cell = scoutState.cell;
    var plane = cell.plane;
    var pitch = V.normalSpacing(scoutState.vol, plane);
    var along = plane === "axial" ? local[2] : plane === "coronal" ? local[1] : local[0];
    var index = Math.round(along / pitch);
    var count = V.planeCount(scoutState.vol, plane);
    if (index < 0 || index >= count) {
      showToast("That level is outside this series.", true);
      return;
    }
    setCellIndex(state.cells.indexOf(cell), index);
  }

  /* ---------------------------------------------------------------------
   * The contextual Tools panel
   *
   * Showing window/level, slab thickness, bone cut, 3D rendering, cine, the
   * focus point, oblique MPR, the measurement list, the histogram, the
   * volume report and the tag browser all at once makes the panel a list to
   * search rather than a set of controls to reach for. Each section
   * declares the contexts it belongs to in `data-ctx`, and the panel shows
   * the ones that match the armed tool.
   *
   * Hiding is never losing: "Show all" pins the whole panel, and a section
   * holding something you have set — a slab, a bone cut, an open crop — is
   * shown whatever the context, because a control that is silently doing
   * something must not be the one that is hidden.
   * ------------------------------------------------------------------- */
  // Named for the mode, not for a section, so the panel heading does not
  // simply repeat the heading of the one section under it.
  var CONTEXT_TITLES = {
    wl: "Reading",
    measure: "Measuring",
    mpr: "Planes & MPR",
    threed: "Segmentation & 3D",
    view: "Navigating",
    info: "Study data",
  };

  /** Which context the armed tool puts the panel in. */
  function toolContext() {
    // A context asked for explicitly wins until the next tool change.
    if (state.toolsContext) return state.toolsContext;
    if (state.cells.some(function (c) { return c.plane === "vr"; }) &&
        state.layout === "vr") {
      return "threed";
    }
    if (isViewTool(state.tool)) return "view";
    if (state.tool === "sculpt") return "threed";
    if (state.tool === "crosshair") return "mpr";
    if (state.tool !== MEAS.TOOLS.none) return "measure";
    return "wl";
  }

  /**
   * Sections that must stay visible because they are doing something.
   *
   * A reader who set a 10 mm MIP slab and then picked the ruler would
   * otherwise lose the only control that says the slab is on.
   */
  function pinnedContexts() {
    var pinned = {};
    if (state.thicknessMm > 0) pinned.mpr = true;
    if (state.boneCut || (state.sculptUndo && state.sculptUndo.length)) pinned.threed = true;
    if (cropIsActive()) pinned.threed = true;
    if (state.measurements.length) pinned.measure = true;
    if (state.cine.playing) pinned.view = true;
    if (obliqueActive()) pinned.mpr = true;
    return pinned;
  }

  /**
   * Open the Tools panel on one context and scroll to it.
   *
   * For the sections no tool arms — the tag browser — which would otherwise
   * be reachable only through "Show all".
   */
  function showToolsContext(ctx) {
    state.toolsContext = ctx;
    if (dom.toolsPanel && dom.toolsPanel.classList.contains("collapsed")) {
      dom.toolsPanel.classList.remove("collapsed");
      if (dom.panelToggleBtn) dom.panelToggleBtn.classList.add("active");
    }
    syncToolsPanel();
    var first = dom.toolsScroll &&
      dom.toolsScroll.querySelector('[data-ctx~="' + ctx + '"]');
    if (first && first.scrollIntoView) first.scrollIntoView({ block: "start" });
  }

  function syncToolsPanel() {
    if (!dom.toolsScroll) return;
    var ctx = toolContext();
    var pinned = pinnedContexts();
    var all = state.toolsShowAll;

    Array.prototype.forEach.call(
      dom.toolsScroll.querySelectorAll("[data-ctx]"), function (sec) {
        if (sec.dataset.unavailable === "1") { sec.hidden = true; return; }
        var owns = sec.dataset.ctx.split(/\s+/);
        var show = all || owns.indexOf(ctx) >= 0 ||
          owns.some(function (k) { return pinned[k]; });
        sec.hidden = !show;
      });

    dom.toolsTitle.textContent = all ? "Tools — all"
      : (CONTEXT_TITLES[ctx] || "Tools");
    dom.toolsAllBtn.classList.toggle("on", all);
    dom.toolsAllBtn.textContent = all ? "Contextual" : "Show all";
    dom.toolsAllBtn.title = all
      ? "Follow the active tool again, instead of showing every section"
      : "Show every section, not only the ones for the active tool";
  }

  /* ---------------------------------------------------------------------
   * Undo and redo, for annotations
   *
   * A reader who mis-drags a 22 mm lesion's calliper has lost a real
   * measurement, and re-measuring it is not the same as getting the old one
   * back. Every change to the annotation list goes through here.
   *
   * The unit of history is the whole list, snapshotted as JSON. That costs
   * a little memory — a few kilobytes a step, bounded below — and buys a
   * guarantee an inverse-operation design does not: whatever a step did,
   * undoing it restores exactly the list that existed before.
   *
   * What it deliberately does not cover: sculpting (which edits voxels, and
   * has its own stroke-level undo), and anything outside the annotation
   * list. Loading a different study clears both stacks, so an undo can
   * never resurrect one patient's measurements on top of another's.
   * ------------------------------------------------------------------- */
  var UNDO_LIMIT = 60;

  function snapshotMeasurements() {
    return JSON.stringify(state.measurements);
  }

  /** Record a step whose "before" is the list as it stands right now. */
  function pushUndo(label) {
    pushUndoSnapshot(label, snapshotMeasurements());
  }

  /** Record a step whose "before" was captured earlier — e.g. a drag. */
  function pushUndoSnapshot(label, snap) {
    state.measureUndo.push({ label: label, snap: snap });
    if (state.measureUndo.length > UNDO_LIMIT) state.measureUndo.shift();
    // A new action makes the redo branch unreachable.
    state.measureRedo.length = 0;
    syncUndoControls();
  }

  /** Forget the most recent step, for an action that turned out to be a no-op. */
  function dropUndoTo(depth) {
    if (state.measureUndo.length > depth) state.measureUndo.length = depth;
    syncUndoControls();
  }

  function applySnapshot(snap) {
    var list;
    try { list = JSON.parse(snap); } catch (err) { list = null; }
    state.measurements = Array.isArray(list) ? list : [];
    // A half-drawn shape and an open caption box belong to the state being
    // left behind, not the one being restored.
    state.pendingMeasure = null;
    if (dom.annotInput) dom.annotInput.hidden = true;
    state.textTarget = null;
    if (!state.measurements.some(function (m) { return m.id === state.selectedMeasurement; })) {
      state.selectedMeasurement = null;
    }
    persistMeasurements();
    renderMeasurementList();
    renderAllOverlays();
  }

  function undoMeasurement() {
    if (!state.measureUndo.length) { showToast("Nothing to undo.", true); return false; }
    var step = state.measureUndo.pop();
    state.measureRedo.push({ label: step.label, snap: snapshotMeasurements() });
    applySnapshot(step.snap);
    syncUndoControls();
    showToast("Undone: " + step.label + ".");
    return true;
  }

  function redoMeasurement() {
    if (!state.measureRedo.length) { showToast("Nothing to redo.", true); return false; }
    var step = state.measureRedo.pop();
    state.measureUndo.push({ label: step.label, snap: snapshotMeasurements() });
    applySnapshot(step.snap);
    syncUndoControls();
    showToast("Redone: " + step.label + ".");
    return true;
  }

  /** Drop the history — on loading a different study, or clearing the viewer. */
  function forgetMeasureHistory() {
    state.measureUndo.length = 0;
    state.measureRedo.length = 0;
    syncUndoControls();
  }

  function syncUndoControls() {
    var u = state.measureUndo[state.measureUndo.length - 1];
    var r = state.measureRedo[state.measureRedo.length - 1];
    [[dom.undoMeasureBtn, u, "Undo"], [dom.redoMeasureBtn, r, "Redo"],
     [dom.menuUndoBtn, u, "Undo"], [dom.menuRedoBtn, r, "Redo"]]
      .forEach(function (pair) {
        var el = pair[0], step = pair[1], word = pair[2];
        if (!el) return;
        el.disabled = !step;
        var note = el.querySelector("span");
        if (note) note.textContent = step ? step.label : "nothing to " + word.toLowerCase();
        el.title = step ? word + " " + step.label : "Nothing to " + word.toLowerCase() + ".";
      });
  }

  function deleteMeasurement(id, skipUndo) {
    var m = measurementById(id);
    if (!skipUndo) pushUndo("deleting " + measureName(m));
    state.measurements = state.measurements.filter(function (x) { return x.id !== id; });
    if (state.selectedMeasurement === id) state.selectedMeasurement = null;
    persistMeasurements();
    renderMeasurementList();
    renderAllOverlays();
  }

  /** What to call a measurement in an undo label. */
  function measureName(m) {
    if (!m) return "a measurement";
    var name = MEAS.label(m.tool) || "measurement";
    return m.text ? name + ' "' + m.text.slice(0, 24) + '"' : name;
  }

  function toggleMeasurementHidden(id) {
    var m = measurementById(id);
    pushUndo((m && m.hidden ? "showing " : "hiding ") + measureName(m));
    state.measurements.forEach(function (x) { if (x.id === id) x.hidden = !x.hidden; });
    persistMeasurements();
    renderMeasurementList();
    renderAllOverlays();
  }

  function clearMeasurements() {
    if (state.measurements.length) {
      pushUndo("clearing " + state.measurements.length + " measurement" +
        (state.measurements.length === 1 ? "" : "s"));
    }
    state.measurements = [];
    state.pendingMeasure = null;
    state.selectedMeasurement = null;
    persistMeasurements();
    renderMeasurementList();
    renderAllOverlays();
  }

  /** Measurements as report-ready lines, newest last. */
  function measurementLines() {
    return state.measurements.filter(function (m) { return !MEAS.isAnnotation(m.tool); })
      .map(function (m) {
        var slab = visibleSlabFor(m);
        var res = slab ? MEAS.evaluate(m, slab, calibrationFor(m.plane, slab, m.seriesUid)) : null;
        if (!res) return null;
        var unit = MEAS.reportsIntensity(m.tool) ? intensitySuffix(slab, m.seriesUid) : "";
        // Spelled out rather than abbreviated as the on-screen list is: a
        // report is read by someone who is not looking at that list.
        var where = typeof m.sliceIndex === "number"
          ? m.plane + " slice " + (m.sliceIndex + 1)
          : m.plane + ", oblique cut";
        return MEAS.label(m.tool) + " — " + res.primary + (unit ? " " + unit : "") +
          " (" + where + ", " + seriesShortName(m.seriesUid) + ")";
      }).filter(Boolean);
  }

  /**
   * Append the measurements to Findings, as text.
   *
   * Appended, never substituted: the reader's own sentences stay, and the
   * numbers arrive under a heading that says where each came from. Only
   * measurements that can be evaluated right now are included — one whose
   * cut is not currently shown has no slab to measure against, and a line
   * that guessed at its value would be worse than a line that is absent.
   * Annotations are left out; an arrow has nothing to report.
   */
  function insertMeasurements() {
    if (!state.reportStudyUid) {
      return showToast("No study open, so there is no report to add to.", true);
    }
    if (state.report.status === "final") {
      return showToast("This report is signed. Press Amend report to change it.", true);
    }
    var lines = measurementLines();
    if (!lines.length) {
      var have = state.measurements.filter(function (m) { return !MEAS.isAnnotation(m.tool); }).length;
      return showToast(have
        ? "Those measurements are on cuts no pane is showing, so they cannot be " +
          "evaluated. Bring one up and try again."
        : "No measurements to insert.", true);
    }
    readReportFields();
    var block = "Measurements:\n" + lines.map(function (l) { return "- " + l; }).join("\n");
    var current = (state.report.findings || "").replace(/\s+$/, "");
    state.report.findings = current ? current + "\n\n" + block : block;
    renderReport();
    flushReport();
    renderReportStatusOnly();
    showToast(lines.length + " measurement" + (lines.length === 1 ? "" : "s") +
      " added to Findings.");
  }

  /* ---------------------------------------------------------------------
   * Overlays
   * ------------------------------------------------------------------- */
  function clearOverlays(i) {
    var rec = cellEls[i];
    if (!rec) return;
    rec.tl.textContent = rec.tr.textContent = rec.bl.textContent = rec.br.textContent = "";
  }

  /**
   * The four corners.
   *
   * Laid out the way a reading workstation lays them out, because that is
   * where a radiologist's eye already goes: who, top left; what series and
   * where in it, top right; how it is being displayed, bottom left; how it
   * was acquired, bottom right.
   *
   * Everything here is a header string or a number this viewer computed.
   * The header strings go through textContent, never innerHTML, so a file
   * with markup in its PatientName shows the markup rather than running it.
   */
  function updateOverlays(i, slab) {
    var rec = cellEls[i], cell = state.cells[i];
    if (!rec || !cell) return;
    var plane = cell.plane;
    var uid = cellSeriesUid(cell);
    var group = state.seriesMap[uid] || getCurrentGroup();
    var first = group && group.slices.length ? group.slices[0].instance : null;
    var vol = cellVolume(cell);
    if (!vol) return;

    /* --- top left: the patient --- */
    if (first) {
      var name = formatPersonName(str(first.dataSet, "x00100010", ""));
      var id = str(first.dataSet, "x00100020", "");
      var who = demographicsLine(first);
      var when = formatDicomDate(group.studyDate || "");
      rec.tl.textContent = [
        name,
        id ? "ID: " + id : "",
        who,
        when,
      ].filter(Boolean).join("\n");
    }

    /* --- top right: which series, and where in it --- */
    var count = V.planeCount(vol, plane);
    var pitch = V.normalSpacing(vol, plane);
    var thicknessLabel = slab.samples > 1
      ? fmt(slab.samples * pitch) + " mm " + modeLabel(state.projectionMode)
      : fmt(pitch) + " mm";
    var tilt = tiltOf(plane);
    var offBy = linkGapFor(cell);
    // Say when a pane is showing a reconstruction rather than the slices as
    // acquired. On a thick MR stack that is the difference between a
    // diagnostic image and a smear, and the pixels alone do not admit it.
    var native = V.acquisitionPlane(vol);
    var reformatted = native && native.plane !== plane;
    rec.tr.textContent = [
      group ? (group.description || "") +
        (group.seriesNumber != null ? "  #" + group.seriesNumber : "") : "",
      cell.seriesUid ? "[" + comparisonLabel(group) + "]" : "",
      (cellIndex(cell) + 1) + " / " + count +
        (cell.pinned ? "  pinned"
          : cell.offset ? "  " + (cell.offset > 0 ? "+" : "") + cell.offset : ""),
      thicknessLabel,
      reformatted ? "reformatted from " + native.plane : "",
      tilt > 0.05 ? "oblique " + tilt.toFixed(1) + "°" : "",
      offBy ? "⚠ " + offBy : "",
    ].filter(Boolean).join("\n");

    /* --- bottom left: how it is being displayed --- */
    var win = cellWindow(cell);
    rec.bl.textContent = [
      "WW " + Math.round(win.ww) + "  WL " + Math.round(win.wc) +
        (cell.wl ? " *" : "") + (state.invert ? "  [inv]" : ""),
      "Zoom " + Math.round(cell.view.zoom * 100) + "%",
      // A colour map, a display filter and a shutter all change what the
      // image means at a glance, so none of them is allowed to be silent.
      state.colourMap !== "grey" ? colourMapLabel(state.colourMap) : "",
      FILTERS.isActive(state.displayFilter)
        ? FILTERS.label(state.displayFilter) + " filter" : "",
      cell.shutter ? "shutter" : "",
      activeToolLabel(),
      state.boneCut ? "threshold mask ≥ " + state.boneThreshold + " HU" : "",
    ].filter(Boolean).join("\n");

    /* --- bottom right: how it was acquired --- */
    rec.br.textContent = acquisitionLines(first, group).join("\n");
  }

  /** Age and sex, from whichever of the two tags the file carries. */
  function demographicsLine(inst) {
    var bits = [];
    // Age as recorded (e.g. "058Y") is the age at the study, which is what a
    // reader wants; a birth date would have to be subtracted from a study
    // date that may be absent, so it is only the fallback.
    // "018M" used to become "18M", which reads as eighteen minutes as easily
    // as eighteen months, and "000Y" became a bare "Y".
    var age = LOC.formatAge(inst.patientAge);
    if (age) bits.push(age);
    else if (inst.patientBirthDate) bits.push("DOB " + formatDicomDate(inst.patientBirthDate));
    if (inst.patientSex) bits.push(inst.patientSex);
    return bits.join("  ");
  }

  /** What a plain left-drag will do right now. */
  function activeToolLabel() {
    if (isViewTool(state.tool)) return VIEW_TOOLS[state.tool].label;
    if (state.tool === "crosshair") return "Crosshair";
    if (state.tool === "sculpt") return "Sculpt";
    if (state.tool === MEAS.TOOLS.none) return "Window/Level";
    return MEAS.label(state.tool);
  }

  /**
   * Modality, kernel and technique.
   *
   * Only what the file states. A CT reconstructed with a sharp lung kernel
   * and the same anatomy reconstructed soft are different images with the
   * same description, and the kernel is often the only thing that says so.
   */
  function acquisitionLines(inst, group) {
    if (!inst) return [];
    var out = [];
    var head = [inst.modality || "", group && group.bodyPart ? group.bodyPart : ""]
      .filter(Boolean).join("  ");
    if (head) out.push(head);
    if (inst.convolutionKernel) out.push(inst.convolutionKernel);
    var tech = [];
    if (inst.kvp) tech.push(inst.kvp + " kVp");
    if (inst.tubeCurrent) tech.push(inst.tubeCurrent + " mA");
    else if (inst.exposure) tech.push(inst.exposure + " mAs");
    if (tech.length) out.push(tech.join("  "));
    if (inst.contrastAgent) out.push(inst.contrastAgent);
    return out;
  }

  /**
   * What to call a pane bound to something other than the current series.
   *
   * "Prior" is only true when the pane's study is genuinely earlier. It can
   * just as easily hold a later study or another series of the same one, and
   * a pane that says "prior" when it is neither is worse than a vague label:
   * on a follow-up it invites reading the growth backwards.
   */
  function comparisonLabel(group) {
    var current = getCurrentGroup();
    if (!current || !group) return "comparison";
    if (group.studyUID === current.studyUID) return "same study";
    var a = group.studyDate || "", b = current.studyDate || "";
    if (!a || !b) return "other study";
    if (a < b) return "prior";
    if (a > b) return "later study";
    return "same day";
  }

  function modeLabel(mode) {
    return mode === "mip" ? "MIP" : mode === "minip" ? "MinIP" : "Avg";
  }

  function fmt(v) {
    if (!isFinite(v)) return "—";
    return (Math.round(v * 100) / 100).toString();
  }

  function updateVolumeInfo() {
    var vol = state.volume;
    if (!vol) {
      dom.volumeInfo.innerHTML = '<p class="muted small">No volume built.</p>';
      return;
    }
    var html = "";
    html += metaRow("Dimensions", vol.cols + " × " + vol.rows + " × " + vol.depth);
    html += metaRow("Voxel size", fmt(vol.spacingX) + " × " + fmt(vol.spacingY) + " × " + fmt(vol.spacingZ) + " mm");
    html += metaRow("Extent", fmt(vol.cols * vol.spacingX) + " × " + fmt(vol.rows * vol.spacingY) +
      " × " + fmt(vol.depth * vol.spacingZ) + " mm");
    html += metaRow("HU range", Math.round(vol.minHU) + " … " + Math.round(vol.maxHU));
    if (vol.downsample > 1) html += metaRow("Downsampled", vol.downsample + "× in-plane");
    dom.volumeInfo.innerHTML = html;
  }

  /**
   * A named subset of tags, plus free-text search across everything in the
   * dataset so the panel doubles as a DICOM tag browser.
   */
  var TAG_TABLE = [
    ["Patient", [
      ["x00100010", "Patient Name", formatPersonName],
      ["x00100020", "Patient ID"],
      ["x00100040", "Patient Sex"],
      ["x00101010", "Patient Age", function (v) { return LOC.formatAge(v); }],
    ]],
    ["Study", [
      ["x0020000d", "Study Instance UID"],
      ["x00080020", "Study Date", formatDicomDate],
      ["x00081030", "Study Description"],
      ["x00080050", "Accession Number"],
      ["x00080030", "Study Time", function (v) { return LOC.formatTime(v); }],
      ["x00080080", "Institution Name"],
      ["x00080090", "Referring Physician"],
      ["x00081010", "Station Name"],
    ]],
    ["Series", [
      ["x0020000e", "Series Instance UID"],
      ["x00200011", "Series Number"],
      ["x0008103e", "Series Description"],
      ["x00080060", "Modality"],
      ["x00180050", "Slice Thickness"],
      ["x00180088", "Spacing Between Slices"],
      ["x00181030", "Protocol Name"],
      ["x00180015", "Body Part Examined"],
      ["x00185100", "Patient Position"],
      ["x00081090", "Manufacturer Model"],
      ["x00080070", "Manufacturer"],
      ["x00180010", "Contrast / Bolus Agent"],
    ]],
    // Technique. Which of these a file carries says what it is: a CT states
    // kVp and tube current, an MR states TR, TE and field strength. Both
    // sections are listed and the empty one is dropped, so the panel shows
    // the modality's own parameters without being told the modality.
    ["Technique", [
      ["x00181210", "Convolution Kernel"],
      ["x00180060", "kVp"],
      ["x00181151", "Tube Current (mA)"],
      ["x00181152", "Exposure (mAs)"],
      ["x00189345", "CTDIvol"],
      ["x00181120", "Gantry Tilt"],
      ["x00181100", "Reconstruction Diameter"],
      ["x00180080", "Repetition Time (TR)"],
      ["x00180081", "Echo Time (TE)"],
      ["x00180082", "Inversion Time (TI)"],
      ["x00181314", "Flip Angle"],
      ["x00180087", "Magnetic Field Strength"],
      ["x00180091", "Echo Train Length"],
      ["x00180020", "Scanning Sequence"],
      ["x00180021", "Sequence Variant"],
      ["x00180022", "Scan Options"],
      ["x00180023", "MR Acquisition Type"],
    ]],
    ["Image", [
      ["x00080018", "SOP Instance UID"],
      ["x00200013", "Instance Number"],
      ["x00280010", "Rows"],
      ["x00280011", "Columns"],
      ["x00280030", "Pixel Spacing"],
      ["x00200032", "Image Position (Patient)"],
      ["x00200037", "Image Orientation (Patient)"],
      ["x00200052", "Frame of Reference UID"],
    ]],
    ["Pixel Data", [
      ["x00280100", "Bits Allocated"],
      ["x00280101", "Bits Stored"],
      ["x00280103", "Pixel Representation"],
      ["x00280004", "Photometric Interpretation"],
      ["x00280008", "Number of Frames"],
      ["x00281052", "Rescale Intercept"],
      ["x00281053", "Rescale Slope"],
      ["x00281054", "Rescale Type"],
      ["x00281050", "Window Center"],
      ["x00281051", "Window Width"],
      ["x00020010", "Transfer Syntax UID"],
    ]],
  ];

  function updateMetadata() {
    var group = getCurrentGroup();
    if (!group || !group.slices.length) {
      dom.metaTable.innerHTML = '<p class="muted small">No image loaded.</p>';
      return;
    }
    // The volume's own slice list, not the series'. V.build() drops slices
    // whose image matrix differs from the rest, and state.index.axial counts
    // what was built — so indexing the series here named the neighbouring
    // image for every slice after an excluded one: its Instance Number, its
    // SOP Instance UID, its Image Position and its file name. A reader who
    // cites "image 26" from this panel, or hands the Image Position to a
    // planning system, would be citing the wrong slice.
    var vol = state.volume;
    var list = (vol && vol.slices && vol.slices.length) ? vol.slices : group.slices;
    var inst = list[Math.min(state.index.axial, list.length - 1)].instance;
    var ds = inst.dataSet;
    var query = (dom.tagSearch.value || "").trim().toLowerCase();

    var html = "";
    if (query) {
      html += renderTagSearch(ds, query, inst);
    } else {
      TAG_TABLE.forEach(function (section) {
        var rows = "";
        section[1].forEach(function (def) {
          var raw = str(ds, def[0], "");
          if (raw === "") return;
          rows += metaRow(def[1], def[2] ? def[2](raw) : raw);
        });
        if (rows) html += metaSection(section[0]) + rows;
      });
      html += metaSection("Derived");
      html += metaRow("Intensity units", intensityUnit() || "stored values (not HU)");
      html += metaRow("Calibration", inst.hasPixelSpacing ? "Pixel Spacing present" : "absent — measurements in pixels");
      html += metaRow("File", inst.fileName);
    }
    dom.metaTable.innerHTML = html || '<p class="muted small">No matching tags.</p>';
  }

  /** Free-text search over every element present in the dataset. */
  function renderTagSearch(ds, query, inst) {
    var names = {};
    TAG_TABLE.forEach(function (section) {
      section[1].forEach(function (def) { names[def[0]] = def[1]; });
    });

    var hits = 0, html = metaSection("Search results");
    Object.keys(ds.elements).sort().forEach(function (tag) {
      if (hits >= 80) return;
      var label = names[tag] || tagToDisplay(tag);
      var value;
      try {
        value = ds.string(tag);
      } catch (err) {
        value = null;
      }
      if (value === undefined || value === null) value = "";
      // Include both spellings of the tag: a named element's label is its
      // keyword, so without this a search for "0028,1053" missed exactly the
      // tags the panel knows best.
      var haystack = (tag + " " + tagToDisplay(tag) + " " + label + " " + value).toLowerCase();
      if (haystack.indexOf(query) === -1) return;
      hits++;
      html += metaRow(label + "  " + tagToDisplay(tag), value === "" ? "(binary / empty)" : value);
    });
    void inst;
    return hits ? html : "";
  }

  /** x0010,0010 -> (0010,0010) */
  function tagToDisplay(tag) {
    if (!/^x[0-9a-f]{8}$/i.test(tag)) return tag;
    return "(" + tag.slice(1, 5) + "," + tag.slice(5) + ")";
  }

  function metaRow(key, value) {
    return '<div class="meta-row"><span class="meta-key">' + escapeHtml(key) +
      '</span><span class="meta-val">' + escapeHtml(value) + "</span></div>";
  }
  function metaSection(title) {
    return '<div class="meta-section">' + escapeHtml(title) + "</div>";
  }

  /* ---------------------------------------------------------------------
   * 3D volume rendering
   * ------------------------------------------------------------------- */
  /** Index of the pane holding the 3D view, or -1. */
  function vrCellIndex() {
    for (var i = 0; i < state.cells.length; i++) if (state.cells[i].plane === "vr") return i;
    return -1;
  }

  function ensureRenderer() {
    if (renderer) return renderer;
    var i = vrCellIndex();
    var rec = i >= 0 ? cellEls[i] : null;
    if (!rec) return null;
    try {
      renderer = new VR.Renderer(rec.canvas);
      var rr0 = vrRange();
      renderer.setTransferFunction(state.vrPreset, rr0[0], rr0[1]);
    } catch (err) {
      renderer = null;
      rec.empty.innerHTML = "3D unavailable<br /><span class='muted small'>" +
        escapeHtml(err.message) + "</span>";
      rec.empty.style.display = "flex";
    }
    return renderer;
  }

  function renderVRCell(i) {
    var rec = cellEls[i];
    if (!rec) return;
    if (!state.volume) {
      rec.empty.style.display = "flex";
      if (renderer) renderer.render();
      return;
    }
    var r = ensureRenderer();
    if (!r) return;
    rec.empty.style.display = "none";

    if (vrDirty) {
      var range = vrRange();
      var packed = V.packTexture(state.volume, range[0], range[1], 256, cutActive(state.volume));
      r.setVolume(packed);
      r.setTransferFunction(state.vrPreset, range[0], range[1]);
      vrDirty = false;
    }

    r.mode = state.vrMode;
    r.opacity = state.vrOpacity;
    r.setCrop(state.vrCropLo, state.vrCropHi);
    r.render();

    rec.tl.textContent = state.vrMode === "mip" ? "3D MIP" : "Volume Rendering";
    rec.br.textContent = (VR.TRANSFER_FUNCTIONS[state.vrPreset] || {}).label || state.vrPreset;
  }

  /** Redraw only the 3D pane, for camera drags. */
  function renderVR() {
    var i = vrCellIndex();
    if (i >= 0) renderVRCell(i);
  }

  /* ---------------------------------------------------------------------
   * 3D crop
   *
   * The crop box is stored along the volume's own axes — columns, rows and
   * slices — because that is what the 3D texture is indexed by. For a
   * standard acquisition each of those points down one anatomical axis, so
   * the sliders can be labelled by the cut they make rather than by a
   * number. When the series is oblique enough that the name would overstate
   * the alignment, the label says so instead of pretending.
   *
   * Cropping hides voxels from the 3D render only. The stored pixels, the
   * 2D planes and every measurement are untouched.
   * ------------------------------------------------------------------- */
  var CROP_CUT_NAMES = ["Sagittal", "Coronal", "Axial"];
  var MIN_CROP_SPAN = 0.01;

  /**
   * Name each volume axis by the anatomical cut moving along it makes.
   *
   * A direction that runs left-right is cut by a sagittal plane, one that
   * runs front-back by a coronal plane, one that runs head-foot by an axial
   * plane. If two axes claim the same anatomical direction — which an
   * arbitrary oblique can do — no naming is honest, so all three fall back
   * to plain numbers.
   */
  function cropAxisLabels() {
    var plain = [0, 1, 2].map(function (a) {
      return { name: "Axis " + (a + 1), oblique: false,
               title: "Cuts along the volume's own axis " + (a + 1) +
                      " — this series does not say how it lies in the patient." };
    });
    var f = state.volume && state.volume.frame;
    if (!f) return plain;

    var dirs = [f.rowDir, f.colDir, f.sliceDir];
    var out = [];
    var claimed = {};
    for (var a = 0; a < 3; a++) {
      var d = dirs[a];
      if (!d) return plain;
      var best = 0;
      var bestAbs = Math.abs(d[0]);
      for (var k = 1; k < 3; k++) {
        if (Math.abs(d[k]) > bestAbs) { bestAbs = Math.abs(d[k]); best = k; }
      }
      if (claimed[best]) return plain;
      claimed[best] = true;
      // cos 25° ≈ 0.9: past that tilt the flat name would be misleading.
      var oblique = bestAbs < 0.9;
      out.push({
        name: CROP_CUT_NAMES[best],
        oblique: oblique,
        title: "Cuts with a " + CROP_CUT_NAMES[best].toLowerCase() + " plane" +
          (oblique
            ? " — approximately: this series is tilted " +
              Math.round(Math.acos(Math.min(1, bestAbs)) * 180 / Math.PI) +
              "° off that axis."
            : "."),
      });
    }
    return out;
  }

  function cropIsActive() {
    for (var a = 0; a < 3; a++) {
      if (state.vrCropLo[a] > 0.0005 || state.vrCropHi[a] < 0.9995) return true;
    }
    return false;
  }

  function syncCropControls() {
    if (!dom.cropLo || !dom.cropLo[0]) return;
    var labels = cropAxisLabels();
    for (var a = 0; a < 3; a++) {
      var lo = Math.round(state.vrCropLo[a] * 100);
      var hi = Math.round(state.vrCropHi[a] * 100);
      dom.cropLo[a].value = String(lo);
      dom.cropHi[a].value = String(hi);
      dom.cropValue[a].textContent = lo + "–" + hi + "%";
      dom.cropName[a].textContent = labels[a].name + (labels[a].oblique ? " ≈" : "");
      dom.cropName[a].title = labels[a].title;
    }
    var on = cropIsActive();
    dom.vrCropState.textContent = on ? "cropped" : "whole volume";
    dom.vrCropState.classList.toggle("cropping", on);
    dom.vrCropReset.disabled = !on;
  }

  /**
   * Move one crop handle, pushing the other out of the way rather than
   * letting the box invert. A slab needs a floor: collapsing an axis to
   * nothing would leave a blank pane with no obvious way back.
   */
  function setCropHandle(axis, which, pct) {
    var v = Math.max(0, Math.min(100, pct)) / 100;
    var lo = state.vrCropLo[axis];
    var hi = state.vrCropHi[axis];
    if (which === "lo") {
      lo = Math.min(v, 1 - MIN_CROP_SPAN);
      if (hi < lo + MIN_CROP_SPAN) hi = lo + MIN_CROP_SPAN;
    } else {
      hi = Math.max(v, MIN_CROP_SPAN);
      if (lo > hi - MIN_CROP_SPAN) lo = hi - MIN_CROP_SPAN;
    }
    state.vrCropLo[axis] = lo;
    state.vrCropHi[axis] = hi;
    syncCropControls();
    renderVR();
  }

  function resetCrop() {
    state.vrCropLo = [0, 0, 0];
    state.vrCropHi = [1, 1, 1];
    if (renderer) renderer.resetCrop();
    syncCropControls();
  }

  function wireCropSlider(el, axis, which) {
    if (!el) return;
    el.addEventListener("input", function (e) {
      setCropHandle(axis, which, parseInt(e.target.value, 10));
    });
  }

  /**
   * The reset menu.
   *
   * One button that throws everything away is too blunt: losing a set of
   * measurements because the zoom needed straightening is a real cost. Each
   * kind of state resets on its own, and "everything" is spelled out.
   */
  /** Place a menu under its button, kept inside the viewport. */
  function openMenuUnder(menu, button) {
    closeMenus();
    menu.hidden = false;
    // Measure unclamped, so a menu that would fit is not scrolled for nothing.
    menu.style.maxHeight = "";
    var btn = button.getBoundingClientRect();
    var box = menu.getBoundingClientRect();
    var margin = 8;
    var left = Math.max(margin,
      Math.min(btn.right - box.width, window.innerWidth - box.width - margin));
    var top = Math.max(margin,
      Math.min(btn.bottom + 6, window.innerHeight - box.height - margin));
    // A menu taller than the window gets a scrollbar rather than items that
    // sit below the bottom edge: an item that has to be scrolled to is at
    // least reachable, one drawn off-screen is not.
    var room = window.innerHeight - top - margin;
    if (box.height > room) menu.style.maxHeight = Math.max(120, room) + "px";
    menu.style.left = Math.round(left) + "px";
    menu.style.top = Math.round(top) + "px";
  }

  /**
   * Wire a button to the menu it opens.
   *
   * Every toolbar group that holds more than a couple of related controls
   * collapses into one of these, which is what keeps the bar to a single
   * row with room to spare. `onPick` receives the dataset key of whichever
   * item was chosen.
   */
  function wireMenu(btn, menu, key, onPick, opts) {
    if (!btn || !menu) return;
    opts = opts || {};
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      var wasHidden = menu.hidden;
      closeMenus();
      if (!wasHidden) return;
      // Refresh before it is measured and placed: an item enabled or
      // disabled after the menu is on screen is one the reader has already
      // decided not to press.
      if (opts.onOpen) opts.onOpen();
      openMenuUnder(menu, btn);
    });
    menu.addEventListener("click", function (e) {
      var item = e.target.closest("[data-" + key + "]");
      if (!item || item.disabled) return;
      onPick(item.dataset[key], item);
      if (!opts.keepOpen) menu.hidden = true;
    });
  }

  /** True when any pop-up menu is showing. */
  function anyMenuOpen() {
    return MENUS.some(function (name) {
      var el = dom[name];
      return el && !el.hidden;
    });
  }

  function closeMenus() {
    MENUS.forEach(function (name) { if (dom[name]) dom[name].hidden = true; });
  }

  function applyReset(what) {
    var did = [];
    if (what === "view" || what === "all") {
      state.cells.forEach(function (cell) {
        cell.view = { zoom: 1, panX: 0, panY: 0, rotation: 0, flipH: false, flipV: false };
      });
      if (renderer) { renderer.rotX = -1.35; renderer.rotY = 0; renderer.distance = 2.6; }
      did.push("view");
    }
    if (what === "window" || what === "all") {
      resetWindowToStudy();
      did.push("window/level");
    }
    if (what === "oblique" || what === "all") {
      resetFrames();
      planeCache = dict(); planeCacheKeys = [];
      did.push("planes");
    }
    if (what === "panes" || what === "all") {
      // Rebuild the panes this layout starts with, dropping per-pane
      // windows, pins and offsets.
      applyLayout(state.layout);
      did.push("panes");
    }
    if (what === "focus" || what === "all") {
      if (state.focusPoint || state.focusPick) did.push("focus point");
      clearFocus();
    }
    if (what === "crop" || what === "all") {
      if (cropIsActive()) did.push("3D crop");
      resetCrop();
    }
    if (what === "shutter" || what === "all") {
      if (shutterIsActive()) did.push("shutter");
      clearShutters();
    }
    if (what === "colour" || what === "all") {
      if (state.colourMap !== "grey") did.push("colour map");
      if (FILTERS.isActive(state.displayFilter)) did.push("display filter");
      state.colourMap = "grey";
      state.displayFilter = "none";
      syncWindowControls();
    }
    if (what === "measurements" || what === "all") {
      clearMeasurements();
      did.push("measurements");
    }
    syncCellControls();
    syncSliders();
    renderAll();
    showToast(did.length ? "Reset " + did.join(", ") + "."
                         : "Nothing to reset — that was already at its default.");
  }

  /**
   * Choose a display colour map.
   *
   * Named in the status line as well as the pane, because a reader who
   * picked it from a menu three minutes ago is the one most likely to
   * forget it is on.
   */
  function setColourMap(name) {
    if (!Object.prototype.hasOwnProperty.call(COLOUR_MAPS, name)) return false;
    state.colourMap = name;
    renderAll();
    syncWindowControls();
    setStatus(name === "grey"
      ? "Greyscale."
      : colourMapLabel(name) + " colour map — display only. Every measured " +
        "value is read from the image data, not from the colour.");
    return true;
  }

  /**
   * Choose a display filter.
   *
   * Named in the status line as well as the pane. A sharpened image looks
   * like a better image, which is exactly why the reader has to be able to
   * see that it is one — a margin that appears only with sharpening on is
   * not evidence of a margin.
   */
  function setDisplayFilter(name) {
    if (!FILTERS.has(name)) return false;
    state.displayFilter = name;
    renderAll();
    syncWindowControls();
    setStatus(FILTERS.isActive(name)
      ? FILTERS.label(name) + " — display only. " + FILTERS.note(name) +
        " Every measured value is read from the reconstructed slab."
      : "No display filter.");
    return true;
  }

  /** Window/level back to what the study itself asks for. */
  function resetWindowToStudy() {
    var group = getCurrentGroup();
    var inst = group && group.slices.length ? group.slices[0].instance : null;
    state.windowWidth = inst ? wwOf(inst) : 400;
    state.windowCenter = inst ? wcOf(inst) : 40;
    state.invert = false;
    state.colourMap = "grey";
    state.displayFilter = "none";
    state.cells.forEach(function (cell) { cell.wl = null; });
    syncWindowControls();
    updateWLInputs();
  }

  /* ---------------------------------------------------------------------
   * View state
   * ------------------------------------------------------------------- */
  function resetView() {
    state.cells.forEach(function (cell) {
      cell.view = { zoom: 1, panX: 0, panY: 0, rotation: 0, flipH: false, flipV: false };
    });
    resetFrames();
    planeCache = dict(); planeCacheKeys = [];
    if (renderer) {
      renderer.rotX = -1.35;
      renderer.rotY = 0;
      renderer.distance = 2.6;
    }
  }

  function setPlaneIndex(plane, index, skipRender) {
    setSeriesIndex(state.currentSeriesUID, plane, index, skipRender);
  }

  /**
   * Move one series' cut, then carry the others with it when linked.
   *
   * Linking is by patient position from Image Position (Patient), not by
   * slice number: two series of the same region routinely differ in slice
   * count, thickness and starting point, so matching indices would line up
   * the wrong anatomy. Only the axial axis is linked, because that is the
   * only axis a single-valued slice position defines.
   *
   * This is alignment by stated position, not registration. Nothing here
   * corrects for the patient having moved between the two acquisitions.
   */
  function setSeriesIndex(uid, plane, index, skipRender) {
    var vol = uid === state.currentSeriesUID ? state.volume : state.volumes[uid];
    if (!vol) return;
    var rec = indexRecord(uid);
    var count = V.planeCount(vol, plane);
    var clamped = Math.max(0, Math.min(index, count - 1));
    if (clamped === rec[plane]) return;
    rec[plane] = clamped;

    if (state.link && plane === "axial") linkOthersTo(uid, clamped);
    if (uid === state.currentSeriesUID && plane === "axial") highlightActiveThumb();
    if (!skipRender) {
      renderAll();
      syncSliders();
    }
  }

  /**
   * How far a comparison pane actually is from the linked position.
   *
   * Snapping to the nearest slice always succeeds, even when the other
   * study does not cover this level at all — it just returns its last
   * slice. Left unsaid, that reads as a match. Returns a phrase when the
   * gap is bigger than the pane's own slice spacing, else null.
   */
  function linkGapFor(cell) {
    if (!state.link || !cell.seriesUid) return null;
    var vol = cellVolume(cell);
    if (!vol || !state.volume || vol === state.volume) return null;

    // Measure the gap between where the two series' cuts actually meet, in
    // patient millimetres.
    //
    // Comparing slice Z alone was wrong for anything but an axial
    // acquisition: a sagittal stack's slices all share one Z, so the
    // "current level" it compared against was a constant, and a correctly
    // linked axial pane was labelled 57 mm outside the series.
    if (!V.hasPatientFrame(vol) || !V.hasPatientFrame(state.volume)) {
      // Without patient frames, Z is all there is — and only an axial pane
      // can be judged by it.
      if (cell.plane !== "axial") return null;
      var here = V.sliceZ(vol, cellIndex(cell));
      var there = V.sliceZ(state.volume, state.index.axial);
      if (here === null || there === null) return null;
      var zGap = Math.abs(here - there);
      return zGap <= Math.max(vol.spacingZ, 0.5)
        ? null : "off by " + zGap.toFixed(1) + " mm — outside this series";
    }

    var mine = V.toPatient(vol, crosshairWorld(vol, indexRecord(cellSeriesUid(cell))));
    var cur = V.toPatient(state.volume, crosshairWorld(state.volume, state.index));
    if (!mine || !cur) return null;
    var gap = Math.hypot(mine[0] - cur[0], mine[1] - cur[1], mine[2] - cur[2]);
    // One slice of tolerance: the two stacks rarely sample the same levels.
    if (gap <= Math.max(vol.spacingZ, 1.0)) return null;
    return "off by " + gap.toFixed(1) + " mm — outside this series";
  }

  /** Drive every other loaded series to the slice nearest this patient Z. */
  function linkOthersTo(uid, index) {
    var from = uid === state.currentSeriesUID ? state.volume : state.volumes[uid];
    var z = V.sliceZ(from, index);
    if (z === null) return;                    // no positions: nothing to link by
    Object.keys(state.volumes).forEach(function (other) {
      if (other === uid) return;
      var vol = state.volumes[other];
      var hit = V.sliceNearestZ(vol, z);
      if (!hit) return;
      indexRecord(other).axial = hit.index;
    });
  }

  function syncSliders() {
    state.cells.forEach(function (cell, i) {
      var rec = cellEls[i];
      if (!rec || !rec.slider) return;
      var vol = cellVolume(cell);
      if (!vol) {
        rec.slider.disabled = true;
        rec.slider.max = 0;
        rec.slider.value = 0;
        return;
      }
      rec.slider.disabled = false;
      rec.slider.max = Math.max(0, V.planeCount(vol, cell.plane) - 1);
      rec.slider.value = cellIndex(cell);
    });
  }

  function applyPreset(key) {
    var preset = PRESETS[key] || computedPreset(key);
    if (!preset) return;
    state.windowWidth = preset.ww;
    state.windowCenter = preset.wc;
    updateWLInputs();
    renderAll();
  }

  /**
   * Window presets for data with no Hounsfield scale.
   *
   * The CT presets are fixed numbers because HU is an absolute scale. MR
   * signal is not comparable between sequences, let alone between scanners,
   * so the only honest presets are ones derived from the image itself or
   * from what the scanner wrote in the header.
   */
  function computedPreset(key) {
    var vol = state.volume;
    if (!vol) return null;
    if (key === "header") {
      var group = getCurrentGroup();
      var inst = group && group.slices.length ? group.slices[0].instance : null;
      return inst ? { ww: wwOf(inst), wc: wcOf(inst) } : null;
    }
    if (key === "full") {
      return { ww: Math.max(1, vol.maxHU - vol.minHU), wc: (vol.maxHU + vol.minHU) / 2 };
    }
    if (key === "auto") {
      var p = percentiles(vol, 0.02, 0.98);
      return p ? { ww: Math.max(1, p[1] - p[0]), wc: (p[0] + p[1]) / 2 } : null;
    }
    return null;
  }

  /** Low/high percentile of the volume, via a coarse histogram. */
  function percentiles(vol, loFrac, hiFrac) {
    var lo = vol.minHU, hi = vol.maxHU;
    if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return null;
    var bins = 1024;
    var counts = new Uint32Array(bins);
    var scale = (bins - 1) / (hi - lo);
    var data = vol.data;
    // Every eighth voxel is plenty for a percentile and keeps this instant.
    var step = data.length > 4e6 ? 8 : 1;
    var total = 0;
    for (var i = 0; i < data.length; i += step) {
      counts[Math.round((data[i] - lo) * scale)]++;
      total++;
    }
    var want = [loFrac * total, hiFrac * total];
    var out = [lo, hi];
    var seen = 0, k = 0;
    for (var b = 0; b < bins && k < 2; b++) {
      seen += counts[b];
      while (k < 2 && seen >= want[k]) {
        out[k] = lo + b / scale;
        k++;
      }
    }
    return out[1] > out[0] ? out : null;
  }

  /** Offer the window and 3D presets that make sense for this modality. */
  function syncModalityControls() {
    var hu = isHounsfield();
    var group = getCurrentGroup();
    var modality = group && group.slices.length ? (group.slices[0].instance.modality || "") : "";

    // CT presets are fixed numbers because HU is an absolute scale; without
    // one, the only honest presets are derived from this image or its header.
    buildWindowMenu(hu
      ? Object.keys(PRESETS).map(function (k) {
          return [k, PRESETS[k].label, PRESETS[k].ww + " / " + PRESETS[k].wc + " HU"];
        })
      : [["header", "From the header", "Window Width / Center as sent"],
         ["auto", "Auto contrast", "from this volume's own distribution"],
         ["full", "Full range", "darkest to brightest voxel"]]);

    fillOptions(dom.vrPreset, hu
      ? [["bone", "Bone VRT"], ["angio", "Angiographic VRT"], ["muscle", "Muscle VRT"],
         ["soft", "Soft Tissue"], ["lung", "Lung"], ["skin", "Skin"]]
      : [["mrIntensity", "MR Intensity"], ["mrSurface", "MR Surface"],
         ["mrVessel", "MR Bright Signal"]]);

    var tf = VR.TRANSFER_FUNCTIONS[state.vrPreset];
    if (!tf || !!tf.normalised === hu) {
      state.vrPreset = hu ? "bone" : "mrIntensity";
      vrDirty = true;
    }
    dom.vrPreset.value = state.vrPreset;

    // The threshold is in HU; it means nothing on MR signal.
    var noBone = !hu && !!state.volume;
    dom.boneCutToggle.disabled = noBone;
    dom.boneThreshold.disabled = noBone;
    if (noBone && state.boneCut) {
      state.boneCut = false;
      dom.boneCutToggle.checked = false;
      vrDirty = true;
    }
    if (noBone) {
      dom.boneCutStatus.textContent =
        "The threshold mask is in Hounsfield units, so it applies to CT only." +
        (modality ? " This series is " + modality + "." : "");
    } else {
      updateBoneStatus();
    }
  }

  /** Tick the More menu's toggles, so their state is readable at a glance. */
  function syncMoreMenu() {
    if (!dom.moreMenu) return;
    var set = function (k, on) {
      var b = dom.moreMenu.querySelector('[data-more="' + k + '"]');
      if (b) b.classList.toggle("on", !!on);
    };
    var sharable = canSharePng();
    ["shotShare", "shotShareGrid"].forEach(function (k) {
      var b = dom.moreMenu.querySelector('[data-more="' + k + '"]');
      if (!b) return;
      // Offering "send to Photos" on a desktop browser that cannot share a
      // file would be an instruction that quietly does something else.
      b.disabled = !sharable;
      var note = b.querySelector("span");
      if (note) {
        note.textContent = !sharable ? "this browser cannot share files"
          : k === "shotShareGrid" ? "the whole grid, as one image"
          : "opens the share sheet — choose Save Image";
      }
    });
    set("shotIdentity", state.screenshotIdentity);
    set("crosshairShow", state.crosshair);
    set("hu", state.huProbe);
    set("markers", state.showAnnotations);
    // Offering "go to the focus point" when there is none is worse than not
    // offering it: it reads as though one had been set.
    ["focusGo", "focusClear"].forEach(function (k) {
      var b = dom.moreMenu.querySelector('[data-more="' + k + '"]');
      if (b) b.disabled = !state.focusPoint;
    });
    // A tool armed from a menu has to show as armed in that menu, or the
    // only way to tell is to drag and see what happens.
    ["magnify", "shutter"].forEach(function (k) {
      var b = dom.moreMenu.querySelector('[data-more="' + k + '"]');
      if (b) b.classList.toggle("on", state.tool === k);
    });
  }

  /** Rebuild the window menu's preset list for the current modality. */
  function buildWindowMenu(entries) {
    if (!dom.windowPresets) return;
    dom.windowPresets.innerHTML = entries.map(function (e) {
      return '<button data-window="' + e[0] + '">' + escapeHtml(e[1]) +
        (e[2] ? "<span>" + escapeHtml(e[2]) + "</span>" : "") + "</button>";
    }).join("");
    syncWindowControls();
  }

  /** Show which preset is in force, on the button and in the menu. */
  function syncWindowControls() {
    if (!dom.windowMenu) return;
    var active = null;
    Object.keys(PRESETS).forEach(function (k) {
      if (PRESETS[k].ww === state.windowWidth && PRESETS[k].wc === state.windowCenter) active = k;
    });
    state.windowPreset = active;
    Array.prototype.forEach.call(dom.windowMenu.querySelectorAll("[data-window]"), function (b) {
      if (b.dataset.window === "invert") b.classList.toggle("on", state.invert);
      else if (b.dataset.window === "reset") b.classList.remove("on");
      else if (b.dataset.window.indexOf("map:") === 0) {
        b.classList.toggle("on", b.dataset.window === "map:" + state.colourMap);
      } else if (b.dataset.window.indexOf("filter:") === 0) {
        b.classList.toggle("on", b.dataset.window === "filter:" + state.displayFilter);
      } else b.classList.toggle("on", b.dataset.window === active);
    });
    if (dom.windowBtn) {
      var name = active ? PRESETS[active].label : "Custom";
      var coloured = state.colourMap !== "grey";
      var filtered = FILTERS.isActive(state.displayFilter);
      dom.windowBtn.textContent = "◐ " + name + (state.invert ? " ⁻" : "") +
        (coloured ? " ◼" : "") + (filtered ? " ✣" : "") + " ▾";
      dom.windowBtn.title = "Window " + Math.round(state.windowWidth) + " / " +
        Math.round(state.windowCenter) + (state.invert ? ", inverted" : "") +
        (coloured ? ", " + colourMapLabel(state.colourMap) : "") +
        (filtered ? ", " + FILTERS.label(state.displayFilter) + " filter" : "") +
        " — click to change";
    }
  }

  function fillOptions(select, pairs) {
    if (!select) return;
    var current = select.value;
    select.innerHTML = "";
    pairs.forEach(function (pair) {
      var o = document.createElement("option");
      o.value = pair[0];
      o.textContent = pair[1];
      select.appendChild(o);
    });
    if (pairs.some(function (pair) { return pair[0] === current; })) select.value = current;
  }

  function updateWLInputs() {
    dom.windowWidthInput.value = Math.round(state.windowWidth);
    dom.windowCenterInput.value = Math.round(state.windowCenter);
  }

  function setLayout(layout) {
    if (!LAYOUTS[layout]) return;
    applyLayout(layout);
    syncLayoutControls();
  }

  /* ---------------------------------------------------------------------
   * Reporting
   * ------------------------------------------------------------------- */

  /** Study Instance UID of what is on screen, or null. */
  function currentStudyUid() {
    var group = getCurrentGroup();
    if (!group || !group.slices.length) return null;
    return group.slices[0].instance.studyUID || null;
  }

  /**
   * Point the report at the study on screen.
   *
   * The base plan is explicit that changing patient must not leave an
   * unrelated report attached, so the in-progress draft is flushed to its
   * own study and the new study's draft is loaded in its place. Nothing is
   * carried across.
   */
  function swapReportToStudy() {
    swapLesionsToPatient();
    var uid = currentStudyUid();
    if (uid === state.reportStudyUid) return;
    flushReport();
    state.reportStudyUid = uid;
    state.report = REPORT.load(uid);
    renderReport();
  }

  /* ---------------------------------------------------------------------
   * Lesions followed across a patient's studies
   *
   * A lesion is the one thing in this viewer that spans studies, so it is
   * the one thing filed per patient: the report keys on the Study UID and
   * measurements key on the Series UID, and either of those would split the
   * single thing being followed into the pieces it is being followed
   * across. The key is the viewer's existing patient identity, reused
   * rather than reinvented, so the patient the tracker files under is by
   * construction the same patient Compare offers priors for.
   * ------------------------------------------------------------------- */
  function swapLesionsToPatient() {
    var key = patientKeyOf(getCurrentGroup());
    if (key === state.lesionPatientKey) return;
    flushLesions();
    state.lesionPatientKey = key;
    state.lesions = TRACK.load(key);
    renderLesions();
  }

  function flushLesions() {
    if (!state.lesionPatientKey) return;
    if (TRACK.save(state.lesionPatientKey, state.lesions) === false) {
      showToast("Lesions are NOT being saved — browser storage is full or " +
        "blocked. Copy the growth table out now.", true);
    }
  }

  /**
   * Add one measurement to a lesion.
   *
   * Per measurement and per click, deliberately: putting a measurement into
   * a lesion is the reader asserting that this is that lesion, and an
   * assertion belongs on a deliberate press rather than on a mode that
   * sweeps up whatever happens to be on screen.
   */
  function trackMeasurement(id) {
    var m = measurementById(id);
    if (!m) return;
    if (!state.lesionPatientKey) {
      return showToast("This study states no Patient ID or name, so there is " +
        "nowhere to file a lesion.", true);
    }
    var slab = visibleSlabFor(m);
    var cal = slab ? calibrationFor(m.plane, slab, m.seriesUid) : null;
    var res = slab ? MEAS.evaluate(m, slab, cal) : null;
    var group = state.seriesMap[m.seriesUid] || getCurrentGroup();
    var obs = TRACK.observationFrom(m, res, cal && cal.unit, {
      studyUid: group && group.studyUID,
      // Taken from the measurement's own series, not from the study on
      // screen: the whole point is that a prior pane's measurement belongs
      // to the prior study.
      studyDate: group && group.studyDate,
      seriesDescription: seriesShortName(m.seriesUid),
    });
    if (!obs.ok) return showToast(obs.why, true);

    var names = state.lesions.map(function (l) { return l.id + ": " + l.name; });
    var into = state.lesions.length
      ? window.prompt("Add this measurement to which lesion?\n\n" +
          names.join("\n") + "\n\nType its number, or a new name.", "")
      : window.prompt("Name this lesion", "");
    if (into === null) return;
    into = String(into).trim();
    if (!into) return;

    var lesion = /^\d+$/.test(into) ? TRACK.lesionById(state.lesions, Number(into)) : null;
    if (!lesion) {
      var made = TRACK.addLesion(state.lesions, into);
      if (!made.ok) return showToast(made.why, true);
      state.lesions = made.lesions;
      lesion = made.lesion;
    }
    var added = TRACK.addObservation(state.lesions, lesion.id, obs.observation);
    if (!added.ok) return showToast(added.why, true);
    state.lesions = added.lesions;
    flushLesions();
    renderLesions();
    showToast("Added to \"" + lesion.name + "\".");
  }

  /**
   * The lesion list.
   *
   * Where a change cannot be computed the reason is shown in place of the
   * number, never a dash a reader fills in from memory, and a doubling time
   * never appears without the assumption it rests on.
   */
  function renderLesions() {
    if (!dom.lesionList) return;
    if (!state.lesions.length) {
      dom.lesionList.innerHTML = '<p class="muted small">' +
        (state.lesionPatientKey ? "No lesion is being followed."
          : "No study loaded.") + "</p>";
      if (dom.lesionNote) dom.lesionNote.textContent = "";
      return;
    }
    var html = "";
    TRACK.summariseAll(state.lesions).forEach(function (sum) {
      html += metaSection(sum.name + "  \u00b7  " + sum.count + " observation" +
        (sum.count === 1 ? "" : "s"));
      sum.observations.forEach(function (o) {
        html += metaRow(TRACK.formatDate(o.studyDate) || "undated",
          o.value.toFixed(1) + " " + o.unit);
      });
      sum.blocked.forEach(function (b) { html += metaRow("No change", b.detail); });
      sum.steps.forEach(function (st) {
        html += metaRow("Change", (st.absolute >= 0 ? "+" : "") +
          st.absolute.toFixed(1) + " " + sum.unit +
          (st.percent === null ? "" : "  (" + (st.percent >= 0 ? "+" : "") +
            st.percent.toFixed(1) + "%)") +
          (st.days === null ? "" : "  over " + st.days + " days"));
      });
      if (sum.total) {
        html += metaRow("Total", (sum.total.absolute >= 0 ? "+" : "") +
          sum.total.absolute.toFixed(1) + " " + sum.unit + "  (" +
          (sum.total.percent >= 0 ? "+" : "") + sum.total.percent.toFixed(1) + "%)");
      }
      if (sum.doubling && sum.doubling.ok) {
        html += metaRow("Doubling time", Math.round(sum.doubling.days) + " days \u2014 " +
          sum.doubling.assumption);
      }
      sum.flags.forEach(function (f) {
        html += metaRow(f.level === "warn" ? "\u26a0" : "Note", f.what + ". " + f.detail);
      });
      html += '<div class="field-row">' +
        '<button class="ghost-btn small" data-lesion-rename="' + sum.id + '">Rename</button>' +
        '<button class="ghost-btn small danger" data-lesion-del="' + sum.id + '">Delete</button>' +
        "</div>";
    });
    dom.lesionList.innerHTML = html;
    if (dom.lesionNote) dom.lesionNote.textContent = TRACK.CAVEATS.join("  \u00b7  ");
  }

  /** Write the current draft back to its own study, never another. */
  /**
   * Write the current draft back to its own study, never another.
   *
   * A failed save is reported rather than swallowed. Storage can be full or
   * blocked — private browsing, a quota already spent on key images — and a
   * report that quietly stops saving while someone keeps typing is the only
   * failure in this viewer that costs work instead of convenience.
   */
  function flushReport() {
    if (!state.reportStudyUid || !state.report) return;
    readReportFields();

    /*
     * Read before writing. Another tab of this browser may hold the same
     * study, and a tab that opened before a report was signed is holding a
     * blank bound to it — closing that tab used to delete the signed report
     * outright. REPORT.mayReplace refuses only that case: a write from a
     * report with no signature and no history, over one that has them.
     */
    var guard = REPORT.mayReplace(REPORT.load(state.reportStudyUid), state.report);
    if (!guard.ok) {
      if (!state.reportClobberWarned) {
        state.reportClobberWarned = true;
        showToast(guard.why, true);
      }
      return;
    }
    state.reportClobberWarned = false;

    if (REPORT.isEmpty(state.report)) {
      REPORT.remove(state.reportStudyUid);
      state.reportSaveFailed = false;
      return;
    }
    var stamp = REPORT.save(state.reportStudyUid, state.report);
    if (stamp) {
      state.report.updated = stamp;
      if (state.reportSaveFailed) {
        state.reportSaveFailed = false;
        showToast("Saving again.");
        renderReportStatusOnly();
      }
      return;
    }
    if (!state.reportSaveFailed) {
      state.reportSaveFailed = true;
      showToast("This report is NOT being saved — browser storage is full or blocked. " +
        "Copy the text out now.", true);
    }
    renderReportStatusOnly();
  }

  function readReportFields() {
    if (!state.report) return;
    // A signed report's text is not read back off the textareas. They are
    // read-only while it is signed, but a stale value in one of them — left
    // from the keystroke that landed as the signature was taken — would be
    // written straight over the wording that was signed.
    if (REPORT.isLocked(state.report)) return;
    REPORT.SECTIONS.forEach(function (sec) {
      var el = dom.reportFields[sec.key];
      if (el) state.report[sec.key] = el.value;
    });
  }

  /** Study identity shown above the report, and used in the exported text. */
  function reportHeaderRows() {
    var group = getCurrentGroup();
    var inst = group && group.slices.length ? group.slices[0].instance : null;
    if (!inst) return [];
    var ds = inst.dataSet;
    return [
      ["Patient", formatPersonName(str(ds, "x00100010", ""))],
      ["Patient ID", str(ds, "x00100020", "")],
      ["Accession", str(ds, "x00080050", "")],
      ["Study date", formatDicomDate(str(ds, "x00080020", ""))],
      ["Modality", inst.modality || ""],
      ["Study", str(ds, "x00081030", "") || group.description || ""],
    ];
  }

  function renderReport() {
    if (!dom.reportPanel) return;
    var data = state.report || REPORT.empty();
    REPORT.SECTIONS.forEach(function (sec) {
      var el = dom.reportFields[sec.key];
      if (el && el.value !== data[sec.key]) el.value = data[sec.key] || "";
    });

    var rows = reportHeaderRows();
    dom.reportHeader.innerHTML = rows.length
      ? rows.filter(function (r) { return r[1]; }).map(function (r) {
          return "<div>" + escapeHtml(r[0]) + ": <strong>" + escapeHtml(r[1]) + "</strong></div>";
        }).join("")
      : '<p class="muted small">No study loaded.</p>';

    renderReportStatusOnly();
    dom.reportStatus.classList.toggle("final", data.status === "final");

    var editable = !!state.reportStudyUid && !REPORT.isLocked(data);
    REPORT.SECTIONS.forEach(function (sec) {
      var el = dom.reportFields[sec.key];
      if (el) el.readOnly = !editable;
    });
    dom.reportFinalBtn.textContent = data.status === "final" ? "Amend report"
      : data.status === "amending" ? "Sign amendment" : "Sign report";
    if (dom.reportDiscardBtn) dom.reportDiscardBtn.hidden = data.status !== "amending";
    if (dom.reportSigner && document.activeElement !== dom.reportSigner) {
      dom.reportSigner.value = data.signedBy || savedSigner();
    }
    if (dom.reportSigner) dom.reportSigner.disabled = REPORT.isLocked(data);
    syncReportControls(editable);
    renderKeyImages();
    renderPlaceholderWarning();
    renderAdvice();
    renderVersions();
  }

  /* ---------------------------------------------------------------------
   * Signing a report
   *
   * The name is remembered on this device so it is typed once rather than
   * once per study. That is a convenience, not an identity: it is the same
   * localStorage the draft is in, and the panel says as much.
   * ------------------------------------------------------------------- */
  var SIGNER_KEY = "ctconsole.reporter";

  function savedSigner() {
    try { return window.localStorage.getItem(SIGNER_KEY) || ""; }
    catch (err) { return ""; }
  }

  function rememberSigner(name) {
    try { window.localStorage.setItem(SIGNER_KEY, name); } catch (err) { /* blocked */ }
  }

  /** The advisor's list for the report as it stands right now. */
  function currentAdvice() {
    if (!state.reportStudyUid || !state.report) return [];
    /*
     * How many measurements exist in the study the report is bound to.
     *
     * The comment said this; the code passed state.measurements.length,
     * which accumulates across every series and study loaded this session.
     * So a measurement made on another patient silenced the check on this
     * one — exactly the case the check exists for, and the one where a size
     * typed from somewhere else is most likely.
     */
    var uid = state.reportStudyUid;
    var inStudy = state.measurements.filter(function (m) {
      var group = state.seriesMap[m.seriesUid];
      return group && group.studyUID === uid;
    }).length;
    return REPORT.advise(state.report, { measurements: inStudy });
  }

  function renderAdvice() {
    if (!dom.reportAdvice) return;
    var data = state.report;
    // A signed report cannot be signed again, so a list headed "before
    // signing" is noise at best and at worst reads as though the signature
    // were in doubt. Amending brings it back.
    var advice = (data && REPORT.isLocked(data)) ? [] : currentAdvice();
    if (!advice.length) {
      dom.reportAdvice.hidden = true;
      dom.reportAdvice.innerHTML = "";
      dom.reportAdvice.classList.remove("armed");
      return;
    }
    var warns = REPORT.warningCount(advice);
    dom.reportAdvice.hidden = false;
    dom.reportAdvice.classList.toggle("armed", !!state.signArmed);
    dom.reportAdvice.innerHTML =
      '<div class="adv-head ' + (warns ? "adv-warn" : "adv-note") + '">' +
      (warns ? "⚠ " + warns + " thing" + (warns === 1 ? "" : "s") + " to check before signing"
             : "Nothing to resolve before signing") + "</div><ul>" +
      advice.map(function (a) {
        return '<li class="' + (a.level === "warn" ? "adv-warn" : "adv-note") + '">' +
          escapeHtml(a.what) +
          (a.detail ? '<span class="adv-detail">' + escapeHtml(a.detail) + "</span>" : "") +
          "</li>";
      }).join("") + "</ul>";
  }

  /**
   * The revisions this report has superseded.
   *
   * Listed newest first with a button to read each one, because the point of
   * an amendment is that whoever acted on the earlier wording can see what
   * it said.
   */
  function renderVersions() {
    if (!dom.reportVersions) return;
    var data = state.report || REPORT.empty();
    if (dom.reportRev) {
      dom.reportRev.textContent = state.reportStudyUid ? REPORT.statusLabel(data) : "";
    }
    var revs = (data.revisions || []).slice().reverse();
    if (!revs.length) {
      dom.reportVersions.innerHTML = "";
      return;
    }
    dom.reportVersions.innerHTML =
      metaSection("Superseded revisions") +
      revs.map(function (r) {
        return '<div class="meta-row"><span class="meta-key">v' + r.rev + "</span>" +
          '<span class="meta-val">' + escapeHtml(r.signedBy || "unsigned") +
          (r.signedAt ? "  ·  " + escapeHtml(LOC.formatStamp(r.signedAt)) : "") +
          '  <button class="rev-view" data-rev="' + r.rev + '">Read</button></span></div>';
      }).join("") +
      // A dropped revision is disclosed rather than simply absent: a history
      // that silently loses its oldest entry reads as a complete one.
      (revs.length >= REPORT.MAX_HISTORY
        ? '<p class="hint-text">Only the most recent ' + REPORT.MAX_HISTORY +
          " superseded revisions are kept. Older ones have been dropped." +
          "</p>"
        : "");
  }

  /** Show one superseded revision, read-only, in a dialog. */
  function showRevision(rev) {
    var data = state.report || REPORT.empty();
    var hit = (data.revisions || []).filter(function (r) { return r.rev === rev; })[0];
    if (!hit) return showToast("That revision is no longer in this record.", true);
    openTextDialog("Revision v" + rev + " — superseded",
      REPORT.formatRevision(reportHeaderRows(), hit));
  }

  /**
   * Sign, or amend.
   *
   * Signing with warnings outstanding is allowed — the reader is the
   * authority on their own report — but it is not silent: the first press
   * shows the list and the second one signs. A dialog would be dismissed
   * without being read; a list that stays on screen can be worked through.
   */
  function signOrAmend() {
    if (!state.reportStudyUid) return showToast("Open a study first.", true);
    readReportFields();
    var data = state.report;

    if (data.status === "final") {
      var am = REPORT.amend(data);
      if (!am.ok) return showToast(am.why, true);
      state.report = am.data;
      state.signArmed = false;
      flushReport();
      renderReport();
      return showToast("Reopened as an amendment. v" + am.data.rev +
        " is listed below and still readable.");
    }

    var name = dom.reportSigner ? (dom.reportSigner.value || "").trim() : "";
    var advice = currentAdvice();
    var warns = REPORT.warningCount(advice);

    /*
     * The arming has to belong to what it armed on.
     *
     * state.signArmed used to be a bare boolean cleared only by a signature
     * or a 20-second timer, so a first press could consent to one report and
     * a second press sign a different one. Both routes were reproduced:
     * press once on study A, switch patient, and ONE press signed study B
     * over warnings never shown; or press once, insert a template — which
     * replaces the whole body with unread boilerplate — and the second press
     * signed it without re-showing the three new warnings. That second case
     * is the exact hazard this panel exists to warn about.
     *
     * So the arming records the study and a fingerprint of the text it was
     * shown against, and a press that does not match re-arms from scratch
     * rather than completing a decision taken about something else.
     */
    var armKey = state.reportStudyUid + "|" + REPORT.SECTIONS.map(function (sec) {
      return String(data[sec.key] || "");
    }).join("\u0000");
    if (state.signArmed && state.signArmedOn !== armKey) {
      state.signArmed = false;
    }

    if (warns && !state.signArmed) {
      state.signArmed = true;
      state.signArmedOn = armKey;
      renderAdvice();
      if (state.signArmTimer) clearTimeout(state.signArmTimer);
      // The arming lapses, so a press minutes later is not treated as the
      // second half of a decision taken and forgotten.
      state.signArmTimer = setTimeout(function () {
        state.signArmed = false;
        renderAdvice();
      }, 20000);
      return showToast(warns + " thing" + (warns === 1 ? "" : "s") +
        " to check first — listed in the panel. Press " +
        (data.status === "amending" ? "Sign amendment" : "Sign report") +
        " again to sign anyway.", true);
    }

    var res = REPORT.finalise(data, name);
    if (!res.ok) {
      state.signArmed = false;
      renderAdvice();
      return showToast(res.why, true);
    }
    state.report = res.data;
    state.signArmed = false;
    if (state.signArmTimer) { clearTimeout(state.signArmTimer); state.signArmTimer = null; }
    rememberSigner(res.data.signedBy);
    flushReport();
    renderReport();
    showToast("Signed as v" + res.data.rev + " by " + res.data.signedBy +
      ". The text is locked; amend it to change anything.");
  }

  function discardAmendment() {
    if (!state.report || state.report.status !== "amending") {
      return showToast("No amendment is in progress.", true);
    }
    if (!confirm("Discard this amendment and go back to v" + state.report.rev + "?")) return;
    var res = REPORT.discardAmendment(state.report);
    if (!res.ok) return showToast(res.why, true);
    state.report = res.data;
    state.signArmed = false;
    flushReport();
    renderReport();
    showToast("Amendment discarded. v" + res.data.rev + " is current again.");
  }

  /**
   * Switch off every report control that cannot do anything yet.
   *
   * With no study open the template picker used to offer all nineteen
   * templates and then do nothing at all when one was chosen — no message,
   * no change, the dropdown just reset. A control that invites an action it
   * will silently refuse is worse than one that is plainly unavailable, so
   * the picker and the actions are disabled and the panel says why.
   */
  function syncReportControls(editable) {
    var bound = !!state.reportStudyUid;
    var finalised = bound && state.report && REPORT.isLocked(state.report);

    if (dom.reportTemplate) {
      dom.reportTemplate.disabled = !editable;
      dom.reportTemplate.title = bound
        ? (finalised ? "This report is signed. Amend it to insert a template."
                     : "Insert a report template")
        : "Open a study first — a report belongs to a study.";
    }
    // A disabled control always says why, because "nothing happens when I
    // press it" is the complaint this whole function exists to answer.
    var why = !bound ? "Open a study first — a report belongs to a study."
      : finalised ? "This report is signed. Press Amend report to change it."
      : "";
    [["reportGrabBtn", editable, "Attach the active pane as a key image"],
     ["reportMeasureBtn", editable, "Append every measurement to Findings"],
     ["reportFinalBtn", bound, "Sign the report, or amend a signed one"],
     ["reportCopyBtn", bound, "Copy the report text"],
     ["reportDownloadBtn", bound, "Download the report as a .txt file"],
     ["reportPdfBtn", bound, "Download the report as a PDF"],
     ["reportClearBtn", bound, "Delete this study's draft"]]
      .forEach(function (row) {
        var el = byId(row[0]);
        if (!el) return;
        el.disabled = !row[1];
        el.title = row[1] ? row[2] : why;
      });

    if (dom.reportNote) {
      dom.reportNote.textContent = bound ? ""
        : "Open a study to start a report. A draft is kept per study, so there " +
          "is nowhere to put one yet.";
      dom.reportNote.hidden = bound;
    }
  }

  /** Refresh only the saved-at line, so typing does not fight the textarea. */
  function renderReportStatusOnly() {
    var data = state.report || REPORT.empty();
    // A toast is gone in a few seconds; this line stays until saving works.
    dom.reportStatus.textContent = !state.reportStudyUid ? ""
      : state.reportSaveFailed ? "⚠ NOT SAVING — storage full or blocked"
      : data.status === "final" ? REPORT.statusLabel(data)
      : data.updated ? REPORT.statusLabel(data) + " · saved " +
          new Date(data.updated).toLocaleTimeString()
      : REPORT.statusLabel(data);
    dom.reportStatus.classList.toggle("failing", !!state.reportSaveFailed);
  }

  function renderKeyImages() {
    var data = state.report || REPORT.empty();
    if (!data.keyImages.length) {
      dom.reportKeyList.innerHTML = '<p class="muted small">None attached.</p>';
      return;
    }
    dom.reportKeyList.innerHTML = data.keyImages.map(function (img, i) {
      // Validated on the way in by REPORT.readKeyImages(); escaped again on
      // the way out, because one of the two being right is not a guarantee.
      return '<div class="key-thumb"><img src="' + escapeHtml(img.thumb) + '" alt="" />' +
        '<button data-key="' + i + '" title="Remove">×</button>' +
        "<span>" + escapeHtml(img.caption) + "</span></div>";
    }).join("");
  }

  /** Attach the active pane as a key image, with what it is showing. */
  function captureKeyImage() {
    if (!state.reportStudyUid) return showToast("Open a study first.", true);
    if (state.report.status === "final") return showToast("This report is signed. Press Amend report to attach a key image.", true);
    var i = state.activeCell;
    var cell = state.cells[i], rec = cellEls[i];
    if (!cell || !rec || !rec.canvas) return;

    var out = document.createElement("canvas");
    var scale = Math.min(1, 220 / rec.canvas.width);
    out.width = Math.max(1, Math.round(rec.canvas.width * scale));
    out.height = Math.max(1, Math.round(rec.canvas.height * scale));
    var ctx = out.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(rec.canvas, 0, 0, out.width, out.height);
    if (cell.plane !== "vr") ctx.drawImage(rec.cross, 0, 0, out.width, out.height);

    var caption = cell.plane === "vr"
      ? "3D " + (VR.TRANSFER_FUNCTIONS[state.vrPreset] || {}).label
      : cell.plane.charAt(0).toUpperCase() + cell.plane.slice(1) +
        " slice " + (cellIndex(cell) + 1) + " / " + V.planeCount(state.volume, cell.plane);

    if (state.report.keyImages.length >= REPORT.MAX_KEY_IMAGES) {
      return showToast("A report holds at most " + REPORT.MAX_KEY_IMAGES +
        " key images. Remove one first.", true);
    }
    state.report.keyImages.push({ thumb: out.toDataURL("image/jpeg", 0.72), caption: caption });
    flushReport();
    renderReport();
    showToast("Key image attached: " + caption);
  }

  /**
   * Fill the template list, grouped so a long collection stays navigable.
   *
   * Imported templates keep their own author's label; the group makes clear
   * which modality they were written for without renaming them.
   */
  function buildTemplatePicker() {
    if (!dom.reportTemplate) return;
    var groups = {};
    TPL.ORDER.forEach(function (k) {
      var t = TPL.TEMPLATES[k];
      if (!t) return;
      (groups[t.modality] = groups[t.modality] || []).push([k, t.label]);
    });
    var html = '<option value="">Insert…</option>';
    ["Any", "CT", "MRI"].forEach(function (mod) {
      if (!groups[mod]) return;
      html += '<optgroup label="' + escapeHtml(mod) + '">';
      groups[mod].forEach(function (pair) {
        html += '<option value="' + escapeHtml(pair[0]) + '">' +
          escapeHtml(pair[1]) + "</option>";
      });
      html += "</optgroup>";
    });
    dom.reportTemplate.innerHTML = html;
  }

  /**
   * Insert a template into the draft.
   *
   * Inserting never finalises and never silently overwrites: anything
   * already written is confirmed first, and the template's attribution is
   * recorded so the exported report carries it.
   */
  function insertTemplate(keyName) {
    var tpl = TPL.get(keyName);
    if (!tpl) {
      if (keyName) showToast("No template by that name.", true);
      return false;
    }
    if (!state.reportStudyUid) {
      showToast("Open a study first — a report belongs to a study, so there is " +
        "nowhere to put a template yet.", true);
      return false;
    }
    if (state.report.status === "final") {
      showToast("This report is signed. Press Amend report to change it.", true);
      return false;
    }
    readReportFields();

    var targets = ["technique", "comparison", "findings", "impression"];
    var filled = targets.filter(function (k) { return (state.report[k] || "").trim(); });
    if (filled.length &&
        !confirm("Replace the current technique, comparison, findings and impression?")) {
      return false;
    }
    targets.forEach(function (k) { state.report[k] = tpl[k] || ""; });

    var credit = TPL.credit(tpl);
    if (credit && state.report.credits.indexOf(credit) < 0) state.report.credits.push(credit);

    // Push state into the textareas before saving: flushReport() reads the
    // fields back, so saving first would write the stale values over the
    // template that was just inserted.
    renderReport();
    flushReport();
    renderReportStatusOnly();
    var open = TPL.placeholders(state.report, REPORT.SECTIONS).length;
    showToast(open
      ? tpl.label + " inserted — " + open + " placeholder" + (open === 1 ? "" : "s") + " to fill."
      : tpl.label + " inserted.");
    return true;
  }

  /**
   * Show what is still unfilled, and who wrote the wording.
   *
   * A template's value is that it is fast; its risk is that it reads as a
   * finished report while still holding the author's brackets. Counting them
   * where the reader is typing is the cheapest place to catch that.
   */
  function renderPlaceholderWarning() {
    if (!dom.placeholderWarn) return;
    var data = state.report || REPORT.empty();
    var open = TPL.placeholders(data, REPORT.SECTIONS);
    if (!open.length || !state.reportStudyUid) {
      dom.placeholderWarn.hidden = true;
    } else {
      var shown = open.slice(0, 8);
      dom.placeholderWarn.hidden = false;
      dom.placeholderWarn.innerHTML =
        "<strong>" + open.length + " placeholder" + (open.length === 1 ? "" : "s") +
        " still to fill.</strong><ul>" +
        shown.map(function (h) {
          return "<li>" + escapeHtml(h.section) + ": <code>" + escapeHtml(h.text) + "</code></li>";
        }).join("") +
        (open.length > shown.length ? "<li>… and " + (open.length - shown.length) + " more</li>" : "") +
        "</ul>";
    }
    if (dom.templateCredit) {
      dom.templateCredit.textContent = (data.credits || []).join("  ·  ");
    }
  }

  /** How many placeholders remain; used by the finalise guard. */
  function openPlaceholders() {
    return TPL.placeholders(state.report || REPORT.empty(), REPORT.SECTIONS);
  }

  /**
   * The report as the PDF writer wants it.
   *
   * Everything here is already assembled for the text export; the PDF is a
   * second rendering of the same record, not a second source of truth for
   * it. The paper size comes from the locale module's default rather than
   * from a hardcoded A4, so a reader on Letter gets Letter.
   */
  function reportPdfDoc() {
    readReportFields();
    var data = state.report || REPORT.empty();
    return {
      pageSize: LOC.DEFAULT_PAPER,
      title: "Radiology report",
      header: reportHeaderRows(),
      sections: REPORT.SECTIONS.map(function (sec) {
        return { heading: sec.label, body: data[sec.key] || "" };
      }),
      images: data.keyImages || [],
      placeholders: openPlaceholders(),
      status: {
        label: REPORT.statusLabel(data),
        signed: REPORT.isSigned(data) && data.status === "final",
        signedBy: data.signedBy,
        signedAt: data.signedAt,
        updated: data.updated,
        revisions: data.revisions || [],
      },
      credits: data.credits || [],
    };
  }

  function reportText() {
    readReportFields();
    return REPORT.format(reportHeaderRows(), state.report || REPORT.empty(),
      { build: BUILD });
  }

  function setReportPanel(open) {
    dom.reportPanel.classList.toggle("collapsed", !open);
    dom.reportToggleBtn.classList.toggle("active", open);
    requestAnimationFrame(renderAll);
  }

  /* ---------------------------------------------------------------------
   * Events
   * ------------------------------------------------------------------- */
  function wireEvents() {
    // The empty viewport leads with the action rather than describing it: a
    // blank grid with an instruction in it is a dead end on a first run.
    dom.emptyFolderBtn.addEventListener("click", function () { dom.folderInput.click(); });
    dom.emptyFilesBtn.addEventListener("click", function () { dom.fileInput.click(); });

    dom.fileInput.addEventListener("change", function (e) {
      loadFiles(e.target.files);
      e.target.value = "";
    });
    dom.folderInput.addEventListener("change", function (e) {
      loadFiles(e.target.files);
      e.target.value = "";
    });

    wireMenu(dom.openBtn, dom.openMenu, "open", function (what) {
      if (what === "files") dom.fileInput.click();
      else if (what === "folder") dom.folderInput.click();
      else if (what === "clear") clearLoadedSeries();
    });

    function clearLoadedSeries() {
      if (!state.seriesOrder.length) return showToast("Nothing is loaded.", true);
      if (!confirm("Clear all loaded series?")) return;
      state.seriesOrder = [];
      state.seriesMap = dict();
      state.currentSeriesUID = null;
      state.volume = null;
      state.index = { axial: 0, coronal: 0, sagittal: 0 };
      state.measurements = [];
      state.pendingMeasure = null;
      state.selectedMeasurement = null;
      // Saved measurements are not deleted here — clearing the viewer is not
      // the same as discarding a reader's work — but they must be allowed to
      // load again when the series is reopened.
      state.measureLoaded = dict();
      state.measureStoredUids = [];
      forgetMeasureHistory();
      // Clearing cleared the series list and left the reconstructed volumes
      // behind it in the cache — up to three studies' worth of voxels for a
      // patient who is no longer loaded, and a volume that would be reused
      // if the same series were opened again rather than rebuilt from the
      // files actually chosen. Everything keyed by a series UID goes
      // together, and the panes let go of their bindings here rather than
      // relying on the next render to notice the series has gone.
      state.volumes = dict();
      state.seriesIndex = dict();
      volumeOrder = [];
      state.cells.forEach(function (cell) {
        cell.seriesUid = null;
        cell.pinned = false;
        cell.offset = 0;
        cell.shutter = null;
        // A per-pane window is deliberately per-pane, but it belongs to the
        // study it was chosen for. Left in place, a cleared viewer loading
        // an abdomen CT rendered one pane at the lung window it had been
        // given for the last patient: a near-black image with nothing
        // soft-tissue visible in it.
        cell.wl = null;
      });
      planeCache = dict(); planeCacheKeys = [];
      vrDirty = true;
      if (renderer) renderer.dispose();
      resetView();
      renderSeriesList();
      renderMeasurementList();
      syncSliders();
      updateVolumeInfo();
      updateObliqueInfo();
      renderAll();
      setStatus("Ready");
    }

    dom.layoutBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (dom.layoutMenu.hidden) openMenuUnder(dom.layoutMenu, dom.layoutBtn);
      else dom.layoutMenu.hidden = true;
    });
    dom.layoutMenu.addEventListener("click", function (e) {
      var pick = e.target.closest("[data-layout]");
      if (pick) { setLayout(pick.dataset.layout); dom.layoutMenu.hidden = true; return; }
      var fill = e.target.closest("[data-fill]");
      if (fill && !fill.disabled) { setPlaneFill(fill.dataset.fill); dom.layoutMenu.hidden = true; }
    });

    wireMenu(dom.windowBtn, dom.windowMenu, "window", function (what) {
      if (what === "invert") {
        state.invert = !state.invert;
        renderAll();
      } else if (what === "reset") {
        resetWindowToStudy();
      } else if (what.indexOf("map:") === 0) {
        setColourMap(what.slice(4));
      } else if (what.indexOf("filter:") === 0) {
        setDisplayFilter(what.slice(7));
      } else {
        applyPreset(what);
      }
      syncWindowControls();
    });



    // One press takes the most recent prior; the menu is for choosing
    // another, and for saying why there is nothing to compare with.
    dom.compareBtn.addEventListener("click", function () { compareWithPrior(null); });
    dom.compareBtn.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      e.stopPropagation();
      syncCompareMenu();
      if (dom.compareMenu.hidden) openMenuUnder(dom.compareMenu, dom.compareBtn);
      else dom.compareMenu.hidden = true;
    });
    dom.compareMenu.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-prior]");
      if (!btn) return;
      compareWithPrior(btn.dataset.prior);
      dom.compareMenu.hidden = true;
    });

    wireMenu(dom.stackBtn, dom.stackMenu, "step", function (step) {
      setStackStep(parseInt(step, 10) || 0);
    });

    // Axial / coronal / sagittal as their own buttons: choosing which plane
    // fills the grid is a thing you do while reading, not a setting you go
    // looking for in a menu.
    dom.planeSeg.addEventListener("click", function (e) {
      var btn = e.target.closest(".seg-btn");
      if (btn && !btn.disabled) setPlaneFill(btn.dataset.fill);
    });

    if (dom.obliqueReset) {
      dom.obliqueReset.addEventListener("click", resetOblique);
    }

    dom.sculptRadius.addEventListener("input", function (e) {
      state.sculptRadius = parseFloat(e.target.value) || 8;
      dom.sculptRadiusValue.textContent = state.sculptRadius + " mm";
    });
    byId("sculptUndoBtn").addEventListener("click", undoSculpt);
    byId("sculptClearBtn").addEventListener("click", clearSculpt);

    dom.cineBtn.addEventListener("click", function () { setCine(!state.cine.playing); });
    dom.cineSpeed.addEventListener("change", function (e) {
      state.cine.fps = parseInt(e.target.value, 10) || 12;
      if (state.cine.playing) setCine(true);          // restart at the new rate
    });
    dom.cineDirBtn.addEventListener("click", function () {
      state.cine.reverse = !state.cine.reverse;
      dom.cineDirBtn.classList.toggle("active", state.cine.reverse);
    });
    dom.cineLoopBtn.addEventListener("click", function () {
      state.cine.loop = !state.cine.loop;
      dom.cineLoopBtn.classList.toggle("active", state.cine.loop);
    });

    wireMenu(dom.linkBtn, dom.syncMenu, "sync", function (what) {
      if (what === "position") {
        state.link = !state.link;
        if (state.link) linkOthersTo(state.currentSeriesUID, state.index.axial);
        showToast(state.link
          ? "Linked: panes on other series follow by patient position."
          : "Unlinked: each series scrolls on its own.");
      } else if (what === "zoom") {
        state.linkZoom = !state.linkZoom;
        if (state.linkZoom) applyLinkedView(state.activeCell);
        showToast(state.linkZoom
          ? "Linked: zoom and pan are shared across panes."
          : "Unlinked: each pane keeps its own zoom and pan.");
      } else {
        state.linkWindow = !state.linkWindow;
        showToast(state.linkWindow
          ? "Linked: every pane uses the toolbar's window."
          : "Unlinked: a pane on another series uses that series' own window.");
      }
      syncSyncMenu();
      renderAll();
      syncSliders();
    }, { keepOpen: true, onOpen: syncSyncMenu });

    // The + is a tool, not a visibility switch: pressing it arms dragging
    // the crosshair. Whether the lines are drawn at all is a display
    // preference, and lives with the other display toggles under More.
    dom.crosshairBtn.addEventListener("click", function () {
      setTool(state.tool === "crosshair" ? MEAS.TOOLS.none : "crosshair");
    });

    // Zoom, pan and scroll arm the same way: pressing the live one puts you
    // back in Navigate, so there is always a way out that is not hunting for
    // the ✥ button.
    Object.keys(dom.viewToolBtns).forEach(function (key) {
      dom.viewToolBtns[key].addEventListener("click", function () { toggleViewTool(key); });
    });

    // Rotate / flip act on the active pane, keeping each pane's display
    // state independent as the plan calls for.
    dom.orientBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (dom.orientMenu.hidden) openMenuUnder(dom.orientMenu, dom.orientBtn);
      else dom.orientMenu.hidden = true;
    });
    dom.orientMenu.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-orient]");
      if (!btn) return;
      applyOrient(btn.dataset.orient);
      if (btn.dataset.orient !== "free") dom.orientMenu.hidden = true;
    });

    dom.focusBtn.addEventListener("click", function () { setFocusPick(!state.focusPick); });
    dom.focusPickBtn.addEventListener("click", function () { setFocusPick(!state.focusPick); });
    dom.focusGoBtn.addEventListener("click", function () {
      if (!goToFocus(true)) showToast("No focus point yet — turn on 🎯 and click one.", true);
    });
    dom.focusClearBtn.addEventListener("click", clearFocus);

    dom.navBtn.addEventListener("click", function () { setTool(MEAS.TOOLS.none); });
    wireMenu(dom.toolMoreBtn, dom.toolMenu, "tool", setTool, { onOpen: syncUndoControls });

    // Undo and redo sit in the Measure menu as well as the Tools panel: the
    // menu is where the tool that made the mistake was chosen.
    dom.toolMenu.addEventListener("click", function (e) {
      var item = e.target.closest("[data-edit]");
      if (!item || item.disabled) return;
      dom.toolMenu.hidden = true;
      if (item.dataset.edit === "undo") undoMeasurement(); else redoMeasurement();
    });
    dom.scoutCanvas.addEventListener("click", scoutClick);

    dom.toolsAllBtn.addEventListener("click", function () {
      state.toolsShowAll = !state.toolsShowAll;
      syncToolsPanel();
    });

    dom.helpCloseBtn.addEventListener("click", function () {
      if (aboutIsUp) { markAboutSeen(); aboutIsUp = false; }
      closeShortcutHelp();
    });
    dom.helpModal.addEventListener("click", function (e) {
      // Clicking the dimmed area outside the panel dismisses it.
      if (e.target === dom.helpModal) closeShortcutHelp();
    });

    dom.undoMeasureBtn.addEventListener("click", undoMeasurement);
    dom.redoMeasureBtn.addEventListener("click", redoMeasurement);

    dom.clearMeasureBtn.addEventListener("click", clearMeasurements);

    // Hiding is deliberately not deleting: the checklist asks for the two to
    // be separate actions, and a reader who hides an ROI to look underneath
    // should not lose it.
    // One press saves the active pane — the common case when something on
    // screen is worth keeping. The variants live under More, so the
    // screenshot stays a single button on the bar.
    dom.shotBtn.addEventListener("click", function () { captureScreenshot("pane"); });

    wireMenu(dom.moreBtn, dom.moreMenu, "more", function (what) {
      if (what === "shotPane") {
        saveScreenshot("pane");
      } else if (what === "shotGrid") {
        saveScreenshot("grid");
      } else if (what === "shotShare") {
        shareScreenshot("pane");
      } else if (what === "shotShareGrid") {
        shareScreenshot("grid");
      } else if (what === "shotAs") {
        saveScreenshot("pane", true);
      } else if (what === "copyPane") {
        copyScreenshot("pane");
      } else if (what === "shotReport") {
        captureKeyImage();
      } else if (what === "shotIdentity") {
        state.screenshotIdentity = !state.screenshotIdentity;
        showToast(state.screenshotIdentity
          ? "Screenshots will carry the patient banner."
          : "Screenshots will not carry patient details.");
      } else if (what === "zoomFit") {
        zoomToFit(state.activeCell);
      } else if (what === "zoomOne") {
        zoomOneToOne(state.activeCell);
      } else if (what === "magnify") {
        toggleViewTool("magnify");
      } else if (what === "shutter") {
        toggleViewTool("shutter");
      } else if (what === "crosshairShow") {
        state.crosshair = !state.crosshair;
        if (!state.crosshair && state.tool === "crosshair") setTool(MEAS.TOOLS.none);
        renderAll();
      } else if (what === "hu") {
        state.huProbe = !state.huProbe;
        if (!state.huProbe) dom.huReadout.textContent = "";
      } else if (what === "markers") {
        state.showAnnotations = !state.showAnnotations;
        renderAllOverlays();
      } else if (what === "focusGo") {
        if (!goToFocus(true)) showToast("No focus point yet — press 🎯, then click one.", true);
      } else if (what === "focusClear") {
        clearFocus();
      } else if (what === "segment") {
        showToolsContext("threed");
      } else if (what === "study") {
        showToolsContext("info");
        // Both live in the same panel, and the tag browser is long enough to
        // push the summary off screen. Name the route to each.
        if (dom.studyInfo) dom.studyInfo.scrollIntoView({ block: "nearest" });
      } else if (what === "tags") {
        showToolsContext("info");
      } else if (what === "shortcuts") {
        openShortcutHelp();
      } else if (what === "about") {
        openAbout();
      }
      syncMoreMenu();
    }, { onOpen: syncMoreMenu });

    dom.annotOk.addEventListener("click", function () { commitText(true); });
    dom.annotCancel.addEventListener("click", function () { commitText(false); });
    dom.annotField.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); commitText(true); }
      else if (e.key === "Escape") { e.preventDefault(); commitText(false); }
      e.stopPropagation();
    });

    if (dom.lesionList) {
      dom.lesionList.addEventListener("click", function (e) {
        var ren = e.target.closest("[data-lesion-rename]");
        if (ren) {
          var id = parseInt(ren.dataset.lesionRename, 10);
          var was = TRACK.lesionById(state.lesions, id);
          var name = window.prompt("Rename this lesion", was ? was.name : "");
          if (name === null) return;
          var r = TRACK.renameLesion(state.lesions, id, name);
          if (!r.ok) return showToast(r.why, true);
          state.lesions = r.lesions;
          flushLesions();
          renderLesions();
          return;
        }
        var del = e.target.closest("[data-lesion-del]");
        if (del) {
          var did = parseInt(del.dataset.lesionDel, 10);
          var gone = TRACK.lesionById(state.lesions, did);
          if (!gone) return;
          if (!confirm("Stop following \"" + gone.name + "\"? Its observations go " +
                       "with it; the measurements themselves stay.")) return;
          var d = TRACK.deleteLesion(state.lesions, did);
          if (!d.ok) return showToast(d.why, true);
          state.lesions = d.lesions;
          flushLesions();
          renderLesions();
        }
      });
    }
    var lesionAdd = byId("lesionAddBtn");
    if (lesionAdd) {
      lesionAdd.addEventListener("click", function () {
        if (!state.lesionPatientKey) {
          return showToast("Open a study first — a lesion belongs to a patient.", true);
        }
        var name = window.prompt("Name this lesion", "");
        if (name === null) return;
        var r = TRACK.addLesion(state.lesions, name);
        if (!r.ok) return showToast(r.why, true);
        state.lesions = r.lesions;
        flushLesions();
        renderLesions();
        showToast("Now press ＋ on a measurement to add it to \"" + r.lesion.name + "\".");
      });
    }
    var lesionInsert = byId("lesionInsertBtn");
    if (lesionInsert) {
      lesionInsert.addEventListener("click", function () {
        if (!state.reportStudyUid) return showToast("Open a study first.", true);
        if (!state.lesions.length) return showToast("No lesion is being followed.", true);
        if (REPORT.isLocked(state.report)) {
          return showToast("This report is signed. Press Amend report to change it.", true);
        }
        readReportFields();
        var table = TRACK.format(reportHeaderRows(), state.lesions);
        state.report.findings = (state.report.findings || "").replace(/\s*$/, "") +
          (state.report.findings ? "\n\n" : "") + table;
        flushReport();
        renderReport();
        showToast("Growth table appended to Findings.");
      });
    }

    dom.measureList.addEventListener("click", function (e) {
      var del = e.target.closest("[data-del]");
      if (del) { deleteMeasurement(parseInt(del.dataset.del, 10)); return; }
      var eye = e.target.closest("[data-eye]");
      if (eye) { toggleMeasurementHidden(parseInt(eye.dataset.eye, 10)); return; }
      var track = e.target.closest("[data-track]");
      if (track) { trackMeasurement(parseInt(track.dataset.track, 10)); return; }
      var row = e.target.closest(".measure-row");
      if (!row) return;
      var rid = parseInt(row.dataset.id, 10);
      var m = state.measurements.filter(function (x) { return x.id === rid; })[0];
      if (!m) return;
      state.selectedMeasurement = rid;
      // Jump to the slice the measurement was made on.
      // Oblique measurements carry a composite key, not a slice number.
      if (typeof m.sliceIndex === "number") setPlaneIndex(m.plane, m.sliceIndex);
      renderMeasurementList();
      renderAllOverlays();
      if (e.detail > 1 && MEAS.isAnnotation(m.tool)) { state.measureCell = state.activeCell; promptForText(m); }
    });

    dom.reportToggleBtn.addEventListener("click", function () {
      setReportPanel(dom.reportPanel.classList.contains("collapsed"));
    });

    var saveSoon = debounce(function () {
      flushReport();
      renderReportStatusOnly();
    }, 600);
    REPORT.SECTIONS.forEach(function (sec) {
      var el = dom.reportFields[sec.key];
      if (!el) return;
      el.addEventListener("input", saveSoon);
      el.addEventListener("input", function () {
        readReportFields();
        renderPlaceholderWarning();
        // The advisor reads the report, so it has to be refreshed here too.
        // Left out, it went on saying "Findings are empty" while they were
        // being typed — a checklist that lags is one a reader stops reading.
        renderAdvice();
      });
    });

    buildTemplatePicker();
    dom.reportTemplate.addEventListener("change", function (e) {
      insertTemplate(e.target.value);
      e.target.value = "";
    });

    // Sculpt is armed from the Segmentation section now, not the Measure menu:
    // it edits a derived volume rather than measuring anything.
    byId("sculptBtn").addEventListener("click", function () {
      setTool(state.tool === "sculpt" ? MEAS.TOOLS.none : "sculpt");
    });

    byId("reportGrabBtn").addEventListener("click", captureKeyImage);
    byId("reportMeasureBtn").addEventListener("click", insertMeasurements);

    dom.reportKeyList.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-key]");
      if (!btn || !state.report) return;
      /*
       * Capture guards on this and the remove path did not, so an issued
       * report's evidence could be deleted with one click while it still read
       * "Final · v1" with no revision. The images are what the wording rests
       * on; removing one is a change to the document.
       */
      if (REPORT.isLocked(state.report)) {
        return showToast("This report is signed. Press Amend report to remove " +
          "a key image.", true);
      }
      state.report.keyImages.splice(parseInt(btn.dataset.key, 10), 1);
      flushReport();
      renderReport();
    });

    byId("reportCopyBtn").addEventListener("click", function () {
      var text = reportText();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
          function () { showToast("Report copied."); },
          function () { showToast("Could not reach the clipboard.", true); }
        );
      } else {
        showToast("Clipboard unavailable in this browser.", true);
      }
    });

    byId("reportPdfBtn").addEventListener("click", function () {
      if (!state.reportStudyUid) return showToast("Open a study first.", true);
      var prows = reportHeaderRows();
      var pwho = (prows[1] && prows[1][1]) || "study";
      var pname = "report-" + String(pwho).replace(/[^\w-]+/g, "_").slice(0, 40) + "-" +
        new Date().toISOString().slice(0, 10) + ".pdf";
      var bytes;
      try {
        bytes = PDF.build(reportPdfDoc());
      } catch (err) {
        return showToast("Could not build the PDF: " + errorText(err), true);
      }
      var purl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      var pa = document.createElement("a");
      pa.href = purl; pa.download = pname;
      document.body.appendChild(pa); pa.click(); document.body.removeChild(pa);
      setTimeout(function () { URL.revokeObjectURL(purl); }, 2000);
      showToast("Saved " + pname);
    });

    byId("reportDownloadBtn").addEventListener("click", function () {
      if (!state.reportStudyUid) return showToast("Open a study first.", true);
      var rows = reportHeaderRows();
      var who = (rows[1] && rows[1][1]) || "study";
      var name = "report-" + String(who).replace(/[^\w-]+/g, "_").slice(0, 40) + "-" +
        new Date().toISOString().slice(0, 10) + ".txt";
      var blob = new Blob([reportText()], { type: "text/plain;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      showToast("Saved " + name);
    });

    dom.reportFinalBtn = byId("reportFinalBtn");
    dom.reportFinalBtn.addEventListener("click", signOrAmend);
    dom.reportDiscardBtn = byId("reportDiscardBtn");
    if (dom.reportDiscardBtn) {
      dom.reportDiscardBtn.addEventListener("click", discardAmendment);
    }
    if (dom.reportSigner) {
      // Remembered as it is typed, so the name survives a reload even if the
      // report is never signed.
      dom.reportSigner.addEventListener("input", function () {
        rememberSigner((dom.reportSigner.value || "").trim());
      });
    }
    if (dom.reportVersions) {
      dom.reportVersions.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-rev]");
        if (btn) showRevision(Number(btn.dataset.rev));
      });
    }

    byId("reportClearBtn").addEventListener("click", function () {
      if (!state.reportStudyUid) return;
      if (!confirm("Delete this study's report draft from this browser?")) return;
      REPORT.remove(state.reportStudyUid);
      state.report = REPORT.empty();
      renderReport();
      showToast("Draft deleted.");
    });

    // A reload mid-dictation must not lose the last few words.
    window.addEventListener("beforeunload", flushReport);

    // debounce() does not forward arguments, so read the input directly.
    dom.seriesFilter.addEventListener("input", debounce(function () {
      state.seriesFilter = dom.seriesFilter.value;
      // Rebuild from scratch: nodes are cached by series, and filtering
      // changes which ones belong in the list at all.
      seriesNodes = dict();
      dom.seriesList.innerHTML = "";
      renderSeriesList();
    }, 150));

    dom.tagSearch.addEventListener("input", debounce(updateMetadata, 120));



    dom.resetBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (dom.resetMenu.hidden) openMenuUnder(dom.resetMenu, dom.resetBtn);
      else dom.resetMenu.hidden = true;
    });
    window.addEventListener("resize", closeMenus);
    dom.resetMenu.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-reset]");
      if (!btn) return;
      dom.resetMenu.hidden = true;
      applyReset(btn.dataset.reset);
    });
    document.addEventListener("click", function (e) {
      if (dom.resetMenu.hidden && dom.orientMenu.hidden) return;
      if (!e.target.closest(".menu-wrap") && !e.target.closest(".menu")) closeMenus();
    });

    dom.seriesToggleBtn.addEventListener("click", function () {
      dom.seriesPanel.classList.toggle("collapsed");
      dom.seriesToggleBtn.classList.toggle("active", !dom.seriesPanel.classList.contains("collapsed"));
      requestAnimationFrame(renderAll);
    });
    dom.panelToggleBtn.addEventListener("click", function () {
      dom.toolsPanel.classList.toggle("collapsed");
      dom.panelToggleBtn.classList.toggle("active", !dom.toolsPanel.classList.contains("collapsed"));
      requestAnimationFrame(renderAll);
    });

    dom.windowWidthInput.addEventListener("change", function (e) {
      var v = parseFloat(e.target.value);
      if (isFinite(v) && v > 0) { state.windowWidth = v; syncWindowControls(); renderAll(); }
    });
    dom.windowCenterInput.addEventListener("change", function (e) {
      var v = parseFloat(e.target.value);
      if (isFinite(v)) { state.windowCenter = v; syncWindowControls(); renderAll(); }
    });

    dom.thicknessRange.addEventListener("input", function (e) {
      state.thicknessMm = parseFloat(e.target.value) || 0;
      // "Single slice" rather than "Thin": thin is a judgement about the
      // scanner's slice thickness, which this slider does not touch.
      dom.thicknessValue.textContent = state.thicknessMm
        ? fmt(state.thicknessMm) + " mm" : "Single slice";
      renderAll();
    });
    dom.projectionMode.addEventListener("change", function (e) {
      state.projectionMode = e.target.value;
      renderAll();
    });

    dom.boneCutToggle.addEventListener("change", function (e) {
      state.boneCut = e.target.checked;
      if (state.boneCut && state.volume && !state.volume.boneMask) {
        setBusy(true, "Segmenting bone…");
        afterPaint(function () {
          recomputeBoneMask();
          setBusy(false);
          renderAll();
          updateBoneStatus();
        });
        return;
      }
      planeCache = dict(); planeCacheKeys = [];
      vrDirty = true;
      renderAll();
      updateBoneStatus();
    });

    dom.boneThreshold.addEventListener("input", function (e) {
      state.boneThreshold = parseInt(e.target.value, 10);
      dom.boneThresholdValue.textContent = state.boneThreshold;
    });
    dom.boneThreshold.addEventListener("change", function () {
      if (!state.boneCut || !state.volume) return;
      setBusy(true, "Re-segmenting bone…");
      afterPaint(function () {
        recomputeBoneMask();
        setBusy(false);
        renderAll();
        updateBoneStatus();
      });
    });

    dom.vrMode.addEventListener("change", function (e) {
      state.vrMode = e.target.value;
      renderVR();
    });
    dom.vrPreset.addEventListener("change", function (e) {
      state.vrPreset = e.target.value;
      if (renderer) {
        var rr = vrRange();
        renderer.setTransferFunction(state.vrPreset, rr[0], rr[1]);
      }
      renderVR();
    });
    dom.vrOpacity.addEventListener("input", function (e) {
      state.vrOpacity = parseFloat(e.target.value);
      renderVR();
    });

    for (var cx = 0; cx < 3; cx++) {
      wireCropSlider(dom.cropLo[cx], cx, "lo");
      wireCropSlider(dom.cropHi[cx], cx, "hi");
    }
    dom.vrCropReset.addEventListener("click", function () {
      if (!cropIsActive()) return;
      resetCrop();
      renderVR();
      showToast("Crop reset — the whole volume is back.");
    });

    window.addEventListener("resize", debounce(function () { renderAll(); }, 120));
    document.addEventListener("keydown", onKeyDown);
    wireDragAndDrop();
  }

  function wireCell(i, rec) {
    var cell = state.cells[i];

    wireSeriesDrop(i, rec);

    rec.planeSel.addEventListener("change", function (e) {
      setCellPlane(i, e.target.value);
    });
    rec.planeSel.addEventListener("mousedown", function (e) { e.stopPropagation(); });

    if (rec.seriesSel) {
      rec.seriesSel.addEventListener("change", function (e) {
        setCellSeries(i, e.target.value);
      });
      rec.seriesSel.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    }

    if (rec.wlSel) {
      rec.wlSel.addEventListener("change", function (e) {
        var key = e.target.value;
        var preset = PRESETS[key];
        cell.wl = preset ? { ww: preset.ww, wc: preset.wc, preset: key } : null;
        renderCell(i);
      });
      rec.wlSel.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    }

    if (rec.linkBtn) {
      rec.linkBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        // Pinning holds the slice the pane is already on; unpinning rejoins
        // the stack at whatever offset keeps it where it is.
        var at = cellIndex(cell);
        cell.pinned = !cell.pinned;
        if (cell.pinned) cell.index = at;
        else cell.offset = at - state.index[cell.plane];
        syncCellControls();
        renderCell(i);
      });
      rec.linkBtn.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    }

    if (rec.slider) {
      rec.slider.addEventListener("input", function (e) {
        setCellIndex(i, parseInt(e.target.value, 10));
      });
      rec.slider.addEventListener("mousedown", function (e) { e.stopPropagation(); });
    }

    rec.root.addEventListener("mousedown", function (e) {
      if (e.target === rec.slider || rec.bar.contains(e.target)) return;
      setActiveCell(i);
      e.preventDefault();

      if (cell.plane === "vr") {
        state.drag = { cell: i, mode: "orbit", x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button === 0 && e.altKey) {
        var a0 = obliqueAngleAt(i, e.clientX, e.clientY);
        if (a0 !== null) state.drag = { cell: i, mode: "oblique", angle: a0 };
        return;
      }
      if (e.button === 0 && state.freeRotate) {
        var r0 = screenAngleAt(i, e.clientX, e.clientY);
        if (r0 !== null) {
          state.drag = { cell: i, mode: "spin", angle: r0, rotation: cell.view.rotation || 0 };
        }
        return;
      }
      // Shift starts a crosshair drag from wherever it is pressed; without
      // it, the crosshair still has to be grabbed, so a plain click keeps
      // meaning window/level.
      if (e.button === 0 && e.shiftKey) {
        state.drag = { cell: i, mode: "crosshair" };
        crosshairFromPoint(i, e.clientX, e.clientY);
        return;
      }
      // Ctrl/Cmd pans, for a trackpad with no middle button. Like Alt and
      // Shift above, the modifier wins over whatever is under the cursor
      // and whatever tool is armed: a held modifier is an explicit
      // instruction, and having it silently grab the crosshair instead
      // would make it useless exactly where it is needed.
      if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
        state.drag = {
          cell: i, mode: "pan", x: e.clientX, y: e.clientY,
          panX: cell.view.panX, panY: cell.view.panY,
        };
        return;
      }
      // With zoom, pan or scroll armed, a plain left-drag does that one
      // thing. Everything is seeded from mousedown rather than accumulated
      // per event, so a long drag cannot drift away from the cursor.
      if (e.button === 0 && isViewTool(state.tool)) {
        state.drag = {
          cell: i, mode: state.tool,
          x: e.clientX, y: e.clientY,
          panX: cell.view.panX, panY: cell.view.panY,
          zoom: cell.view.zoom,
          index: cellIndex(cell),
          step: 0,
          // Where the press landed on the anatomy, for the tools that
          // define a region rather than a movement.
          p0: eventToCell(i, e.clientX, e.clientY),
          moved: false,
        };
        // The loupe opens on press rather than on the first movement: a
        // press with no drag is how you look at one spot.
        if (state.tool === "magnify") moveLoupe(i, e.clientX, e.clientY);
        return;
      }
      // With the crosshair tool armed, dragging anywhere in the pane moves
      // it — which is the whole point: put the + on the finding and every
      // section on screen is showing that finding.
      if (e.button === 0 && state.tool === "crosshair") {
        state.drag = { cell: i, mode: "crosshair" };
        crosshairFromPoint(i, e.clientX, e.clientY);
        return;
      }
      if (e.button === 0 && state.tool === MEAS.TOOLS.none && !state.focusPick &&
          !hitTestMeasurement(i, e.clientX, e.clientY) &&
          hitTestCrosshair(i, e.clientX, e.clientY)) {
        state.drag = { cell: i, mode: "crosshair" };
        crosshairFromPoint(i, e.clientX, e.clientY);
        return;
      }
      // Focus is an explicit mode, so while it is on a plain click means
      // "show me this point everywhere" and nothing else.
      if (e.button === 0 && state.focusPick) {
        focusFromPoint(i, e.clientX, e.clientY);
        return;
      }
      if (e.button === 0 && state.tool === "sculpt") {
        var stroke = [];
        state.drag = { cell: i, mode: "sculpt", stroke: stroke, volume: cellVolume(cell) };
        sculptAt(i, e.clientX, e.clientY, stroke);
        renderAll();
        return;
      }
      // hitTestMeasurement() returns nothing unless Navigate is active, so a
      // drawing tool always draws: the alternative — grabbing handles
      // whatever tool is selected — makes it impossible to place a new ROI
      // whose corner lands near an existing one's handle, and turns the
      // click that was meant to place a point into a silent drag of someone
      // else's measurement.
      if (e.button === 0) {
        var hit = hitTestMeasurement(i, e.clientX, e.clientY);
        if (hit) {
          state.selectedMeasurement = hit.m.id;
          renderMeasurementList();
          var at0 = eventToCell(i, e.clientX, e.clientY);
          state.drag = {
            cell: i, mode: "measure", m: hit.m,
            vertex: hit.vertex, move: !!hit.move,
            last: at0 ? { x: at0.x, y: at0.y } : { x: 0, y: 0 },
            // The list as it was before the grab. A grab that turns out to
            // be a plain click leaves it untouched, and records no step.
            snap: snapshotMeasurements(),
          };
          renderAllOverlays();
          return;
        }
      }
      if (e.button === 0 && MEAS.isTrace(state.tool)) {
        var p0 = eventToCell(i, e.clientX, e.clientY);
        if (!p0) return;
        state.measureCell = i;
        state.pendingMeasure = MEAS.createMeasurement(
          state.tool, rec.geom.plane, sliceKeyFor(rec.geom.plane, rec.geom.index),
          [p0], { seriesUid: rec.geom.uid });
        state.drag = { cell: i, mode: "trace" };
        renderAllOverlays();
        return;
      }
      if (e.button === 0 && state.tool !== MEAS.TOOLS.none) {
        measureClick(i, e.clientX, e.clientY);
        return;
      }
      // The default button map, which holds whatever tool is armed:
      //   left   window/level (or the armed tool, handled above)
      //   middle pan
      //   right  zoom
      // Ctrl/Cmd with the left button pans, for a trackpad with one button.
      var win = cellWindow(cell);
      var mode = e.button === 1 ? "pan"
        : e.button === 2 ? "zoom"
        : (e.ctrlKey || e.metaKey) ? "pan"
        : "wl";
      state.drag = {
        cell: i,
        mode: mode,
        x: e.clientX, y: e.clientY,
        ww: win.ww, wc: win.wc,
        panX: cell.view.panX, panY: cell.view.panY,
        zoom: cell.view.zoom,
        index: cellIndex(cell),
        step: 0,
      };
    });

    rec.root.addEventListener("contextmenu", function (e) { e.preventDefault(); });

    rec.root.addEventListener("wheel", function (e) {
      e.preventDefault();
      setActiveCell(i);
      if (cell.plane === "vr") {
        if (!renderer) return;
        renderer.zoom(e.deltaY > 0 ? 1.1 : 1 / 1.1);
        renderVR();
        return;
      }
      if (!state.volume) return;
      if (e.shiftKey) {
        var view = cell.view;
        view.zoom = Math.max(MIN_ZOOM,
          Math.min(MAX_ZOOM, view.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
        if (state.linkZoom) { applyLinkedView(i); renderAll(); }
        else renderCell(i);
      } else {
        setCellIndex(i, cellIndex(cell) + (e.deltaY > 0 ? 1 : -1));
      }
    }, { passive: false });

    // Double-click expands a pane to fill the grid, and back again.
    rec.root.addEventListener("dblclick", function (e) {
      if (rec.bar.contains(e.target)) return;
      // A double-click closes a polygon or polyline; it must not also blow
      // the pane up to full screen underneath it.
      if (state.pendingMeasure && MEAS.isVariable(state.pendingMeasure.tool)) {
        finishPending();
        return;
      }
      if (state.layout === "axial" || state.layout === "vr") {
        setLayout(lastGridLayout);
      } else {
        lastGridLayout = state.layout;
        expandCell(i);
      }
    });
  }

  /**
   * Expand the active pane, or put the grid back.
   *
   * The same thing a double-click does, so it goes through the same two
   * functions rather than a second copy that could drift from them.
   */
  function toggleMaximise() {
    if (state.layout === "axial" || state.layout === "vr") {
      setLayout(lastGridLayout);
      return;
    }
    lastGridLayout = state.layout;
    expandCell(state.activeCell >= 0 ? state.activeCell : 0);
  }

  /**
   * Jump the active pane to a slice number.
   *
   * A plain prompt: the alternative is a modal to build and dismiss for a
   * thing that is three keystrokes and Enter.
   */
  function promptForSlice() {
    var i = state.activeCell;
    var cell = state.cells[i];
    if (!cell || cell.plane === "vr") {
      i = state.cells.findIndex(function (c) { return c.plane !== "vr"; });
      cell = state.cells[i];
    }
    var vol = cell && cellVolume(cell);
    if (!vol) return showToast("No series is open.", true);
    var count = V.planeCount(vol, cell.plane);
    var answer = window.prompt(
      "Go to " + cell.plane + " slice (1–" + count + "):", String(cellIndex(cell) + 1));
    if (answer === null) return;
    var n = parseInt(answer, 10);
    if (isNaN(n) || n < 1 || n > count) {
      return showToast("There is no slice " + answer + " in this series.", true);
    }
    setCellIndex(i, n - 1);
  }

  /** Blow one pane up to fill the window, keeping its plane. */
  function expandCell(i) {
    var cell = state.cells[i];
    var target = cell.plane === "vr" ? "vr" : "axial";
    applyLayout(target);
    if (state.cells[0]) state.cells[0].plane = cell.plane;
    syncLayoutControls();
    rebuildCells();
  }

  function setActiveCell(i) {
    state.activeCell = i;
    cellEls.forEach(function (rec, j) { rec.root.classList.toggle("active", i === j); });
  }

  /**
   * Move a pane's slice. A linked pane drives the shared cut, so every other
   * linked pane on that plane follows and the crosshair stays consistent.
   */
  function setCellIndex(i, index) {
    var cell = state.cells[i];
    var vol = cellVolume(cell);
    if (!cell || !vol || cell.plane === "vr") return;
    var count = V.planeCount(vol, cell.plane);
    if (!cell.pinned) {
      // Move the shared cut so every unpinned pane on this plane follows,
      // keeping its offset, and this pane lands where it was asked to.
      setSeriesIndex(cellSeriesUid(cell), cell.plane, index - (cell.offset || 0));
      return;
    }
    var clamped = Math.max(0, Math.min(index, count - 1));
    if (clamped === cell.index) return;
    cell.index = clamped;
    renderCell(i);
    if (cellEls[i] && cellEls[i].slider) cellEls[i].slider.value = clamped;
  }

  function onMouseMove(e) {
    updateHuReadout(e);
    updateGrabCursor(e);
    if (state.pendingMeasure && state.measureCell !== undefined) {
      measureHover(state.measureCell, e.clientX, e.clientY);
    }
    var drag = state.drag;
    if (!drag) return;
    var dx = e.clientX - drag.x;
    var dy = e.clientY - drag.y;

    if (drag.mode === "sculpt") {
      sculptAt(drag.cell, e.clientX, e.clientY, drag.stroke);
      renderAll();
      return;
    }

    if (drag.mode === "crosshair") {
      crosshairFromPoint(drag.cell, e.clientX, e.clientY);
      return;
    }

    if (drag.mode === "measure") {
      dragMeasurement(drag, e.clientX, e.clientY);
      return;
    }

    if (drag.mode === "trace") {
      // Sample the path rather than every mouse event: a traced ROI needs
      // to follow the cursor, not record a point per pixel of jitter.
      var pending = state.pendingMeasure;
      if (!pending) return;
      var pt = eventToCell(drag.cell, e.clientX, e.clientY);
      if (!pt) return;
      var last = pending.points[pending.points.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.8) {
        pending.points.push({ x: pt.x, y: pt.y });
        renderCellOverlay(drag.cell);
      }
      return;
    }

    if (drag.mode === "spin") {
      var now = screenAngleAt(drag.cell, e.clientX, e.clientY);
      if (now === null) return;
      var turned = ((now - drag.angle) * 180) / Math.PI;
      var cellS = state.cells[drag.cell];
      cellS.view.rotation = ((drag.rotation + turned) % 360 + 360) % 360;
      renderCell(drag.cell);
      return;
    }

    if (drag.mode === "oblique") {
      var a = obliqueAngleAt(drag.cell, e.clientX, e.clientY);
      if (a === null) return;
      // Incremental, so the drag can pass through any number of turns without
      // the shortest-arc wrap that an absolute angle would suffer.
      var d = a - drag.angle;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      drag.angle = a;
      rotateOblique(state.cells[drag.cell].plane, d);
      renderAll();
      return;
    }

    if (drag.mode === "orbit") {
      if (renderer) { renderer.orbit(dx, dy); renderVR(); }
      drag.x = e.clientX;
      drag.y = e.clientY;
      return;
    }

    if (drag.mode === "wl") {
      // Seeded from the window at mousedown, so the gesture never drifts.
      var ww = Math.max(WL_MIN_WIDTH, Math.min(WL_MAX_WIDTH,
        drag.ww * Math.pow(2, dx / WL_WIDTH_DOUBLE_PX)));
      // Down darkens, up brightens — the convention every mainstream viewer uses.
      var wc = drag.wc + (dy * drag.ww) / WL_LEVEL_SPAN_PX;
      var cell = state.cells[drag.cell];
      if (cell && cell.wl) {
        // This pane has its own window, so keep the drag local to it.
        cell.wl = { ww: ww, wc: wc, preset: "" };
        if (cellEls[drag.cell].wlSel) cellEls[drag.cell].wlSel.value = "";
        renderCell(drag.cell);
      } else {
        state.windowWidth = ww;
        state.windowCenter = wc;
        syncWindowControls();
        updateWLInputs();
        renderAll();
      }
      return;
    }

    if (drag.mode === "zoom") {
      var cellZ = state.cells[drag.cell];
      if (!cellZ) return;
      // Exponential, so the same travel is the same factor at every scale.
      // A linear step feels dead when zoomed in and uncontrollable when out.
      // Up zooms in, which is the direction every viewer uses.
      cellZ.view.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM,
        drag.zoom * Math.pow(2, -dy / ZOOM_DOUBLE_PX)));
      if (state.linkZoom) { applyLinkedView(drag.cell); renderAll(); }
      else renderCell(drag.cell);
      return;
    }

    if (drag.mode === "magnify") {
      moveLoupe(drag.cell, e.clientX, e.clientY);
      return;
    }

    if (drag.mode === "shutter") {
      var p1 = eventToCell(drag.cell, e.clientX, e.clientY);
      if (!p1 || !drag.p0) return;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved && setShutter(drag.cell, drag.p0, p1)) {
        renderCell(drag.cell);
      }
      return;
    }

    if (drag.mode === "scroll") {
      // Counted from where the drag began, not from the last event: paging
      // by each event's own delta throws away the fraction every time and
      // the stack creeps out of step with the cursor.
      var step = Math.round(dy / SCROLL_SLICE_PX);
      if (step !== drag.step) {
        drag.step = step;
        setCellIndex(drag.cell, drag.index + step);
      }
      return;
    }

    // Pan: panX/panY live in device pixels, mouse deltas are CSS pixels.
    var dpr = window.devicePixelRatio || 1;
    var cellP = state.cells[drag.cell];
    if (!cellP) return;
    cellP.view.panX = drag.panX + dx * dpr;
    cellP.view.panY = drag.panY + dy * dpr;
    if (state.linkZoom) { applyLinkedView(drag.cell); renderAll(); }
    else renderCell(drag.cell);
  }

  /** Put the loupe under the cursor and redraw that pane's overlay. */
  function moveLoupe(i, clientX, clientY) {
    var rec = cellEls[i];
    if (!rec || !rec.geom) return;
    var c = eventToCanvas(i, clientX, clientY);
    var p = eventToCell(i, clientX, clientY);
    if (!c || !p) return;
    state.loupe = { cell: i, x: c.x, y: c.y, p: p };
    drawAnnotations(i, rec.geom);
  }

  function closeLoupe() {
    if (!state.loupe) return;
    var i = state.loupe.cell;
    state.loupe = null;
    var rec = cellEls[i];
    if (rec && rec.geom) drawAnnotations(i, rec.geom);
  }

  /* ---------------------------------------------------------------------
   * Zoom modes
   * ------------------------------------------------------------------- */

  /** Back to the zoom that fits the whole image in the pane. */
  function zoomToFit(i) {
    var cell = state.cells[i];
    if (!cell) return false;
    cell.view.zoom = 1;
    cell.view.panX = 0;
    cell.view.panY = 0;
    if (state.linkZoom) { applyLinkedView(i); renderAll(); } else renderCell(i);
    setStatus("Fit to pane.");
    return true;
  }

  /**
   * One image pixel per screen pixel.
   *
   * The honest caveat: a reformatted plane whose two in-plane spacings
   * differ has no single answer — one column per pixel and one row per pixel
   * are different zooms. The horizontal axis is used, and the status line
   * says which, rather than picking one silently.
   */
  function zoomOneToOne(i) {
    var cell = state.cells[i];
    var geom = cellEls[i] && cellEls[i].geom;
    if (!cell || !geom || !geom.t) return false;
    var t = geom.t;
    var base = t.scale / (cell.view.zoom || 1);      // the pane's fit scale
    if (!isFinite(base) || base <= 0) return false;
    /* Which image axis runs across the pane right now. A quarter turn swaps
       them, and this used to solve for the columns and then describe the
       result as "the pane's width" regardless — so on a rotated pane with
       rectangular pixels it pointed the reader at the stretched axis and
       called the faithful one wrong. */
    var acrossIsColumns = Math.abs(Math.cos(t.rot || 0)) >= Math.SQRT1_2;
    var acrossSpacing = acrossIsColumns ? t.spacingX : t.spacingY;
    var downSpacing = acrossIsColumns ? t.spacingY : t.spacingX;
    var want = 1 / acrossSpacing;                    // device px per mm
    var zoom = want / base;
    if (!isFinite(zoom) || zoom <= 0) return false;
    var clamped = Math.max(MIN_ZOOM_EXACT, Math.min(MAX_ZOOM, zoom));
    cell.view.zoom = clamped;
    if (state.linkZoom) { applyLinkedView(i); renderAll(); } else renderCell(i);

    // Then correct against what was actually drawn. The scale was solved
    // from the last render's transform, and the pane may have changed size
    // since — a status line that wrapped, a panel that opened — which would
    // leave 1:1 off by a few per cent while still claiming to be exact.
    // Scale is exactly proportional to zoom, so one pass settles it.
    var drawn = cellEls[i] && cellEls[i].geom;
    if (drawn && drawn.t && clamped === zoom) {
      var ratio = 1 / (drawn.t.scale * acrossSpacing);
      if (isFinite(ratio) && ratio > 0 && Math.abs(ratio - 1) > 1e-12) {
        zoom = clamped * ratio;
        clamped = Math.max(MIN_ZOOM_EXACT, Math.min(MAX_ZOOM, zoom));
        cell.view.zoom = clamped;
        if (state.linkZoom) { applyLinkedView(i); renderAll(); } else renderCell(i);
      }
    }
    var exact = Math.abs(clamped - zoom) < 1e-9;
    var across = acrossIsColumns ? "columns" : "rows";
    var down = acrossIsColumns ? "rows" : "columns";
    setStatus(exact
      ? "1:1 — one image pixel per screen pixel across the pane, along the " +
        "image's " + across + " (" + fmt(acrossSpacing) + " mm)" +
        (Math.abs(acrossSpacing - downSpacing) > 1e-6
          ? ". The " + down + " are " + fmt(downSpacing) + " mm, so the other " +
            "screen axis is not 1:1."
          : ".")
      : "1:1 would need " + zoom.toFixed(1) + "× zoom, outside this viewer's " +
        "range; showing " + clamped.toFixed(1) + "×.");
    return exact;
  }

  /**
   * Value of the pixel under the cursor, shown live in the status bar.
   *
   * Read from the plane's own samples, so it is the scanner's number and not
   * whatever grey the current window happens to be painting.
   */
  /**
   * Show a move cursor over anything that can be dragged.
   *
   * Without it the crosshair and the measurement handles are invisible
   * affordances: draggable, but with nothing on screen to say so.
   */
  function updateGrabCursor(e) {
    if (state.drag) return;
    var i = cellIndexAt(e.clientX, e.clientY);
    if (i < 0) return;
    var cell = state.cells[i], rec = cellEls[i];
    if (!cell || !rec || cell.plane === "vr") return;
    var grabbable = state.tool === MEAS.TOOLS.none && !state.focusPick &&
      (!!hitTestMeasurement(i, e.clientX, e.clientY) ||
       !!hitTestCrosshair(i, e.clientX, e.clientY));
    var want = isViewTool(state.tool) ? VIEW_TOOLS[state.tool].cursor
      : state.tool === "crosshair" ? "move"
      : grabbable ? "move"
      : state.focusPick ? "cell"
      : state.tool === MEAS.TOOLS.none ? "crosshair" : "cell";
    if (rec.root.style.cursor !== want) rec.root.style.cursor = want;
  }

  /** Which pane the cursor is over, or -1. */
  function cellIndexAt(clientX, clientY) {
    for (var i = 0; i < cellEls.length; i++) {
      var rec = cellEls[i];
      if (!rec || !rec.canvas) continue;
      var r = rec.canvas.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return i;
      }
    }
    return -1;
  }

  function updateHuReadout(e) {
    if (!dom.huReadout) return;
    if (!state.huProbe || !state.volume) { dom.huReadout.textContent = ""; return; }

    var target = e.target && e.target.closest ? e.target.closest(".vp") : null;
    var i = target ? parseInt(target.dataset.cell, 10) : -1;
    var cell = state.cells[i];
    var geom = cellEls[i] && cellEls[i].geom;
    if (!cell || cell.plane === "vr" || !geom) { dom.huReadout.textContent = ""; return; }

    var p = eventToCell(i, e.clientX, e.clientY);
    if (!p) { dom.huReadout.textContent = ""; return; }
    var pv = MEAS.pointValue(geom.slab, p);
    if (!pv) { dom.huReadout.textContent = ""; return; }

    var suffix = intensitySuffix(geom.slab, geom.uid);
    dom.huReadout.textContent =
      Math.round(pv.value) + " " + (suffix || "(stored value)") +
      "   ·   " + cell.plane + " " + (geom.index + 1) +
      "   ·   px " + pv.x + ", " + pv.y;
  }

  /* ---------------------------------------------------------------------
   * Keyboard
   *
   * Every bound key lives in one table, and the help dialog is built from
   * that same table. A shortcut therefore cannot be documented without
   * being bound, or rebound without the help following it — which is the
   * usual way a shortcut list stops being true.
   *
   * `match` is the raw KeyboardEvent.key values, letters in both cases.
   * `when` gates an entry on state, so Enter only closes a shape while one
   * is being drawn. `stop` calls preventDefault. Entries are tried in
   * order, so the Shift variant of a chord must come before the plain one.
   * ------------------------------------------------------------------- */
  var SHORTCUTS = [
    { group: "Moving through the stack", items: [
      { keys: ["↓", "→"], match: ["ArrowDown", "ArrowRight"], stop: true,
        what: "Next slice, in the active pane",
        run: function (c) { setCellIndex(c.i, c.at + 1); } },
      { keys: ["↑", "←"], match: ["ArrowUp", "ArrowLeft"], stop: true,
        what: "Previous slice",
        run: function (c) { setCellIndex(c.i, c.at - 1); } },
      { keys: ["Page Down"], match: ["PageDown"], stop: true,
        what: "Ten slices on",
        run: function (c) { setCellIndex(c.i, c.at + 10); } },
      { keys: ["Page Up"], match: ["PageUp"], stop: true,
        what: "Ten slices back",
        run: function (c) { setCellIndex(c.i, c.at - 10); } },
    ] },
    { group: "Layouts", items: [
      { keys: ["1"], match: ["1"], what: "2×2 — three planes and 3D",
        run: function () { setLayout("quad"); } },
      { keys: ["2"], match: ["2"], what: "A single pane",
        run: function () { setLayout("axial"); } },
      { keys: ["3"], match: ["3"], what: "Three planes side by side",
        run: function () { setLayout("mpr"); } },
      { keys: ["4"], match: ["4"], what: "3D only",
        run: function () { setLayout("vr"); } },
      { keys: ["5"], match: ["5"], what: "Two panes",
        run: function () { setLayout("1x2"); } },
      { keys: ["6"], match: ["6"], what: "Six panes",
        run: function () { setLayout("2x3"); } },
    ] },
    { group: "Tools", items: [
      { keys: ["N"], match: ["n", "N"], what: "Navigate — the tool to come back to",
        run: function () { setTool(MEAS.TOOLS.none); } },
      { keys: ["W"], match: ["w", "W"], what: "Window/Level — what a plain left-drag does",
        run: function () { setTool(MEAS.TOOLS.none); } },
      { keys: ["M"], match: ["m", "M"], what: "Measure a distance",
        run: function () { setTool(MEAS.TOOLS.distance); } },
      { keys: ["A"], match: ["a", "A"], what: "Measure an angle",
        run: function () { setTool(MEAS.TOOLS.angle); } },
      { keys: ["R"], match: ["r", "R"], shift: false, what: "Draw an elliptical ROI",
        run: function () { setTool(MEAS.TOOLS.ellipse); } },
      { keys: ["X"], match: ["x", "X"], what: "Crosshair on or off",
        run: function () {
          setTool(state.tool === "crosshair" ? MEAS.TOOLS.none : "crosshair");
        } },
      { keys: ["P"], match: ["p", "P"], what: "Pan — drag to move the image",
        run: function () { toggleViewTool("pan"); } },
      { keys: ["Z"], match: ["z", "Z"], what: "Zoom — drag up to zoom in",
        run: function () { toggleViewTool("zoom"); } },
      { keys: ["S"], match: ["s", "S"], what: "Scroll — drag to page through the stack",
        run: function () { toggleViewTool("scroll"); } },
      { keys: ["L"], match: ["l", "L"], what: "Magnifier — hold for a loupe at the cursor",
        run: function () { toggleViewTool("magnify"); } },
      { keys: ["H"], match: ["h", "H"], what: "Shutter — drag a rectangle to black out the rest",
        run: function () { toggleViewTool("shutter"); } },
      { keys: ["Enter"], match: ["Enter"], stop: true,
        when: function () { return !!state.pendingMeasure; },
        what: "Close the shape being drawn",
        run: function () { finishPending(); } },
      { keys: ["Esc"], match: ["Escape"], stop: true,
        when: function () { return !!state.pendingMeasure; },
        what: "Abandon the shape being drawn",
        run: function () { cancelPending(); } },
      { keys: ["Delete"], match: ["Delete", "Backspace"], stop: true,
        when: function () { return !!state.selectedMeasurement; },
        what: "Delete the selected measurement",
        run: function () { deleteMeasurement(state.selectedMeasurement); } },
    ] },
    { group: "Undoing and resetting", items: [
      { keys: ["Ctrl / ⌘", "⇧", "Z"], match: ["z", "Z"], accel: true, shift: true,
        stop: true, what: "Redo an annotation change",
        run: function () { redoMeasurement(); } },
      { keys: ["Ctrl / ⌘", "Z"], match: ["z", "Z"], accel: true, shift: false,
        stop: true, what: "Undo an annotation change",
        run: function () { undoMeasurement(); } },
      { keys: ["Ctrl / ⌘", "Y"], match: ["y", "Y"], accel: true, stop: true,
        what: "Redo — the other chord for it",
        run: function () { redoMeasurement(); } },
      { keys: ["⇧", "R"], match: ["R"], shift: true,
        what: "Reset zoom, pan, rotation and flip",
        run: function () { applyReset("view"); } },
      { keys: ["0"], match: ["0"], what: "Fit the image to the pane",
        run: function () { zoomToFit(state.activeCell); } },
      { keys: ["O"], match: ["o", "O"],
        what: "1:1 — one image pixel per screen pixel",
        run: function () { zoomOneToOne(state.activeCell); } },
    ] },
    { group: "The focus point", items: [
      // Shift, because plain F and G are the pane and slice keys every
      // workstation binds and a reader coming from one will reach for them
      // first. The focus point is this viewer's own idea, so it gives way.
      { keys: ["⇧", "F"], match: ["F"], shift: true,
        what: "Arm the focus point, then click a finding",
        run: function () { setFocusPick(!state.focusPick); } },
      { keys: ["⇧", "G"], match: ["G"], shift: true,
        what: "Bring every pane back to the focus point",
        run: function () {
          if (!goToFocus(true)) {
            showToast("No focus point yet — press Shift+F, then click one.", true);
          }
        } },
    ] },
    { group: "Everything else", items: [
      { keys: ["I"], match: ["i", "I"], what: "Invert the greyscale — display only",
        run: function () {
          state.invert = !state.invert;
          syncWindowControls();
          renderAll();
        } },
      { keys: ["C"], match: ["c", "C"], what: "Open this patient's prior scan beside this one",
        run: function () { compareWithPrior(null); } },
      { keys: ["Space"], match: [" "], stop: true, what: "Play or pause cine",
        run: function () { setCine(!state.cine.playing); } },
      { keys: ["F"], match: ["f", "F"], shift: false, stop: true,
        what: "Expand the active pane to fill the window, and back",
        run: function () { toggleMaximise(); } },
      { keys: ["G"], match: ["g", "G"], shift: false, stop: true,
        what: "Go to a slice number",
        run: function () { promptForSlice(); } },
      { keys: ["?"], match: ["?"], stop: true, what: "Show this list",
        run: function () { toggleShortcutHelp(); } },
    ] },
  ];

  function allShortcuts() {
    return SHORTCUTS.reduce(function (acc, g) { return acc.concat(g.items); }, []);
  }

  function onKeyDown(e) {
    // The caption editor owns the keyboard while it is open.
    if (state.textTarget) {
      if (e.key === "Enter") { commitText(true); e.preventDefault(); }
      else if (e.key === "Escape") { commitText(false); e.preventDefault(); }
      return;
    }
    if (e.key === "Escape" && !dom.helpModal.hidden) { closeShortcutHelp(); return; }
    if (e.key === "Escape" && anyMenuOpen()) { closeMenus(); return; }
    if (e.target && /input|select|textarea/i.test(e.target.tagName) ||
        (e.target && e.target.isContentEditable)) return;

    var accel = !!(e.ctrlKey || e.metaKey);

    // The active pane, and where it is in its stack. 3D has no stack, so
    // the slice keys fall through to the first pane that does.
    var i = state.activeCell;
    var cell = state.cells[i];
    if (!cell || cell.plane === "vr") {
      i = state.cells.findIndex(function (c) { return c.plane !== "vr"; });
      cell = state.cells[i];
    }
    var ctx = { i: i, cell: cell, at: cell ? cellIndex(cell) : 0, event: e };

    var items = allShortcuts();
    for (var k = 0; k < items.length; k++) {
      var it = items[k];
      if (it.match.indexOf(e.key) < 0) continue;
      if (!!it.accel !== accel) continue;
      if (it.shift !== undefined && !!it.shift !== e.shiftKey) continue;
      if (it.when && !it.when()) continue;
      it.run(ctx);
      if (it.stop) e.preventDefault();
      return;
    }
    // Any other chord belongs to the browser — Ctrl+R must reload, not
    // reset the view.
  }

  /* ---------------------------------------------------------------------
   * The shortcut list
   * ------------------------------------------------------------------- */
  function renderShortcutHelp() {
    var html = "";
    SHORTCUTS.forEach(function (g) {
      html += '<h4 class="help-group">' + escapeHtml(g.group) + '</h4><dl class="help-list">';
      g.items.forEach(function (it) {
        html += "<dt>" + it.keys.map(function (k) {
          return "<kbd>" + escapeHtml(k) + "</kbd>";
        }).join("") + "</dt><dd>" + escapeHtml(it.what) + "</dd>";
      });
      html += "</dl>";
    });
    dom.helpBody.innerHTML = html;
  }

  function openShortcutHelp() {
    closeMenus();
    // openTextDialog() borrows this modal and renames it, so the heading is
    // set back rather than left saying whatever was last shown in it.
    var heading = byId("helpTitle");
    if (heading) heading.textContent = "Keyboard shortcuts";
    renderShortcutHelp();
    dom.helpModal.hidden = false;
    dom.helpCloseBtn.focus();
  }

  function closeShortcutHelp() { dom.helpModal.hidden = true; }

  /**
   * Show a block of plain text in the modal the shortcut list uses.
   *
   * The modal is generic — a heading, a body and a close button — so a
   * superseded report revision is shown in it rather than in a second one
   * that would have to be kept in step with it. The heading says what is
   * being shown, and the text goes in as text.
   */
  /* Shown once per browser profile, and from ⋯ More → Help afterwards. */
  var ABOUT_SEEN_KEY = "ctconsole.aboutSeen";

  /**
   * What this viewer is and is not.
   *
   * The text lives in js/localise.js as structured data, so the panel, a
   * screenshot footer and the exported report are three renderings of one
   * set of words rather than three copies that drift apart. It is shown
   * unprompted the first time the viewer is opened in a browser profile,
   * because the limits of a tool are worth more before it has been used to
   * read something than after.
   */
  function openAbout() {
    openTextDialog(LOC.intendedUse(BUILD).title, LOC.intendedUseText(BUILD));
    aboutIsUp = true;
  }

  /* The dialog is shared with the shortcut list, so which one is up matters. */
  var aboutIsUp = false;

  /*
   * Marked seen when the panel is CLOSED, not when it opens. A tab shut
   * without reading it has not been read, and the one thing this panel exists
   * to do is be read once.
   */
  function markAboutSeen() {
    try { window.localStorage.setItem(ABOUT_SEEN_KEY, "1"); } catch (err) { /* blocked */ }
  }

  function aboutSeen() {
    try { return window.localStorage.getItem(ABOUT_SEEN_KEY) === "1"; }
    catch (err) { return true; }        // storage blocked: do not nag on every load
  }

  function openTextDialog(title, text) {
    if (!dom.helpModal) return;
    closeMenus();
    var heading = byId("helpTitle");
    if (heading) heading.textContent = title;
    dom.helpBody.innerHTML = '<pre class="text-dialog"></pre>';
    dom.helpBody.querySelector(".text-dialog").textContent = text;
    dom.helpModal.hidden = false;
    dom.helpCloseBtn.focus();
  }

  function toggleShortcutHelp() {
    if (dom.helpModal.hidden) openShortcutHelp(); else closeShortcutHelp();
  }

  function wireDragAndDrop() {
    ["dragenter", "dragover"].forEach(function (type) {
      window.addEventListener(type, function (e) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    });
    window.addEventListener("drop", function (e) {
      e.preventDefault();
      handleDrop(e.dataTransfer);
    });
  }

  function handleDrop(dataTransfer) {
    // A series dragged out of the browser is handled by the pane it lands
    // on; the window-level handler is for files dropped from the desktop.
    if (dataTransfer.types && Array.prototype.indexOf.call(
        dataTransfer.types, "text/x-ct-series") >= 0) {
      return;
    }
    var items = dataTransfer.items;
    if (items && items.length && items[0].webkitGetAsEntry) {
      var entries = [];
      for (var i = 0; i < items.length; i++) {
        var entry = items[i].webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      if (entries.length) {
        collectEntries(entries, function (files) { loadFiles(files); });
        return;
      }
    }
    loadFiles(dataTransfer.files);
  }

  /** Recursively walk dropped directory entries into a flat file list. */
  function collectEntries(entries, done) {
    var files = [];
    var pending = entries.length;
    if (!pending) return done(files);

    entries.forEach(function (entry) { walk(entry); });

    function walk(entry) {
      if (entry.isFile) {
        entry.file(function (file) {
          files.push(file);
          if (--pending === 0) done(files);
        }, function () { if (--pending === 0) done(files); });
      } else if (entry.isDirectory) {
        var reader = entry.createReader();
        var readBatch = function () {
          reader.readEntries(function (batch) {
            if (!batch.length) {
              if (--pending === 0) done(files);
              return;
            }
            pending += batch.length;
            batch.forEach(walk);
            readBatch();
          }, function () { if (--pending === 0) done(files); });
        };
        readBatch();
      } else if (--pending === 0) {
        done(files);
      }
    }
  }

  function updateBoneStatus() {
    if (dom.sculptUndoBtn === undefined) {
      dom.sculptUndoBtn = byId("sculptUndoBtn");
      dom.sculptClearBtn = byId("sculptClearBtn");
    }
    if (dom.sculptUndoBtn) dom.sculptUndoBtn.disabled = !state.sculptUndo.length;
    if (dom.sculptClearBtn) dom.sculptClearBtn.disabled = !V.hasSculpt(state.volume);
    // Named for what it is. The mask is a Hounsfield threshold, and calling
    // it "bone removal" claims an anatomical judgement it does not make: at
    // 200 HU it takes opacified vessels, metal and coarse calcification with
    // the cortex, and a reader who was told "bone" would not expect that.
    if (!state.boneCut) {
      dom.boneCutStatus.textContent =
        "A Hounsfield threshold, not anatomy. Everything denser than the value " +
        "above is hidden in the MPR panes and in 3D — cortical bone mostly, and " +
        "contrast, metal and calcification with it. Above about 350 HU opacified " +
        "vessels are kept. The stored pixels are untouched and the mask is " +
        "reversible.";
      return;
    }
    dom.boneCutStatus.textContent =
      "Hiding everything ≥ " + state.boneThreshold + " HU, grown 2 voxels." +
      (state.boneThreshold < 350
        ? " At this threshold contrast-filled vessels are hidden too."
        : " Opacified vessels are kept at this threshold.") +
      " The stored pixels are unchanged.";
  }

  /** Rotation and flipping, applied to the pane you last worked in. */
  function applyOrient(what) {
    if (what === "free") {
      state.freeRotate = !state.freeRotate;
      dom.orientBtn.classList.toggle("active", state.freeRotate);
      syncOrientMenu();
      setStatus(state.freeRotate
        ? "Free rotate armed — drag on a pane to turn it to any angle."
        : "Ready");
      return;
    }
    withActiveMprCell(function (cell, i) {
      if (what === "rotl") cell.view.rotation = (((cell.view.rotation || 0) - 90) % 360 + 360) % 360;
      else if (what === "rotr") cell.view.rotation = ((cell.view.rotation || 0) + 90) % 360;
      else if (what === "fliph") cell.view.flipH = !cell.view.flipH;
      else if (what === "flipv") cell.view.flipV = !cell.view.flipV;
      else if (what === "upright") {
        cell.view.rotation = 0; cell.view.flipH = false; cell.view.flipV = false;
      }
      renderCell(i);
      syncOrientMenu();
    });
  }

  /** Show which orientation options are currently on. */
  function syncOrientMenu() {
    if (!dom.orientMenu) return;
    var cell = null;
    withActiveMprCell(function (c) { cell = c; });
    var on = {
      free: state.freeRotate,
      fliph: !!(cell && cell.view.flipH),
      flipv: !!(cell && cell.view.flipV),
    };
    Array.prototype.forEach.call(dom.orientMenu.querySelectorAll("[data-orient]"), function (b) {
      b.classList.toggle("on", !!on[b.dataset.orient]);
    });
    dom.orientBtn.classList.toggle("active",
      state.freeRotate || !!(cell && (cell.view.rotation || cell.view.flipH || cell.view.flipV)));
  }

  /** Run fn against the active pane, or the first 2D pane if 3D is focused. */
  function withActiveMprCell(fn) {
    var i = state.activeCell;
    if (!state.cells[i] || state.cells[i].plane === "vr") {
      i = state.cells.findIndex(function (c) { return c.plane !== "vr"; });
    }
    if (i >= 0 && state.cells[i]) fn(state.cells[i], i);
  }

  /**
   * Export the active viewport as a PNG, compositing the annotation layer
   * (crosshair, orientation markers, measurements) over the image so what is
   * saved matches what is on screen.
   */
  /* ---------------------------------------------------------------------
   * Screenshots
   *
   * What is captured is the pixels as rendered, with the overlays drawn on
   * the annotation canvas — crosshair, orientation letters, measurements.
   * The patient banner is DOM text sitting above the canvas, so it is not
   * in the image; a screenshot is still the patient's imaging, and nothing
   * here de-identifies anything.
   * ------------------------------------------------------------------- */

  /** Draw one pane into a context at (x, y, w, h). Returns false if empty. */
  function paintPane(ctx, i, x, y, w, h) {
    var cell = state.cells[i], rec = cellEls[i];
    if (!cell || !rec || !rec.canvas) return false;
    if (cell.plane === "vr") {
      if (!renderer) return false;
      renderer.render();                       // make sure the buffer is current
      ctx.drawImage(rec.canvas, x, y, w, h);
      return true;
    }
    if (!rec.geom) return false;
    ctx.drawImage(rec.canvas, x, y, w, h);
    ctx.drawImage(rec.cross, x, y, w, h);
    return true;
  }

  /**
   * Compose a screenshot.
   *
   * `scope` is "pane" for the active pane, or "grid" for every pane laid out
   * exactly as it is on screen — which is the one worth keeping when the
   * point being made is the relationship between the sections.
   */
  function buildScreenshot(scope) {
    if (scope === "grid") {
      var gridRect = dom.viewGrid.getBoundingClientRect();
      var dpr = window.devicePixelRatio || 1;
      var out = document.createElement("canvas");
      out.width = Math.max(1, Math.round(gridRect.width * dpr));
      out.height = Math.max(1, Math.round(gridRect.height * dpr));
      var ctx = out.getContext("2d");
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, out.width, out.height);

      var drew = 0;
      state.cells.forEach(function (cell, i) {
        var rec = cellEls[i];
        if (!rec || !rec.canvas) return;
        var r = rec.canvas.getBoundingClientRect();
        if (paintPane(ctx, i,
              (r.left - gridRect.left) * dpr, (r.top - gridRect.top) * dpr,
              r.width * dpr, r.height * dpr)) {
          drew++;
          // A hairline between panes, so a grid of similar slices does not
          // read as one image once it is out of the viewer.
          ctx.strokeStyle = "rgba(255,255,255,0.18)";
          ctx.lineWidth = Math.max(1, dpr);
          ctx.strokeRect((r.left - gridRect.left) * dpr, (r.top - gridRect.top) * dpr,
            r.width * dpr, r.height * dpr);
        }
      });
      if (drew && state.screenshotIdentity) paintIdentity(ctx, out.width, out.height, "grid");
      return drew ? out : null;
    }

    var rec = cellEls[state.activeCell];
    if (!rec || !rec.canvas) return null;
    var one = document.createElement("canvas");
    one.width = rec.canvas.width;
    one.height = rec.canvas.height;
    var c = one.getContext("2d");
    c.fillStyle = "#000";
    c.fillRect(0, 0, one.width, one.height);
    if (!paintPane(c, state.activeCell, 0, 0, one.width, one.height)) return null;
    if (state.screenshotIdentity) paintIdentity(c, one.width, one.height, "pane");
    return one;
  }

  /**
   * Name a screenshot after what is actually in it.
   *
   * Both halves come from the *active pane's* own series. Taking the plane
   * from the pane and the description from whichever series happens to be
   * current names a shot of the axial T2 after the sagittal T1 — which is
   * worse than no name at all, because it reads as if it were true.
   */
  /**
   * Draw the study identity across the foot of a screenshot.
   *
   * Off by default. This is the one place the viewer will *add* patient
   * identity to an image, so it is an explicit choice each time rather than
   * something that happens because a checkbox was left on.
   */
  function paintIdentity(ctx, w, h, scope) {
    var cell = state.cells[state.activeCell];
    var uid = cell ? cellSeriesUid(cell) : null;
    var group = state.seriesMap[uid] || getCurrentGroup();
    var inst = group && group.slices.length ? group.slices[0].instance : null;
    if (!inst) return;
    var ds = inst.dataSet;
    var line1 = [formatPersonName(str(ds, "x00100010", "")),
                 str(ds, "x00100020", "") ? "ID " + str(ds, "x00100020", "") : "",
                 formatDicomDate(str(ds, "x00080020", ""))]
      .filter(Boolean).join("   ·   ");
    var line2 = [inst.modality || "", group.description || "",
                 scope === "grid" ? "" : (cell ? PLANE_LABELS[cell.plane] : "")]
      .filter(Boolean).join("   ·   ");

    var pad = Math.max(8, Math.round(h * 0.012));
    var size = Math.max(11, Math.round(h * 0.022));
    var band = size * 2 + pad * 2.6;
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.72)";
    ctx.fillRect(0, h - band, w, band);
    ctx.fillStyle = "#e8e6df";
    ctx.textBaseline = "top";
    ctx.font = "600 " + size + "px 'Segoe UI', Roboto, sans-serif";
    ctx.fillText(line1, pad, h - band + pad);
    ctx.font = size * 0.86 + "px 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = "#b9b5ab";
    ctx.fillText(line2, pad, h - band + pad + size * 1.15);
    ctx.restore();
  }

  /**
   * Series in shot that declare burned-in text in their pixel data.
   *
   * Used to warn before a screenshot leaves the viewer. It is a warning and
   * not a guarantee in either direction: a scanner that burns text in
   * without setting (0028,0301) will not appear here.
   */
  function burnedInSeries(scope) {
    var cells = scope === "grid" ? state.cells : [state.cells[state.activeCell]];
    var seen = dict();   // keyed by header text; see dict()
    cells.forEach(function (cell) {
      if (!cell || cell.plane === "vr") return;
      var uid = cellSeriesUid(cell);
      var group = state.seriesMap[uid];
      var inst = group && group.slices.length ? group.slices[0].instance : null;
      if (inst && inst.burnedIn === "YES") seen[group.description || uid] = true;
    });
    return Object.keys(seen);
  }

  function screenshotName(scope) {
    var cell = state.cells[state.activeCell];
    var uid = cell ? cellSeriesUid(cell) : null;
    var group = state.seriesMap[uid] || getCurrentGroup();
    var what = scope === "grid" ? "grid" : (cell ? cell.plane : "view");
    var who = scope === "grid"
      ? (getCurrentGroup() ? String(getCurrentGroup().studyDescription ||
          getCurrentGroup().description || "study") : "study")
      : (group ? String(group.description || "series") : "view");
    var stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    return "ct-console-" + what + "-" +
      who.replace(/[^\w-]+/g, "_").slice(0, 40) + "-" + stamp + ".png";
  }

  /**
   * Save a screenshot to a local file.
   *
   * Where a browser offers it, this opens a real save dialog so the file
   * goes where it is wanted and is written straight to disk; otherwise it
   * falls back to an ordinary download. Nothing is uploaded either way —
   * the image is composed in this tab and never leaves it.
   */
  /**
   * Ask once before an image with possible burned-in identity leaves the
   * viewer. Returns false when the answer is no.
   */
  function confirmBurnedIn(scope) {
    var warn = burnedInSeries(scope);
    if (!warn.length || state.burnedInAcknowledged) return true;
    if (!confirm(
          "This series declares burned-in annotation — the scanner may have " +
          "written patient details into the pixels:\n\n  " + warn.join("\n  ") +
          "\n\nCover anything identifying with the Redact tool " +
          "(📏 Measure → ▬ Redact) before sharing the image.\n\nContinue?")) {
      return false;
    }
    // Asked once per session; saying it before every shot trains people to
    // dismiss it without reading.
    state.burnedInAcknowledged = true;
    return true;
  }

  /** Compose the screenshot and hand the PNG blob to `then`. */
  function withScreenshotBlob(scope, then) {
    if (!confirmBurnedIn(scope)) return;
    var out = buildScreenshot(scope);
    if (!out) return showToast("Nothing to capture yet — open a study first.", true);
    var name = screenshotName(scope);
    out.toBlob(function (blob) {
      if (!blob) return showToast("Screenshot failed.", true);
      then(blob, name);
    }, "image/png");
  }

  function saveScreenshot(scope, pick) {
    withScreenshotBlob(scope, function (blob, name) {
      if (pick) pickLocalFile(blob, name);
      else downloadBlob(blob, name);
    });
  }

  /* ---------------------------------------------------------------------
   * Getting a screenshot into Photos
   *
   * A web page cannot write to the photo library — there is no API for it,
   * on any platform, and there should not be. What it can do is hand the
   * file to the operating system's share sheet, where "Save Image" (iOS) or
   * "Save to Photos" (Android) puts it in Photos. That is one tap, and it is
   * the only honest route.
   *
   * A plain download does not get there: on iOS it lands in Files, which is
   * why pressing the camera button on a phone appeared to do nothing useful.
   * So the button shares where sharing a file is possible — a phone or a
   * tablet — and downloads where it is not, which is every desktop browser.
   * ------------------------------------------------------------------- */

  /** True when this browser can put an actual PNG into the share sheet. */
  function canSharePng() {
    try {
      if (!navigator.share || !navigator.canShare || typeof File !== "function") return false;
      // Feature-detect with a real file: several browsers expose share()
      // for text and links while refusing files, and only canShare() with a
      // file in hand tells the two apart.
      var probe = new File([new Uint8Array([0])], "probe.png", { type: "image/png" });
      return !!navigator.canShare({ files: [probe] });
    } catch (err) {
      return false;
    }
  }

  /**
   * Offer the screenshot to the share sheet.
   *
   * Falls back to a file whenever sharing is unavailable or fails, so the
   * person is never left with nothing — the one outcome worse than the
   * image going somewhere they did not expect.
   */
  function shareScreenshot(scope) {
    withScreenshotBlob(scope, function (blob, name) {
      if (!canSharePng()) {
        return downloadBlob(blob, name, "This browser cannot share files.");
      }
      var file = new File([blob], name, { type: "image/png" });
      if (!navigator.canShare({ files: [file] })) {
        return downloadBlob(blob, name, "Too large for the share sheet.");
      }
      navigator.share({ files: [file], title: name }).then(function () {
        showToast("Shared. Choose Save Image to put it in Photos.");
      }).catch(function (err) {
        if (err && err.name === "AbortError") return;      // they closed it
        downloadBlob(blob, name, "Sharing failed.");
      });
    });
  }

  /**
   * What the camera button does.
   *
   * Sharing on a device that has a photo library, a file everywhere else.
   * Both paths are also in the More menu by name, so neither is reachable
   * only by guessing which one this device does.
   */
  function captureScreenshot(scope) {
    if (canSharePng()) shareScreenshot(scope);
    else saveScreenshot(scope);
  }

  /**
   * Write a blob out as an ordinary download. Works everywhere.
   *
   * `reason` explains a fallback, and is shown in the same toast as the
   * outcome rather than before it: two toasts in a row means the second
   * overwrites the first, and it is the explanation that gets lost.
   */
  function downloadBlob(blob, name, reason) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    showToast((reason ? reason + " " : "") + "Saved " + name);
  }

  /**
   * Offer a save dialog so the file lands where it is wanted.
   *
   * This is a separate action from the screenshot button rather than an
   * upgrade to it, deliberately. The picker can refuse for reasons that
   * cannot be told apart from the user cancelling it — no transient
   * activation, an embedding that forbids it — and a button that sometimes
   * silently produces no file is worse than one that always downloads.
   * So: the button always writes a file, and "Save as…" is where the
   * dialog lives.
   */
  function pickLocalFile(blob, name) {
    if (!window.showSaveFilePicker || !window.isSecureContext) {
      return downloadBlob(blob, name, "This browser has no save dialog.");
    }
    window.showSaveFilePicker({
      suggestedName: name,
      types: [{ description: "PNG image", accept: { "image/png": [".png"] } }],
    }).then(function (handle) {
      return handle.createWritable().then(function (w) {
        return w.write(blob).then(function () { return w.close(); })
          .then(function () { showToast("Saved to " + handle.name); });
      });
    }).catch(function (err) {
      if (err && err.name === "AbortError") {
        // Either the person cancelled, or the browser would not open the
        // dialog. Both leave them with nothing, so say which file is
        // waiting and put it somewhere.
        return downloadBlob(blob, name, "Save dialog closed.");
      }
      downloadBlob(blob, name);
    });
  }

  /**
   * Put a screenshot on the clipboard.
   *
   * Clipboard image writing is not available everywhere — it needs a secure
   * context and a permitted gesture — so a failure says so and points at the
   * save, rather than appearing to succeed.
   */
  function copyScreenshot(scope) {
    var out = buildScreenshot(scope);
    if (!out) return showToast("Nothing to capture yet — open a study first.", true);
    if (!navigator.clipboard || !window.ClipboardItem) {
      return showToast("This browser will not put images on the clipboard — use Save instead.", true);
    }
    out.toBlob(function (blob) {
      if (!blob) return showToast("Screenshot failed.", true);
      navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]).then(
        function () { showToast("Copied to the clipboard."); },
        function () { showToast("The clipboard refused the image — use Save instead.", true); }
      );
    }, "image/png");
  }

  /** Surface geometry problems found during reconstruction. */
  function updateGeometryWarnings() {
    var warnings = state.volume && state.volume.warnings ? state.volume.warnings : [];
    if (!warnings.length) {
      dom.geometryWarnings.innerHTML = "";
      return;
    }
    dom.geometryWarnings.innerHTML =
      '<div class="warn-block"><div class="warn-title">⚠ Geometry</div>' +
      warnings.map(function (w) { return '<p class="warn-item">' + escapeHtml(w) + "</p>"; }).join("") +
      "</div>";
  }

  /** Explain what the measurement units are based on. */
  /** Per-plane tilt readout, so the reslice angle is never implicit. */
  /** Say what the stack setting is doing to the panes on screen. */
  function updateStackNote() {
    if (!dom.stackNote) return;
    var counts = {};
    state.cells.forEach(function (c) {
      if (c.plane !== "vr") counts[c.plane] = (counts[c.plane] || 0) + 1;
    });
    var most = Math.max.apply(null, [1].concat(Object.keys(counts).map(function (k) { return counts[k]; })));
    if (most < 2) {
      dom.stackNote.textContent =
        "No plane is repeated in this layout, so there is nothing to stack. " +
        "Try the 2\u00d73 grid, or fill any grid with one plane using Ax / Cor / Sag.";
      return;
    }
    if (!state.stackStep) {
      dom.stackNote.textContent =
        "Repeated panes all show the same slice. Scrolling moves them together.";
      return;
    }
    var span = (most - 1) * state.stackStep;
    dom.stackNote.textContent =
      "Repeated panes step " + state.stackStep + " slice" + (state.stackStep > 1 ? "s" : "") +
      " apart, covering " + (span + 1) + " slices at a time. Scrolling any pane moves the whole run.";
  }

  /** How many slices apart repeated panes sit. */
  function setStackStep(step) {
    state.stackStep = step;
    restack();
    syncStackSeg();
    syncCellControls();
    syncSliders();
    renderAll();
    updateStackNote();
  }

  /**
   * What the study is, in one place.
   *
   * Scattered across four pane corners is the right home for the few facts
   * you read continuously; the rest — accession, institution, how many
   * series and how many images — belong somewhere you can go and look,
   * without taking permanent screen from the images.
   *
   * Every value is a header string, so every value is escaped: metaRow does
   * that for both halves of the row.
   */
  function renderStudyInfo() {
    if (!dom.studyInfo) return;
    var group = getCurrentGroup();
    if (!group) {
      dom.studyInfo.innerHTML = '<p class="muted small">No study loaded.</p>';
      return;
    }
    var inst = group.slices.length ? group.slices[0].instance : null;
    var ds = inst && inst.dataSet;
    if (!ds) {
      dom.studyInfo.innerHTML = '<p class="muted small">No image in this series.</p>';
      return;
    }

    // Everything of this study that is loaded, not just the open series.
    var series = state.seriesOrder
      .map(function (u) { return state.seriesMap[u]; })
      .filter(function (g) { return g && g.studyUID === group.studyUID; });
    var images = series.reduce(function (a, g) { return a + g.slices.length; }, 0);

    var rows = "";
    function row(label, value) { if (value) rows += metaRow(label, value); }

    rows += metaSection("Patient");
    row("Name", formatPersonName(str(ds, "x00100010", "")));
    row("ID", str(ds, "x00100020", ""));
    row("Age / sex", [LOC.formatAge(inst.patientAge), inst.patientSex]
      .filter(Boolean).join("  ") ||
      (inst.patientBirthDate ? "born " + formatDicomDate(inst.patientBirthDate) : ""));

    rows += metaSection("Study");
    row("Description", group.studyDescription || "");
    row("Date", formatDicomDate(group.studyDate || ""));
    row("Accession", str(ds, "x00080050", ""));
    row("Institution", str(ds, "x00080080", ""));
    row("Referrer", formatPersonName(str(ds, "x00080090", "")));
    row("Contents", series.length + " series · " + images + " image" +
      (images === 1 ? "" : "s") + " loaded");

    rows += metaSection("Equipment");
    row("Manufacturer", [str(ds, "x00080070", ""), str(ds, "x00081090", "")]
      .filter(Boolean).join(" "));
    row("Station", str(ds, "x00081010", ""));
    row("Protocol", str(ds, "x00181030", ""));
    row("Patient position", str(ds, "x00185100", ""));

    dom.studyInfo.innerHTML = rows;
  }

  /** Tick the Sync menu, and say on the button how much is linked. */
  function syncSyncMenu() {
    if (!dom.syncMenu) return;
    var on = { position: state.link, zoom: state.linkZoom, window: state.linkWindow };
    Array.prototype.forEach.call(dom.syncMenu.querySelectorAll("[data-sync]"), function (b) {
      b.classList.toggle("on", !!on[b.dataset.sync]);
    });
    var count = (state.link ? 1 : 0) + (state.linkZoom ? 1 : 0) + (state.linkWindow ? 1 : 0);
    dom.linkBtn.classList.toggle("active", count > 0);
    var label = dom.linkBtn.querySelector(".btn-label");
    if (label) label.textContent = " Sync " + count + "/3";
    dom.linkBtn.title = count
      ? "Linked: " + Object.keys(on).filter(function (k) { return on[k]; }).join(", ")
      : "Nothing is linked across panes on different series";
  }

  /**
   * Copy the active pane's zoom and pan to every other 2D pane.
   *
   * Only when Sync → Zoom and pan is on. Panes keep their own rotation and
   * flip: those are per-pane orientation choices, not a shared viewpoint.
   */
  function applyLinkedView(from) {
    if (!state.linkZoom) return;
    var src = state.cells[from];
    if (!src || src.plane === "vr") return;
    state.cells.forEach(function (cell, i) {
      if (i === from || cell.plane === "vr") return;
      cell.view.zoom = src.view.zoom;
      cell.view.panX = src.view.panX;
      cell.view.panY = src.view.panY;
    });
  }

  function syncStackSeg() {
    if (dom.stackBtn) {
      // The word is hidden on a narrow window, the number never is.
      dom.stackBtn.innerHTML = '⇕ <span class="btn-label">Stack </span>' +
        (state.stackStep ? state.stackStep : "same") + " ▾";
      dom.stackBtn.title = state.stackStep
        ? "Repeated panes sit " + state.stackStep + " slice" +
          (state.stackStep > 1 ? "s" : "") + " apart — click to change"
        : "Repeated panes all show the same slice — click to change";
    }
    if (!dom.stackMenu) return;
    Array.prototype.forEach.call(dom.stackMenu.querySelectorAll("[data-step]"), function (btn) {
      btn.classList.toggle("on", parseInt(btn.dataset.step, 10) === state.stackStep);
    });
  }

  var obliqueInfoKey = null;

  function updateObliqueInfo() {
    if (!dom.obliqueInfo) return;
    // Called on every render, so skip the DOM write unless something moved.
    var key = !state.volume ? "none" : MPR_PLANES.map(function (p) {
      return tiltOf(p).toFixed(3);
    }).join("/");
    if (key === obliqueInfoKey) return;
    obliqueInfoKey = key;
    if (!state.volume) {
      dom.obliqueInfo.innerHTML = '<p class="muted small">No volume built.</p>';
      if (dom.obliqueReset) dom.obliqueReset.disabled = true;
      return;
    }
    var tilted = obliqueActive();
    if (dom.obliqueReset) dom.obliqueReset.disabled = !tilted;
    if (!tilted) {
      dom.obliqueInfo.innerHTML =
        '<p class="muted small">Orthogonal — planes are square to the volume axes.</p>';
      return;
    }
    var rows = MPR_PLANES.map(function (plane) {
      return '<div class="meta-row"><span class="meta-key">' +
        plane.charAt(0).toUpperCase() + plane.slice(1) +
        '</span><span class="meta-val">' + tiltOf(plane).toFixed(1) + "°</span></div>";
    }).join("");
    dom.obliqueInfo.innerHTML = rows;
  }

  function updateCalibrationNote() {
    var group = getCurrentGroup();
    if (!group || !group.slices.length) {
      dom.calibrationNote.textContent = "";
      return;
    }
    var inst = group.slices[0].instance;
    var unit = intensityUnit();
    if (!inst.hasPixelSpacing) {
      dom.calibrationNote.textContent =
        "No Pixel Spacing in this series — distances and areas are reported in pixels, not millimetres.";
      return;
    }
    var note = "Distances use Pixel Spacing " +
      fmt(inst.pixelSpacingCol) + " × " + fmt(inst.pixelSpacingRow) + " mm.";
    if (state.volume && !state.volume.spacingZReliable) {
      note += " Slice spacing is irregular, so coronal/sagittal distances are uncalibrated.";
    }
    note += unit
      ? " ROI statistics are in " + unit + "."
      : " ROI statistics are stored pixel values — this series does not declare Hounsfield Units.";
    dom.calibrationNote.textContent = note;
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(fn, wait);
    };
  }

  /* ---------------------------------------------------------------------
   * Init
   * ------------------------------------------------------------------- */
  function init() {
    cacheDom();
    resetFrames();
    wireEvents();

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", function () {
      var drag = state.drag;
      if (drag && drag.mode === "sculpt" && drag.stroke.length) {
        state.sculptUndo.push({ volume: drag.volume, indices: drag.stroke });
        if (state.sculptUndo.length > 40) state.sculptUndo.shift();
        updateBoneStatus();
      }
      if (drag && drag.mode === "trace") finishPending();
      if (drag && drag.mode === "magnify") closeLoupe();
      // A press with no drag clears the shutter. Dragging a new one replaces
      // it, so there is no state where the only way back is the Reset menu.
      if (drag && drag.mode === "shutter" && !drag.moved) {
        var shutterCell = state.cells[drag.cell];
        if (shutterCell) {
          var had = !!shutterCell.shutter;
          shutterCell.shutter = null;
          renderCell(drag.cell);
          showToast(had ? "Shutter cleared." : "Drag to place a shutter.", !had);
        }
      }
      // An edited measurement is only worth saving once the drag has ended.
      if (drag && drag.mode === "measure") {
        if (drag.snap && drag.snap !== snapshotMeasurements()) {
          pushUndoSnapshot((drag.move ? "moving " : "reshaping ") + measureName(drag.m),
                           drag.snap);
        }
        persistMeasurements();
      }
      state.drag = null;
    });

    syncSyncMenu();
    syncOrientMenu();
    syncLayoutControls();
    syncWindowControls();
    syncMoreMenu();
    syncToolControls();
    syncCompareMenu();

    /* The limits of a tool are worth more before it has been used to read
       something than after, so the first time this viewer is opened in a
       browser profile it says what it is and is not, unprompted. Once. */
    if (!aboutSeen()) {
      afterPaint(function () { openAbout(); });
    }
    updateFocusStatus();
    updateWLInputs();
    updateBoneStatus();
    syncStackSeg();
    updateStackNote();
    updateObliqueInfo();
    renderMeasurementList();
    syncUndoControls();
    syncCropControls();
    syncToolsPanel();
    syncSliders();
    setTool("none");
    setCine(false);
    state.report = REPORT.empty();
    renderReport();
    setLayout(state.layout);
    setStatus("Ready — open a DICOM folder to begin");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Exposed for headless testing.
  window.__ctConsole = {
    BASE_FRAMES: BASE_FRAMES,
    rotateOblique: rotateOblique,
    resetOblique: resetOblique,
    obliqueActive: obliqueActive,
    tiltOf: tiltOf,
    crosshairWorld: crosshairWorld,
    indicesFromWorld: indicesFromWorld,
    planeToWorld: planeToWorld,
    worldToPlane: worldToPlane,
    state: state,
    getPlaneData: getPlaneData,
    renderAll: renderAll,
    orientationLabels: orientationLabels,
    planeToCanvas: planeToCanvas,
    canvasToPlane: canvasToPlane,
    planeTransform: planeTransform,
    LAYOUTS: LAYOUTS,
    layoutFill: layoutFill,
    setLayout: setLayout,
    setCellPlane: setCellPlane,
    selectSeries: selectSeries,
    setPlaneFill: setPlaneFill,
    nativePlaneOf: nativePlaneOf,
    stackableSeries: stackableSeries,
    syncLayoutControls: syncLayoutControls,
    setCellIndex: setCellIndex,
    setActiveCell: setActiveCell,
    cellIndex: cellIndex,
    cellVolume: cellVolume,
    cellSeriesUid: cellSeriesUid,
    linkGapFor: linkGapFor,
    setCellSeries: setCellSeries,
    indexRecord: indexRecord,
    cellWindow: cellWindow,
    restack: restack,
    setCine: setCine,
    undoSculpt: undoSculpt,
    clearSculpt: clearSculpt,
    cutActive: cutActive,
    setTool: setTool,
    toggleViewTool: toggleViewTool,
    syncToolsPanel: syncToolsPanel,
    toolContext: toolContext,
    skipSummary: skipSummary,
    renderStudyInfo: renderStudyInfo,
    BUILD: BUILD,
    openAbout: openAbout,
    aboutSeen: aboutSeen,
    renderLesions: renderLesions,
    reportPdfDoc: reportPdfDoc,
    renderMeasurementList: renderMeasurementList,
    trackMeasurement: trackMeasurement,
    setColourMap: setColourMap,
    setDisplayFilter: setDisplayFilter,
    colourMapLabel: colourMapLabel,
    COLOUR_MAPS: COLOUR_MAPS,
    zoomToFit: zoomToFit,
    zoomOneToOne: zoomOneToOne,
    setShutter: setShutter,
    clearShutters: clearShutters,
    shutterIsActive: shutterIsActive,
    moveLoupe: moveLoupe,
    closeLoupe: closeLoupe,
    scaleBarFor: scaleBarFor,
    paneCalibration: paneCalibration,
    dict: dict,
    syncSyncMenu: syncSyncMenu,
    applyLinkedView: applyLinkedView,
    toggleMaximise: toggleMaximise,
    showToolsContext: showToolsContext,
    renderScout: renderScout,
    isScoutGroup: isScoutGroup,
    scoutForCurrent: scoutForCurrent,
    scoutGeometry: scoutGeometry,
    scoutCutLine: scoutCutLine,
    currentCutPlane: currentCutPlane,
    isViewTool: isViewTool,
    VIEW_TOOLS: VIEW_TOOLS,
    focusFromPoint: focusFromPoint,
    goToFocus: goToFocus,
    clearFocus: clearFocus,
    setFocusPick: setFocusPick,
    volumeFor: volumeFor,
    focusGapFor: focusGapFor,
    measurementsFor: measurementsFor,
    undoMeasurement: undoMeasurement,
    SHORTCUTS: SHORTCUTS,
    openShortcutHelp: openShortcutHelp,
    closeShortcutHelp: closeShortcutHelp,
    redoMeasurement: redoMeasurement,
    persistMeasurements: persistMeasurements,
    restoreMeasurements: restoreMeasurements,
    clearMeasurements: clearMeasurements,
    deleteMeasurement: deleteMeasurement,
    toggleMeasurementHidden: toggleMeasurementHidden,
    finishPending: finishPending,
    calibrationFor: calibrationFor,
    intensityUnit: intensityUnit,
    intensitySuffix: intensitySuffix,
    measurementLines: measurementLines,
    insertMeasurements: insertMeasurements,
    moveGrip: moveGrip,
    hitTestMeasurement: hitTestMeasurement,
    hitTestCrosshair: hitTestCrosshair,
    setStackStep: setStackStep,
    compareWithPrior: compareWithPrior,
    priorStudies: priorStudies,
    patientKeyOf: patientKeyOf,
    matchingSeries: matchingSeries,
    comparisonLabel: comparisonLabel,
    saveScreenshot: saveScreenshot,
    shareScreenshot: shareScreenshot,
    captureScreenshot: captureScreenshot,
    canSharePng: canSharePng,
    burnedInSeries: burnedInSeries,
    redactionsFor: redactionsFor,
    copyScreenshot: copyScreenshot,
    buildScreenshot: buildScreenshot,
    screenshotName: screenshotName,
    insertTemplate: insertTemplate,
    signOrAmend: signOrAmend,
    discardAmendment: discardAmendment,
    currentAdvice: currentAdvice,
    showRevision: showRevision,
    savedSigner: savedSigner,
    openPlaceholders: openPlaceholders,
    reportText: reportText,
    renderReport: renderReport,
    readReportFields: readReportFields,
    cropAxisLabels: cropAxisLabels,
    cropIsActive: cropIsActive,
    setCropHandle: setCropHandle,
    resetCrop: resetCrop,
    renderVR: renderVR,
    vrCanvas: function () { var i = vrCellIndex(); return i >= 0 && cellEls[i] ? cellEls[i].canvas : null; },
    cellGeom: function (i) { return cellEls[i] ? cellEls[i].geom : null; },
    cellEl: function (i) { return cellEls[i] ? cellEls[i].root : null; },
    cellCount: function () { return cellEls.length; },
  };
})();
