/*
 * Automatic reading of structural plan sheets, in plain code (no AI).
 * Input: pages read by Measure.readPage (line work + text, including AutoCAD's
 * hidden SHX text), each with its scale from Measure.calibrate.
 * Output: a project the takeoff engine can run: grids, levels, members and
 * footings, plus a list of what was read and what still needs a person.
 *
 * Works in the browser (window.AutoTakeoff) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory(
    typeof module === 'object' && module.exports ? require('./measure.js') : root.Measure,
    typeof module === 'object' && module.exports ? require('./shapes.js') : root.Shapes);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AutoTakeoff = api;
})(typeof self !== 'undefined' ? self : this, function (Measure, Shapes) {
  'use strict';

  const LEVEL_WORDS = [
    [/BASEMENT|CELLAR/, 'BASEMENT'], [/FOUNDATION|FOOTING/, 'FOUNDATION'],
    [/GROUND|FIRST|1ST|LEVEL\s*1\b/, 'FIRST FLOOR'], [/SECOND|2ND|LEVEL\s*2\b/, 'SECOND FLOOR'],
    [/THIRD|3RD|LEVEL\s*3\b/, 'THIRD FLOOR'], [/FOURTH|4TH|LEVEL\s*4\b/, 'FOURTH FLOOR'],
    [/FIFTH|5TH|LEVEL\s*5\b/, 'FIFTH FLOOR'], [/MEZZ|LOFT/, 'MEZZANINE'], [/ROOF/, 'ROOF'],
  ];
  const LEVEL_ORDER = ['FOUNDATION', 'BASEMENT', 'FIRST FLOOR', 'MEZZANINE', 'SECOND FLOOR', 'THIRD FLOOR', 'FOURTH FLOOR', 'FIFTH FLOOR', 'ROOF'];

  // ---- sheet title and level ----
  function sheetInfo(g, views) {
    const titles = g.texts.filter(t => /\bPLANS?\b|ELEVATION|SECTION|SCHEDULE|NOTES|DETAILS/.test(t.str.toUpperCase()) && t.str.length < 60)
      .sort((a, b) => b.size - a.size);
    const vt = (views || []).map(v => v.title).filter(Boolean);
    const title = (vt.find(x => /\bPLANS?\b/i.test(x)) || vt[0] || (titles.length ? titles[0].str : '')).replace(/^\d+\s+/, '').trim();
    const T = title.toUpperCase();
    const kind = /FOUNDATION|FOOTING/.test(T) ? 'foundation' : /\bPLANS?\b/.test(T) ? 'plan' : /ELEVATION|SECTION/.test(T) ? 'elevation' : 'other';
    let level = null;
    for (const [re, name] of LEVEL_WORDS) if (re.test(T)) { level = name; break; }
    if (kind === 'foundation') level = 'FOUNDATION';
    const num = g.texts.find(t => /^S\d{1,2}(\.\d{1,2})?[A-Z]?$/.test(t.str.trim()) && t.size > 20);
    return { title, kind, level, sheet: num ? num.str.trim() : '' };
  }

  // ---- grids: a short label at the end of a long line ----
  const NOT_GRID = /^(UP|DN|N|NO|OH|EQ|TYP|EL|CL|PL|OC|EW|EF|IF|AT|OF|TO|BY|MAX|MIN)$/;
  const GRID_LABEL = /^([A-Z]{1,2}(\.\d)?|\d{1,2}[A-Z]?(\.\d)?)$/;
  function grids(g, lines, ptPerFt) {
    const segs = g.segs, found = [];
    for (const t of g.texts) {
      const s = t.str.trim();
      if (!GRID_LABEL.test(s) || /^S\d/.test(s) || NOT_GRID.test(s)) continue;
      const cx = (t.x0 + t.x1) / 2, cy = (t.y0 + t.y1) / 2, h = Math.max(t.y1 - t.y0, t.x1 - t.x0, 6);
      // a detail or section bubble has a sheet number (S1.1) or a dash right under it
      if (g.texts.some(o => o !== t && /^(S?\d{1,2}\.\d{1,2}|-|[A-Z]\d{1,3}(\.\d+)?)$/.test(o.str.trim()) && Math.abs((o.x0 + o.x1) / 2 - cx) < h * 1.5 && Math.abs((o.y0 + o.y1) / 2 - cy) < h * 1.6)) continue;
      let best = null;
      for (const vert of [true, false]) {
        const r = corridor(segs, vert ? cx : cy, vert ? cy : cx, vert, h, ptPerFt);
        if (r && (!best || r.cover > best.cover)) best = Object.assign(r, { vert });
      }
      if (!best) continue;
      const deg = Math.atan(best.slope) * 180 / Math.PI;
      if (Math.abs(deg) > 1.5) { found.push({ name: s, skew: true, deg: +Math.abs(deg).toFixed(1) }); continue; }
      found.push({ name: s, axis: best.vert ? 'X' : 'Y', pos: best.pos, lx: cx, ly: cy, h });
    }
    // grid bubbles sit in a row (or a column) along the edge of the plan; a lone
    // label that lines up with no other is a stray number, not a grid
    const real = found.filter(f => f.skew || found.some(o => o !== f && !o.skew && o.axis === f.axis && o.name !== f.name &&
      (f.axis === 'X' ? Math.abs(o.ly - f.ly) < f.h : Math.abs(o.lx - f.lx) < f.h)));
    found.length = 0; found.push(...real);
    // the same label at both ends of one line counts once
    const out = [], issues = [];
    for (const f of found) {
      if (f.skew) { if (!out.some(o => o.name === f.name)) issues.push(`Grid ${f.name} runs at ${f.deg}° and is left out: only square grids are modeled.`); continue; }
      const same = out.find(o => o.name === f.name);
      if (same) { if (same.axis !== f.axis || Math.abs(same.pos - f.pos) > ptPerFt) issues.push(`Grid ${f.name} is labeled on two different lines.`); continue; }
      out.push(f);
    }
    return { grids: out, issues };
  }
  // A grid line starting at a label: collect the dashes in a narrow strip running
  // away from the label, fit a line through them (it may lean a little), and keep
  // it if it runs at least 20 ft. u is across the strip, v along it.
  function corridor(segs, u0, v0, vert, h, ptPerFt) {
    const pick = (uOf, half) => {
      const pts = [];
      for (let i = 0; i < segs.length; i += 4) {
        const ax = segs[i], ay = segs[i + 1], bx = segs[i + 2], by = segs[i + 3];
        const ua = vert ? ax : ay, ub = vert ? bx : by, va = vert ? ay : ax, vb = vert ? by : bx;
        const dv = Math.abs(vb - va), du = Math.abs(ub - ua);
        if (dv < 1 || du > dv * 0.05) continue;
        if (Math.abs(ua - uOf(va)) > half || Math.abs(ub - uOf(vb)) > half) continue;
        pts.push([va, ua, vb, ub]);
      }
      return pts;
    };
    // first pass: a straight strip h wide; keep only pieces on the far side of the label
    let pts = pick(() => u0, h * 1.6);
    const side = v => v - v0;
    const down = pts.filter(p => side(p[0]) > 0 && side(p[2]) > 0), up = pts.filter(p => side(p[0]) < 0 && side(p[2]) < 0);
    const lenOf = ps => ps.reduce((a, p) => a + Math.abs(p[2] - p[0]), 0);
    pts = lenOf(down) >= lenOf(up) ? down : up;
    if (lenOf(pts) < 10 * ptPerFt) return null;
    // the strip may hold a neighboring line too: keep the line with the most length
    // (the grid line is the one that reaches into the label's bubble)
    const bins = {};
    for (const p of pts) {
      const k = Math.round((p[1] + p[3]) / 4), b = bins[k] = bins[k] || { len: 0, near: 1e9 };
      b.len += Math.abs(p[2] - p[0]); b.near = Math.min(b.near, Math.abs(side(p[0])), Math.abs(side(p[2])));
    }
    const ok = Object.entries(bins).filter(([, b]) => b.near < h * 8 && b.len > 10 * ptPerFt).sort((a, b) => b[1].len - a[1].len);
    if (!ok.length) return null;
    const top = +ok[0][0] * 2;
    pts = pts.filter(p => Math.abs((p[1] + p[3]) / 2 - top) < 3);
    // fit u = a + b v, weighted by length, then take a tighter strip along the fit
    const fit = ps => {
      let W = 0, sv = 0, su = 0, svv = 0, svu = 0;
      for (const [va, ua, vb, ub] of ps) { const w = Math.abs(vb - va); for (const [v, u] of [[va, ua], [vb, ub]]) { W += w; sv += w * v; su += w * u; svv += w * v * v; svu += w * v * u; } }
      const den = W * svv - sv * sv, b = den ? (W * svu - sv * su) / den : 0;
      return { a: (su - b * sv) / W, b };
    };
    let f = fit(pts);
    pts = pick(v => f.a + f.b * v, 2.5).filter(p => (side(p[0]) > 0) === (side(pts[0][0]) > 0));
    if (!pts.length) return null;
    f = fit(pts);
    const cover = lenOf(pts);
    // the nearest piece must start close to the label, so a far-off line isn't taken
    const near = Math.min(...pts.map(p => Math.min(Math.abs(side(p[0])), Math.abs(side(p[2])))));
    if (cover < 20 * ptPerFt || near > h * 8) return null;
    return { cover, slope: f.b, pos: f.a + f.b * v0 };
  }

  // ---- member callouts ----
  const SIZE_RE = /\b(W\d{1,2}\s*[xX]\s*\d{1,3}(\.\d)?|HSS\s*\d+(\s*\d\/\d)?\s*[xX]\s*\d+(\s*\d\/\d)?\s*[xX]\s*\d+\/\d+|HSS\s*\d+(\.\d+)?\s*[xX]\s*\d?\.?\d+|C\d{1,2}\s*[xX]\s*\d{1,2}(\.\d)?|MC\d{1,2}\s*[xX]\s*\d{1,2}(\.\d)?|L\d\s*[xX]\s*\d\s*[xX]\s*\d\/\d{1,2})\b/i;
  function calloutSize(str) {
    const m = str.replace(/(\d)\s+(\d\/\d)/g, '$1 $2').match(SIZE_RE);
    if (!m) return null;
    const size = m[1].replace(/\s+/g, '').toUpperCase();
    const info = Shapes.lookup(size);
    return info && info.known && info.lbPerFt > 0 ? size : null;
  }

  // endpoints of the raw line work, for following leaders
  function endpointIndex(segs) {
    const map = new Map(), key = (x, y) => Math.round(x * 2) + ',' + Math.round(y * 2);
    for (let i = 0; i < segs.length; i += 4) {
      for (const [x, y, ox, oy] of [[segs[i], segs[i + 1], segs[i + 2], segs[i + 3]], [segs[i + 2], segs[i + 3], segs[i], segs[i + 1]]]) {
        const k = key(x, y); if (!map.has(k)) map.set(k, []); map.get(k).push([x, y, ox, oy]);
      }
    }
    return { map, key };
  }
  // A leader starts just off the end of a callout and runs to the member.
  function followLeader(t, segs, idx) {
    const pad = Math.max(4, (t.y1 - t.y0) * 0.8);
    const starts = [];
    for (let i = 0; i < segs.length; i += 4) {
      for (const [x, y, ox, oy] of [[segs[i], segs[i + 1], segs[i + 2], segs[i + 3]], [segs[i + 2], segs[i + 3], segs[i], segs[i + 1]]]) {
        const inX = x > t.x0 - pad && x < t.x1 + pad, inY = y > t.y0 - pad && y < t.y1 + pad;
        const farOut = !(ox > t.x0 - pad && ox < t.x1 + pad && oy > t.y0 - pad && oy < t.y1 + pad);
        const nearEnd = Math.min(Math.abs(x - t.x0), Math.abs(x - t.x1)) < pad * 1.5;
        if (inX && inY && farOut && nearEnd && Math.hypot(ox - x, oy - y) > pad) starts.push([x, y, ox, oy]);
      }
    }
    let best = null;
    for (const s of starts) {
      let [px, py, qx, qy] = s, n = 0;
      // keep walking while one more piece continues from the far end
      while (n++ < 6) {
        const nxt = (idx.map.get(idx.key(qx, qy)) || []).filter(o => Math.hypot(o[2] - px, o[3] - py) > 0.5);
        if (nxt.length !== 1) break;
        px = qx; py = qy; qx = nxt[0][2]; qy = nxt[0][3];
      }
      const len = Math.hypot(qx - s[0], qy - s[1]);
      if (!best || len > best.len) best = { x: qx, y: qy, len, dir: Math.atan2(qy - py, qx - px) };
    }
    return best;
  }
  function nearestLine(lines, x, y, maxD, minLen, dir, notDir) {
    let best = null;
    for (const l of lines) {
      if (l.t2 - l.t1 < minLen) continue;
      if (dir != null && Math.abs(Math.sin(l.a - dir)) > 0.05) continue;
      if (notDir != null && Math.abs(Math.sin(l.a - notDir)) < 0.25) continue; // the leader itself
      const c = Math.cos(l.a), s = Math.sin(l.a);
      const along = x * c + y * s, off = -x * s + y * c;
      const out = along < l.t1 ? l.t1 - along : along > l.t2 ? along - l.t2 : 0;
      const d = Math.hypot(off - l.d, out);
      if (d <= maxD && (!best || d < best.d)) best = { d, l };
    }
    return best && best.l;
  }
  const ends = l => {
    const c = Math.cos(l.a), s = Math.sin(l.a);
    return [[l.t1 * c - l.d * s, l.t1 * s + l.d * c], [l.t2 * c - l.d * s, l.t2 * s + l.d * c]];
  };

  function members(g, lines, ptPerFt) {
    const segs = g.segs, idx = endpointIndex(segs), out = [], issues = [];
    for (const t of g.texts) {
      const size = calloutSize(t.str);
      if (!size) continue;
      const U = t.str.toUpperCase();
      // a callout can wrap: "(N) W10x26" with "COLUMN" on the next line
      const next = g.texts.find(o => o !== t && o.y0 > t.y0 && o.y0 - t.y1 < (t.y1 - t.y0) * 0.8 && Math.abs(o.x0 - t.x0) < (t.y1 - t.y0) * 2);
      const isCol = /\bCOL(UMN)?\b|\bCOL\./.test(U) || (next && /^COL(UMN)?\b/i.test(next.str.trim()));
      const h = Math.max(t.y1 - t.y0, 6);
      const cx = (t.x0 + t.x1) / 2, cy = (t.y0 + t.y1) / 2;
      const rec = { size, text: t.str, typ: /\bTYP/.test(U), below: /\bBELOW\b/.test(U), above: /\bABOVE\b/.test(U) };
      // 1. a bare tag written along its member
      const dir = Math.atan2(t.dy, t.dx);
      let l = !isCol && nearestLine(lines, cx, cy, h * 1.6, 2 * ptPerFt, ((dir % Math.PI) + Math.PI) % Math.PI);
      let how = 'tag on the member';
      let pt = null;
      if (!l) {
        // 2. a callout with a leader
        const ld = followLeader(t, segs, idx);
        if (ld) { pt = ld; how = 'callout with a leader'; if (!isCol) l = nearestLine(lines, ld.x, ld.y, 4, 2 * ptPerFt, null, ld.dir); }
      }
      if (isCol) {
        if (!pt) { issues.push(`"${t.str}": column callout with no leader found, not placed.`); continue; }
        out.push(Object.assign(rec, { role: 'Column', at: [pt.x, pt.y], how }));
        continue;
      }
      if (!l) { issues.push(`"${t.str}": no member line found next to it or at the end of a leader, not counted.`); continue; }
      const [a, b] = ends(l);
      const tp = pt ? [pt.x, pt.y] : [cx, cy];
      const vertL = Math.abs(b[0] - a[0]) < Math.abs(b[1] - a[1]);
      out.push(Object.assign(rec, { role: 'Beam', from: a, to: b, lenFt: (l.t2 - l.t1) / ptPerFt, how, tagAt: vertL ? tp[1] : tp[0] }));
    }
    // one member called out twice (tag and a second callout) counts once
    const uniq = [];
    for (const m of out) {
      const dup = uniq.find(u => u.size === m.size && u.role === m.role && (m.role === 'Column'
        ? Math.hypot(u.at[0] - m.at[0], u.at[1] - m.at[1]) < ptPerFt
        : Math.hypot(u.from[0] - m.from[0], u.from[1] - m.from[1]) + Math.hypot(u.to[0] - m.to[0], u.to[1] - m.to[1]) < 2 * ptPerFt));
      if (dup) dup.twice = true; else uniq.push(m);
    }
    return { members: uniq, issues };
  }

  // A drawn line can run on past the member (a wall or slab edge drawn over it).
  // Where it crosses a grid and keeps going more than 3 ft, stop the member at that grid.
  function clipToGrids(m, gridList, ptPerFt) {
    const [a, b] = [m.from, m.to];
    const vert = Math.abs(b[0] - a[0]) < Math.abs(b[1] - a[1]);
    const k = vert ? 1 : 0, cross = gridList.filter(g => g.axis === (vert ? 'Y' : 'X')).map(g => g.pos);
    if (!cross.length) return;
    const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]), c = m.tagAt != null ? m.tagAt : (lo + hi) / 2, lim = 3 * ptPerFt;
    const up = cross.filter(p => p > c && p < hi - lim).sort((p, q) => p - q)[0];
    const dn = cross.filter(p => p < c && p > lo + lim).sort((p, q) => q - p)[0];
    let nlo = lo, nhi = hi;
    if (up != null) nhi = up; if (dn != null) nlo = dn;
    if (nlo === lo && nhi === hi) return;
    const at = v => { const q = a.slice(); q[k] = v; const r = b.slice(); r[k] = v; const f = (v - a[k]) / ((b[k] - a[k]) || 1); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; };
    const p1 = at(nlo), p2 = at(nhi);
    m.from = p1; m.to = p2; m.lenFt = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / ptPerFt; m.clipped = true;
  }

  // "(7 TOTAL)" or "4 TOTAL" next to a callout
  function totals(g) {
    return g.texts.map(t => { const m = t.str.match(/\((\d+)\s*TOTAL\)/i); return m ? { n: +m[1], text: t.str } : null; }).filter(Boolean);
  }

  // ---- one sheet ----
  function readSheet(g) {
    const cv = Measure.calibrateViews(g);
    const info = sheetInfo(g, cv.views);
    // the plan view sets the scale for grids; every other view keeps its own
    const main = cv.views.find(v => /\bPLANS?\b/i.test(v.title)) || null;
    const ptPerFt = main ? main.ptPerFt : cv.sheet.ptPerFt;
    const res = Object.assign({}, info, { ptPerFt, scaleSource: main ? main.source : cv.sheet.source, views: cv.views, grids: [], members: [], issues: [], totals: totals(g) });
    cv.views.forEach(v => { if (v.warning) res.issues.push(v.warning); if (!v.ptPerFt && !v.nts) res.issues.push(`${v.title || 'A view'}: no scale could be read or worked out from dimensions.`); });
    if (!ptPerFt) { res.issues.push('No scale could be read or worked out from the dimensions; set it on the Measure tab.'); return res; }
    // members are solid lines: join only touching pieces, so a dashed grid line
    // under a beam doesn't stretch the beam
    const lines = Measure.joinLines(g.segs, 1.5);
    const gr = grids(g, null, ptPerFt);
    res.grids = gr.grids; res.issues.push(...gr.issues);
    if (info.kind === 'plan' || info.kind === 'foundation') {
      const mm = members(g, lines, ptPerFt);
      // keep what lies in the plan view; a callout in a detail beside it is not a plan member
      res.members = mm.members.filter(m => {
        const [x, y] = m.at || [(m.from[0] + m.to[0]) / 2, (m.from[1] + m.to[1]) / 2];
        const sc = Measure.scaleAt(cv, x, y);
        if (main && sc.view && sc.view !== main) { res.issues.push(`"${m.text}" is in ${sc.view.title || 'another view'} (${sc.view.label}), not the plan, so it isn't placed.`); return false; }
        if (m.lenFt != null && sc.ptPerFt) m.lenFt = m.lenFt * ptPerFt / sc.ptPerFt;
        if (m.role === 'Beam') clipToGrids(m, res.grids, ptPerFt);
        return true;
      });
      res.issues.push(...mm.issues);
    }
    return res;
  }

  // ---- the whole set, lined up on shared grid names ----
  const sortName = (a, b) => (parseFloat(a) - parseFloat(b)) || a.localeCompare(b, 'en', { numeric: true });
  function buildProject(sheets, opts) {
    opts = opts || {};
    const story = opts.storyHeight || 13;
    const review = [];
    // master grid: the sheet with the most grids sets positions in feet
    // reference sheet: one whose scale the dimensions confirmed, with the most grids
    const trust = s => (/dimension/.test(s.scaleSource || '') ? 1000 : 0) + s.grids.length;
    const ref = sheets.filter(s => s.grids.length >= 2 && s.ptPerFt).sort((a, b) => trust(b) - trust(a))[0];
    if (!ref) return { project: null, review: ['No grid lines were found on any sheet.'] };
    // Check every other sheet's scale against the grid spacing: the same two grids
    // are the same distance apart on every floor.
    for (const s of sheets) {
      if (s === ref || !s.ptPerFt) continue;
      const shared = s.grids.filter(g => ref.grids.some(r => r.name === g.name && r.axis === g.axis));
      let bestPair = null;
      for (const a of shared) for (const b of shared) {
        if (a.axis !== b.axis || a === b) continue;
        const ra = ref.grids.find(r => r.name === a.name && r.axis === a.axis), rb = ref.grids.find(r => r.name === b.name && r.axis === b.axis);
        const span = Math.abs(ra.pos - rb.pos);
        if (!bestPair || span > bestPair.span) bestPair = { span, pts: Math.abs(a.pos - b.pos) };
      }
      if (!bestPair || bestPair.span < 20 * ref.ptPerFt) continue;
      const implied = bestPair.pts / (bestPair.span / ref.ptPerFt);
      if (Math.abs(implied / s.ptPerFt - 1) > 0.03) {
        const std = Measure.STANDARD_SCALES.find(([, k]) => Math.abs(implied / k - 1) <= 0.02);
        const use = std ? std[1] : implied;
        review.push(`${s.sheet || s.title}: its scale (${(s.ptPerFt / 72).toFixed(4)}" per ft) doesn't fit the grid spacing on ${ref.sheet || ref.title}; the grids fit ${std ? std[0] : (use / 72).toFixed(4) + '" per ft'}, so that is used.`);
        const k = s.ptPerFt / use;
        s.members.forEach(m => { if (m.lenFt != null) m.lenFt *= k; });
        s.ptPerFt = use;
      }
    }
    const gx = ref.grids.filter(g => g.axis === 'X').sort((a, b) => a.pos - b.pos);
    const gy = ref.grids.filter(g => g.axis === 'Y').sort((a, b) => b.pos - a.pos); // page y grows down; north is up
    const X0 = gx.length ? gx[0].pos : 0, Y0 = gy.length ? gy[0].pos : 0;
    const f = ref.ptPerFt;
    const grids = gx.map(g => ({ name: g.name, axis: 'X', at: +((g.pos - X0) / f).toFixed(2) }))
      .concat(gy.map(g => ({ name: g.name, axis: 'Y', at: +((Y0 - g.pos) / f).toFixed(2) })));
    // grids the reference sheet doesn't label, placed from sheets that share two grids with it
    for (const s of sheets) {
      if (s === ref) continue;
      for (const g of s.grids) {
        if (grids.some(x => x.name === g.name)) continue;
        const r = s.grids.find(o => o.axis === g.axis && grids.some(x => x.name === o.name && x.axis === o.axis));
        if (!r) continue;
        const base = grids.find(x => x.name === r.name && x.axis === r.axis);
        const at = base.at + (g.axis === 'X' ? (g.pos - r.pos) : (r.pos - g.pos)) / s.ptPerFt;
        grids.push({ name: g.name, axis: g.axis, at: +at.toFixed(2) });
      }
    }
    grids.sort((a, b) => a.axis.localeCompare(b.axis) || a.at - b.at);
    // levels, in building order, with an assumed story height until elevations are read
    const names = [...new Set(sheets.map(s => s.level).filter(Boolean))].sort((a, b) => LEVEL_ORDER.indexOf(a) - LEVEL_ORDER.indexOf(b));
    const levels = []; let z = 0;
    names.forEach(n => { if (n === 'FOUNDATION') levels.push({ name: n, elev: -2 }); else { levels.push({ name: n, elev: z }); z += story; } });
    if (names.length > 1) review.push(`Floor heights are not written on these sheets as text, so floors are stacked ${story} ft apart. Change them on the Drawing inputs tab.`);
    const levelAbove = n => { const i = levels.findIndex(l => l.name === n); return levels[i + 1] ? levels[i + 1].name : null; };
    const members = [];
    for (const s of sheets) {
      const tag = s.sheet || s.title;
      s.issues.forEach(i => review.push(`${tag}: ${i}`));
      if (!s.members.length) continue;
      if (!s.level) { review.push(`${tag}: ${s.members.length} members read, but the sheet title names no floor, so they are left out.`); continue; }
      // line this sheet up with the reference grid by a grid name both share
      // offset from this sheet to the model: the median over every grid both share,
      // so one mislabeled bubble can't shift the floor
      const med = a => { a = a.slice().sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
      const ox = med(s.grids.filter(g => g.axis === 'X').map(g => { const r = grids.find(x => x.axis === 'X' && x.name === g.name); return r ? r.at - g.pos / s.ptPerFt : null; }).filter(v => v != null));
      const oy = med(s.grids.filter(g => g.axis === 'Y').map(g => { const r = grids.find(x => x.axis === 'Y' && x.name === g.name); return r ? r.at + g.pos / s.ptPerFt : null; }).filter(v => v != null));
      if (ox == null || oy == null) { review.push(`${tag}: no grid line shared with ${ref.sheet || ref.title}, so its ${s.members.length} members can't be placed.`); continue; }
      const p = ([x, y]) => [+(x / s.ptPerFt + ox).toFixed(2), +(oy - y / s.ptPerFt).toFixed(2)];
      const fmt = q => `(${q[0]}, ${q[1]})`;
      for (const m of s.members) {
        const src = `${tag} (read)`;
        if (m.role === 'Column') {
          const top = levelAbove(s.level);
          if (!top) { review.push(`${tag}: ${m.size} column has no floor above it to run to.`); continue; }
          members.push({ source: src, role: 'Column', size: m.size, from: fmt(p(m.at)), to: '', level: s.level, toLevel: top });
        } else {
          members.push({ source: src, role: 'Beam', size: m.size, from: fmt(p(m.from)), to: fmt(p(m.to)), level: s.level });
        }
        if (m.typ) review.push(`${tag}: "${m.text}" says TYP; only the member it points to is counted. Count the others with the Measure tab.`);
      }
      s.totals.forEach(t => review.push(`${tag}: "${t.text}" gives a total of ${t.n}; check the count against it.`));
    }
    const project = {
      info: { name: opts.name || 'Read from drawings', location: '', drawings: sheets.map(s => s.sheet || s.title).filter(Boolean).join(', ') },
      grids, levels, members, runs: [], sections: [], sectionMembers: [], footings: [], piers: [], strips: [], walls: [], slabs: [],
      settings: {}, rates: {}, resolutions: {},
    };
    return { project, review };
  }

  return { sheetInfo, grids, members, calloutSize, readSheet, buildProject, LEVEL_ORDER };
});
