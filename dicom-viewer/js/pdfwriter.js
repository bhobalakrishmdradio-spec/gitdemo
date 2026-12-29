/* ==========================================================================
   CT Console — PDF writer.

   A report can be copied as text and downloaded as .txt, which is enough for
   pasting into a reporting system and not enough for sending to anyone. A
   telereporting practice sends PDFs. Nothing in this viewer is uploaded, so
   the PDF is assembled here, in the tab, byte by byte.

   No third-party library: no jsPDF, no pdf-lib, no font embedding service.
   The only vendored third-party runtime file in this project is the DICOM
   parser, and js/codecs.js already decodes JPEG Lossless by hand, so writing
   a container format by hand is in keeping. It also means the output is
   verified rather than assumed — see test/pdf-unit.js, which parses the
   bytes back, checks every xref offset against the object it claims, and
   re-opens the file with pypdf.

   ----------------------------------------------------------------------
   The file this emits
   ----------------------------------------------------------------------

   A PDF 1.4 file with a classic cross-reference table (not an xref stream,
   which would need Flate). Objects are numbered in the order they are
   written, so the table is a list of byte offsets into this same buffer:

     1  /Catalog                     -> /Pages 2 0 R
     2  /Pages                       -> /Kids [ every page object ]
     3  /Font /Type1 /Helvetica      -> named /F1, /WinAnsiEncoding
     4  /Font /Type1 /Helvetica-Bold -> named /F2, /WinAnsiEncoding
     5  /Info                        -> producer, title, creation date
     6 .. 5+n   one /XObject /Image per embeddable key image
     then, per page, a content stream followed by its /Page object.

   Helvetica and Helvetica-Bold are two of the 14 standard base fonts, which
   every conforming reader supplies, so nothing has to be embedded. That is
   the whole reason this module can be small.

   Each /Page carries both fonts and every image in its /Resources. Listing
   an XObject a page does not draw is legal and costs one name; tracking
   per-page usage would be a second bookkeeping problem for no gain.

   ----------------------------------------------------------------------
   Page geometry, in points (1 pt = 1/72 inch)
   ----------------------------------------------------------------------

     A4      595.28 x 841.89    210 x 297 mm   (210 / 25.4 * 72 = 595.2756)
     Letter  612    x 792       8.5 x 11 in

   A4 is the default because everywhere except North America uses it, and a
   Letter-sized PDF prints with a cropped foot on A4. Letter is available
   with { pageSize: "letter" } for the places that want it.

   Margins are 56 pt (19.8 mm) on every side, leaving 483.28 pt of column on
   A4 and 500 pt on Letter. The top margin is followed by a running header
   carrying the patient and study identification, and the bottom margin is
   preceded by a footer carrying the page number and what this document is
   not. Every page gets both: a page of a report that has been separated
   from page 1 must still say whose it is.

   ----------------------------------------------------------------------
   Text metrics
   ----------------------------------------------------------------------

   Word wrapping uses Helvetica's real advance widths, not an average
   character width. The tables below are the WX values from the Adobe Core 14
   AFM metrics (Helvetica.afm and Helvetica-Bold.afm, the files Adobe
   published with the base font set and which ship with, among others,
   matplotlib's pdfcorefonts), reindexed from the AFM's StandardEncoding
   codes to WinAnsiEncoding by glyph name. Widths are in 1/1000 em, so the
   advance of a character at size s is width[code] * s / 1000.

   ----------------------------------------------------------------------
   Images
   ----------------------------------------------------------------------

   JPEG goes in untouched, as a /DCTDecode stream: the reader has a JPEG
   decoder and the bytes in the stream are the bytes the canvas produced.
   That is the normal case, because captureKeyImage() in js/app.js writes
   toDataURL("image/jpeg", 0.72).

   PNG cannot be passed through, because its zlib stream is not an image —
   each scanline is prefixed with a filter byte and encoded as a difference
   against its neighbours. A reader handed that stream as /FlateDecode would
   draw noise. The two honest options are to refuse PNG, or to decode it.
   This module decodes it: INFLATE and the five PNG filters are implemented
   below, and the result is written as an uncompressed /DeviceRGB (or
   /DeviceGray) stream. The consequence is size: a 220 x 165 thumbnail
   becomes about 109 kB in the file instead of about 12 kB, because there is
   no compressor here to put it back. For the two or three key images a
   report carries that is a fair trade, and it is the only way a PNG
   thumbnail renders correctly. Interlaced PNG, 16-bit PNG and sub-byte
   palette depths are not decoded.

   Anything that cannot be embedded — WebP, a progressive JPEG, a CMYK
   JPEG, a PNG in a form the decoder refuses — is drawn as a visible outlined
   box naming the reason, never as a broken or absent image. A silently
   missing key image in a report is worse than an ugly one.

   ----------------------------------------------------------------------
   What the document says about itself
   ----------------------------------------------------------------------

   A PDF looks more official than a .txt, so it states more plainly what it
   is not. It carries everything js/report.js's format() carries — the
   draft/signed status, the revision number, who signed and when, and that
   the attribution is a name typed into a local tool rather than a verified
   electronic signature — plus, next to the images, that they are
   downsampled screenshots of the viewer and not diagnostic-quality
   originals. None of that is optional and none of it is the caller's to
   switch off.

   Pure computation over strings and typed arrays, no DOM, so it can be
   exercised headlessly.
   ========================================================================== */
