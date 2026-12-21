/*
 * Measuring from vector PDF drawings.
 * Reads the line work and text of one PDF page (through pdf.js), finds the
 * sheet scale, checks it against the written dimension strings, and snaps
 * clicked points to the drawn lines. All coordinates are PDF points with the
 * origin at the top left of the page as it is viewed (1 pt = 1/72 in).
 * Works in the browser (window.Measure) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Measure = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- text parsing -------------------------------------------------------
  function frac(s) {
    s = String(s).trim();
    const m = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);
    if (m) return +m[1] + m[2] / m[3];
    const f = s.match(/^(\d+)\/(\d+)$/);
    if (f) return f[1] / f[2];
    return parseFloat(s);
  }
  const UF = { '¼': ' 1/4', '½': ' 1/2', '¾': ' 3/4', '⅛': ' 1/8', '⅜': ' 3/8', '⅝': ' 5/8', '⅞': ' 7/8', '’': "'", '′': "'", '”': '"', '″': '"', '“': '"' };
  function clean(s) { return String(s).replace(/[¼½¾⅛⅜⅝⅞’′”″“]/g, c => UF[c]).replace(/\s+/g, ' ').trim(); }

  // Sheet scale text to PDF points per foot of the real building.
  // 1/8" = 1'-0"  ->  0.125 in of paper per ft  ->  9 pt per ft.
  // 1" = 20'      ->  1/20 in of paper per ft   ->  3.6 pt per ft.
  function parseScale(text) {
    // OCR gives curly quotes and drops the foot mark ("1-0"); take those too
    const s = clean(text).toUpperCase().replace(/[\u201C\u201D\u2033]/g, '"').replace(/[\u2018\u2019\u2032`]/g, "'").replace(/''/g, '"');
    // OCR can also drop the inch mark: "1/4 = 1'-0""
    const loose = s.match(/(\d+\/\d+|\d+\s+\d+\/\d+)\s*"?\s*=\s*1\s*'\s*-\s*0/);
    if (loose && !/"/.test(loose[0])) return { ptPerFt: frac(loose[1]) * 72, label: `${loose[1].trim()}" = 1'-0"` };
    let m = s.match(/(\d+(?:\s+\d+\/\d+)?|\d+\/\d+)\s*"\s*=\s*1\s*'?\s*-\s*0\s*"?|(\d+(?:\s+\d+\/\d+)?|\d+\/\d+)\s*"\s*=\s*1\s*'\s*-?\s*0\s*"?/);
    if (m) return { ptPerFt: frac(m[1] || m[2]) * 72, label: `${(m[1] || m[2]).trim()}" = 1'-0"` };
    // "SCALE: 1/4"" with the rest of the note lost
    // "SCALE: 1/4"", "SCALE: 1/2" =" or "SCALE: 1/4" = 71'" (OCR lost the 1'-0"): a fraction scale is architectural
    m = s.match(/SCALE\s*:?\s*(\d+\/\d+|\d+\s+\d+\/\d+)\s*"?\s*(?:=\s*[^A-Z=]{0,8})?$/);
    if (m) return { ptPerFt: frac(m[1]) * 72, label: `${m[1]}" = 1'-0"`, partial: true };
    m = s.match(/1\s*"\s*=\s*(\d+(?:\.\d+)?)\s*'(?!\s*-\s*\d)/);
    if (m) return { ptPerFt: 72 / +m[1], label: m[0].replace(/\s+/g, ' ') };
    return null;
  }

  // Written dimension like 12'-2 3/8" or 7'-11 1/2" or 5'-0" to feet. Strict, so
  // elevations, notes and sizes are not taken as dimensions.
  function parseDim(text) {
    const s = clean(text);
    // a typical-dimension or clear-dimension tag after it ("10'-0" TYP", "3'-0" CLR.") is still a dimension
    const m = s.replace(/\s*\(?\b(?:TYP|TYPICAL|CLR|CLEAR|EQ|O\.?C)\b\.?\)?\.?$/i, '').match(/^(\d+)\s*'\s*-\s*(\d+)(?:\s+(\d+)\/(\d+))?\s*"$/);
    if (!m) return null;
    return +m[1] + (+m[2] + (m[3] ? m[3] / m[4] : 0)) / 12;
  }

  function fmtFtIn(ft) {
    const neg = ft < 0; ft = Math.abs(ft);
    let inch = Math.round(ft * 12 * 8) / 8; // nearest 1/8"
    let f = Math.floor(inch / 12); inch -= f * 12;
    let whole = Math.floor(inch), e = Math.round((inch - whole) * 8);
    if (e === 8) { whole++; e = 0; }
    if (whole === 12) { f++; whole = 0; }
    let fr = '';
    if (e) { let n = e, d = 8; while (n % 2 === 0) { n /= 2; d /= 2; } fr = ` ${n}/${d}`; }
    return `${neg ? '-' : ''}${f}'-${whole}${fr}"`;
  }

  // ---- reading a pdf.js page ----------------------------------------------
  function mul(m, n) { // 2D affine [a b c d e f]
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  }
  function ap(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }

  // Returns { width, height, segs: Float64Array [x0,y0,x1,y1,...], texts: [...] }
  async function readPage(page, pdfjsLib) {
    const OPS = pdfjsLib.OPS;
    const vp = page.getViewport({ scale: 1 });
    const V = vp.transform; // PDF user space -> top-left points
    const ops = await page.getOperatorList();
    const segs = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const push = (m, x0, y0, x1, y1) => {
      const a = ap(m, x0, y0), b = ap(m, x1, y1);
      if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 0.3) return;
      segs.push(a[0], a[1], b[0], b[1]);
    };
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = mul(ctm, args);
      else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (args[0]) ctm = mul(ctm, args[0]); }
      else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.constructPath) {
        const m = mul(V, ctm);
        const pops = args[0], pa = args[1];
        let k = 0, cx = 0, cy = 0, sx = 0, sy = 0;
        for (const op of pops) {
          if (op === OPS.moveTo) { cx = sx = pa[k++]; cy = sy = pa[k++]; }
          else if (op === OPS.lineTo) { const x = pa[k++], y = pa[k++]; push(m, cx, cy, x, y); cx = x; cy = y; }
          else if (op === OPS.curveTo) { k += 4; const x = pa[k++], y = pa[k++]; cx = x; cy = y; }
          else if (op === OPS.curveTo2 || op === OPS.curveTo3) { k += 2; const x = pa[k++], y = pa[k++]; cx = x; cy = y; }
          else if (op === OPS.closePath) { push(m, cx, cy, sx, sy); cx = sx; cy = sy; }
          else if (op === OPS.rectangle) {
            const x = pa[k++], y = pa[k++], w = pa[k++], h = pa[k++];
            push(m, x, y, x + w, y); push(m, x + w, y, x + w, y + h); push(m, x + w, y + h, x, y + h); push(m, x, y + h, x, y);
            cx = sx = x; cy = sy = y;
          }
        }
      }
    }
    const tc = await page.getTextContent();
    const texts = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = it.transform;
      const size = Math.hypot(t[0], t[1]) || Math.hypot(t[2], t[3]);
      if (!size) continue;
      const u = [t[0] / size, t[1] / size];
      const vn = Math.hypot(t[2], t[3]) || 1, v = [t[2] / vn, t[3] / vn];
      const w = it.width || 0;
      const o = [t[4], t[5]];
      const pts = [o, [o[0] + u[0] * w, o[1] + u[1] * w], [o[0] + v[0] * size, o[1] + v[1] * size], [o[0] + u[0] * w + v[0] * size, o[1] + u[1] * w + v[1] * size]]
        .map(p => ap(V, p[0], p[1]));
      const o2 = pts[0], e2 = pts[1], up2 = pts[2];
      const dir = [e2[0] - o2[0], e2[1] - o2[1]], dl = Math.hypot(dir[0], dir[1]) || 1;
      const upd = [up2[0] - o2[0], up2[1] - o2[1]], ul = Math.hypot(upd[0], upd[1]) || 1;
      texts.push({
        str: it.str, size,
        x0: Math.min(...pts.map(p => p[0])), x1: Math.max(...pts.map(p => p[0])),
        y0: Math.min(...pts.map(p => p[1])), y1: Math.max(...pts.map(p => p[1])),
        ox: o2[0], oy: o2[1], dx: dir[0] / dl, dy: dir[1] / dl, ux: upd[0] / ul, uy: upd[1] / ul, len: dl
      });
    }
    // AutoCAD draws SHX fonts as line work, but its PDF export keeps the words as
    // hidden "AutoCAD SHX Text" comment boxes. Read those as text too.
    let annots = [];
    try { annots = await page.getAnnotations(); } catch (e) { annots = []; }
    for (const a of annots) {
      const str = a.contentsObj && a.contentsObj.str || a.contents || '';
      if (!str.trim() || !a.rect || a.subtype === 'Link' || a.subtype === 'Widget') continue;
      const p0 = ap(V, a.rect[0], a.rect[1]), p1 = ap(V, a.rect[2], a.rect[3]);
      const x0 = Math.min(p0[0], p1[0]), x1 = Math.max(p0[0], p1[0]), y0 = Math.min(p0[1], p1[1]), y1 = Math.max(p0[1], p1[1]);
      const rows = str.split(/\r\n|\r|\n/).map(r => r.trim()).filter(Boolean);
      const w = x1 - x0, h = y1 - y0;
      // a tall narrow box holding a long word reads bottom to top
      const longest = Math.max(...rows.map(r => r.length));
      const vertical = h > w * 1.5 && longest > 2;
      rows.forEach((r, i) => {
        if (!vertical) {
          const rh = h / rows.length, yb = y0 + rh * (i + 1);
          texts.push({ str: r, size: rh * 0.8, x0, x1, y0: yb - rh, y1: yb, ox: x0, oy: yb, dx: 1, dy: 0, ux: 0, uy: -1, len: w, shx: true });
        } else {
          const rw = w / rows.length, xb = x0 + rw * (i + 1);
          texts.push({ str: r, size: rw * 0.8, x0: xb - rw, x1: xb, y0, y1, ox: xb, oy: y1, dx: 0, dy: -1, ux: -1, uy: 0, len: h, shx: true });
        }
      });
    }
    return { width: vp.width, height: vp.height, segs: Float64Array.from(segs), texts: joinTexts(texts) };
  }

  // pdf.js can split one string into several items; join pieces on the same
  // baseline that touch, so 12'-2 and 3/8" become one dimension.
  function joinTexts(texts) {
    const out = [];
    const sorted = texts.slice().sort((a, b) => (a.dy - b.dy) || (a.dx - b.dx) || ((a.oy * a.dx - a.ox * a.dy) - (b.oy * b.dx - b.ox * b.dy)) || ((a.ox * a.dx + a.oy * a.dy) - (b.ox * b.dx + b.oy * b.dy)));
    for (const t of sorted) {
      const p = out[out.length - 1];
      if (p && Math.abs(p.dx - t.dx) < 0.01 && Math.abs(p.dy - t.dy) < 0.01 && Math.abs(p.size - t.size) < 0.5) {
        const off = (t.oy - p.oy) * p.dx - (t.ox - p.ox) * p.dy; // across the line
        const along = (t.ox - p.ox) * p.dx + (t.oy - p.oy) * p.dy; // along the line
        if (Math.abs(off) < 0.6 && along >= p.len - 0.6 && along <= p.len + p.size * 1.1) {
          const gap = along - p.len;
          p.str += (gap > p.size * 0.15 ? ' ' : '') + t.str;
          p.len = along + t.len;
          p.x0 = Math.min(p.x0, t.x0); p.x1 = Math.max(p.x1, t.x1); p.y0 = Math.min(p.y0, t.y0); p.y1 = Math.max(p.y1, t.y1);
          continue;
        }
      }
      out.push(Object.assign({}, t));
    }
    return out;
  }

  // ---- geometry -----------------------------------------------------------
  // Horizontal and vertical lines, with dashed or broken pieces on the same
  // line joined when the gap is small.
  function axisLines(segs, gap) {
    gap = gap == null ? 1 : gap;
    const H = new Map(), V = new Map();
    for (let i = 0; i < segs.length; i += 4) {
      const x0 = segs[i], y0 = segs[i + 1], x1 = segs[i + 2], y1 = segs[i + 3];
      if (Math.abs(y0 - y1) < 0.3 && Math.abs(x1 - x0) > 3) {
        const k = Math.round(y0 * 10) / 10; if (!H.has(k)) H.set(k, []); H.get(k).push([Math.min(x0, x1), Math.max(x0, x1)]);
      } else if (Math.abs(x0 - x1) < 0.3 && Math.abs(y1 - y0) > 3) {
        const k = Math.round(x0 * 10) / 10; if (!V.has(k)) V.set(k, []); V.get(k).push([Math.min(y0, y1), Math.max(y0, y1)]);
      }
    }
    const merge = m => {
      const out = [];
      for (const [k, iv] of m) {
        iv.sort((a, b) => a[0] - b[0]);
        let [s, e] = iv[0];
        for (const [a, b] of iv.slice(1)) { if (a <= e + gap) e = Math.max(e, b); else { out.push([k, s, e]); s = a; e = b; } }
        out.push([k, s, e]);
      }
      return out;
    };
    return { H: merge(H), V: merge(V) };
  }

  // For each written dimension, find the dimension line it sits on and
  // measure it. Returns rows with written and measured lengths in points.
  function dimensionChecks(geom) {
    const { H, V } = geom._axis || (geom._axis = axisLines(geom.segs, -0.05));
    const rows = [];
    for (const t of geom.texts) {
      const ft = parseDim(t.str);
      if (ft == null || ft <= 0) continue;
      let lens = [];
      if (Math.abs(t.dy) < 0.02) { // horizontal text
        const c = (t.x0 + t.x1) / 2, base = t.oy, below = Math.sign(-t.uy) || 1;
        for (const l of H) if (l[1] - 0.5 < c && c < l[2] + 0.5) { const off = (l[0] - base) * below; if (off > -2 && off < 9 && l[2] - l[1] > t.len - 40) lens.push([l[2] - l[1], Math.abs((l[1] + l[2]) / 2 - c), 'h' + l.join()]); }
      } else if (Math.abs(t.dx) < 0.02) { // vertical text
        const c = (t.y0 + t.y1) / 2, base = t.ox, side = Math.sign(-t.ux) || 1;
        for (const l of V) if (l[1] - 0.5 < c && c < l[2] + 0.5) { const off = (l[0] - base) * side; if (off > -2 && off < 9 && l[2] - l[1] > t.len - 40) lens.push([l[2] - l[1], Math.abs((l[1] + l[2]) / 2 - c), 'v' + l.join()]); }
      } else continue;
      // the text is written at the middle of its own dimension line, so the
      // piece centred on it is the one it labels (a table rule is not)
      lens = lens.filter(([L, d]) => d <= Math.max(0.2 * L, 4));
      if (!lens.length) continue;
      lens.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      rows.push({ text: clean(t.str), ft, pt: lens[0][0], seg: lens[0][2], x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2 });
    }
    // a dimension line carries one dimension; a line under several (a table rule) is not one
    const use = {}; rows.forEach(r => { use[r.seg] = (use[r.seg] || 0) + 1; });
    return rows.filter(r => use[r.seg] === 1);
  }

  // Scale: the most common scale note on the sheet, checked against the
  // dimension strings. The dimension check also finds the scale on its own
  // when the sheet was printed smaller or larger than drawn.
  const STANDARD_SCALES = [['1/16" = 1\'-0"', 4.5], ['3/32" = 1\'-0"', 6.75], ['1/8" = 1\'-0"', 9], ['3/16" = 1\'-0"', 13.5], ['1/4" = 1\'-0"', 18], ['3/8" = 1\'-0"', 27], ['1/2" = 1\'-0"', 36], ['3/4" = 1\'-0"', 54], ['1" = 1\'-0"', 72], ['1 1/2" = 1\'-0"', 108], ['3" = 1\'-0"', 216],
    ['1" = 10\'', 7.2], ['1" = 20\'', 3.6], ['1" = 30\'', 2.4], ['1" = 40\'', 1.8], ['1" = 50\'', 1.44]];
  function calibrate(geom) {
    const notes = {};
    for (const t of geom.texts) { const s = parseScale(t.str); if (s) { const k = s.ptPerFt.toFixed(4); (notes[k] = notes[k] || { ...s, n: 0 }).n++; } }
    const nominal = Object.values(notes).sort((a, b) => b.n - a.n)[0] || null;
    const rows = dimensionChecks(geom);
    const r = rows.map(d => d.pt / d.ft).filter(x => isFinite(x) && x > 0).sort((a, b) => a - b);
    const bf = bestRatio(rows), best = bf.members;
    const fitted = bf.distinct >= 3 ? bf.ratio : null;
    let ptPerFt = nominal ? nominal.ptPerFt : fitted, source = nominal ? 'note' : (fitted ? 'dimensions' : null);
    let warning = null;
    if (nominal && fitted && Math.abs(fitted / nominal.ptPerFt - 1) > 0.02) {
      warning = `The written dimensions fit ${(fitted / nominal.ptPerFt * 100).toFixed(1)}% of the noted ${nominal.label} scale, so the sheet was likely printed at another size. Using the scale the dimensions show.`;
      ptPerFt = fitted; source = 'dimensions';
    }
    if (!ptPerFt && r.length) {
      // one or two written dimensions only: take the standard scale they fit within 1%, and say so
      const std = STANDARD_SCALES.find(([, v]) => r.every(x => Math.abs(x / v - 1) <= 0.01));
      if (std) { ptPerFt = std[1]; source = 'few dimensions'; warning = `Only ${r.length} written dimension${r.length > 1 ? 's' : ''} on this sheet, and ${r.length > 1 ? 'they fit' : 'it fits'} ${std[0]}. Check that against the scale printed under the view title.`; }
    }
    if (!ptPerFt) return { ptPerFt: null, source: null, nominal, fitted, rows: [], warning: 'No scale note or dimension strings found. Set the scale by measuring a known length.' };
    rows.forEach(d => { d.measFt = d.pt / ptPerFt; d.diffIn = (d.measFt - d.ft) * 12; d.ok = Math.abs(d.diffIn) <= 0.5; });
    const ok = rows.filter(d => d.ok);
    return { ptPerFt, source, nominal, fitted, rows, warning, matched: ok.length, checked: rows.length, maxDiffIn: ok.length ? Math.max(...ok.map(d => Math.abs(d.diffIn))) : null };
  }

  // The scale most written dimensions agree on, within 1%. Agreement is counted
  // in different lengths: five "1'-10"" labels that all landed on the same short
  // tick mark agree only with themselves.
  function bestRatio(rows) {
    const r = rows.map(d => ({ k: d.pt / d.ft, ft: d.ft })).filter(o => isFinite(o.k) && o.k > 0).sort((a, b) => a.k - b.k);
    let best = { members: [], distinct: 0, ratio: null };
    for (let i = 0, j = 0; i < r.length; i++) {
      while (r[j].k < r[i].k * 0.99) j++;
      const set = r.slice(j, i + 1), distinct = new Set(set.map(o => o.ft.toFixed(3))).size;
      if (distinct > best.distinct || (distinct === best.distinct && set.length > best.members.length)) best = { members: set.map(o => o.k), distinct, ratio: set[Math.floor(set.length / 2)].k };
    }
    return best;
  }

  // ---- views: one sheet can hold views at different scales ----------------
  // A view is a title with its scale note under it (or at the end of the same
  // line). Each view's scale is checked against the dimensions written inside it,
  // and found from those dimensions when the note can't be read.
  const NTS = /\bN\.?\s?T\.?\s?S\b|NO\s+SCALE|NOT\s+TO\s+SCALE/i;
  // OCR can split "SCALE:" from the "1/4" = 1'-0"" after it; read the pair as one note
  function noteText(t, texts) {
    if (!/^\s*SCALE\s*:?\s*=?\s*$/i.test(t.str)) return t.str;
    const h = Math.max(t.y1 - t.y0, 4);
    const r = texts.filter(o => o !== t && Math.abs((o.y0 + o.y1) / 2 - (t.y0 + t.y1) / 2) < h * 0.7 && o.x0 > t.x1 - 2 && o.x0 - t.x1 < h * 6)
      .sort((a, b) => a.x0 - b.x0)[0];
    return r ? `${t.str} ${r.str}` : t.str;
  }

  function views(geom) {
    const notes = geom.texts.map(t => { const str = noteText(t, geom.texts); return { t, s: parseScale(str), nts: NTS.test(str) }; }).filter(o => o.s || o.nts);
    const out = [];
    for (const { t, s, nts } of notes) {
      const h = Math.max(t.y1 - t.y0, 4);
      // the title: a larger line of words just above the note, or earlier on the same line
      let title = null, bd = 1e9;
      for (const o of geom.texts) {
        if (o === t || parseScale(o.str) || NTS.test(o.str) || o.str.trim().length < 4 || !/[A-Z]{3}/i.test(o.str)) continue;
        const oh = o.y1 - o.y0;
        if (oh < h * 0.9) continue;
        const sameLine = Math.abs(o.y1 - t.y1) < h * 1.2 && o.x1 <= t.x0 + 2 && t.x0 - o.x1 < 900;
        const above = t.y0 - o.y1 > -h * 0.5 && t.y0 - o.y1 < h * 4 && o.x0 < t.x1 + 10 && o.x1 > t.x0 - 400;
        if (!sameLine && !above) continue;
        const d = sameLine ? (t.x0 - o.x1) * 0.1 : (t.y0 - o.y1) + Math.abs(o.x0 - t.x0) * 0.05;
        if (d < bd) { bd = d; title = o; }
      }
      const x0 = Math.min(t.x0, title ? title.x0 : t.x0), bottom = Math.max(t.y1, title ? title.y1 : t.y1);
      out.push({ title: title ? clean(title.str) : '', label: s ? s.label : 'No scale', noted: s ? s.ptPerFt : null, nts: !s, x0, x1: Math.max(t.x1, title ? title.x1 : t.x1), bottom });
    }
    // a graphic-scale legend lists many scales in one column with no titles: not views
    const legend = out.filter(v => !v.title && out.filter(o => o !== v && !o.title && Math.abs(o.x0 - v.x0) < 8 && o.noted !== v.noted).length >= 2);
    for (const v of legend) out.splice(out.indexOf(v), 1);
    // a view reaches right to the next view title on about the same row
    for (const v of out) {
      // (or to a view title a little lower down: that view's drawing stands up beside this one)
      const right = out.filter(o => o !== v && o.x0 > v.x1 && o.bottom - v.bottom > -200 && o.bottom - v.bottom < 600).map(o => o.x0);
      v.xMax = right.length ? Math.min(...right) - 20 : geom.width;
    }
    return out;
  }
  // The view a point belongs to: titles sit under their views.
  function viewAt(vs, x, y) {
    let best = null, bd = 1e9;
    for (const v of vs) {
      if (v.bottom < y - 10) continue;
      const dx = Math.max(0, v.x0 - 60 - x) + Math.max(0, x - v.xMax);
      const d = (v.bottom - y) + dx * 4;
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }
  // Scale for every view, plus the sheet-wide fallback.
  function calibrateViews(geom) {
    const sheet = calibrate(geom);
    const vs = views(geom);
    const rows = dimensionChecks(geom);
    for (const v of vs) {
      const mine = rows.filter(d => viewAt(vs, d.x, d.y) === v);
      const bf = bestRatio(mine), best = bf.members, r = mine;
      v.dims = r.length;
      v.fitted = bf.distinct >= 2 || (best.length === 1 && r.length === 1) ? bf.ratio : null;
      // snap a fitted scale to the standard one it matches
      const std = v.fitted && STANDARD_SCALES.find(([, k]) => Math.abs(v.fitted / k - 1) <= 0.01);
      if (std) v.fitted = std[1];
      // a printed note gives way only to strong agreement: most of the view's different
      // dimensions on one other scale
      const distinctAll = new Set(mine.map(d => d.ft.toFixed(3))).size;
      if (v.noted && v.fitted && bf.distinct >= 3 && bf.distinct >= distinctAll * 0.5 && Math.abs(v.fitted / v.noted - 1) > 0.02) {
        v.warning = `${v.title || 'A view'}: the note says ${v.label} but its dimensions measure ${(v.fitted / v.noted * 100).toFixed(0)}% of that. Using the dimensions.`;
        v.ptPerFt = v.fitted; v.source = 'dimensions';
      } else if (v.noted) { v.ptPerFt = v.noted; v.source = v.fitted && Math.abs(v.fitted / v.noted - 1) <= 0.02 ? 'note, checked by dimensions' : 'note'; }
      else if (v.fitted) { v.ptPerFt = v.fitted; v.source = 'dimensions'; v.warning = `${v.title || 'A view'} says no scale; ${r.length} written dimension${r.length > 1 ? 's' : ''} inside it give ${std ? std[0] : (v.fitted / 72).toFixed(4) + '" per ft'}.`; }
      else { v.ptPerFt = null; v.source = null; }
    }
    return { sheet, views: vs };
  }
  // Scale at a point: the view's own, else the sheet's.
  function scaleAt(cv, x, y) {
    const v = cv.views.length ? viewAt(cv.views, x, y) : null;
    if (v && v.ptPerFt) return { ptPerFt: v.ptPerFt, view: v };
    if (v && v.nts) return { ptPerFt: null, view: v };
    return { ptPerFt: cv.sheet.ptPerFt, view: v };
  }

  // ---- snapping -----------------------------------------------------------
  function snapIndex(segs) {
    const cell = 20, grid = new Map();
    const add = (x, y) => { const k = Math.floor(x / cell) + ',' + Math.floor(y / cell); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(x, y); };
    for (let i = 0; i < segs.length; i += 4) { add(segs[i], segs[i + 1]); add(segs[i + 2], segs[i + 3]); }
    return { cell, grid, segs };
  }
  // Nearest line end within tol points; failing that, the nearest point on a
  // line; failing that, the point itself.
  function snap(idx, x, y, tol) {
    const { cell, grid, segs } = idx;
    let best = null, bd = tol * tol;
    const r = Math.ceil(tol / cell);
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
      const a = grid.get(i + ',' + j); if (!a) continue;
      for (let k = 0; k < a.length; k += 2) { const d = (a[k] - x) ** 2 + (a[k + 1] - y) ** 2; if (d < bd) { bd = d; best = { x: a[k], y: a[k + 1], kind: 'end' }; } }
    }
    if (best) return best;
    bd = (tol / 2) ** 2;
    for (let i = 0; i < segs.length; i += 4) {
      const x0 = segs[i], y0 = segs[i + 1], x1 = segs[i + 2], y1 = segs[i + 3];
      if (Math.min(x0, x1) - tol > x || Math.max(x0, x1) + tol < x || Math.min(y0, y1) - tol > y || Math.max(y0, y1) + tol < y) continue;
      const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy; if (!L) continue;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L));
      const px = x0 + t * dx, py = y0 + t * dy, d = (px - x) ** 2 + (py - y) ** 2;
      if (d < bd) { bd = d; best = { x: px, y: py, kind: 'line' }; }
    }
    return best || { x, y, kind: 'free' };
  }

  // Join collinear pieces (dashes, or lines cut by other lines) into straight lines at any angle.
  function joinLines(segs, gap) {
    gap = gap == null ? 8 : gap;
    const L = [];
    for (let i = 0; i < segs.length; i += 4) {
      let [x1, y1, x2, y2] = [segs[i], segs[i + 1], segs[i + 2], segs[i + 3]];
      const len = Math.hypot(x2 - x1, y2 - y1); if (len < 0.5) continue;
      let a = Math.atan2(y2 - y1, x2 - x1); if (a < 0) a += Math.PI; if (a >= Math.PI - 1e-9) a -= Math.PI;
      const c = Math.cos(a), sn = Math.sin(a), d = -x1 * sn + y1 * c;
      const t1 = x1 * c + y1 * sn, t2 = x2 * c + y2 * sn;
      L.push({ a, d, t1: Math.min(t1, t2), t2: Math.max(t1, t2) });
    }
    L.sort((p, q) => p.a - q.a);
    const out = [];
    const mergeRun = grp => {
      grp.sort((p, q) => p.t1 - q.t1);
      let cur = Object.assign({}, grp[0]);
      for (let k = 1; k <= grp.length; k++) {
        const g = grp[k];
        if (g && g.t1 <= cur.t2 + gap) cur.t2 = Math.max(cur.t2, g.t2);
        else { out.push(cur); if (g) cur = Object.assign({}, g); }
      }
    };
    let i = 0;
    while (i < L.length) { // cluster by angle (gaps over 0.6 deg), then by offset (gaps over 0.6 pt)
      let j = i + 1;
      while (j < L.length && L[j].a - L[j - 1].a < 0.03 && L[j].a - L[i].a < 0.08) j++;
      // CAD exports round dash ends, so pieces of one line can lean up to a degree or so:
      // put every piece of the cluster on the cluster's mean angle before comparing offsets
      const grpA = L.slice(i, j), wt = grpA.reduce((t, p) => t + p.t2 - p.t1, 0), am = grpA.reduce((t, p) => t + p.a * (p.t2 - p.t1), 0) / wt, c = Math.cos(am), sn = Math.sin(am);
      const ang = grpA.map(p => {
        const c0 = Math.cos(p.a), s0 = Math.sin(p.a), x1 = p.t1 * c0 - p.d * s0, y1 = p.t1 * s0 + p.d * c0, x2 = p.t2 * c0 - p.d * s0, y2 = p.t2 * s0 + p.d * c0;
        const t1 = x1 * c + y1 * sn, t2 = x2 * c + y2 * sn;
        return { a: am, d: (-x1 * sn + y1 * c - x2 * sn + y2 * c) / 2, t1: Math.min(t1, t2), t2: Math.max(t1, t2) };
      }).sort((p, q) => p.d - q.d);
      let k = 0;
      while (k < ang.length) { let m = k + 1; while (m < ang.length && ang[m].d - ang[m - 1].d < 0.8) m++; mergeRun(ang.slice(k, m)); k = m; }
      i = j;
    }
    return out;
  }

  // Rectangles of a given size (pt) at any angle, found from two parallel sides; dashed outlines count.
  function findRects(lines, Lpt, Wpt, tol) {
    tol = tol || 2;
    const long = lines.filter(l => Math.abs(l.t2 - l.t1 - Lpt) <= tol);
    const out = [];
    for (let i = 0; i < long.length; i++) for (let j = i + 1; j < long.length; j++) {
      const p = long[i], q = long[j];
      let da = Math.abs(p.a - q.a); da = Math.min(da, Math.PI - da); if (da > 0.0105) continue;
      if (Math.abs(Math.abs(p.d - q.d) - Wpt) > tol || Math.abs(p.t1 - q.t1) > tol || Math.abs(p.t2 - q.t2) > tol) continue;
      const a = p.a, c = Math.cos(a), sn = Math.sin(a), t = (p.t1 + p.t2 + q.t1 + q.t2) / 4, d = (p.d + q.d) / 2;
      const r = { x: t * c - d * sn, y: t * sn + d * c, angle: a * 180 / Math.PI, L: (p.t2 - p.t1 + q.t2 - q.t1) / 2, W: Math.abs(p.d - q.d) };
      if (!out.some(o => Math.hypot(o.x - r.x, o.y - r.y) < tol)) out.push(r);
    }
    return out;
  }

  function polyLength(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return s; }
  function polyArea(pts) { let s = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s) / 2; }

  return { views, viewAt, calibrateViews, scaleAt, parseScale, parseDim, fmtFtIn, readPage, joinTexts, axisLines, dimensionChecks, calibrate, snapIndex, snap, joinLines, STANDARD_SCALES, findRects, polyLength, polyArea, clean };
});