(function (global) {
  "use strict";

  /* ---------------------------------------------------------------------
   * Page sizes, in points. Width then height, portrait.
   * ------------------------------------------------------------------- */
  var PAGE_SIZES = {
    a4: { width: 595.28, height: 841.89, label: "A4 (210 x 297 mm)" },
    letter: { width: 612, height: 792, label: "US Letter (8.5 x 11 in)" },
  };

  var DEFAULT_PAGE_SIZE = "a4";
  var MARGIN = 56;

  /* Type sizes and leading. Leading is ~1.32x the size, which is loose
     enough that a dense Findings paragraph stays readable in print. */
  var TITLE_SIZE = 17;
  var BODY_SIZE = 9.5;
  var BODY_LEADING = 12.6;
  var HEAD_SIZE = 10.5;
  var META_SIZE = 9;
  var META_LEADING = 11.6;
  var SMALL_SIZE = 7.6;
  var SMALL_LEADING = 9.6;

  /* Vertical room the running header and the footer reserve, measured from
     the top and bottom margins inward. */
  var HEADER_SPACE = 26;
  var FOOTER_SPACE = 24;

  var SECTION_GAP = 9;

  /* ---------------------------------------------------------------------
   * Helvetica advance widths, WinAnsiEncoding codes 32..255.
   *
   * Source: Adobe Core 14 AFM metrics, Helvetica.afm, the WX field of each
   * CharMetrics line, mapped from glyph name to WinAnsi code. Units are
   * 1/1000 em. A zero is a code WinAnsiEncoding leaves undefined (127, 129,
   * 141, 143, 144, 157); encodeWinAnsi() never produces one.
   * ------------------------------------------------------------------- */
  var WIDTH_REGULAR = [
    278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
    556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,
    1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,
    667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,
    333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,
    556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,
    556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,
    0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,
    278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,
    400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,
    667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,
    722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,
    556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,
    556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500
  ];

  /** The same, from Helvetica-Bold.afm. */
  var WIDTH_BOLD = [
    278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,
    556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,
    975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,
    667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,
    333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,
    611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,
    556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,
    0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,
    278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,
    400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,
    722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,
    722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,
    556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,
    611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556
  ];

  /* ---------------------------------------------------------------------
   * Text encoding
   *
   * The fonts are declared /WinAnsiEncoding, so a string drawn into a page
   * is a sequence of WinAnsi bytes. WinAnsi is Windows code page 1252:
   * codes 32..126 are ASCII, 160..255 are Latin-1, and 128..159 hold the
   * typographic punctuation Latin-1 leaves out.
   *
   * Anything outside that has to be dealt with before it reaches the page.
   * Emitting the raw UTF-16 code unit, or the UTF-8 bytes, would draw
   * mojibake, which is the one outcome worse than a substitution: the
   * reader cannot tell it happened. So, in order:
   *
   *   1. a direct WinAnsi code if there is one (Flores, Müller, 37.5 °C,
   *      42 µV all survive unchanged — most accented European names are
   *      already in Latin-1),
   *   2. an explicit replacement for symbols this viewer actually produces
   *      (the Greek mu, the minus sign, <= and >=, the arrow),
   *   3. Unicode canonical decomposition with the combining marks dropped,
   *      where the runtime has String.prototype.normalize, so a Latin
   *      Extended-A name (Kowalczyk-Zarebska with an ogonek, Vaisala with
   *      a diaeresis on an a that Latin-1 has but a macron it does not)
   *      degrades to its base letters rather than to punctuation,
   *   4. a small table for the Latin letters that have no decomposition
   *      at all (l-stroke, d-stroke, dotless i),
   *   5. "?" — visible, countable, and obviously a substitution.
   *
   * A name that went through step 3 or 5 is spelled wrong on the page. That
   * is a real cost, and it is the reason this is documented here and in
   * README terms rather than buried: a reader checking the patient
   * identification on a PDF needs to know the spelling can have been
   * flattened, which is also why the header prints the Patient ID beside
   * the name.
   * ------------------------------------------------------------------- */

  /* Unicode code point -> WinAnsi code, for the 128..159 block only. The
     rest of WinAnsi is its own code point. */
  var HIGH_PUNCTUATION = {
    0x20ac: 128, 0x201a: 130, 0x0192: 131, 0x201e: 132, 0x2026: 133,
    0x2020: 134, 0x2021: 135, 0x02c6: 136, 0x2030: 137, 0x0160: 138,
    0x2039: 139, 0x0152: 140, 0x017d: 142, 0x2018: 145, 0x2019: 146,
    0x201c: 147, 0x201d: 148, 0x2022: 149, 0x2013: 150, 0x2014: 151,
    0x02dc: 152, 0x2122: 153, 0x0161: 154, 0x203a: 155, 0x0153: 156,
    0x017e: 158, 0x0178: 159,
  };

  /* Symbols worth spelling out rather than dropping. The keys are the
     characters this viewer's own strings contain: the measurement panel
     writes mm2 with a superscript two (already WinAnsi 178), the HU probe
     writes a middle dot (183), and the Greek mu turns up in pasted text
     where the micro sign was meant. */
  var SYMBOL_TEXT = {
    0x03bc: "\u00b5",      /* Greek small mu          -> micro sign       */
    0x2212: "-",           /* minus sign              -> hyphen           */
    0x2010: "-", 0x2011: "-",
    0x2248: "~",           /* almost equal to                             */
    0x2264: "<=", 0x2265: ">=",
    0x2260: "!=",
    0x2192: "->", 0x2190: "<-",
    0x00a0: " ",           /* no-break space          -> space            */
    0x2009: " ", 0x202f: " ", 0x2007: " ",
    0x2032: "'", 0x2033: "\"",
    0x2044: "/",
    0x0141: "L", 0x0142: "l",
    0x0110: "D", 0x0111: "d",
    0x0126: "H", 0x0127: "h",
    0x0131: "i", 0x0130: "I",
    0x014a: "N", 0x014b: "n",
    0x0166: "T", 0x0167: "t",
    0x1e9e: "SS",
  };

  var COMBINING_LO = 0x0300, COMBINING_HI = 0x036f;

  function winAnsiCodeFor(cp) {
    if (cp >= 32 && cp <= 126) return cp;
    if (cp >= 160 && cp <= 255) return cp;
    if (HIGH_PUNCTUATION[cp] !== undefined) return HIGH_PUNCTUATION[cp];
    return -1;
  }

  /**
   * Strip the combining marks off one character, where the runtime can
   * decompose it. Returns "" when nothing can be done.
   */
  function decompose(ch) {
    if (!String.prototype.normalize) return "";
    var nfd;
    try { nfd = ch.normalize("NFD"); } catch (err) { return ""; }
    if (nfd === ch) return "";
    var out = "";
    for (var i = 0; i < nfd.length; i++) {
      var cp = nfd.charCodeAt(i);
      if (cp >= COMBINING_LO && cp <= COMBINING_HI) continue;
      out += nfd.charAt(i);
    }
    return out;
  }

  /**
   * Turn a JavaScript string into a "WinAnsi string": one whose every char
   * code is a WinAnsi byte. Measuring and escaping both work on this form,
   * so what is measured is exactly what is drawn.
   *
   * Control characters become spaces. A line of text is drawn as one Tj and
   * a stray tab or vertical tab in it has no meaning on the page; turning
   * it into a space keeps the words apart rather than running them together.
   */
  function encodeWinAnsi(text) {
    var src = String(text == null ? "" : text);
    var out = "";
    for (var i = 0; i < src.length; i++) {
      var cp = src.charCodeAt(i);
      /* Surrogate pair: no WinAnsi code exists for anything above the BMP,
         and consuming both halves stops the low half becoming a second
         question mark. */
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < src.length) {
        var lo = src.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { out += "?"; i++; continue; }
      }
      if (cp < 32) { out += " "; continue; }
      var direct = winAnsiCodeFor(cp);
      if (direct >= 0) { out += String.fromCharCode(direct); continue; }
      var sym = SYMBOL_TEXT[cp];
      if (sym !== undefined) { out += encodeWinAnsi(sym); continue; }
      var folded = decompose(src.charAt(i));
      if (folded) {
        /* Recursive, because the base letter a decomposition leaves behind
           can itself be outside WinAnsi — and if it is, it reaches the "?"
           below on the way back. */
        out += encodeWinAnsi(folded);
        continue;
      }
      out += "?";
    }
    return out;
  }

  /** The advance width of an already-encoded WinAnsi string, in points. */
  function textWidth(winAnsi, size, bold) {
    var table = bold ? WIDTH_BOLD : WIDTH_REGULAR;
    var total = 0;
    for (var i = 0; i < winAnsi.length; i++) {
      var code = winAnsi.charCodeAt(i);
      var w = (code >= 32 && code <= 255) ? table[code - 32] : 0;
      /* An undefined WinAnsi code has no advance in the metrics; treat it
         as a space so a stray one cannot make a line measure short. */
      total += w || table[0];
    }
    return total * size / 1000;
  }

  /**
   * Break text into lines that fit `maxWidth`.
   *
   * Greedy, which is what every word processor does: take words until the
   * next one would not fit. Hard newlines in the source are kept, so a
   * Findings section typed as paragraphs stays as paragraphs. A single word
   * wider than the column — a long accession number, a URL — is split by
   * character rather than left to run off the page.
   *
   * Input is a raw string; it is encoded first, so the measurement is of
   * the glyphs that will actually be drawn.
   *
   * Runs of spaces and tabs collapse to one space, as they do in every
   * wrapped layout: a break can fall inside a run, and half a run of
   * indentation left at the head of the next line looks like a mistake.
   * Paragraph breaks survive, because those are newlines, not spaces.
   */
  function wrapText(text, maxWidth, size, bold) {
    /* Split before encoding: encodeWinAnsi() turns every control character
       into a space, newlines included, so splitting afterwards would find
       nothing and a report typed as paragraphs would come out as one block. */
    var paragraphs = String(text == null ? "" : text).split(/\r\n|[\r\n]/);
    var lines = [];
    for (var p = 0; p < paragraphs.length; p++) {
      var words = encodeWinAnsi(paragraphs[p]).split(/ +/)
        .filter(function (word) { return word.length > 0; });
      /* An empty paragraph is one blank line. Exactly one: the first draft
         of this pushed a blank both inside the word loop and after it, and
         every paragraph break in a report came out doubled. */
      if (!words.length) { lines.push(""); continue; }
      var line = "";
      for (var w = 0; w < words.length; w++) {
        var word = words[w];
        var candidate = line ? line + " " + word : word;
        if (textWidth(candidate, size, bold) <= maxWidth) { line = candidate; continue; }
        if (line) { lines.push(line); line = ""; }
        /* The word on its own may still be too wide. */
        while (textWidth(word, size, bold) > maxWidth && word.length > 1) {
          var cut = 1;
          while (cut < word.length &&
                 textWidth(word.slice(0, cut + 1), size, bold) <= maxWidth) cut++;
          lines.push(word.slice(0, cut));
          word = word.slice(cut);
        }
        line = word;
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  /**
   * Escape a WinAnsi string for PDF literal-string syntax (PS3 7.3.4.2).
   *
   * Backslash, and both parentheses, must be escaped or they end the string
   * early and corrupt everything after it in the content stream. Control
   * characters are written as octal escapes; they should already have been
   * turned into spaces by encodeWinAnsi(), and this is the second of the
   * two places that has to be right.
   */
  function escapeString(winAnsi) {
    var out = "";
    for (var i = 0; i < winAnsi.length; i++) {
      var c = winAnsi.charAt(i), code = winAnsi.charCodeAt(i);
      if (c === "\\" || c === "(" || c === ")") { out += "\\" + c; continue; }
      if (code < 32 || code === 127) {
        out += "\\" + ("00" + code.toString(8)).slice(-3);
        continue;
      }
      out += c;
    }
    return out;
  }

  /* ---------------------------------------------------------------------
   * Bytes
   * ------------------------------------------------------------------- */

  /** A string of char codes 0..255 as bytes. */
  function latin1(str) {
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function concatBytes(chunks) {
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].length;
    var out = new Uint8Array(total), at = 0;
    for (i = 0; i < chunks.length; i++) { out.set(chunks[i], at); at += chunks[i].length; }
    return out;
  }

  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var B64_REV = (function () {
    var m = {};
    for (var i = 0; i < B64.length; i++) m[B64.charAt(i)] = i;
    return m;
  })();

  /**
   * Decode base64 without atob() or Buffer, so this works the same in a tab
   * and in the node test. Whitespace and padding are skipped; anything else
   * outside the alphabet is an error rather than a silent zero, because a
   * truncated thumbnail would otherwise decode to a plausible-looking
   * shorter image.
   */
  function fromBase64(str) {
    var clean = String(str).replace(/[\s=]+/g, "");
    var out = new Uint8Array(Math.floor(clean.length * 3 / 4));
    var acc = 0, bits = 0, at = 0;
    for (var i = 0; i < clean.length; i++) {
      var v = B64_REV[clean.charAt(i)];
      if (v === undefined) throw new Error("Not base64 at offset " + i + ".");
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) { bits -= 8; out[at++] = (acc >> bits) & 0xff; }
    }
    return out.subarray(0, at);
  }

  /** Split a data: URL into its media type and bytes. */
  function dataUrlBytes(url) {
    var m = /^data:([^;,]*)(;base64)?,/.exec(String(url || ""));
    if (!m) throw new Error("Not a data: URL.");
    var body = String(url).slice(m[0].length);
    return {
      mime: (m[1] || "").toLowerCase(),
      bytes: m[2] ? fromBase64(body) : latin1(decodeURIComponent(body)),
    };
  }

  /* ---------------------------------------------------------------------
   * INFLATE — RFC 1951, with the RFC 1950 zlib wrapper
   *
   * Needed only to decode PNG. This is the algorithm from zlib's own `puff`
   * reference decoder: bits arrive least-significant first, Huffman codes
   * are built most-significant first, and a symbol is found by walking the
   * code lengths and comparing against the running count at each length.
   * It is slower than a table-driven decoder and about a fifth of the size,
   * which is the right trade for a few hundred kilobytes of thumbnail.
   * ------------------------------------------------------------------- */

  var LENGTH_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,
                     67,83,99,115,131,163,195,227,258];
  var LENGTH_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  var DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,
                   1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  var DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  var CLEN_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  function bitReader(src, pos) {
    return { src: src, pos: pos || 0, val: 0, cnt: 0 };
  }

  function takeBits(br, need) {
    var val = br.val, cnt = br.cnt;
    while (cnt < need) {
      if (br.pos >= br.src.length) {
        throw new Error("Compressed stream ended inside a code.");
      }
      val |= br.src[br.pos++] << cnt;
      cnt += 8;
    }
    br.val = val >>> need;
    br.cnt = cnt - need;
    return val & ((1 << need) - 1);
  }

  /** Canonical Huffman decoder from a list of code lengths. */
  function huffman(lengths) {
    var maxBits = 0, i;
    for (i = 0; i < lengths.length; i++) if (lengths[i] > maxBits) maxBits = lengths[i];
    var counts = new Int32Array(maxBits + 1);
    for (i = 0; i < lengths.length; i++) if (lengths[i]) counts[lengths[i]]++;
    var offsets = new Int32Array(maxBits + 2), total = 0;
    for (var b = 1; b <= maxBits; b++) { offsets[b] = total; total += counts[b]; }
    var symbols = new Int32Array(total);
    for (i = 0; i < lengths.length; i++) {
      if (lengths[i]) symbols[offsets[lengths[i]]++] = i;
    }
    return { counts: counts, symbols: symbols, maxBits: maxBits };
  }

  function decodeSymbol(br, table) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len <= table.maxBits; len++) {
      code |= takeBits(br, 1);
      var count = table.counts[len];
      if (code - first < count) return table.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("Invalid Huffman code in compressed stream.");
  }

  var FIXED_LIT = null, FIXED_DIST = null;
  function fixedTables() {
    if (FIXED_LIT) return;
    var lit = new Array(288), i;
    for (i = 0; i < 144; i++) lit[i] = 8;
    for (i = 144; i < 256; i++) lit[i] = 9;
    for (i = 256; i < 280; i++) lit[i] = 7;
    for (i = 280; i < 288; i++) lit[i] = 8;
    var dist = new Array(30);
    for (i = 0; i < 30; i++) dist[i] = 5;
    FIXED_LIT = huffman(lit);
    FIXED_DIST = huffman(dist);
  }

  /** Decode a raw DEFLATE stream. `expected` sizes the output buffer. */
  function inflateRaw(src, pos, expected) {
    var br = bitReader(src, pos);
    var out = new Uint8Array(Math.max(expected || 0, 1024));
    var at = 0;

    function room(n) {
      if (at + n <= out.length) return;
      var size = out.length * 2;
      while (size < at + n) size *= 2;
      var bigger = new Uint8Array(size);
      bigger.set(out.subarray(0, at));
      out = bigger;
    }

    for (;;) {
      var last = takeBits(br, 1);
      var type = takeBits(br, 2);
      if (type === 0) {
        /* Stored: byte-align, then a length and its complement. */
        br.val = 0; br.cnt = 0;
        if (br.pos + 4 > src.length) throw new Error("Truncated stored block.");
        var len = src[br.pos] | (src[br.pos + 1] << 8);
        var nlen = src[br.pos + 2] | (src[br.pos + 3] << 8);
        br.pos += 4;
        if ((len ^ 0xffff) !== nlen) throw new Error("Stored block length is corrupt.");
        if (br.pos + len > src.length) throw new Error("Truncated stored block.");
        room(len);
        out.set(src.subarray(br.pos, br.pos + len), at);
        at += len;
        br.pos += len;
      } else if (type === 1 || type === 2) {
        var litTable, distTable;
        if (type === 1) {
          fixedTables();
          litTable = FIXED_LIT;
          distTable = FIXED_DIST;
        } else {
          var hlit = takeBits(br, 5) + 257;
          var hdist = takeBits(br, 5) + 1;
          var hclen = takeBits(br, 4) + 4;
          var clens = new Array(19), i;
          for (i = 0; i < 19; i++) clens[i] = 0;
          for (i = 0; i < hclen; i++) clens[CLEN_ORDER[i]] = takeBits(br, 3);
          var clTable = huffman(clens);
          var lengths = new Array(hlit + hdist);
          i = 0;
          while (i < hlit + hdist) {
            var sym = decodeSymbol(br, clTable);
            if (sym < 16) { lengths[i++] = sym; continue; }
            var repeat, value = 0;
            if (sym === 16) {
              if (i === 0) throw new Error("Code-length repeat with nothing to repeat.");
              value = lengths[i - 1];
              repeat = 3 + takeBits(br, 2);
            } else if (sym === 17) {
              repeat = 3 + takeBits(br, 3);
            } else {
              repeat = 11 + takeBits(br, 7);
            }
            if (i + repeat > hlit + hdist) throw new Error("Code-length run overruns.");
            while (repeat--) lengths[i++] = value;
          }
          litTable = huffman(lengths.slice(0, hlit));
          distTable = huffman(lengths.slice(hlit));
        }
        for (;;) {
          var symbol = decodeSymbol(br, litTable);
          if (symbol < 256) { room(1); out[at++] = symbol; continue; }
          if (symbol === 256) break;
          symbol -= 257;
          if (symbol >= LENGTH_BASE.length) throw new Error("Invalid length code.");
          var length = LENGTH_BASE[symbol] + takeBits(br, LENGTH_EXTRA[symbol]);
          var dsym = decodeSymbol(br, distTable);
          if (dsym >= DIST_BASE.length) throw new Error("Invalid distance code.");
          var distance = DIST_BASE[dsym] + takeBits(br, DIST_EXTRA[dsym]);
          if (distance > at) throw new Error("Back-reference before the start of the stream.");
          room(length);
          var from = at - distance;
          /* Byte by byte on purpose: a run can overlap itself, which is how
             DEFLATE encodes a repeated byte. */
          for (var k = 0; k < length; k++) out[at++] = out[from + k];
        }
      } else {
        throw new Error("Reserved DEFLATE block type.");
      }
      if (last) break;
    }
    return out.subarray(0, at);
  }

  /** Decode a zlib (RFC 1950) stream: two header bytes, then DEFLATE. */
  function inflate(src, expected) {
    if (src.length < 2) throw new Error("Not a zlib stream: too short.");
    var cmf = src[0], flg = src[1];
    if ((cmf & 0x0f) !== 8) throw new Error("Not DEFLATE-compressed.");
    if (((cmf << 8) | flg) % 31 !== 0) throw new Error("zlib header check failed.");
    if (flg & 0x20) throw new Error("zlib preset dictionaries are not supported.");
    return inflateRaw(src, 2, expected);
  }

  /* ---------------------------------------------------------------------
   * PNG — the parts of the format a canvas thumbnail uses
   *
   * PNG stores every scanline prefixed with a filter byte, so decoding is
   * inflate, then undo the filter row by row, then flatten to the colour
   * space PDF wants. Alpha is composited over white, because that is the
   * colour of the page it lands on.
   * ------------------------------------------------------------------- */

  var PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
  var PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

  function be32(b, at) {
    return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  }

  function unfilter(raw, width, height, channels) {
    var stride = width * channels;
    var out = new Uint8Array(stride * height);
    var expected = (stride + 1) * height;
    if (raw.length < expected) {
      throw new Error("PNG pixel data is " + raw.length + " bytes, expected " + expected + ".");
    }
    for (var y = 0; y < height; y++) {
      var filter = raw[y * (stride + 1)];
      var src = y * (stride + 1) + 1;
      var dst = y * stride;
      var up = dst - stride;
      for (var x = 0; x < stride; x++) {
        var value = raw[src + x];
        var a = x >= channels ? out[dst + x - channels] : 0;
        var b = y > 0 ? out[up + x] : 0;
        var c = (x >= channels && y > 0) ? out[up + x - channels] : 0;
        switch (filter) {
          case 0: break;
          case 1: value += a; break;
          case 2: value += b; break;
          case 3: value += (a + b) >> 1; break;
          case 4:
            var p = a + b - c;
            var pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            value += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
            break;
          default: throw new Error("Unknown PNG filter type " + filter + " on row " + y + ".");
        }
        out[dst + x] = value & 0xff;
      }
    }
    return out;
  }

  /**
   * Decode a PNG to { width, height, channels: 1|3, data } where data is
   * tightly packed 8-bit samples — grey, or RGB triples.
   *
   * Refuses, with a reason the caller can print: interlaced images, 16-bit
   * depth, and palette images at a sub-byte depth. A canvas toDataURL
   * produces none of those.
   */
  function decodePng(bytes) {
    var i;
    for (i = 0; i < PNG_SIGNATURE.length; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) throw new Error("Not a PNG file.");
    }
    var at = 8, header = null, palette = null, idat = [], idatLength = 0;
    while (at + 8 <= bytes.length) {
      var length = be32(bytes, at);
      var type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
      var body = at + 8;
      if (body + length > bytes.length) throw new Error("PNG chunk " + type + " runs past the end.");
      if (type === "IHDR") {
        header = {
          width: be32(bytes, body),
          height: be32(bytes, body + 4),
          depth: bytes[body + 8],
          colorType: bytes[body + 9],
          interlace: bytes[body + 12],
        };
      } else if (type === "PLTE") {
        palette = bytes.subarray(body, body + length);
      } else if (type === "IDAT") {
        idat.push(bytes.subarray(body, body + length));
        idatLength += length;
      } else if (type === "IEND") {
        break;
      }
      at = body + length + 4;              /* chunk CRC is not checked */
    }
    if (!header) throw new Error("PNG has no IHDR.");
    if (!header.width || !header.height) throw new Error("PNG has a zero dimension.");
    if (header.interlace) throw new Error("Interlaced PNG is not decoded here.");
    if (header.depth !== 8) {
      throw new Error("PNG bit depth " + header.depth + " is not decoded here; only 8.");
    }
    var channels = PNG_CHANNELS[header.colorType];
    if (!channels) throw new Error("PNG colour type " + header.colorType + " is not known.");
    if (header.colorType === 3 && !palette) throw new Error("Palette PNG has no PLTE.");
    if (!idatLength) throw new Error("PNG has no IDAT.");

    var stride = header.width * channels;
    var raw = inflate(concatBytes(idat), (stride + 1) * header.height);
    var pixels = unfilter(raw, header.width, header.height, channels);
    var count = header.width * header.height;
    var out, p, s;

    if (header.colorType === 0) {
      return { width: header.width, height: header.height, channels: 1, data: pixels };
    }
    if (header.colorType === 4) {
      out = new Uint8Array(count);
      for (p = 0; p < count; p++) {
        var ga = pixels[p * 2 + 1] / 255;
        out[p] = Math.round(pixels[p * 2] * ga + 255 * (1 - ga));
      }
      return { width: header.width, height: header.height, channels: 1, data: out };
    }
    if (header.colorType === 2) {
      return { width: header.width, height: header.height, channels: 3, data: pixels };
    }
    if (header.colorType === 6) {
      out = new Uint8Array(count * 3);
      for (p = 0; p < count; p++) {
        var alpha = pixels[p * 4 + 3] / 255;
        for (s = 0; s < 3; s++) {
          out[p * 3 + s] = Math.round(pixels[p * 4 + s] * alpha + 255 * (1 - alpha));
        }
      }
      return { width: header.width, height: header.height, channels: 3, data: out };
    }
    /* Palette. */
    out = new Uint8Array(count * 3);
    for (p = 0; p < count; p++) {
      var entry = pixels[p] * 3;
      if (entry + 2 >= palette.length) throw new Error("Palette index past the end of PLTE.");
      out[p * 3] = palette[entry];
      out[p * 3 + 1] = palette[entry + 1];
      out[p * 3 + 2] = palette[entry + 2];
    }
    return { width: header.width, height: header.height, channels: 3, data: out };
  }

  /* ---------------------------------------------------------------------
   * JPEG — only enough to know what is in it
   *
   * The bytes go into the PDF untouched; all that is needed is the frame
   * header, for the size and the component count, and which kind of frame
   * it is. Baseline and extended-sequential go in as /DCTDecode. A
   * progressive frame is refused: PDF 1.4's DCTDecode filter is specified
   * against the sequential modes, and readers have historically drawn
   * nothing for a progressive stream.
   * ------------------------------------------------------------------- */
  function jpegInfo(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      throw new Error("Not a JPEG file.");
    }
    var at = 2;
    while (at + 1 < bytes.length) {
      if (bytes[at] !== 0xff) { at++; continue; }        /* resync on fill */
      var marker = bytes[at + 1];
      if (marker === 0xff) { at++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { at += 2; continue; }
      if (at + 3 >= bytes.length) break;
      var length = (bytes[at + 2] << 8) | bytes[at + 3];
      var isFrame = marker >= 0xc0 && marker <= 0xcf &&
        marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) {
        if (at + 9 >= bytes.length) throw new Error("Truncated JPEG frame header.");
        return {
          precision: bytes[at + 4],
          height: (bytes[at + 5] << 8) | bytes[at + 6],
          width: (bytes[at + 7] << 8) | bytes[at + 8],
          components: bytes[at + 9],
          progressive: marker === 0xc2 || marker === 0xca || marker === 0xce,
        };
      }
      if (marker === 0xda) break;                       /* scan: no frame seen */
      at += 2 + length;
    }
    throw new Error("JPEG has no frame header.");
  }

  /* ---------------------------------------------------------------------
   * Images, prepared for the page
   * ------------------------------------------------------------------- */

  /**
   * Turn one key image into something drawable.
   *
   * Returns { ok: true, ... } with the stream to embed, or { ok: false,
   * why } — which is not a failure of the export. The caller draws a box
   * saying `why` where the picture would have been.
   */
  function prepareImage(thumb) {
    var parsed;
    try { parsed = dataUrlBytes(thumb); }
    catch (err) { return { ok: false, why: "not an image the report can read" }; }

    if (parsed.mime === "image/jpeg" || parsed.mime === "image/jpg") {
      var info;
      try { info = jpegInfo(parsed.bytes); }
      catch (err2) { return { ok: false, why: err2.message.replace(/\.$/, "").toLowerCase() }; }
      if (info.progressive) {
        return { ok: false, why: "progressive JPEG cannot be embedded" };
      }
      if (info.components !== 1 && info.components !== 3) {
        return { ok: false, why: info.components + "-component JPEG cannot be embedded" };
      }
      if (info.precision !== 8) {
        return { ok: false, why: info.precision + "-bit JPEG cannot be embedded" };
      }
      return {
        ok: true,
        width: info.width,
        height: info.height,
        colorSpace: info.components === 1 ? "/DeviceGray" : "/DeviceRGB",
        filter: "/DCTDecode",
        stream: parsed.bytes,
      };
    }

    if (parsed.mime === "image/png") {
      var png;
      try { png = decodePng(parsed.bytes); }
      catch (err3) { return { ok: false, why: err3.message.replace(/\.$/, "").toLowerCase() }; }
      return {
        ok: true,
        width: png.width,
        height: png.height,
        colorSpace: png.channels === 1 ? "/DeviceGray" : "/DeviceRGB",
        filter: null,
        stream: png.data,
      };
    }

    if (parsed.mime === "image/webp") {
      return { ok: false, why: "WebP cannot be embedded in a PDF" };
    }
    return { ok: false, why: (parsed.mime || "unknown type") + " cannot be embedded" };
  }

  /* ---------------------------------------------------------------------
   * The statements this document always carries
   * ------------------------------------------------------------------- */

  var TOOL_LINE = "Drafted in CT Console, a personal image-review tool. " +
    "Not a medical device and not for primary diagnostic interpretation.";

  var SIGNATURE_DISCLAIMER = "This attribution is a name typed into a local " +
    "tool, not a verified electronic signature. It does not identify the " +
    "person who typed it, and the record it comes from is editable by anyone " +
    "with access to this browser profile.";

  var UNSIGNED_DISCLAIMER = "This report has not been signed. It is a working " +
    "draft and must not be acted on as a final report.";

  var IMAGE_DISCLAIMER = "Key images are screenshots of the viewer, " +
    "downsampled and recompressed for this document. They are not " +
    "diagnostic-quality originals, they do not carry the original pixel " +
    "values, and they must not be used for primary interpretation.";

  var FOOTER_LINE = "CT Console \u00b7 personal tool, not a medical device \u00b7 " +
    "not for primary diagnostic interpretation";

  /* ---------------------------------------------------------------------
   * Content-stream helpers
   * ------------------------------------------------------------------- */

  /** Numbers in a content stream: two decimals, no exponent, no noise. */
  function num(value) {
    var v = Math.round(value * 100) / 100;
    if (!isFinite(v)) v = 0;
    var s = v.toFixed(2);
    s = s.replace(/\.?0+$/, "");
    return s === "" || s === "-" ? "0" : s;
  }

  function textOp(x, y, winAnsi, size, bold, gray) {
    return "BT " + (gray == null ? "" : num(gray) + " g ") +
      "/" + (bold ? "F2" : "F1") + " " + num(size) + " Tf " +
      "1 0 0 1 " + num(x) + " " + num(y) + " Tm (" + escapeString(winAnsi) + ") Tj ET";
  }

  function ruleOp(x1, y, x2, gray, weight) {
    return "q " + num(weight || 0.5) + " w " + num(gray == null ? 0.75 : gray) + " G " +
      num(x1) + " " + num(y) + " m " + num(x2) + " " + num(y) + " l S Q";
  }

  /* ---------------------------------------------------------------------
   * build()
   *
   * The document description. Every field is optional; a caller that passes
   * {} gets a valid one-page PDF that says there is no report in it.
   *
   *   {
   *     pageSize:  "a4" | "letter"                default "a4"
   *     title:     string                         default "Radiology report"
   *     header:    [[label, value], ...]           the study identity, exactly
   *                                               the rows reportHeaderRows()
   *                                               builds in js/app.js. Rows
   *                                               with an empty value are
   *                                               dropped. The first two are
   *                                               repeated in the running
   *                                               header on every page.
   *     sections:  [{ heading, body }, ...]        in reading order; a section
   *                                               with no body is dropped
   *     images:    [{ thumb, caption }, ...]      key images, thumb being the
   *                                               data: URL js/report.js
   *                                               stores
   *     placeholders: [{ section, text }, ...]    unfilled template spans, to
   *                                               print as a warning block
   *     status: {
   *       label:     "Final \u00b7 v2"            CTReport.statusLabel()
   *       signed:    boolean                      CTReport.isSigned()
   *       signedBy:  string
   *       signedAt:  string                       ISO or already formatted
   *       updated:   string                       ISO or already formatted
   *       revisions: [{ rev, signedBy, signedAt }, ...]
   *     }
   *     credits:   [string, ...]                  template attributions
   *     generated: Date | string                   stamped in /Info and the
   *                                               title block; defaults to now
   *   }
   *
   * Returns a Uint8Array holding a complete PDF.
   * ------------------------------------------------------------------- */
  function build(doc) {
    var d = doc || {};
    var geom = PAGE_SIZES[String(d.pageSize || "").toLowerCase()] ||
      PAGE_SIZES[DEFAULT_PAGE_SIZE];
    var margin = typeof d.margin === "number" && d.margin >= 18 ? d.margin : MARGIN;
    var left = margin;
    var right = geom.width - margin;
    var column = right - left;

    var generated = d.generated instanceof Date ? d.generated
      : (d.generated ? new Date(d.generated) : new Date());
    if (isNaN(generated.getTime())) generated = new Date();

    /* ---- the running header's identity line ---- */
    var headerRows = (d.header || []).filter(function (row) {
      return row && row[0] && row[1];
    });
    var identity = headerRows.slice(0, 2).map(function (row) {
      return row[0] + ": " + row[1];
    }).join("   \u00b7   ") || "No study identification";

    /* ---- images, prepared before layout so sizes are known ---- */
    var images = (d.images || []).map(function (img) {
      var prepared = prepareImage(img && img.thumb);
      prepared.caption = (img && img.caption) || "";
      return prepared;
    });
    var embeddable = images.filter(function (img) { return img.ok; });
    embeddable.forEach(function (img, i) { img.name = "Im" + (i + 1); });

    /* ---- page flow ---- */
    var pages = [], page = null, y = 0;
    var topOfText = geom.height - margin - HEADER_SPACE;
    var bottomOfText = margin + FOOTER_SPACE;

    function newPage() {
      /* `uses` is the names of the images this page actually draws. A page
         could carry every image in its /Resources and still be valid, but
         then anything that enumerates a document's images per page — pypdf
         does — reports each one once per page. */
      page = { ops: [], uses: [] };
      pages.push(page);
      y = topOfText;
    }

    function room(height) { return y - height >= bottomOfText; }

    function put(op) { page.ops.push(op); }

    function line(text, size, leading, bold, gray, indent) {
      if (!room(leading)) newPage();
      y -= size;
      if (text) put(textOp(left + (indent || 0), y, text, size, bold, gray));
      y -= leading - size;
    }

    function paragraph(text, size, leading, bold, gray, indent) {
      var wrapped = wrapText(text, column - (indent || 0), size, bold);
      for (var i = 0; i < wrapped.length; i++) {
        line(wrapped[i], size, leading, bold, gray, indent);
      }
    }

    function gap(height) { y -= height; }

    newPage();

    /* ---- title block ---- */
    var title = encodeWinAnsi(d.title || "Radiology report");
    y -= TITLE_SIZE;
    put(textOp(left, y, title, TITLE_SIZE, true));
    y -= 6;
    put(ruleOp(left, y, right, 0.6, 0.8));
    y -= 12;
    paragraph(TOOL_LINE, SMALL_SIZE, SMALL_LEADING, false, 0.35);
    gap(4);

    /* ---- study identification ---- */
    if (headerRows.length) {
      var labelWidth = 0;
      headerRows.forEach(function (row) {
        var w = textWidth(encodeWinAnsi(row[0]), META_SIZE, true);
        if (w > labelWidth) labelWidth = w;
      });
      labelWidth += 10;
      headerRows.forEach(function (row) {
        if (!room(META_LEADING)) newPage();
        y -= META_SIZE;
        put(textOp(left, y, encodeWinAnsi(row[0]), META_SIZE, true, 0.35));
        var valueLines = wrapText(row[1], column - labelWidth, META_SIZE, false);
        put(textOp(left + labelWidth, y, valueLines[0] || "", META_SIZE, false));
        y -= META_LEADING - META_SIZE;
        for (var i = 1; i < valueLines.length; i++) {
          line(valueLines[i], META_SIZE, META_LEADING, false, null, labelWidth);
        }
      });
      gap(3);
      put(ruleOp(left, y, right, 0.5, 0.85));
      gap(10);
    } else {
      paragraph("No study was open when this report was exported, so it " +
        "carries no patient or study identification.", META_SIZE, META_LEADING, false, 0.35);
      gap(8);
    }

    /* ---- the status band, before the text rather than after it ---- */
    var status = d.status || {};
    var statusLabel = status.label || "Draft \u2014 not signed";
    paragraph("STATUS: " + statusLabel, HEAD_SIZE, HEAD_SIZE + 3, true);
    gap(2);
    if (!status.signed) {
      paragraph(UNSIGNED_DISCLAIMER, SMALL_SIZE, SMALL_LEADING, false, 0.2);
    }
    gap(8);

    /* ---- sections ---- */
    function heading(text) {
      if (!room(HEAD_SIZE + BODY_LEADING * 2)) newPage();
      y -= HEAD_SIZE;
      put(textOp(left, y, encodeWinAnsi(text.toUpperCase()), HEAD_SIZE, true));
      y -= 4;
      put(ruleOp(left, y, right, 0.4, 0.85));
      y -= 7;
    }

    var sections = (d.sections || []).filter(function (s) {
      return s && s.heading && String(s.body || "").trim();
    });

    sections.forEach(function (section) {
      heading(section.heading);
      var body = wrapText(String(section.body).trim(), column, BODY_SIZE, false);
      for (var i = 0; i < body.length; i++) {
        if (!room(BODY_LEADING)) {
          newPage();
          /* A section that spills says so where it resumes, so a page read
             on its own is not mistaken for the start of the section. */
          heading(section.heading + " (continued)");
        }
        y -= BODY_SIZE;
        if (body[i]) put(textOp(left, y, body[i], BODY_SIZE, false));
        y -= BODY_LEADING - BODY_SIZE;
      }
      gap(SECTION_GAP);
    });

    if (!sections.length) {
      paragraph("This report has no text in it.", BODY_SIZE, BODY_LEADING, false, 0.35);
      gap(SECTION_GAP);
    }

    /* ---- unfilled placeholders ---- */
    var placeholders = (d.placeholders || []).filter(function (h) { return h && h.text; });
    if (placeholders.length) {
      heading("Unfilled placeholders (" + placeholders.length + ")");
      paragraph("Spans a template left to be filled in and which are still " +
        "empty. A template states normal findings by default, so an " +
        "unfilled span is unfinished work, not an omission of no " +
        "consequence.", SMALL_SIZE, SMALL_LEADING, false, 0.2);
      gap(3);
      placeholders.forEach(function (h) {
        paragraph("\u2022 " + (h.section ? h.section + ": " : "") + h.text,
          BODY_SIZE, BODY_LEADING, false, null, 4);
      });
      gap(SECTION_GAP);
    }

    /* ---- key images ---- */
    if (images.length) {
      heading("Key images (" + images.length + ")");
      paragraph(IMAGE_DISCLAIMER, SMALL_SIZE, SMALL_LEADING, false, 0.2);
      gap(6);

      images.forEach(function (img, index) {
        var captionText = (index + 1) + ". " + (img.caption || "(no caption)");
        var captionLines = wrapText(captionText, column, META_SIZE, false);
        var captionHeight = captionLines.length * META_LEADING;
        var boxWidth, boxHeight;

        if (img.ok) {
          /* Drawn at about 96 dpi (0.75 pt per pixel), which keeps a
             220 px thumbnail crisp instead of stretching it across the
             column, then clamped into the space a report page can spare. */
          boxWidth = img.width * 0.75;
          boxHeight = img.height * 0.75;
          var maxWidth = column * 0.62, maxHeight = 220, minWidth = 140;
          if (boxWidth < minWidth) {
            boxHeight *= minWidth / boxWidth;
            boxWidth = minWidth;
          }
          if (boxWidth > maxWidth) {
            boxHeight *= maxWidth / boxWidth;
            boxWidth = maxWidth;
          }
          if (boxHeight > maxHeight) {
            boxWidth *= maxHeight / boxHeight;
            boxHeight = maxHeight;
          }
        } else {
          boxWidth = column * 0.62;
          boxHeight = 54;
        }

        if (!room(boxHeight + captionHeight + 12)) newPage();
        y -= boxHeight;
        if (img.ok) {
          page.uses.push(img.name);
          put("q " + num(boxWidth) + " 0 0 " + num(boxHeight) + " " +
            num(left) + " " + num(y) + " cm /" + img.name + " Do Q");
        } else {
          /* Visible, outlined, and it says why. Never nothing. */
          put("q 0.6 w 0.55 G 0.96 0.96 0.96 rg " +
            num(left) + " " + num(y) + " " + num(boxWidth) + " " + num(boxHeight) +
            " re B Q");
          var whyLines = wrapText("Image not embedded: " + img.why + ".",
            boxWidth - 16, SMALL_SIZE, false);
          for (var w = 0; w < whyLines.length && w < 3; w++) {
            put(textOp(left + 8, y + boxHeight - 16 - w * SMALL_LEADING,
              whyLines[w], SMALL_SIZE, false, 0.25));
          }
        }
        y -= 5;
        for (var c = 0; c < captionLines.length; c++) {
          y -= META_SIZE;
          put(textOp(left, y, captionLines[c], META_SIZE, false, 0.15));
          y -= META_LEADING - META_SIZE;
        }
        gap(10);
      });
      gap(SECTION_GAP - 10);
    }

    /* ---- signature block ---- */
    heading("Status and attribution");
    paragraph(statusLabel, BODY_SIZE, BODY_LEADING, true);
    if (status.signed && status.signedBy) {
      paragraph("Reported by: " + status.signedBy, BODY_SIZE, BODY_LEADING, false);
      if (status.signedAt) {
        paragraph("Signed: " + when(status.signedAt), BODY_SIZE, BODY_LEADING, false);
      }
      gap(2);
      paragraph(SIGNATURE_DISCLAIMER, SMALL_SIZE, SMALL_LEADING, false, 0.2);
    } else {
      gap(2);
      paragraph(UNSIGNED_DISCLAIMER, SMALL_SIZE, SMALL_LEADING, false, 0.2);
    }
    if (status.updated) {
      gap(2);
      paragraph("Last edited: " + when(status.updated), SMALL_SIZE, SMALL_LEADING, false, 0.35);
    }
    gap(SECTION_GAP);

    var revisions = (status.revisions || []).filter(function (r) { return r && r.rev; });
    if (revisions.length) {
      heading("Amendment history");
      paragraph("Superseded revisions of this report, newest first. The " +
        "wording below was issued and then replaced; a reader who acted on " +
        "an earlier revision read one of these.", SMALL_SIZE, SMALL_LEADING, false, 0.2);
      gap(3);
      revisions.slice().reverse().forEach(function (r) {
        paragraph("v" + r.rev + " \u2014 " + (r.signedBy || "unsigned") +
          (r.signedAt ? ", " + when(r.signedAt) : "") + " (superseded)",
          BODY_SIZE, BODY_LEADING, false, null, 4);
      });
      gap(SECTION_GAP);
    }

    /* ---- credits ---- */
    var credits = (d.credits || []).filter(function (c) { return c; });
    if (credits.length) {
      heading("Template attribution");
      credits.forEach(function (c) {
        paragraph(c, SMALL_SIZE, SMALL_LEADING, false, 0.25);
      });
      gap(SECTION_GAP);
    }

    paragraph("Exported " + when(generated.toISOString()) + " \u00b7 " + geom.label +
      " \u00b7 page size and layout generated by CT Console.",
      SMALL_SIZE, SMALL_LEADING, false, 0.4);

    /* ---- running header and footer, now that the count is known ---- */
    var identityLine = wrapText(identity, column - 70, SMALL_SIZE, false)[0] || "";
    var footerLine = wrapText(FOOTER_LINE, column - 70, SMALL_SIZE, false)[0] || "";
    pages.forEach(function (p, index) {
      var pageLabel = encodeWinAnsi("Page " + (index + 1) + " of " + pages.length);
      var head = [];
      head.push(textOp(left, geom.height - margin - 8, identityLine, SMALL_SIZE, false, 0.35));
      head.push(textOp(right - textWidth(pageLabel, SMALL_SIZE, false),
        geom.height - margin - 8, pageLabel, SMALL_SIZE, false, 0.35));
      head.push(ruleOp(left, geom.height - margin - 14, right, 0.4, 0.88));
      p.ops = head.concat(p.ops);
      p.ops.push(ruleOp(left, margin + 15, right, 0.4, 0.88));
      p.ops.push(textOp(left, margin + 5, footerLine, SMALL_SIZE, false, 0.45));
      p.ops.push(textOp(right - textWidth(pageLabel, SMALL_SIZE, false),
        margin + 5, pageLabel, SMALL_SIZE, false, 0.45));
    });

    return serialise(d, geom, pages, embeddable, generated);
  }

  /**
   * An ISO timestamp as something a reader can read, or the caller's own
   * string if it is not a timestamp. toLocaleString() is what the text
   * export uses, so the two agree.
   */
  function when(value) {
    var s = String(value == null ? "" : value);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return s;
    var at = new Date(s);
    return isNaN(at.getTime()) ? s : at.toLocaleString();
  }

  /* ---------------------------------------------------------------------
   * Serialisation: objects, the cross-reference table, the trailer
   * ------------------------------------------------------------------- */

  /**
   * A PDF *text* string, for /Info and anywhere else outside a content
   * stream. These are not WinAnsi: a literal one is read as PDFDocEncoding,
   * which differs from WinAnsi across 0x18-0x1F and 0x80-0x9F — so an em
   * dash written as WinAnsi 0x97 in /Title comes back as something else
   * entirely. Plain ASCII goes in as a literal; anything else goes in as
   * UTF-16BE with a byte-order mark, which is unambiguous and also keeps
   * the accents a patient's name has rather than folding them.
   */
  function pdfTextString(text) {
    var src = String(text == null ? "" : text);
    var ascii = true, i;
    for (i = 0; i < src.length; i++) {
      var c = src.charCodeAt(i);
      if (c < 32 || c > 126) { ascii = false; break; }
    }
    if (ascii) return "(" + escapeString(src) + ")";
    var hex = "FEFF";
    for (i = 0; i < src.length; i++) {
      hex += ("000" + src.charCodeAt(i).toString(16).toUpperCase()).slice(-4);
    }
    return "<" + hex + ">";
  }

  function pdfDate(at) {
    function two(n) { return (n < 10 ? "0" : "") + n; }
    return "D:" + at.getUTCFullYear() + two(at.getUTCMonth() + 1) + two(at.getUTCDate()) +
      two(at.getUTCHours()) + two(at.getUTCMinutes()) + two(at.getUTCSeconds()) + "Z";
  }

  function serialise(d, geom, pages, images, generated) {
    /* Object numbers are fixed in advance so dictionaries can refer to each
       other without a second pass. */
    var IMAGE_BASE = 6;
    var PAGE_BASE = IMAGE_BASE + images.length;
    function contentNumber(i) { return PAGE_BASE + i * 2; }
    function pageNumber(i) { return PAGE_BASE + i * 2 + 1; }

    var objects = [];
    function add(number, body, stream) {
      objects.push({ number: number, body: body, stream: stream || null });
    }

    var kids = pages.map(function (p, i) { return pageNumber(i) + " 0 R"; }).join(" ");
    add(1, "<< /Type /Catalog /Pages 2 0 R >>");
    add(2, "<< /Type /Pages /Count " + pages.length + " /Kids [ " + kids + " ] >>");
    add(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    add(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    add(5, "<< /Producer " + pdfTextString("CT Console PDF writer") +
      " /Creator " + pdfTextString("CT Console") +
      " /Title " + pdfTextString(d.title || "Radiology report") +
      " /CreationDate (" + pdfDate(generated) + ") >>");

    images.forEach(function (img, i) {
      var dict = "<< /Type /XObject /Subtype /Image" +
        " /Width " + img.width + " /Height " + img.height +
        " /ColorSpace " + img.colorSpace + " /BitsPerComponent 8" +
        (img.filter ? " /Filter " + img.filter : "") +
        " /Length " + img.stream.length + " >>";
      add(IMAGE_BASE + i, dict, img.stream);
    });

    var numberOfImage = {};
    images.forEach(function (img, i) { numberOfImage[img.name] = IMAGE_BASE + i; });

    pages.forEach(function (p, i) {
      var used = (p.uses || []).filter(function (name, at) {
        return numberOfImage[name] !== undefined && (p.uses || []).indexOf(name) === at;
      });
      var xobjects = used.map(function (name) {
        return "/" + name + " " + numberOfImage[name] + " 0 R";
      }).join(" ");
      var resources = "<< /Font << /F1 3 0 R /F2 4 0 R >>" +
        (used.length ? " /XObject << " + xobjects + " >>" : "") + " >>";
      var stream = latin1(p.ops.join("\n") + "\n");
      add(contentNumber(i), "<< /Length " + stream.length + " >>", stream);
      add(pageNumber(i), "<< /Type /Page /Parent 2 0 R" +
        " /MediaBox [ 0 0 " + num(geom.width) + " " + num(geom.height) + " ]" +
        " /Resources " + resources +
        " /Contents " + contentNumber(i) + " 0 R >>");
    });

    objects.sort(function (a, b) { return a.number - b.number; });

    var chunks = [];
    var at = 0;
    function emit(bytes) { chunks.push(bytes); at += bytes.length; }
    function emitText(str) { emit(latin1(str)); }

    /* The binary comment on line 2 is what tells a transfer agent this is
       not a text file; without it, something well-meaning converts the line
       endings and the xref offsets all become wrong. */
    emitText("%PDF-1.4\n");
    emit(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    var offsets = [];
    objects.forEach(function (obj) {
      offsets[obj.number] = at;
      emitText(obj.number + " 0 obj\n" + obj.body + "\n");
      if (obj.stream) {
        emitText("stream\n");
        emit(obj.stream);
        emitText("\nendstream\n");
      }
      emitText("endobj\n");
    });

    var size = objects.length + 1;
    var xrefAt = at;
    emitText("xref\n0 " + size + "\n");
    emitText("0000000000 65535 f \n");
    for (var n = 1; n < size; n++) {
      var offset = offsets[n] || 0;
      emitText(("0000000000" + offset).slice(-10) + " 00000 n \n");
    }
    emitText("trailer\n<< /Size " + size + " /Root 1 0 R /Info 5 0 R >>\n" +
      "startxref\n" + xrefAt + "\n%%EOF\n");

    return concatBytes(chunks);
  }

  global.CTPdf = {
    PAGE_SIZES: PAGE_SIZES,
    MARGIN: MARGIN,
    BODY_SIZE: BODY_SIZE,
    WIDTH_REGULAR: WIDTH_REGULAR,
    WIDTH_BOLD: WIDTH_BOLD,
    TOOL_LINE: TOOL_LINE,
    SIGNATURE_DISCLAIMER: SIGNATURE_DISCLAIMER,
    UNSIGNED_DISCLAIMER: UNSIGNED_DISCLAIMER,
    IMAGE_DISCLAIMER: IMAGE_DISCLAIMER,
    FOOTER_LINE: FOOTER_LINE,
    build: build,
    encodeWinAnsi: encodeWinAnsi,
    escapeString: escapeString,
    pdfTextString: pdfTextString,
    textWidth: textWidth,
    wrapText: wrapText,
    inflate: inflate,
    decodePng: decodePng,
    jpegInfo: jpegInfo,
    prepareImage: prepareImage,
    dataUrlBytes: dataUrlBytes,
    fromBase64: fromBase64,
  };
})(typeof window !== "undefined" ? window : globalThis);
