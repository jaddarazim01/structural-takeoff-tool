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
    [/BASEMENT|CELLAR/, 'BASEMENT'],
    [/GROUND|FIRST|1ST|LEVEL\s*1\b/, 'FIRST FLOOR'], [/SECOND|2ND|LEVEL\s*2\b/, 'SECOND FLOOR'],
    [/THIRD|3RD|LEVEL\s*3\b/, 'THIRD FLOOR'], [/FOURTH|4TH|LEVEL\s*4\b/, 'FOURTH FLOOR'],
    [/FIFTH|5TH|LEVEL\s*5\b/, 'FIFTH FLOOR'], [/MEZZ|LOFT/, 'MEZZANINE'], [/\b(HIGH|UPPER)\s+ROOF/, 'HIGH ROOF'], [/ROOF/, 'ROOF'], [/FOUNDATION|FOOTING/, 'FOUNDATION'],
  ];
  const LEVEL_ORDER = ['FOUNDATION', 'BASEMENT', 'FIRST FLOOR', 'MEZZANINE', 'SECOND FLOOR', 'THIRD FLOOR', 'FOURTH FLOOR', 'FIFTH FLOOR', 'ROOF', 'HIGH ROOF'];

  // ---- sheet title and level ----
  // a plan's title, not a note that points at one ("PER PLAN", "SEE PLAN")
  const isPlanTitle = x => /\bPLANS?\b/i.test(x) && !/\b(PER|SEE|ON|FROM|IN|OF)\s+(THE\s+)?(\w+\s+)?PLANS?\b/i.test(x);
  function sheetInfo(g, views) {
    const titles = g.texts.filter(t => /\bPLANS?\b|ELEVATION|SECTION|SCHEDULE|NOTES|DETAILS/.test(t.str.toUpperCase()) && t.str.length < 60 && !/^\s*KEY\s+PLAN/i.test(t.str))
      .sort((a, b) => b.size - a.size);
    const vt = (views || []).map(v => v.title).filter(Boolean).filter(x => !/\b(PER|SEE)\s+(\w+\s+)?PLANS?\b/i.test(x));
    const big = titles.find(t => isPlanTitle(t.str));
    const title = (vt.find(isPlanTitle) || (big && big.str) || vt[0] || (titles.length ? titles[0].str : '')).replace(/^\d+\s+/, '').trim();
    const T = title.toUpperCase(), Tn = T.replace(/\s+/g, ''); // OCR can split a word: FOUNDA TION
    const kind = /FOUNDATION|FOOTING/.test(Tn) ? 'foundation' : /\bPLANS?\b/.test(T) ? 'plan' : /ELEVATION|SECTION/.test(T) ? 'elevation' : 'other';
    let level = null;
    for (const [re, name] of LEVEL_WORDS) if (re.test(T) || re.test(Tn)) { level = name; break; }
    // a "foundation and framing" plan is the floor framing; a plain foundation plan is the footings
    if (kind === 'foundation' && !/FRAMING/.test(T)) level = 'FOUNDATION';
    const num = g.texts.find(t => /^S\d{1,2}(\.\d{1,2})?[A-Z]?$/.test(t.str.trim()) && t.size > 20);
    return { title, kind, level, sheet: num ? num.str.trim() : '' };
  }

  // ---- grids: a short label at the end of a long line ----
  const NOT_GRID = /^(UP|DN|N|NO|OH|EQ|TYP|EL|CL|PL|OC|EW|EF|IF|AT|OF|TO|BY|MAX|MIN)$/;
  const GRID_LABEL = /^([A-Z]{1,2}(\.\d{1,2})?|\d{1,2}[A-Z]?(\.\d{1,2})?)$/;
  function grids(g, lines, ptPerFt, onlyVert) {
    const segs = g.segs, found = [];
    for (const t of g.texts) {
      const s = t.str.trim();
      if (!GRID_LABEL.test(s) || /^S\d/.test(s) || NOT_GRID.test(s)) continue;
      if (!onlyVert && /\.\d\d$/.test(s)) continue; // two-place numbers (3.28) are taken only from frame elevations' bubbles
      const cx = (t.x0 + t.x1) / 2, cy = (t.y0 + t.y1) / 2, h = Math.max(t.y1 - t.y0, t.x1 - t.x0, 6);
      // a detail or section bubble has a sheet number (S1.1) or a dash right under it
      const bubble = g.texts.some(o => o !== t && /^(S?\d{1,2}\.\d{1,2}|-|[A-Z]\d{1,3}(\.\d+)?)$/.test(o.str.trim()) && Math.abs((o.x0 + o.x1) / 2 - cx) < h * 1.5 && Math.abs((o.y0 + o.y1) / 2 - cy) < h * 1.6);
      let best = null;
      for (const vert of onlyVert ? [true] : [true, false]) {
        const r = corridor(segs, vert ? cx : cy, vert ? cy : cx, vert, h, ptPerFt);
        if (r && (!best || r.cover > best.cover)) best = Object.assign(r, { vert });
      }
      if (!best) continue;
      // a stack of decimal grid labels (1.9 over 1.2) looks like a detail bubble; a long grid line from it says otherwise
      if (bubble && !(/\./.test(s) && best.cover >= 40 * ptPerFt)) continue;
      const deg = Math.atan(best.slope) * 180 / Math.PI;
      if (Math.abs(deg) > 1.5) { found.push({ name: s, skew: true, deg: +Math.abs(deg).toFixed(1) }); continue; }
      found.push({ name: s, axis: best.vert ? 'X' : 'Y', pos: best.pos, lx: cx, ly: cy, h, th: Math.max(t.y1 - t.y0, 4) });
    }
    // grid bubbles sit in a row (or a column) along the edge of the plan; a lone
    // label that lines up with no other is a stray number, not a grid
    const real = found.filter(f => f.skew || found.some(o => o !== f && !o.skew && o.axis === f.axis && o.name !== f.name &&
      (f.axis === 'X' ? Math.abs(o.ly - f.ly) < f.h : Math.abs(o.lx - f.lx) < f.h)));
    // grid bubbles on a sheet all use one letter size
    // (the letters' height: a long label like 3.28 is wider than a one-letter one in the same bubble size)
    const hk = f => onlyVert ? f.th : f.h;
    const hs = real.filter(f => !f.skew).map(hk).sort((a, b) => a - b), hMed = hs[Math.floor(hs.length / 2)];
    found.length = 0; found.push(...real.filter(f => f.skew || Math.abs(hk(f) - hMed) <= hMed * 0.2));
    // two labels can't share one line: keep the one sitting closest to it (the other found a neighbour's line)
    for (const f of found.slice()) {
      if (f.skew) continue;
      const rival = found.find(o => o !== f && !o.skew && o.axis === f.axis && o.name !== f.name && Math.abs(o.pos - f.pos) < ptPerFt * 0.75);
      if (!rival) continue;
      const d = q => Math.abs((q.axis === 'X' ? q.lx : q.ly) - q.pos);
      const loser = d(f) > d(rival) ? f : rival, i = found.indexOf(loser);
      if (i >= 0 && !found.some(o => o !== loser && o.name === loser.name && Math.abs(o.pos - loser.pos) >= ptPerFt * 0.75)) found.splice(i, 1);
    }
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
    // gauge material (C8 x 2 1/2 x 16 GA) is light-gauge framing, not a rolled shape
    if (/\b\d+\s*GA\b|\bGAUGE\b/i.test(str)) return null;
    // light-gauge channels are called out by depth x flange in inches (C8 X 2 1/2" X 16 GA), even when OCR loses the GA
    if (/\bC\s*\d+\s*[X×]\s*\d[\d\s\/]*["”]\s*[X×]/i.test(str) || /\bC\s*\d+\s*[X×]\s*\d+\s*\/\s*\d|\bC\s*\d+\s*[X×]\s*\d+\s+\d\/\d/i.test(str)) return null;
    const m = str.replace(/(\d)\s+(\d\/\d)/g, '$1 $2').match(SIZE_RE);
    if (!m) return null;
    const size = m[1].replace(/\s+/g, '').toUpperCase();
    const info = Shapes.lookup(size);
    // the lightest rolled channel is C3X3.5; a smaller weight is a misread or light-gauge
    if (info && /^M?C/.test(size) && info.lbPerFt < 3.5) return null;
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
      let [px, py, qx, qy] = s, n = 0, turn = null; const stops = [[qx, qy]];
      // keep walking while one more piece continues from the far end
      while (n++ < 6) {
        const nxt = (idx.map.get(idx.key(qx, qy)) || []).filter(o => Math.hypot(o[2] - px, o[3] - py) > 0.5);
        if (nxt.length !== 1) break;
        // a sharp turn may be a kink in the leader or the start of the member's own outline: remember it
        const a1 = Math.atan2(qy - py, qx - px), a2 = Math.atan2(nxt[0][3] - qy, nxt[0][2] - qx);
        if (!turn && Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1))) > 0.7) turn = [qx, qy];
        px = qx; py = qy; qx = nxt[0][2]; qy = nxt[0][3]; stops.push([qx, qy]);
      }
      const len = Math.hypot(qx - s[0], qy - s[1]);
      if (!best || len > best.len) best = { x: qx, y: qy, len, dir: Math.atan2(qy - py, qx - px), turn, stops };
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
      const rec = { size, text: t.str, typ: /\bTYP/.test(U), below: /\bBELOW\b/.test(U) || g.texts.some(o => o !== t && /^BELOW$/i.test(o.str.trim()) && o.y0 > t.y0 && o.y0 - t.y1 < h * 1.5 && Math.abs(o.x0 - t.x0) < h * 2), above: /\bABOVE\b/.test(U) };
      // where the callout points: the end of its leader, or the tag itself
      const lead0 = followLeader(t, segs, idx);
      rec.tagPt = lead0 && lead0.len > h ? [lead0.x, lead0.y] : [cx, cy];
      if (lead0 && lead0.len > h && lead0.stops.length > 1) rec.tagStops = lead0.stops;
      rec.tc = [cx, cy];
      // 1. a bare tag written along its member
      const dir = Math.atan2(t.dy, t.dx);
      // lines that only frame the text (a box drawn around the tag) are not the member
      // (a box is two matching sides, one each side of the text, both within it)
      const pad = h * 1.2;
      const inBox = q => { const [e1, e2] = ends(q); return Math.min(e1[0], e2[0]) >= t.x0 - pad && Math.max(e1[0], e2[0]) <= t.x1 + pad && Math.min(e1[1], e2[1]) >= t.y0 - pad && Math.max(e1[1], e2[1]) <= t.y1 + pad; };
      const offOf = q => -cx * Math.sin(q.a) + cy * Math.cos(q.a) - q.d;
      const near = lines.filter(q => Math.abs(offOf(q)) < h * 2 && inBox(q));
      const boxSides = new Set();
      for (const q of near) for (const r of near) if (q !== r && Math.abs(Math.sin(q.a - r.a)) < 0.02 && Math.abs(q.t1 - r.t1) < 2 && Math.abs(q.t2 - r.t2) < 2 && offOf(q) * offOf(r) < 0) { boxSides.add(q); boxSides.add(r); }
      const around = boxSides.size ? lines.filter(q => !boxSides.has(q)) : lines;
      let l = !isCol && nearestLine(around, cx, cy, h * 1.6, 2 * ptPerFt, ((dir % Math.PI) + Math.PI) % Math.PI);
      let how = 'tag on the member';
      let pt = null;
      if (!l) {
        // 2. a callout with a leader
        const ld = followLeader(t, segs, idx);
        if (ld) { pt = ld; how = 'callout with a leader'; if (!isCol) l = nearestLine(lines, ld.x, ld.y, 4, 2 * ptPerFt, null, ld.dir) || nearestLine(lines, ld.x, ld.y, Math.min(12, Math.max(4, 1.1 * ptPerFt)), 2 * ptPerFt, null, ld.dir); }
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
      // how far the callout (or its leader's end) sits off the line it was matched to, in feet
      const tagD = Math.abs(-tp[0] * Math.sin(l.a) + tp[1] * Math.cos(l.a) - l.d) / ptPerFt;
      out.push(Object.assign(rec, { role: 'Beam', from: a, to: b, lenFt: (l.t2 - l.t1) / ptPerFt, how, tagAt: vertL ? tp[1] : tp[0], tagD }));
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
    if (nhi - nlo < 2 * ptPerFt) return;
    const p1 = at(nlo), p2 = at(nhi);
    m.from = p1; m.to = p2; m.lenFt = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / ptPerFt; m.clipped = true;
  }

  // ---- footings: a schedule row per mark, and a plan tag per footing ----
  const MARK = /^(F|WF|CF|SF|PF|FTG)-?\d+(\.\d+)?([xX]\d+(\.\d+)?)?[A-Z]?$/;
  const LEN = `(\\d+\\s*'\\s*-?\\s*\\d+(?:\\s+\\d+\\/\\d+)?\\s*"|\\d+\\s*'(?:\\s*-\\s*0\\s*")?|\\d+(?:\\s+\\d+\\/\\d+)?\\s*")`;
  const toFt = v => {
    const s = v.replace(/\s+/g, ' ').trim();
    let m = s.match(/^(\d+)\s*'\s*-?\s*(\d+)?(?:\s+(\d+)\/(\d+))?\s*"?$/);
    if (m && /'/.test(s)) return +m[1] + ((+m[2] || 0) + (m[3] ? m[3] / m[4] : 0)) / 12;
    m = s.match(/^(\d+)(?:\s+(\d+)\/(\d+))?\s*"$/);
    return m ? (+m[1] + (m[2] ? m[2] / m[3] : 0)) / 12 : null;
  };
  function footings(g, ptPerFt, lines) {
    // a schedule row can come through as one text ("F12 12" WIDE CONT. (2) #4 CONTINUOUS"): split off its mark
    const head = t => { const w = t.str.trim().toUpperCase().replace(/^\[|\]$/g, '').split(/\s+/); return MARK.test(w[0]) ? w : null; };
    const tags = g.texts.filter(t => { const w = head(t); return w && (w.length === 1 || /\d\s*["'X×]|WIDE|CONT|#\d/.test(w.slice(1).join(' '))); })
      .map(t => { const w = head(t); return w.length === 1 ? t : Object.assign(Object.create(t), { str: w[0], tail: w.slice(1).join(' ') }); });
    const sched = {}, inSched = new Set();
    for (const t of tags) {
      const h = Math.max(t.y1 - t.y0, 5), cy = (t.y0 + t.y1) / 2;
      const row = g.texts.filter(o => o !== t && o !== Object.getPrototypeOf(t) && Math.abs((o.y0 + o.y1) / 2 - cy) < h * 0.6 && o.x0 > t.x1 - 2 && o.x0 - t.x1 < 450).sort((a, b) => a.x0 - b.x0);
      if (t.tail) row.unshift({ str: t.tail });
      const str = row.map(o => o.str).join(' ').toUpperCase().replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
      const sz = str.match(new RegExp(LEN + '\\s*[X×]\\s*' + LEN));
      // or a table: one length per column (L | W | thickness)
      const cols = row.map(o => toFt(o.str.toUpperCase().replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'").trim())).filter(v => v != null);
      const cont = /CONT|WIDE/.test(str);
      if (!sz && cols.length < 2 && !cont) continue;
      const mark = t.str.trim().toUpperCase();
      const rest = sz ? str.slice(str.indexOf(sz[0]) + sz[0].length) : str;
      const th = sz && rest.match(new RegExp('^\\s*(?:X\\s*)?' + LEN));
      const bars = str.match(/(\(?\d+\)?\s*-?\s*)?#\d+[^|,;]*?(EA\.?\s*WAY|EAY\s*WAY|E\.?\s*W\.?|EACH\s+WAY|CONT[A-Z.]*|TOP\s*&\s*BOT|T\s*&\s*B|BOT\b|TOP\b)/);
      const wide = str.match(new RegExp(LEN + '\\s*WIDE'));
      const L = sz ? toFt(sz[1]) : cols.length >= 2 ? cols[0] : null, W = sz ? toFt(sz[2]) : cols.length >= 2 ? cols[1] : (wide ? toFt(wide[1]) : null);
      const D = th ? toFt(th[1]) : (!sz && cols.length >= 3 ? cols[2] : null);
      // a continuous footing schedule row gives width and depth only (CF36  3'-0"  1'-0"  4 - #4 BOT)
      if (/^(CF|WF|CONT)/.test(mark) && !sz && cols.length === 2) { sched[mark] = { mark, L: null, W: cols[0], D: cols[1], bars: bars ? bars[0].replace(/\s+/g, ' ') : '', cont: true, text: str }; inSched.add(t); continue; }
      sched[mark] = { mark, L, W, D, bars: bars ? bars[0].replace(/EAY WAY/, 'EA WAY').replace(/\s+/g, ' ') : '', cont: cont && !(L && W && cols.length >= 2 && !wide), text: str };
      inSched.add(t);
    }
    // a schedule row OCR split apart: the mark lost, but "12\" WIDE CONT." still on the sheet, and the mark F12 names that width
    for (const t of tags) {
      const mark = t.str.trim().toUpperCase(), n = (mark.match(/^[A-Z]+-?(\d+)$/) || [])[1];
      if (sched[mark] || !n) continue;
      const w = g.texts.find(o => new RegExp('(^|\\D)' + n + '\\s*["\u201D\u2033]?\\s*WIDE', 'i').test(o.str));
      if (!w) continue;
      const h = Math.max(w.y1 - w.y0, 5), cy = (w.y0 + w.y1) / 2;
      const rowStr = g.texts.filter(o => Math.abs((o.y0 + o.y1) / 2 - cy) < h * 0.8 && o.x0 >= w.x0 - 2 && o.x0 - w.x1 < 300).sort((a, b) => a.x0 - b.x0).map(o => o.str).join(' ').toUpperCase();
      const bars = rowStr.match(/(\(?\d+\)?\s*-?\s*)?#\d+[^|,;]*?(CONT[A-Z.]*)/);
      sched[mark] = { mark, L: null, W: +n / 12, D: null, bars: bars ? bars[0].replace(/\s+/g, ' ') : '', cont: true, text: rowStr, inferred: true };
    }
    // marks that spell their own size (F4.0 or F2.5X4.0, in feet) need no schedule row
    const plan = tags.filter(t => !inSched.has(t));
    const out = [], issues = [], rectCache = {};
    for (const t of plan) {
      const mark = t.str.trim().toUpperCase();
      let row = sched[mark];
      if (!row) {
        const m = mark.match(/^F-?(\d+(?:\.\d+)?)(?:X(\d+(?:\.\d+)?))?$/);
        if (m && m[1].includes('.')) row = { mark, L: +m[1], W: m[2] ? +m[2] : +m[1], D: null, bars: '' };
      }
      if (!row) {
        // no schedule on this sheet: a mark that spells its size in inches (F168 = 14'-0" square) still finds its
        // drawn outline (often dashed) beside the tag; only its spot is taken from it, the size comes from the schedule
        const at0 = [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2], mi = mark.match(/^F-?(\d{2,3})[A-Z]?$/);
        let best = null; const cands = [];
        if (mi && lines && +mi[1] >= 24) { const sz = +mi[1] / 12; rectCache[sz] = rectCache[sz] || Measure.findRects(lines, sz * ptPerFt, sz * ptPerFt, Math.max(2, ptPerFt / 4)); for (const r of rectCache[sz]) { const d = Math.hypot(r.x - at0[0], r.y - at0[1]); if (d < (1.5 * sz + 6) * ptPerFt) { cands.push({ d, r }); if (!best || d < best.d) best = { d, r }; } } }
        out.push({ mark, at: best ? [best.r.x, best.r.y] : at0, at0, cands, row: null, how: best ? 'outline' : 'tag' }); continue;
      }
      if (row.cont) { out.push({ mark, cont: true, at: [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2], row }); continue; }
      let at = [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2], how = 'tag';
      if (row.L && row.W && lines) {
        // the drawn outline of that size nearest the tag
        const rs = Measure.findRects(lines, Math.max(row.L, row.W) * ptPerFt, Math.min(row.L, row.W) * ptPerFt, Math.max(2, ptPerFt / 4));
        let best = null;
        for (const r of rs) { const d = Math.hypot(r.x - at[0], r.y - at[1]); if (d < 6 * ptPerFt && (!best || d < best.d)) best = { d, r }; }
        if (best) { at = [best.r.x, best.r.y]; how = 'outline'; }
      }
      out.push({ mark, at, row, how });
    }
    // tags of one mark share the outlines of that size one to one: the pairing with the least total distance wins
    // (a tag beside its footing can sit nearer the next footing over, whose own tag is farther out)
    const byMark = {}; out.filter(o => o.cands && o.cands.length).forEach(o => (byMark[o.mark] = byMark[o.mark] || []).push(o));
    Object.values(byMark).forEach(g => {
      if (g.length < 2 || g.length > 8) return;
      let bestCost = Infinity, bestPick = null;
      const go = (i, used, cost, pick) => { if (cost >= bestCost) return; if (i === g.length) { bestCost = cost; bestPick = pick.slice(); return; }
        for (const c of g[i].cands) { const k = c.r.x.toFixed(0) + ',' + c.r.y.toFixed(0); if (used.has(k)) continue; used.add(k); pick.push(c); go(i + 1, used, cost + c.d, pick); pick.pop(); used.delete(k); }
        pick.push(null); go(i + 1, used, cost + 1e5, pick); pick.pop(); };
      go(0, new Set(), 0, []);
      if (bestPick) g.forEach((o, i) => { const c = bestPick[i]; if (c) { o.at = [c.r.x, c.r.y]; o.how = 'outline'; } else { o.at = o.at0; o.how = 'tag'; } });
    });
    out.forEach(o => { delete o.cands; delete o.at0; });
    return { footings: out, schedule: sched, issues };
  }

  // "(7 TOTAL)" or "4 TOTAL" next to a callout
  function totals(g) {
    return g.texts.map(t => { const m = t.str.match(/\((\d+)\s*TOTAL\)/i); return m ? { n: +m[1], text: t.str } : null; }).filter(Boolean);
  }

  // ---- one sheet ----
  // One page can hold several plans (a tower framing plan beside a roof framing
  // plan, each at its own scale). Each plan view is read as its own sheet.
  // Frame elevations (braced frames, moment frames): each callout's member at the view's own scale,
  // as a column (upright), beam (level) or brace (sloped), repeated when the view says "(N TOTAL)"
  function elevationSheets(g, views, page, allViews) {
    if (!views.length) return [];
    const lines = Measure.joinLines(g.segs, 1.5), idx = endpointIndex(g.segs);
    const out = views.map(v => {
      const f = v.ptPerFt, inV = (x, y) => Measure.viewAt(allViews, x, y) === v;
      const ms = [];
      for (const t of g.texts) {
        const size = calloutSize(t.str);
        const cx = (t.x0 + t.x1) / 2, cy = (t.y0 + t.y1) / 2;
        if (!size || !inV(cx, cy)) continue;
        const h = Math.max(t.y1 - t.y0, 6);
        // a label written along its member (inside or beside the two flange lines), with no leader:
        // the longest line running the same way as the text and passing alongside it
        const tA = Math.atan2(t.dy || 0, t.dx == null ? 1 : t.dx), th = t.size || h;
        let side = null;
        for (const L of lines) {
          if (L.t2 - L.t1 < 3 * f || Math.abs(Math.sin(L.a - tA)) > 0.05) continue;
          const c = Math.cos(L.a), s = Math.sin(L.a), al = cx * c + cy * s, off = Math.abs(-cx * s + cy * c - L.d);
          if (off > Math.max(2.2 * th, 1.2 * f) || al < L.t1 - th || al > L.t2 + th) continue;
          if (!side || L.t2 - L.t1 > side.t2 - side.t1 + 1) side = L;
        }
        // only a label inside its member's outline counts: lines on both sides of it, running its way
        if (side) {
          const sg = lines.filter(L => L.t2 - L.t1 > th && Math.abs(Math.sin(L.a - side.a)) < 0.05).map(L => {
            const c = Math.cos(L.a), s = Math.sin(L.a), al = cx * c + cy * s;
            return al < L.t1 - th || al > L.t2 + th ? 0 : Math.sign(-cx * s + cy * c - L.d) * (Math.abs(-cx * s + cy * c - L.d) <= Math.max(2.2 * th, 1.2 * f) ? 1 : 0);
          });
          // a turned label (up a column, along a brace) sits beside its member; a level one must sit inside it
          if (!(sg.includes(1) && sg.includes(-1)) && Math.abs(Math.sin(tA)) < 0.2) side = null;
        }
        if (side) {
          const [a, b] = ends(side);
          if (!ms.some(m => m.size === size && m.line === side && Math.abs(m.at - (cx * Math.cos(side.a) + cy * Math.sin(side.a))) < 2 * f))
            ms.push({ size, a, b, line: side, at: cx * Math.cos(side.a) + cy * Math.sin(side.a), cx, cy });
          continue;
        }
        const ld = followLeader(t, g.segs, idx);
        const p = ld ? [ld.x, ld.y] : [cx, cy];
        let l = nearestLine(lines, p[0], p[1], ld ? 8 : h * 1.6, 1.5 * f, null, ld ? ld.dir : undefined);
        // a leader drawn in two legs: the short line found is its second leg, so go on from its far end
        for (let i = 0; l && l.t2 - l.t1 < 3 * f && i < 2; i++) {
          const [e1, e2] = ends(l), far = Math.hypot(e1[0] - p[0], e1[1] - p[1]) > Math.hypot(e2[0] - p[0], e2[1] - p[1]) ? e1 : e2;
          const nx = nearestLine(lines.filter(x => x !== l), far[0], far[1], 20, 3 * f);
          if (!nx) break; l = nx;
        }
        if (!l || l.t2 - l.t1 < 3 * f) continue;
        const [a, b] = ends(l);
        const ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0])) * 180 / Math.PI, up = Math.min(ang, 180 - ang);
        const role = up > 75 ? 'Column' : up < 12 ? 'Beam' : 'Brace';
        if (ms.some(m => m.size === size && Math.hypot(m.a[0] - a[0], m.a[1] - a[1]) + Math.hypot(m.b[0] - b[0], m.b[1] - b[1]) < f)) continue;
        ms.push({ size, role, a, b, lenFt: Math.hypot(b[0] - a[0], b[1] - a[1]) / f });
      }
      // labels written along their members: a frame drawn member by member. Columns stand on the
      // label's centerline, from the lowest to the highest piece of column line there; a stack with
      // two sizes is spliced at the floor beam nearest halfway between the labels. A beam runs
      // column centerline to column centerline.
      const side = ms.filter(m => m.line);
      side.forEach(m => { const [a, b] = ends(m.line), ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0])) * 180 / Math.PI, up = Math.min(ang, 180 - ang); m.role = up > 75 ? 'Column' : up < 12 ? 'Beam' : 'Brace'; });
      const cols = side.filter(m => m.role === 'Column'), bms = side.filter(m => m.role === 'Beam');
      // level markers: a level's name with its elevation written just under it ("LEVEL 1" over "100' - 0"")
      const lvls = [];
      g.texts.forEach(t => {
        const U = t.str.trim().toUpperCase();
        if (U.length > 30 || !/^(LEVEL\s*\w+|BASEMENT( LEVEL)?|ROOF|HIGH ROOF|LOW ROOF|PENTHOUSE|MEZZ\w*|GROUND( FLOOR)?|(FIRST|SECOND|THIRD|FOURTH|FIFTH|1ST|2ND|3RD|4TH|5TH) FLOOR|T\.?O\.?S\.?|TOS EL\.?|T\.?O\.? ?STEEL|TOP OF STEEL)\b/.test(U)) return;
        const tcx = (t.x0 + t.x1) / 2, tcy = (t.y0 + t.y1) / 2, sz = t.size || 8;
        if (!inV(tcx, tcy)) return;
        const e = g.texts.find(o => o !== t && o.y0 >= t.y0 && o.y0 - t.y1 < 1.5 * sz && Math.abs(o.x0 - t.x0) < 4 * sz && /^\s*[+-]?\d+\s*'\s*-?\s*\d/.test(o.str));
        const ft = e ? toFt(e.str.trim().replace(/\s+/g, ' ').replace(/([^"])$/, '$1"')) : null;
        if (ft != null) lvls.push({ name: U, y: tcy, elevFt: ft });
      });
      const stacks = [];
      cols.forEach(m => { const st = stacks.find(q => Math.abs(q.x - m.cx) < 1.2 * f); if (st) st.ms.push(m); else stacks.push({ x: m.cx, ms: [m] }); });
      const beamYs = bms.map(m => m.cy);
      stacks.forEach(st => {
        // the column's own outline lines, not the grid line through its middle or a wider pier below
        const pcs = lines.filter(L => Math.abs(Math.cos(L.a)) < 0.05 && L.t2 - L.t1 > 1 * f).map(L => ends(L)).filter(([p, q]) => { const o = Math.abs((p[0] + q[0]) / 2 - st.x); return o > 0.25 * f && o < 1.15 * f && inV((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); })
          .map(([p, q]) => [Math.min(p[1], q[1]), Math.max(p[1], q[1])]).sort((u, v) => u[0] - v[0]);
        // join the pieces broken at beam joints, starting from the one beside a label
        const runs = []; pcs.forEach(r => { const l = runs[runs.length - 1]; if (l && r[0] <= l[1] + 4 * f) l[1] = Math.max(l[1], r[1]); else runs.push(r.slice()); });
        const run = runs.find(r => st.ms.some(m => m.cy >= r[0] - f && m.cy <= r[1] + f)) || [Math.min(...st.ms.map(m => m.a[1], m.b[1])), Math.max(...st.ms.map(m => m.b[1]))];
        // it stops at the highest beam framing into it
        const tops = bms.filter(m => Math.abs(Math.min(...stacks.map(o => Math.abs(o.x - m.cx)).filter(Boolean)) >= 0) && stacks.length && (() => { const xs = stacks.map(o => o.x), l = Math.max(...xs.filter(x => x < m.cx)), r = Math.min(...xs.filter(x => x > m.cx)); return Math.abs(l - st.x) < 0.5 || Math.abs(r - st.x) < 0.5; })()).map(m => m.cy);
        // the whole stack runs from the lowest piece of its outline up to that beam; with no level
        // line to stand on (no level marks on the view), keep the column's own drawn line
        if (!lvls.length) { const ys = st.ms.flatMap(m => [m.a[1], m.b[1]]); run[0] = Math.min(...ys); run[1] = Math.max(...ys); }
        else if (pcs.length) run[1] = Math.max(run[1], ...pcs.map(r => r[1]));
        if (tops.length && lvls.length) run[0] = Math.min(...tops) - 1.2 * f;
        // it stands on the level line below its lowest label, not on the pier and footing drawn under it
        const low = Math.max(...st.ms.map(m => m.cy)), base = lvls.filter(l => l.y > low).sort((p, q) => p.y - q.y)[0];
        if (base) run[1] = Math.min(run[1], base.y);
        st.ms.sort((p, q) => q.cy - p.cy); // bottom first (y grows down the sheet)
        let lo = run[1];
        st.ms.forEach((m, i) => {
          let hi = run[0];
          if (i < st.ms.length - 1) {
            const up = st.ms[i + 1].cy, mid = (m.cy + up) / 2;
            hi = beamYs.filter(y => y < m.cy && y > up).sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid))[0];
            if (hi == null) hi = mid;
          }
          m.a = [st.x, lo]; m.b = [st.x, hi]; lo = hi;
        });
      });
      bms.forEach(m => {
        const xs = stacks.map(st => st.x), l = Math.max(...xs.filter(x => x < m.cx)), r = Math.min(...xs.filter(x => x > m.cx));
        if (isFinite(l) && isFinite(r)) { m.a = [l, m.cy]; m.b = [r, m.cy]; }
      });
      side.forEach(m => { m.lenFt = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) / f; delete m.line; delete m.at; delete m.cx; delete m.cy; });
      for (let i = ms.length - 1; i >= 0; i--) if (ms[i].lenFt < 2) ms.splice(i, 1);
      const tot = g.texts.filter(t => inV((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2)).map(t => t.str.match(/\(?\s*(\d+)\s*TOTAL\s*\)?/i)).find(Boolean);
      // beams the elevation leaves to the plan ("W12x PER PLAN") say which floor the frame's top reaches
      const perPlan = [...new Set(g.texts.filter(t => inV((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2)).map(t => (t.str.match(/\b([A-Z]{1,3}\d+)\s*X?\s*PER PLAN/i) || [])[1]).filter(Boolean).map(x => x.toUpperCase()))];
      // the view's own reference (the bubble beside its title and this sheet's number): plans mark where each frame stands with it
      const ttl = g.texts.filter(t => t.str.trim() === v.title).sort((p, q) => Math.hypot(p.x0 - v.x0, p.y0 - (v.bottom || p.y0)) - Math.hypot(q.x0 - v.x0, q.y0 - (v.bottom || q.y0)))[0];
      const vb = ttl && g.texts.filter(o => /^[A-H]\d{1,2}$/.test(o.str.trim()) && o.x1 <= ttl.x0 + 5 && ttl.x0 - o.x1 < 80 && Math.abs((o.y0 + o.y1) / 2 - (ttl.y0 + ttl.y1) / 2) < 30).sort((p, q) => (ttl.x0 - p.x1) - (ttl.x0 - q.x1))[0];
      const sno = g.texts.filter(o => /^S\d+\.\d+$/.test(o.str.trim())).sort((p, q) => (q.y1 - q.y0) - (p.y1 - p.y0))[0];
      const vref = vb && sno ? `${vb.str.trim()}/${sno.str.trim()}` : null;
      return Object.assign({}, page, { title: v.title, sheet: `${page.sheet || page.title} (${v.title})`, kind: 'elevation', level: null, ptPerFt: f, scaleSource: v.source, views: allViews,
        grids: [], members: [], footings: [], schedule: {}, issues: [], totals: [], elev: { members: ms, count: tot ? +tot[1] : 1, counted: !!tot, perPlan, levels: lvls, ref: vref, grids: grids({ segs: g.segs, texts: g.texts.filter(t => inV((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2)) }, null, f, true).grids.filter(q => q.axis === 'X'), beamYs: ms.filter(m => m.role === 'Beam').map(m => (m.a[1] + m.b[1]) / 2) } });
    }).filter(s => s.elev.members.length);
    // a frame's columns stand on its own grid bubbles: a column well past the outer bubbles is the next view's, drawn close
    for (const s of out) {
      const bx = (s.elev.grids || []).map(e => e.pos); if (bx.length < 2) continue;
      const lo = Math.min(...bx) - 5 * s.ptPerFt, hi = Math.max(...bx) + 5 * s.ptPerFt;
      const away = s.elev.members.filter(m => m.role === 'Column' && (m.a[0] < lo || m.a[0] > hi));
      if (away.length) { const xs = away.map(m => m.a[0]); s.elev.members = s.elev.members.filter(m => !away.includes(m) && !(m.role !== 'Column' && [m.a[0], m.b[0]].every(x => xs.some(c => Math.abs(c - x) < 1.5 * s.ptPerFt) || x < lo || x > hi))); }
    }
    // an elevation set beside another often has its level marks written only once, on the neighbour:
    // borrow them when the neighbour's first-floor line runs below every beam of this frame and above its column feet
    const isL1 = l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name);
    for (const s of out) {
      if ((s.elev.levels || []).some(isL1)) continue;
      const ys = s.elev.members.flatMap(m => [m.a[1], m.b[1]]), bot = Math.max(...ys), beamBot = Math.max(...s.elev.beamYs, -Infinity);
      const nb = out.filter(o => o !== s && Math.abs(o.ptPerFt - s.ptPerFt) < 0.01 * s.ptPerFt && (o.elev.levels || []).some(isL1))
        .map(o => ({ o, L: o.elev.levels.find(isL1) })).filter(q => q.L.y > beamBot - 0.5 * s.ptPerFt && q.L.y <= bot + s.ptPerFt)
        .sort((p, q) => Math.round(Math.abs(p.L.y - beamBot) - Math.abs(q.L.y - beamBot)) || q.o.elev.levels.length - p.o.elev.levels.length)[0];
      if (nb) s.elev.levels = nb.o.elev.levels.filter(l => Math.abs(l.y - nb.L.y) < 0.5 * s.ptPerFt || l.y > nb.L.y).map(l => Object.assign({}, l, { borrowed: true }));
    }
    return out;
  }

  function readSheet(g) {
    const out = readSheet0(g), strs = g.texts.map(t => t.str);
    // elevation keys on a plan: a reference bubble (D4) over a sheet number (S2.02) at the frame it shows
    { const marks = [];
      g.texts.filter(t => /^S\d+\.\d+$/.test(t.str.trim())).forEach(sn => {
        const cx = (sn.x0 + sn.x1) / 2, cy = (sn.y0 + sn.y1) / 2, h = Math.max(sn.y1 - sn.y0, 6);
        const tag = g.texts.find(o => /^[A-H]\d{1,2}$/.test(o.str.trim()) && Math.abs((o.x0 + o.x1) / 2 - cx) < 1.5 * h && cy - (o.y0 + o.y1) / 2 > 0.4 * h && cy - (o.y0 + o.y1) / 2 < 2.5 * h);
        if (tag) marks.push({ ref: `${tag.str.trim()}/${sn.str.trim()}`, pt: [cx, (tag.y1 + sn.y0) / 2] });
      });
      if (marks.length) out.forEach(o => { if (!o.elev) o.elevMarks = marks; }); }
    // a deck schedule row: D6R | 3" NW | WWF | 3" deck ... | 6" total (roof deck rows have no concrete)
    const decks = {};
    g.texts.filter(t => /^D\d+(\.\d+)?[A-Z]{0,2}$/.test(t.str.trim())).forEach(t => {
      const h = Math.max(t.y1 - t.y0, 5), cy = (t.y0 + t.y1) / 2;
      const row = g.texts.filter(o => o !== t && Math.abs((o.y0 + o.y1) / 2 - cy) < h * 0.6 && o.x0 > t.x1 && o.x0 - t.x1 < 900).sort((a, b) => a.x0 - b.x0);
      const str = row.map(o => o.str).join(' | ');
      // thicknesses only: not the comments column (stud lengths), weld sizes (5/8" DIA) or spacings (@ 12")
      const cut = str.split(/\b(PROVIDE|SEE\s|WHEN\s|NOTE)/)[0];
      const ins = [...cut.matchAll(/(?<![\d\/\-])(?<!@\s*)(\d+(?:\s+\d\/\d)?)\s*"(?!\s*(DIA|WIDE))/g)].map(m => m[1].split(/\s+/).reduce((a, b) => a + (b.includes('/') ? b.split('/')[0] / b.split('/')[1] : +b), 0));
      if (ins.length < 2 || !/DECK|GAGE|\b(1[68]|2[02])\b/i.test(str + ' DECK')) return;
      const reinf = (str.match(/\d+\s*X\s*\d+\s*-?\s*W[\d.]+\s*X\s*W[\d.]+/i) || str.match(/#\d+\s*@\s*\d+"?\s*OC(\s*EA\.?\s*WAY)?/i) || [''])[0];
      decks[t.str.trim()] = ins.length >= 2 && ins[ins.length - 1] > ins[0] && (/NW|LW|CONC/i.test(str) || /W[\d.]+X|#\d/i.test(str)) ? { t: ins[ins.length - 1], deck: ins.find(v => [1.5, 2, 3].includes(v)) || ins[0], reinf: /W[\d.]+/i.test(reinf) ? 'WWF ' + reinf.replace(/\s+/g, '').toUpperCase() : reinf } : { roof: true, deck: ins[0] };
    });
    if (out.length && Object.keys(decks).length && strs.some(x => /DECK SCHEDULE/i.test(x))) out[0].decks = decks;
    // a slab-on-grade schedule row: S5 | 5" | CONC | #4 @ 18" OC EA WAY | vapor retarder ...
    if (out.length && strs.some(x => /SLAB.?ON.?GRADE SCHEDULE|S\.?O\.?G\.? SCHEDULE/i.test(x))) {
      const sogs = {};
      g.texts.filter(t => /^S(OG)?-?\d+[A-Z]?$/.test(t.str.trim())).forEach(t => {
        const h = Math.max(t.y1 - t.y0, 5), cy = (t.y0 + t.y1) / 2;
        const row = g.texts.filter(o => o !== t && o.y0 > t.y0 - h && o.y0 < t.y0 + h * 2.6 && o.x0 > t.x1 && o.x0 - t.x1 < 1200).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
        const str = row.map(o => o.str).join(' | '), first = row.find(o => Math.abs((o.y0 + o.y1) / 2 - cy) < h * 0.6 && /\d\s*"/.test(o.str));
        const tIn = first && +((first.str.match(/(\d+(?:\.\d+)?)\s*"/) || [])[1]);
        if (!(tIn >= 3 && tIn <= 24) || !/CONC|NW|PSI|#\d|W[\d.]+/i.test(str)) return;
        const reinf = (str.match(/\d+\s*X\s*\d+\s*-?\s*W[\d.]+\s*X\s*W[\d.]+/i) || str.match(/#\d+\s*@\s*\d+"?\s*O\.?C\.?(\s*(\|\s*)?EA\.?\s*(\|\s*)?WAY)?/i) || [''])[0].replace(/\s*\|\s*/g, ' ');
        sogs[t.str.trim()] = { t: tIn, reinf: /W[\d.]+/i.test(reinf) ? 'WWF ' + reinf.replace(/\s+/g, '').toUpperCase() : reinf, vapor: /VAPOR|POLY|MIL\b/i.test(str) };
      });
      if (Object.keys(sogs).length) out[0].sogs = sogs;
    }
    // a wall schedule row: WC16 | 16" | ... | #6 @ 12" OC EA FACE ... (verticals first, then horizontals)
    if (out.length && strs.some(x => /\bWALL SCHEDULE/i.test(x))) {
      const walls = {};
      g.texts.filter(t => /^W[A-Z]?\d+[A-Z]?$/.test(t.str.trim())).forEach(t => {
        const h = Math.max(t.y1 - t.y0, 5), cy = (t.y0 + t.y1) / 2;
        const row = g.texts.filter(o => o !== t && Math.abs((o.y0 + o.y1) / 2 - cy) < h * 0.6 && o.x0 > t.x1 && o.x0 - t.x1 < 900).sort((a, b) => a.x0 - b.x0);
        const str = row.map(o => o.str).join(' | '), tIn = +((str.match(/(\d+(?:\.\d+)?)\s*"\s*(CONC|NW|CMU|THK)/i) || str.match(/^[\s|-]*(\d+(?:\.\d+)?)\s*"/) || [])[1]);
        const bars = [...str.matchAll(/#\d+\s*@\s*\d+"?\s*O\.?C\.?(\s*EA\.?\s*FACE)?/gi)].map(m => m[0]);
        if (tIn >= 4 && tIn <= 48) walls[t.str.trim()] = { t: tIn, verts: bars[0] || '', horiz: bars[1] || '' };
      });
      if (Object.keys(walls).length) out[0].walls = walls;
    }
    // a "column at thickened slab" detail: the pad's plan size (N'-N" SQ) and its depth (the smallest
    // foot dimension in the detail) - placed later at each interior column standing on a slab on grade
    const ft = x => { const m = x.match(/(\d+)\s*'\s*-?\s*(\d+(?:\s+\d\/\d)?)?\s*"?/); return m ? +m[1] + (m[2] ? m[2].split(/\s+/).reduce((a, b) => a + (b.includes('/') ? b.split('/')[0] / b.split('/')[1] : +b), 0) / 12 : 0) : null; };
    // stair base and ramp thickenings: depth and width from their details; their length follows the stair or
    // ramp width, which the structural set leaves to the architectural drawings, so they are listed for review
    const strips = out.length ? g.texts.filter(t => /STAIR BASE DETAIL|RAMP SECTION/i.test(t.str)).map(t => {
      const v = g.texts.filter(o => o.y0 < t.y0 && o.y0 > t.y0 - 420 && o.x0 > t.x0 - 250 && o.x0 < t.x0 + 450).map(o => o.str.trim());
      const ins = v.filter(x => /^\d{1,2}"$/.test(x)).map(x => +x.replace('"', '')).filter(d => d >= 6 && d <= 18);
      // a dimension string on one line, like 7" | 1'-0" | 7", gives the width as its sum (an overall leader dimension can be something else)
      const row = g.texts.filter(o => o.y0 < t.y0 && o.y0 > t.y0 - 420 && o.x0 > t.x0 - 250 && o.x0 < t.x0 + 450 && /^\d+\s*('\s*-\s*\d+\s*)?"$/.test(o.str.trim()));
      const inch = o => { const x = o.str.trim(); return /'/.test(x) ? ft(x) * 12 : +x.replace('"', ''); };
      let wd = [];
      row.forEach(a => { const line = row.filter(o => Math.abs(o.y0 - a.y0) < 3).sort((p, q) => p.x0 - q.x0); for (let i = 0; i + 2 < line.length; i++) if (inch(line[i]) === inch(line[i + 2]) && line[i + 1].x0 - line[i].x1 < 80 && line[i + 2].x0 - line[i + 1].x1 < 80) wd.push((inch(line[i]) + inch(line[i + 1]) + inch(line[i + 2])) / 12); });
      if (!wd.length) wd = v.filter(x => /^\d+\s*'\s*-\s*\d/.test(x)).map(ft).filter(d => d > 1 && d <= 4);
      const bars = (v.find(x => /^\d+\s*-\s*#\d+\s*CONT/i.test(x)) || '');
      // the detail's own reference (bubble beside its title, this sheet's number), so plan callouts to it can be counted
      const sn = g.texts.filter(o => /^S\d+\.\d+$/.test(o.str.trim())).sort((a, b) => (b.y1 - b.y0) - (a.y1 - a.y0))[0];
      const bub = g.texts.filter(o => /^[A-H]\d{1,2}$/.test(o.str.trim()) && Math.hypot(o.x0 - t.x0, o.y0 - t.y0) < 150).sort((a, b) => Math.hypot(a.x0 - t.x0, a.y0 - t.y0) - Math.hypot(b.x0 - t.x0, b.y0 - t.y0))[0];
      return ins.length ? { what: /RAMP/i.test(t.str) ? 'ramp' : 'stair base', d: Math.max(...ins), w: wd.length ? Math.max(...wd) : null, bars, ref: sn && bub ? `${bub.str.trim()}/${sn.str.trim()}` : null } : null;
    }).filter(Boolean) : [];
    if (strips.length) out[0].strips = strips;
    // detail callouts on this page: a bubble number over a sheet number
    // with the length of what each one points at: follow the leader from the bubble, then take the longest
    // line near its end that has a parallel twin of the same length (the two long sides of an outline), at sheet scale
    if (out.length) {
      const sc = out.map(o => o.ptPerFt).filter(Boolean).sort((a, b) => out.filter(o => o.ptPerFt === b).length - out.filter(o => o.ptPerFt === a).length)[0];
      let JL = null; const S = g.segs, ptOn = (l, t) => [t * Math.cos(l.a) - l.d * Math.sin(l.a), t * Math.sin(l.a) + l.d * Math.cos(l.a)];
      out[0].callouts = g.texts.filter(o => /^S\d+\.\d+$/.test(o.str.trim())).map(o => {
        const b = g.texts.find(q => /^[A-H]\d{1,2}$/.test(q.str.trim()) && Math.abs(q.x0 - o.x0) < 25 && q.y0 < o.y0 && o.y0 - q.y0 < 20);
        if (!b) return null;
        const cx = o.x0, cy = o.y0; let end = null, best = 0;
        for (let i = 0; i < S.length; i += 4) { const a = [S[i], S[i + 1]], c = [S[i + 2], S[i + 3]], len = Math.hypot(c[0] - a[0], c[1] - a[1]); if (len < 30 || len > 400) continue; const da = Math.hypot(a[0] - cx, a[1] - cy), dc = Math.hypot(c[0] - cx, c[1] - cy); if (Math.min(da, dc) < 30 && len > best) { best = len; end = da < dc ? c : a; } }
        let lenFt = null;
        if (end && sc) {
          JL = JL || Measure.joinLines(S).map(l => { const p = ptOn(l, l.t1), q = ptOn(l, l.t2); return { len: l.t2 - l.t1, h: Math.abs(Math.sin(l.a)) < 0.05, m: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] }; });
          const L = JL.filter(q => q.len >= 60 && q.len <= 200 && Math.hypot(q.m[0] - end[0], q.m[1] - end[1]) < 100);
          const pr = L.filter(q => L.some(w => w !== q && w.h === q.h && Math.abs(w.len - q.len) <= 2 && Math.hypot(w.m[0] - q.m[0], w.m[1] - q.m[1]) > 20)).map(q => q.len);
          if (pr.length) lenFt = +(Math.max(...pr) / sc).toFixed(2);
        }
        return { ref: `${b.str.trim()}/${o.str.trim()}`, lenFt };
      }).filter(Boolean);
    }
    // wall runs on a foundation plan: each wall tag's two face lines, traced at the thickness its mark gives (WC8 = 8")
    if (out.length && out[0].ptPerFt && /FOUND/i.test(out[0].title || '')) {
      const wr = {};
      [...new Set(g.texts.map(t => t.str.trim()).filter(k => /^W[A-Z]?\d+$/.test(k)))].forEach(k => { const n = +k.replace(/\D/g, ''); if (n < 6 || n > 30) return;
        const pts = g.texts.filter(t => t.str.trim() === k).map(t => [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2]);
        const runs = traceContinuous(g, out[0].ptPerFt, n / 12, pts).filter(r => r.b - r.a >= 5 * out[0].ptPerFt);
        if (runs.length) wr[k] = runs; });
      if (Object.keys(wr).length) out[0].wallRuns = wr;
    }
    // an elevator pit section: depth (largest foot dimension), slab (a 1 ft class dimension), wall (an inch dimension)
    const pit = out.length && g.texts.find(t => /ELEVATOR PIT SECTION/i.test(t.str));
    if (pit) {
      const v = g.texts.filter(o => o.y0 < pit.y0 && o.y0 > pit.y0 - 420 && o.x0 > pit.x0 - 250 && o.x0 < pit.x0 + 450).map(o => o.str.trim());
      const fd = v.filter(x => /^\d+\s*'\s*-\s*\d/.test(x)).map(ft).filter(d => d > 0.5 && d < 15), ins = v.filter(x => /^\d{1,2}"$/.test(x)).map(x => +x.replace('"', '')).filter(d => d >= 6 && d <= 24);
      if (fd.length >= 2) out[0].pit = { depth: Math.max(...fd), slab: Math.min(...fd), wall: ins.length ? Math.max(...ins) : 8 };
    }
    // a pit's plan size, when the plan writes it next to the pit (8'-0" x 7'-4")
    if (out.length) { const pz = g.texts.find(t => /PIT/i.test(t.str) && /\d+\s*'\s*-?\s*\d*\s*"?\s*X\s*\d+\s*'/i.test(t.str)) || g.texts.filter(t => /\bELEV(ATOR)?\s+PIT\b/i.test(t.str)).map(t => g.texts.find(o => o !== t && Math.abs(o.x0 - t.x0) < 60 && Math.abs(o.y0 - t.y0) < 30 && /^\d+\s*'\s*-?\s*\d*\s*"?\s*X\s*\d+\s*'/i.test(o.str.trim()))).find(Boolean);
      if (pz) { const d = pz.str.toUpperCase().split(/\s*X\s*/).map(ft); if (d[0] && d[1]) out[0].pitPlan = { L: d[0], W: d[1], at: [(pz.x0 + pz.x1) / 2, (pz.y0 + pz.y1) / 2] }; } }
    // plan keynotes that name a site retaining wall (a keynote runs on over the lines under its number)
    if (out.length) {
      const kn = [];
      g.texts.filter(t => /^\d+\.\s+\S/.test(t.str.trim())).forEach(t => { let txt = t.str.trim(), y = t.y0;
        for (let k = 0; k < 6; k++) { const nx = g.texts.find(o => Math.abs(o.x0 - t.x0 - 18) < 22 && o.y0 > y + 2 && o.y0 - y < 18 && !/^\d+\.\s/.test(o.str.trim())); if (!nx) break; txt += ' ' + nx.str.trim(); y = nx.y0; }
        if (/SITE RETAINING|RETAINING WALL TYPE|TYPE\s+[A-Z]\b.*(STEM|WALL)|\bSTEM\b/i.test(txt)) kn.push(txt.replace(/\s+/g, ' ').slice(0, 160)); });
      if (kn.length) out[0].siteWalls = kn;
    }
    // a tie or grade beam section: depth (largest dimension), width (the bottom dimension), continuous bars
    const tbs = out.length && g.texts.find(t => /(TIE|GRADE) BEAM SECTION/i.test(t.str));
    if (tbs) {
      const v = g.texts.filter(o => o.y0 < tbs.y0 && o.y0 > tbs.y0 - 420 && o.x0 > tbs.x0 - 250 && o.x0 < tbs.x0 + 450);
      const dm = v.filter(o => /^\d+\s*'\s*-\s*\d/.test(o.str.trim())).map(o => ({ f: ft(o.str.trim()), y: o.y0 })).filter(d => d.f >= 0.6 && d.f <= 6);
      const bars = (v.map(o => o.str.trim()).find(x => /^\d+\s*-\s*#\d+\s*CONT/i.test(x)) || '').match(/^\d+\s*-\s*#\d+/);
      if (dm.length >= 2) out[0].tieBeam = { D: Math.max(...dm.map(d => d.f)), W: dm.sort((a, b) => b.y - a.y)[0].f, bars: bars ? bars[0].replace(/\s+/g, '') : '' };
    }
    // a column splice detail: "CL OF SPLICE @ 5'-0"" with ABOVE or BELOW (the finished floor) on the next line
    if (out.length) { const sp = g.texts.find(t => /SPLICE\s*@\s*\d+\s*'/i.test(t.str));
      if (sp) { const dir = [sp].concat(g.texts.filter(o => o.y0 > sp.y0 && o.y0 - sp.y0 < 30 && Math.abs(o.x0 - sp.x0) < 60)).map(o => o.str).join(' ').match(/\b(ABOVE|BELOW)\b/i);
        const f = ft(sp.str.slice(sp.str.search(/\d+\s*'/))); if (f && dir) out[0].splice = { ft: f, below: /BELOW/i.test(dir[1]) }; } }
    const th = out.length && g.texts.find(t => /COLUMN AT THICKENED SLAB/i.test(t.str));
    if (th) {
      const v = g.texts.filter(t => t.y0 < th.y0 && t.y0 > th.y0 - 420 && t.x0 > th.x0 - 250 && t.x0 < th.x0 + 450).map(t => t.str.trim());
      const sq = v.find(x => /'\s*-?\s*\d*\s*"?\s*SQ/i.test(x)), dims = v.filter(x => x !== sq && /^\d+\s*'\s*-\s*\d/.test(x)).map(ft).filter(d => d >= 0.75 && d <= 3);
      if (sq && dims.length) out[0].thick = { w: ft(sq), t: Math.min(...dims) };
    }
    // a schedule sheet (no plan on it) still holds the footing schedule the plans' tags point to
    if (out.length && !out.some(o => o.schedule && Object.keys(o.schedule).length) && strs.some(x => /FOOTING SCHEDULE/i.test(x))) {
      try { const sc = footings(g, 9, Measure.joinLines(g.segs)).schedule; if (Object.keys(sc).length) { out[0].schedule = sc; out[0].schedSheet = true; } } catch (e) { /* not a schedule after all */ }
    }
    if (out.length) out[0].texts = g.texts.map(t => ({ str: t.str, x0: t.x0, x1: t.x1, y0: t.y0, y1: t.y1 }));
    return out;
  }
  function readSheet0(g) {
    const cv = Measure.calibrateViews(g);
    const page = sheetInfo(g, cv.views);
    const issues = [];
    cv.views.forEach(v => { if (v.warning) issues.push(v.warning); if (!v.ptPerFt && !v.nts) issues.push(`${v.title || 'A view'}: no scale could be read or worked out from dimensions.`); });
    let plans = cv.views.filter(v => isPlanTitle(v.title) && v.ptPerFt);
    const isElev = v => /ELEVATION|BRACED FRAME|MOMENT FRAME/i.test(v.title || '') && !/PLAN\b/i.test(v.title || '');
    const elevOut = elevationSheets(g, cv.views.filter(v => isElev(v) && v.ptPerFt), page, cv.views);
    // the plan's own title may be drawn and unreadable while the title block names it
    if (!plans.length && isPlanTitle(page.title)) {
      const v = cv.views.filter(o => o.ptPerFt && !isElev(o)).sort((a, b) => (b.dims || 0) - (a.dims || 0))[0];
      if (v) { v.title = page.title; plans = [v]; }
    }
    if (!cv.views.length && cv.sheet.ptPerFt) plans = [{ title: page.title, ptPerFt: cv.sheet.ptPerFt, source: cv.sheet.source, whole: true }];
    if (!plans.length) {
      if (elevOut.length) { elevOut[0].issues.unshift(...issues); return elevOut; }
      if (!cv.sheet.ptPerFt && page.kind === 'plan') issues.push('No scale could be read or worked out from the dimensions; set it on the Measure tab.');
      return [Object.assign({}, page, { ptPerFt: null, views: cv.views, grids: [], members: [], footings: [], schedule: {}, issues, totals: [] })];
    }
    const lines = Measure.joinLines(g.segs, 1.5), joined = Measure.joinLines(g.segs);
    const inView = (v, x, y) => v.whole || Measure.viewAt(cv.views, x, y) === v;
    const out = [];
    plans.forEach((v, k) => {
      const ptPerFt = v.ptPerFt;
      const info = Object.assign({}, page, sheetInfo({ texts: [{ str: v.title, size: 99 }] }, [v]));
      info.sheet = page.sheet + (plans.length > 1 ? ` (${v.title})` : '');
      const res = Object.assign(info, { ptPerFt, scaleSource: v.source, views: cv.views, grids: [], members: [], footings: [], issues: k === 0 ? issues.slice() : [], totals: totals(g) });
      const gr = grids(g, null, ptPerFt);
      res.grids = gr.grids.filter(gg => inView(v, gg.lx, gg.ly));
      res.issues.push(...gr.issues);
      const mm = members(g, lines, ptPerFt);
      res.members = mm.members.filter(m => { const [x, y] = m.at || [(m.from[0] + m.to[0]) / 2, (m.from[1] + m.to[1]) / 2]; return inView(v, x, y); });
      res.members.forEach(m => { if (m.role === 'Beam') clipToGrids(m, res.grids, ptPerFt); });
      if (k === 0) res.issues.push(...mm.issues);
      const ff = footings(g, ptPerFt, joined);
      res.footings = ff.footings.filter(f => inView(v, f.at[0], f.at[1]));
      res.schedule = ff.schedule;
      const tt = g.texts.map(t => ({ t, m: t.str.replace(/½/g, ' 1/2').replace(/¼/g, ' 1/4').replace(/¾/g, ' 3/4').match(/(TOP OF STEEL|T\.?\s?O\.?\s?S\.?|T\.?O\.? STEEL)[^0-9+\-]{0,24}\+?\s*(\d+\s*'\s*-?\s*\d+(?:\s+\d\/\d)?\s*"?)/i) })).find(o => o.m);
      if (tt) { const v2 = toFt(tt.m[2].replace(/\s+/g, ' ').trim().replace(/([^"])$/, '$1"')); if (v2 != null && v2 > 6 && v2 < 400) { res.tos = v2; res.tosText = tt.t.str.trim(); } }
      // a pier or pilaster tag: its size in inches ("30 x 26") with its top of concrete just under it ("TOC=98'-0\"")
      res.pilasters = g.texts.filter(t => /^\d{2}\s*[xX×]\s*\d{2}$/.test(t.str.trim()) && inView(v, (t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2)).map(t => {
        const h = Math.max(t.y1 - t.y0, 5), toc = g.texts.find(o => o !== t && /TOC\s*=/.test(o.str) && o.y0 >= t.y0 && o.y0 - t.y1 < h * 2 && Math.abs(o.x0 - t.x0) < h * 4);
        if (!toc) return null; const m = toc.str.replace(/½/g, ' 1/2').match(/TOC\s*=\s*(\d+\s*'\s*-?\s*\d+(?:\s+\d\/\d)?\s*"?)/i); const top = m && toFt(m[1].replace(/\s+/g, ' ').trim().replace(/([^"])$/, '$1"'));
        const [a, b] = t.str.split(/[xX×]/).map(x => +x.trim()); return top != null ? { a, b, top, pt: [(t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2] } : null; }).filter(Boolean);
      // no top of steel written: the deck bearing elevation most notes on the plan give (DECK BRG=160'-0") marks it
      if (res.tos == null) { const cnt = {}; g.texts.forEach(t => { const m = t.str.replace(/½/g, ' 1/2').replace(/¼/g, ' 1/4').replace(/¾/g, ' 3/4').match(/DECK\s*BRG\.?\s*=?\s*(\d+\s*'\s*-?\s*\d+(?:\s+\d\/\d)?\s*"?)/i); if (m) { const v2 = toFt(m[1].replace(/\s+/g, ' ').trim().replace(/([^"])$/, '$1"')); if (v2 != null && v2 > 6 && v2 < 400) cnt[v2] = (cnt[v2] || { n: 0, t: t.str.trim() }), cnt[v2].n++; } });
        const top = Object.entries(cnt).sort((a, b) => b[1].n - a[1].n)[0]; if (top) { res.tos = +top[0]; res.tosText = top[1].t; res.tosDeck = true; } }
      // continuous footings: trace each mark's wall lines from its tags in this view
      res.contRuns = [];
      const byMark = {};
      res.footings.filter(f => f.cont && f.row && f.row.W).forEach(f => { (byMark[f.mark] = byMark[f.mark] || { row: f.row, pts: [] }).pts.push(f.at); });
      // a tag with no readable schedule row whose number reads as a width (F12, F16, F24 in inches):
      // trust that width only if the plan shows footing lines exactly that far apart next to the tags
      const unrowed = {};
      res.footings.filter(f => !f.row).forEach(f => { const n = +((f.mark.match(/^[A-Z]+-?(\d+)$/) || [])[1]); if (n >= 8 && (n <= 48 || (/^[CW]F/.test(f.mark) && n <= 200))) (unrowed[f.mark] = unrowed[f.mark] || { n, pts: [] }).pts.push(f.at); });
      Object.entries(unrowed).forEach(([mark, { n, pts }]) => {
        const runs = traceContinuous(g, ptPerFt, n / 12, pts);
        const seeded = runs.filter(r => pts.some(([x, y]) => (r.o === 'H' ? Math.abs(y - r.c) < 4 * ptPerFt && x > r.a - 4 * ptPerFt && x < r.b + 4 * ptPerFt : Math.abs(x - r.c) < 4 * ptPerFt && y > r.a - 4 * ptPerFt && y < r.b + 4 * ptPerFt)));
        if (seeded.length >= 2) byMark[mark] = { row: { mark, L: null, W: n / 12, D: null, bars: '', cont: true, fromLines: true }, pts, onlySeeded: n > 48 ? seeded : null };
      });
      Object.entries(byMark).forEach(([mark, { row, pts, onlySeeded }]) => {
        // a wide footing (over 4 ft) keeps only the runs its own tags sit on: wide spacings match stray parallel lines elsewhere
        const runs = onlySeeded ? onlySeeded.filter(r => inView(v, r.o === 'H' ? (r.a + r.b) / 2 : r.c, r.o === 'H' ? r.c : (r.a + r.b) / 2) && r.b - r.a >= 4 * ptPerFt) : traceContinuous(g, ptPerFt, row.W, pts).filter(r => inView(v, r.o === 'H' ? (r.a + r.b) / 2 : r.c, r.o === 'H' ? r.c : (r.a + r.b) / 2));
        if (runs.length) res.contRuns.push({ mark, row, runs, tags: pts.length });
      });
      // a plan whose title lost a word to OCR ("PLAN") but carries footing tags is the foundation plan
      if (!res.level && res.footings.length >= 2 && /PLAN/.test(res.title || '') && !/ROOF|FRAMING|FLOOR/.test(res.title || '')) { res.level = 'FOUNDATION'; res.kind = 'foundation'; }
      out.push(res);
    });
    return out.concat(elevOut);
  }

  // ---- the whole set, lined up on shared grid names ----
  const sortName = (a, b) => (parseFloat(a) - parseFloat(b)) || a.localeCompare(b, 'en', { numeric: true });
  function buildProject(sheets, opts) {
    opts = opts || {};
    const story = opts.storyHeight || 13;
    const review = [];
    // master grid: the sheet with the most grids sets positions in feet
    // reference sheet: one whose scale the dimensions confirmed, with the most grids
    const trust = s => (s.scaleSource === 'note, checked by dimensions' ? 2000 : /dimension/.test(s.scaleSource || '') ? 500 : 0) + s.grids.length;
    // a real grid has at least two lines each way; stray letters on a sheet without grids don't count
    const hasGrid = s => s.ptPerFt && s.grids.filter(g => g.axis === 'X').length >= 2 && s.grids.filter(g => g.axis === 'Y').length >= 2;
    // a grid label that shows up on only one sheet is often a detail or match-line number; the sheet
    // whose grids the other sheets confirm (usually the overall plan) sets the master grid
    const seen = {};
    sheets.filter(hasGrid).forEach(s => new Set(s.grids.map(g => g.axis + g.name)).forEach(k => { seen[k] = (seen[k] || 0) + 1; }));
    const confirmed = s => s.grids.filter(g => (seen[g.axis + g.name] || 0) >= 3).length;
    const manyGridSheets = sheets.filter(hasGrid).length >= 4; // with only a few sheets there is no vote to take
    const ref = sheets.filter(hasGrid).sort((a, b) => (manyGridSheets ? confirmed(b) - confirmed(a) : 0) || trust(b) - trust(a))[0];
    // on every other sheet, keep the grid labels that sit where the master sheet has them (one shift
    // fits most of them); a label that doesn't fit is a misread and would throw the sheet off
    let badGrids = 0;
    if (ref) for (const s of sheets) {
      if (s === ref || !s.ptPerFt || !s.grids.length) continue;
      for (const ax of ['X', 'Y']) {
        const sh = s.grids.filter(g => g.axis === ax).map(g => { const r = ref.grids.find(o => o.axis === ax && o.name === g.name); return r ? { g, o: g.pos / s.ptPerFt - r.pos / ref.ptPerFt, at: r.pos / ref.ptPerFt } : null; }).filter(Boolean);
        if (sh.length < 2) continue;
        let bestSet = [];
        sh.forEach(a => { const set = sh.filter(b => Math.abs(b.o - a.o) <= Math.max(3, 0.02 * Math.abs(b.at - a.at))); if (set.length > bestSet.length) bestSet = set; });
        if (bestSet.length < 2) continue;
        const drop = sh.filter(x => !bestSet.includes(x)).map(x => x.g);
        // a label the master sheet doesn't have at all, seen on too few sheets, is dropped too
        const stray = s.grids.filter(g => g.axis === ax && !ref.grids.some(o => o.axis === ax && o.name === g.name) && manyGridSheets && (seen[ax + g.name] || 0) < 3);
        if (drop.length || stray.length) { badGrids += drop.length + stray.length; s.grids = s.grids.filter(g => !drop.includes(g) && !stray.includes(g)); }
      }
    }
    if (!ref) {
      // no grid bubbles anywhere: place each sheet in its own drawing coordinates
      for (const s of sheets) if (s.ptPerFt && !s.grids.length) s.grids = [];
      const one = sheets.filter(s => s.ptPerFt && (s.members.length || (s.footings || []).length || Object.keys(s.schedule || {}).length));
      review.push('No grid lines were found, so members are placed by where they sit on each sheet. Sheets are not lined up with each other.');
      const loose = buildLoose(one, opts, review);
      otherFraming(sheets, loose.project, loose.review);
      return loose;
    }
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
        // only a standard scale is believable; anything else means the grids didn't match up
        if (!std) { review.push(`${s.sheet || s.title}: its grid spacing doesn't match ${ref.sheet || ref.title} at any standard scale; its own scale is kept. Check it.`); continue; }
        const use = std[1];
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
    // a label out of step with the grid's own sequence (22 between 1 and 2), or within 3 ft of a known line, is a
    // detail, keynote or match-line number, not a grid line: it is left out on every sheet
    const nameKey = n => /^\d+(\.\d+)?$/.test(n) ? +n : n, before = (a, b) => { const p = nameKey(a), q = nameKey(b); return typeof p === typeof q ? p < q : String(a) < String(b); };
    const refNames = new Set(grids.map(x => x.axis + x.name)), rejected = new Set();
    for (const s of sheets) {
      if (s === ref) continue;
      for (const g of s.grids) {
        if (grids.some(x => x.name === g.name) || rejected.has(g.axis + g.name)) continue;
        const r = s.grids.find(o => o.axis === g.axis && grids.some(x => x.name === o.name && x.axis === o.axis));
        if (!r) continue;
        const base = grids.find(x => x.name === r.name && x.axis === r.axis);
        const at = base.at + (g.axis === 'X' ? (g.pos - r.pos) : (r.pos - g.pos)) / s.ptPerFt;
        const known = grids.filter(x => x.axis === g.axis && refNames.has(x.axis + x.name));
        const outOfStep = known.some(x => (x.at < at - 0.5 && !before(x.name, g.name)) || (x.at > at + 0.5 && !before(g.name, x.name)));
        if (outOfStep || known.some(x => Math.abs(x.at - at) < 3)) { rejected.add(g.axis + g.name); continue; }
        grids.push({ name: g.name, axis: g.axis, at: +at.toFixed(2) });
      }
    }
    grids.sort((a, b) => a.axis.localeCompare(b.axis) || a.at - b.at);
    // levels, in building order, with an assumed story height until elevations are read
    // the first floor (ground slab) is 0; floors above stack a story apart, a basement sits one story down
    const names = [...new Set(sheets.map(s => s.level).filter(Boolean).concat(['FIRST FLOOR']))].sort((a, b) => LEVEL_ORDER.indexOf(a) - LEVEL_ORDER.indexOf(b));
    const levels = [];
    const above = names.filter(n => LEVEL_ORDER.indexOf(n) > LEVEL_ORDER.indexOf('FIRST FLOOR'));
    if (names.includes('BASEMENT')) levels.push({ name: 'BASEMENT', elev: -story });
    levels.push({ name: 'FIRST FLOOR', elev: 0 });
    // a mezzanine or loft sits halfway up the story it is in
    let z = 0;
    above.forEach((n, i) => { if (n === 'MEZZANINE') levels.push({ name: n, elev: z + story / 2 }); else { z += story; levels.push({ name: n, elev: z }); } });
    const written = new Set();
    // a frame elevation with its first-floor line marked ("LEVEL 1  100'-0\"") shows each floor above it
    // as a row of frame beams: their heights over that line are the floor heights, one row per floor
    let best = null;
    for (const sh of sheets.filter(x => x.elev && x.elev.levels && x.elev.levels.length)) {
      const L1 = sh.elev.levels.find(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name));
      if (!L1) continue;
      const hs = [];
      sh.elev.beamYs.map(y => (L1.y - y) / sh.ptPerFt).filter(h => h > 6).sort((a, b) => a - b).forEach(h => { const c = hs[hs.length - 1]; if (c && h - c.h < 2) c.n++; else hs.push({ h, n: 1 }); });
      const bsm = sh.elev.levels.find(l => /^BASEMENT/.test(l.name));
      const nF = above.filter(n => n !== 'MEZZANINE').length, fit = c => c.hs.length === nF ? 2 : c.hs.length > nF ? 1 : 0;
      const cand = { sh, hs: hs.map(x => x.h), bsm: bsm ? L1.elevFt - bsm.elevFt : null, L1 };
      if (!best || fit(cand) > fit(best) || (fit(cand) === fit(best) && cand.hs.length > best.hs.length)) best = cand;
    }
    if (best) {
      const floors = above.filter(n => n !== 'MEZZANINE');
      // a frame taller than the plans' floors (a high roof or penthouse on top) gives the lower rows
      if (floors.length && floors.length <= best.hs.length) {
        if (best.hs.length > floors.length) review.push(`${best.sh.sheet} has ${best.hs.length - floors.length} more row${best.hs.length - floors.length > 1 ? 's' : ''} of frame beams above ${floors[floors.length - 1]} (${best.hs.slice(floors.length).map(h => Measure.fmtFtIn(h)).join(', ')}): a high roof or penthouse the plans fold into ${floors[floors.length - 1]}.`);
        best.hs = best.hs.slice(0, floors.length);
        floors.forEach((n, i) => { const lv = levels.find(l => l.name === n); lv.elev = +best.hs[i].toFixed(2); written.add(n); });
        review.push(`${floors.join(', ')} set to ${best.hs.map(h => Measure.fmtFtIn(h)).join(', ')} above the first floor: the rows of frame beams over the "${best.L1.name}" line on ${best.sh.sheet}.`);
      } else if (floors.length) review.push(`${best.sh.sheet} shows ${best.hs.length} rows of frame beams above ${best.L1.name} (${best.hs.map(h => Measure.fmtFtIn(h)).join(', ')}), but the plans name ${floors.length} floors above the first; floor heights were not taken from it.`);
      const b = levels.find(l => l.name === 'BASEMENT');
      if (!(best.bsm > 0)) { const o = sheets.filter(x => x.elev && x.elev.levels).map(x => { const a = x.elev.levels.find(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name)), c = x.elev.levels.find(l => /^BASEMENT/.test(l.name)); return a && c ? a.elevFt - c.elevFt : null; }).find(v => v > 0); if (o) best.bsm = o; }
      if (b && best.bsm > 0) { b.elev = -best.bsm; review.push(`BASEMENT set ${Measure.fmtFtIn(best.bsm)} below the first floor from the level marks on ${best.sh.sheet}.`); }
    }
    // a written top of steel on a floor's own framing plan ("TOP OF STEEL SHALL BE 21'-6\"") sets that floor's height
    // an elevation written from a datum (LEVEL 1 = 100'-0") is turned into a height over the first floor
    const datum = best && best.L1 ? best.L1.elevFt : null;
    for (const sh of sheets) {
      if (!sh.level || sh.tos == null) continue;
      const lv = levels.find(l => l.name === sh.level);
      if (!lv || sh.level === 'FIRST FLOOR' || sh.level === 'BASEMENT') continue;
      // a deck bearing note only fills in a floor nothing else set (it is the top of steel at the deck, not the finished
      // floor); on a roof the deck bearing is the level itself
      if (sh.tosDeck && written.has(sh.level) && !/ROOF/.test(sh.level)) continue;
      const h = datum != null && sh.tos > datum - 20 ? sh.tos - datum : sh.tos;
      if (written.has(sh.level) && Math.abs(lv.elev - h) <= 2) { lv.elev = +h.toFixed(2); continue; } // the written top of steel is the exact figure
      if (written.has(sh.level)) { if (Math.abs(lv.elev - h) > 2) review.push(`"${sh.tosText}" on ${sh.sheet || sh.title} is ${Measure.fmtFtIn(h)} over the first floor, but the frame elevations put ${sh.level} at ${Measure.fmtFtIn(lv.elev)}; check whether it marks only part of that floor.`); continue; }
      const was = lv.elev; lv.elev = +h.toFixed(2); written.add(sh.level);
      if (Math.abs(was - h) > 0.01) review.push(`${sh.level} set to ${Measure.fmtFtIn(h)} above the first floor from "${sh.tosText}" on ${sh.sheet || sh.title}${h !== sh.tos ? ` (measured from the ${Measure.fmtFtIn(datum)} first-floor datum)` : ''}.`);
    }
    // a frame elevation's columns run from the first floor to the floor its "PER PLAN" beams sit on: that floor is that high
    const fromFrames = {};
    for (const sh of sheets.filter(x => x.elev && x.elev.perPlan.length)) {
      const cols = sh.elev.members.filter(m => m.role === 'Column');
      if (!cols.length) continue;
      const h = Math.max(...cols.map(m => m.lenFt));
      const score = {};
      sheets.filter(x => x.level && x.members.length).forEach(x => x.members.forEach(m => { if (sh.elev.perPlan.some(f => m.size.startsWith(f + 'X'))) score[x.level] = (score[x.level] || 0) + 1; }));
      const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
      if (!best || best[0] === 'FIRST FLOOR' || best[0] === 'FOUNDATION' || written.has(best[0])) continue;
      (fromFrames[best[0]] = fromFrames[best[0]] || []).push({ h, what: `${cols[0].size} columns on ${sh.sheet}` });
    }
    Object.entries(fromFrames).forEach(([name, list]) => {
      const lv = levels.find(l => l.name === name), top = list.sort((a, b) => b.h - a.h)[0];
      lv.elev = +top.h.toFixed(2); written.add(name);
      review.push(`${name} set to ${Measure.fmtFtIn(top.h)} above the first floor, the height of the ${top.what}, whose beams the elevation sends to the ${name} framing plan ("per plan")${list.length > 1 ? `; the other frame measures ${list.slice(1).map(x => Measure.fmtFtIn(x.h)).join(', ')} (${list.slice(1).map(x => x.what).join('; ')})` : ''}.`);
    });
    // floors with no written height keep their place between the ones that have one
    for (let i = 1; i < levels.length; i++) if (!written.has(levels[i].name) && levels[i].elev <= levels[i - 1].elev) levels[i].elev = levels[i - 1].elev + story;
    if (names.includes('FOUNDATION')) levels.unshift({ name: 'FOUNDATION', elev: levels[0].elev - 1.5 });
    const guessed = above.filter(n => !written.has(n));
    if (guessed.length) review.push(`No height is written for ${guessed.join(', ')}, so ${guessed.length > 1 ? 'they are' : 'it is'} set a ${story} ft story apart. Columns run to these heights; change them on the Drawing inputs tab if a section shows otherwise.`);
    const levelAbove = n => { const i = levels.findIndex(l => l.name === n); return levels[i + 1] ? levels[i + 1].name : null; };
    const members = [];
    let colNote = false, dropped = 0, recol = 0, colNoGrid = 0;
    const elevRole = {};
    sheets.filter(x => x.elev).forEach(x => x.elev.members.forEach(m => { (elevRole[m.size] = elevRole[m.size] || new Set()).add(m.role); }));
    const colSizes = new Set(Object.keys(elevRole).filter(k => elevRole[k].size === 1 && elevRole[k].has('Column') && /^W/.test(k)));
    // a tube the frame elevations draw only as a post: on a plan, a callout whose leader ends at a grid crossing is that post
    const postSizes = new Set(Object.keys(elevRole).filter(k => elevRole[k].size === 1 && elevRole[k].has('Column') && /^(HSS|PIPE|TS)/.test(k)));
    const placer = s => {
      const med = a => { a = a.slice().sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
      const ox = med(s.grids.filter(g => g.axis === 'X').map(g => { const r = grids.find(x => x.axis === 'X' && x.name === g.name); return r ? r.at - g.pos / s.ptPerFt : null; }).filter(v => v != null));
      const oy = med(s.grids.filter(g => g.axis === 'Y').map(g => { const r = grids.find(x => x.axis === 'Y' && x.name === g.name); return r ? r.at + g.pos / s.ptPerFt : null; }).filter(v => v != null));
      if (ox == null || oy == null || !s.ptPerFt) return null;
      return ([x, y]) => [+(x / s.ptPerFt + ox).toFixed(2), +(oy - y / s.ptPerFt).toFixed(2)];
    };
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
      for (let m of s.members) {
        const src = `${tag} (read)`;
        // on a foundation plan a steel size is the column standing on that footing
        if (s.level === 'FOUNDATION' && m.role !== 'Column') {
          const at = m.at || [(m.from[0] + m.to[0]) / 2, (m.from[1] + m.to[1]) / 2];
          const top = levels[levels.length - 1].name, base = levels.find(l => l.name === 'FIRST FLOOR') ? 'FIRST FLOOR' : levels[1].name;
          // the column stands on the footing (or at the grid crossing) its callout points to, not where the words sit
          const q = m.tagPt || at, f = s.ptPerFt;
          const cands = (s.footings || []).filter(ft => !ft.cont).map(ft => ({ pt: ft.at, w: 1 }))
            .concat(s.grids.filter(g => g.axis === 'X').flatMap(gxx => s.grids.filter(g => g.axis === 'Y').map(gyy => ({ pt: [gxx.pos, gyy.pos], w: 1.5 }))));
          let best = null;
          for (const c of cands) { const d = Math.hypot(c.pt[0] - q[0], c.pt[1] - q[1]) * c.w; if (d < 8 * f && (!best || d < best.d)) best = { d, c }; }
          if (!best) { dropped++; continue; }
          members.push({ source: src, role: 'Column', size: m.size, from: fmt(p(best.c.pt)), to: '', level: base, toLevel: top, fdnCol: true });
          colNote = true;
          continue;
        }
        // a size the frame elevations draw only as columns is a column on the plans too (a callout at a column)
        let asCol = m.role !== 'Column' && colSizes.has(m.size) ? (() => {
          const q = m.tagPt || m.at || [(m.from[0] + m.to[0]) / 2, (m.from[1] + m.to[1]) / 2], f = s.ptPerFt;
          let bst = null;
          // crossings of the model's grid drawn back onto this sheet (one misread bubble on the sheet can't move them)
          const xs = grids.filter(g => g.axis === 'X').map(g => (g.at - ox) * f), ys = grids.filter(g => g.axis === 'Y').map(g => (oy - g.at) * f);
          // every corner along the leader's walk (it can run on along a beam, column or grid line past the column it
          // points to): the one sitting closest to a grid crossing
          // a size written along a member sits at it: a 'leader' found then is the member's own line running away
          const tries = m.how === 'tag on the member' && m.tc && !m.below ? [m.tc] : (m.tagStops || []).concat([q]);
          for (const qq of tries) xs.forEach(gx => ys.forEach(gy => { const d = Math.hypot(gx - qq[0], gy - qq[1]); if (d < 6 * f && (!bst || d < bst.d - 0.5 * f)) bst = { d, pt: [gx, gy] }; }));
          if (bst) return bst.pt;
          // off the grid crossings: keep it where it points, if that is inside the building's grid
          const w = p(q), gxs = grids.filter(g => g.axis === 'X').map(g => g.at), gys = grids.filter(g => g.axis === 'Y').map(g => g.at);
          return w && gxs.length > 1 && gys.length > 1 && w[0] > Math.min(...gxs) - 2 && w[0] < Math.max(...gxs) + 2 && w[1] > Math.min(...gys) - 2 && w[1] < Math.max(...gys) + 2 ? q : 'none';
        })() : null;
        let isPost = false;
        if (!asCol && m.role !== 'Column' && postSizes.has(m.size) && m.tagPt && m.tc && Math.hypot(m.tagPt[0] - m.tc[0], m.tagPt[1] - m.tc[1]) > 2 * s.ptPerFt) {
          const f = s.ptPerFt, xs = grids.filter(g => g.axis === 'X').map(g => (g.at - ox) * f), ys = grids.filter(g => g.axis === 'Y').map(g => (oy - g.at) * f);
          // the first corner of the leader's walk that lands on a crossing (the walk can run on along the beam past it)
          for (const end of (m.tagStops || []).concat([m.tagPt])) {
            let bst = null;
            xs.forEach(gx => ys.forEach(gy => { const d = Math.hypot(gx - end[0], gy - end[1]); if (d < 3 * f && (!bst || d < bst.d)) bst = { d, pt: [gx, gy] }; }));
            if (bst) { asCol = bst.pt; isPost = true; break; }
          }
        }
        // a column size pointing at no grid crossing names something else (a frame on a detail, a legend)
        if (asCol === 'none') { colNoGrid++; continue; }
        if (asCol) { recol++; m = Object.assign({}, m, { role: 'Column', at: asCol }); }
        if (m.role === 'Column') {
          let lo = s.level, top = levelAbove(s.level === 'FOUNDATION' ? 'FIRST FLOOR' : s.level);
          // on the top floor's plan the column is the one holding that floor up
          if (!top) { const i = levels.findIndex(l => l.name === s.level); if (i > 0) { top = s.level; lo = levels[i - 1].name; } }
          // a size marked BELOW is the column under this floor (the plan shows both sizes where they change)
          if (m.below) { const i = levels.findIndex(l => l.name === (s.level === 'FOUNDATION' ? 'FIRST FLOOR' : s.level)); if (i > 0) { top = levels[i].name; lo = levels[i - 1].name; } }
          if (!top) { review.push(`${tag}: ${m.size} column has no floor above it to run to.`); continue; }
          // a post called on a plan whose frames draw it only as a post stands on that floor's framing and rises from it
          if (isPost && levelAbove(s.level)) { lo = s.level; top = levelAbove(s.level); }
          members.push(Object.assign({ source: src + (m.below ? ' (marked BELOW)' : ''), role: 'Column', size: m.size, from: fmt(p(m.at)), to: '', level: lo, toLevel: top, planLevel: s.level }, isPost ? { post: true } : {}));
        } else {
          members.push({ source: src, role: 'Beam', size: m.size, from: fmt(p(m.from)), to: fmt(p(m.to)), level: s.level, how: m.how, tagD: m.tagD });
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
    addFootings(project, sheets, placer, review);
    alignColumnStacks(project, review);
    snapFootings(project, review);
    addDeckSlabs(project, sheets, review);
    placeElevations(project, sheets, review, placer);
    snapFrameBases(project, review, sheets);
    // a wide-flange size read only as short "beams" at one spot on two or more floor plans is a column called out on
    // each floor (its leader was matched to a short line beside the column): it becomes that column, on the footing
    // or grid crossing it sits at
    { const P = q => (q || '').match(/-?[\d.]+/g).map(Number), by = {}, lvOrder = project.levels.map(l => l.name);
      project.members.filter(m => m.role === 'Beam' && m.to && /^W/.test(m.size) && m.level && lvOrder.includes(m.level)).forEach(m => (by[m.size] = by[m.size] || []).push(m));
      let made = 0;
      Object.entries(by).forEach(([sz, ms]) => {
        const mid = m => { const a = P(m.from), b = P(m.to); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.hypot(b[0] - a[0], b[1] - a[1])]; };
        const all = ms; ms = all.filter(m => mid(m)[2] < 10); const pts = ms.map(mid);
        if (new Set(ms.map(m => m.level)).size < 2) return;
        const cx = pts.reduce((t, q) => t + q[0], 0) / pts.length, cy = pts.reduce((t, q) => t + q[1], 0) / pts.length;
        if (pts.some(q => Math.hypot(q[0] - cx, q[1] - cy) > 8)) return;
        let at = null;
        const ft = project.footings.filter(f => f.at && !/traced|perimeter|thicken|tie beam|stair|pit/i.test(f.source || '')).map(f => ({ q: P(f.at), f })).map(o => Object.assign(o, { d: Math.hypot(o.q[0] - cx, o.q[1] - cy) })).filter(o => o.d < 8).sort((a, b) => a.d - b.d)[0];
        if (ft) at = ft.q;
        else { const gx = project.grids.filter(g => g.axis === 'X').map(g => g.at), gy = project.grids.filter(g => g.axis === 'Y').map(g => g.at); const x = gx.sort((a, b) => Math.abs(a - cx) - Math.abs(b - cx))[0], y = gy.sort((a, b) => Math.abs(a - cy) - Math.abs(b - cy))[0]; if (x != null && Math.hypot(x - cx, y - cy) < 6) at = [x, y]; }
        if (!at) return;
        const from = `(${(+at[0]).toFixed(2)}, ${(+at[1]).toFixed(2)})`;
        // a long line of the same size running right past the column on another floor is that floor's callout too
        const dPS = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
        all.filter(m => !ms.includes(m) && !ms.some(o => o.level === m.level) && dPS(at, P(m.from), P(m.to)) < 6).forEach(m => ms.push(m));
        project.members = project.members.filter(m => !ms.includes(m));
        ms.forEach(m => { const i = lvOrder.indexOf(m.level), up = lvOrder[i + 1]; if (up) project.members.push({ source: m.source, role: 'Column', size: sz, from, to: '', level: m.level, toLevel: up, planLevel: m.level }); });
        made++;
      });
      if (made) review.push(`${made} column size${made > 1 ? 's' : ''} read only as short beams at one spot on several floor plans ${made > 1 ? 'were' : 'was'} counted as ${made > 1 ? 'columns' : 'a column'} there (a callout on each floor).`); }
    rebuildColumnLines(project, review, sheets);
    // one sheet calls one size per member: two of its callouts landing on the same line means one found the wrong
    // line. A size written along the member beats one that reached it by a leader (the leader may have run on), and
    // between two of a kind, the one sitting closer to the line wins.
    { const P = q => (q || '').match(/-?[\d.]+/g).map(Number), drop = new Set();
      const bs = project.members.filter(m => m.role === 'Beam' && m.to && m.how);
      const same = (u, v) => { const a = P(u.from), b = P(u.to), c = P(v.from), d = P(v.to), e = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5; return (e(a, c) && e(b, d)) || (e(a, d) && e(b, c)); };
      const score = m => (m.how === 'tag on the member' ? 0 : 100) + (m.tagD || 0);
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) { const u = bs[i], v = bs[j];
        if (u.size === v.size || u.source !== v.source || u.level !== v.level || drop.has(u) || drop.has(v) || !same(u, v)) continue;
        drop.add(score(u) <= score(v) ? v : u); }
      if (drop.size) { project.members = project.members.filter(m => !drop.has(m)); review.push(`${drop.size} callouts on a sheet landed on a line another callout on that sheet already names; the one written along the member, or closer to it, was kept.`); } }
    // the rebuilt lines can move a column off a misread spot: footings left empty look again for a free column
    snapFootings(project, []);
    // pier and pilaster tags: each sits beside the column it carries (top of concrete from the tag, given from the datum)
    { const P = q => (q || '').match(/-?[\d.]+/g).map(Number), datumFt = (sheets.find(x => x.elev && x.elev.levels && x.elev.levels.some(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name))) || { elev: { levels: [] } }).elev.levels.find(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name));
      const ground = project.levels.find(l => /FIRST|GROUND|1ST/.test(l.name)), gz = ground ? ground.elev : 0;
      const cols = project.members.filter(m => m.role === 'Column' && m.from && !m.to && (project.levels.find(l => l.name === m.level) || { elev: 99 }).elev <= gz + 0.5);
      let n = 0; project.piers = project.piers || [];
      for (const s of sheets) { if (!(s.pilasters || []).length) continue; const pl = placer(s); if (!pl) continue;
        for (const pr of s.pilasters) { const q = pl(pr.pt), top = datumFt && pr.top > datumFt.elevFt - 30 ? pr.top - datumFt.elevFt : null; if (top == null) continue;
          const c = cols.map(m => ({ m, d: Math.hypot(P(m.from)[0] - q[0], P(m.from)[1] - q[1]) })).filter(o => o.d < 8).sort((x, y) => x.d - y.d)[0]; if (!c) continue;
          if (project.piers.some(o => o.at === c.m.from)) continue;
          project.piers.push({ source: `${s.sheet || s.title} (read, pier tag)`, mark: `${pr.a}X${pr.b}`, size: `${pr.a}X${pr.b}`, top: String(+top.toFixed(2)), verts: '', ties: '', at: c.m.from }); n++; } }
      if (n) review.push(`${n} pier or pilaster tags (size and top of concrete) were placed under the column each sits beside.`); }
    if (colNoGrid) review.push(`${colNoGrid} column-size callouts on the framing plans point at no grid crossing, so they were left out as columns; check whether they belong to an off-grid column.`);
    if (recol) review.push(`${recol} callouts on the framing plans name sizes the frame elevations use only for columns (${[...colSizes].join(', ')}), so they are counted as columns at the grid crossing they point to, one story each.`);
    otherFraming(sheets, project, review);
    // placement check: the building is the framing that touches the grid, plus whatever is tied to it
    // (a curved wall or overhang past the last grid line is still part of it). A piece out past the grid
    // that connects to none of that is placed wrong: list it by sheet; the set is not a pass while any remain
    {
      const gx = project.grids.filter(g => g.axis === 'X').map(g => g.at), gy = project.grids.filter(g => g.axis === 'Y').map(g => g.at);
      if (gx.length >= 2 && gy.length >= 2) {
        const bx = [Math.min(...gx) - 5, Math.max(...gx) + 5], by = [Math.min(...gy) - 5, Math.max(...gy) + 5];
        const P = q => { const v = (q || '').match(/-?[\d.]+/g); return v && v.length >= 2 ? [+v[0], +v[1]] : null; };
        const inG = p => p[0] >= bx[0] && p[0] <= bx[1] && p[1] >= by[0] && p[1] <= by[1];
        // an overhang or canopy reaches a few feet past the outer grid; a member running 10 ft or more past it is a
        // callout matched to a long dimension, edge or detail line: its outer end is cut back to the grid edge, and
        // what is left with nothing inside the grid is dropped with the rest of the misreads
        { const far = p => p[0] < bx[0] - 5 || p[0] > bx[1] + 5 || p[1] < by[0] - 5 || p[1] > by[1] + 5;
          const g0 = [bx[0] + 5, bx[1] - 5], h0 = [by[0] + 5, by[1] - 5]; let cut = 0, gone = 0;
          // (a wing framed out there is real: other members meet this one past the grid)
          const ends = project.members.flatMap(m => [P(m.from), P(m.to)].filter(Boolean).map(q => ({ m, q })));
          // how far along the member (0 at a, 1 at b) the farthest member framing into it out past the grid sits
          const framedT = (m, a, b) => { let best = -1; ends.forEach(e => { if (e.m === m || e.m.level !== m.level || inG(e.q)) return; const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((e.q[0] - a[0]) * dx + (e.q[1] - a[1]) * dy) / L)) : 0; if (Math.hypot(e.q[0] - a[0] - t * dx, e.q[1] - a[1] - t * dy) < 3) best = Math.max(best, t); }); return best; };
          project.members = project.members.filter(m => { if (!m.to) return true; const a = P(m.from), b = P(m.to); if (!a || !b) return true;
            if (!far(a) && !far(b)) return true;
            { const [i, o] = far(b) ? [a, b] : [b, a], t = framedT(m, i, o);
              // framed out there: keep it to the farthest member framing into it (what runs on past that is the line, not the member)
              if (t >= 0) { const L = Math.hypot(o[0] - i[0], o[1] - i[1]); if ((1 - t) * L > 5 && t * L >= 2) { const q = [+(i[0] + t * (o[0] - i[0])).toFixed(2), +(i[1] + t * (o[1] - i[1])).toFixed(2)], fmt = v => `(${v[0]}, ${v[1]})`; if (i === a) m.to = fmt(q); else m.from = fmt(q); cut++; } return true; } }
            const [i, o] = far(b) ? [a, b] : [b, a]; if (far(i) || !inG(i)) { gone++; return false; }
            // walk from the inside end toward the far end and stop at the grid edge
            let t = 1; const dx = o[0] - i[0], dy = o[1] - i[1];
            if (o[0] < g0[0] && dx) t = Math.min(t, (g0[0] - i[0]) / dx); if (o[0] > g0[1] && dx) t = Math.min(t, (g0[1] - i[0]) / dx);
            if (o[1] < h0[0] && dy) t = Math.min(t, (h0[0] - i[1]) / dy); if (o[1] > h0[1] && dy) t = Math.min(t, (h0[1] - i[1]) / dy);
            t = Math.max(0, t); const q = [+(i[0] + t * dx).toFixed(2), +(i[1] + t * dy).toFixed(2)];
            if (Math.hypot(q[0] - i[0], q[1] - i[1]) < 2) { gone++; return false; }
            const fmt = v => `(${v[0]}, ${v[1]})`; if (i === a) m.to = fmt(q); else m.from = fmt(q); cut++; return true; });
          if (cut || gone) review.push(`${cut + gone} members ran 10 ft or more past the outer grid lines (a callout matched to a dimension or edge line, with nothing framing into it out there): ${cut} were cut back to the grid edge and ${gone} with nothing left inside were left out.`); }
        const segs = project.members.map(m => { const a = P(m.from), b = P(m.to) || a; return a ? { m, a, b, src: m.source } : null; }).filter(Boolean)
          .concat(project.footings.map(f => { const a = P(f.at); return a ? { f, a, b: a, src: f.source, foot: true } : null; }).filter(Boolean));
        const dPS = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
        const near = (u, v) => Math.min(dPS(u.a, v.a, v.b), dPS(u.b, v.a, v.b), dPS(v.a, u.a, u.b), dPS(v.b, u.a, u.b)) <= (u.foot || v.foot ? 3.5 : 3);
        const ok = new Set(segs.filter(u => inG(u.a) && inG(u.b)));
        // grow the building outward through pieces that touch it
        let grew = true;
        // (out past the grid a piece is tied in only by framing read on its own sheet: two misreads from two sheets
        // that happen to touch don't make a wing)
        const sheetOf = u => (u.src || '').replace(/\s*\(read.*$/, ''), both = u => inG(u.a) || inG(u.b);
        while (grew) { grew = false; for (const u of segs) if (!ok.has(u)) { for (const v of ok) if (near(u, v) && (u.foot || v.foot || both(u) || sheetOf(u) === sheetOf(v))) { ok.add(u); grew = true; break; } } }
        // a footing under framed area that runs past the grid (a curved wing) belongs to it too
        const okPts = [...ok].filter(u => !u.foot).flatMap(u => [u.a, u.b]);
        if (okPts.length) {
          const fx = [Math.min(...okPts.map(q => q[0])) - 3, Math.max(...okPts.map(q => q[0])) + 3], fy = [Math.min(...okPts.map(q => q[1])) - 3, Math.max(...okPts.map(q => q[1])) + 3];
          segs.filter(u => u.foot && !ok.has(u) && okPts.some(q => Math.hypot(q[0] - u.a[0], q[1] - u.a[1]) < 10) && u.a[0] > fx[0] && u.a[0] < fx[1] && u.a[1] > fy[0] && u.a[1] < fy[1]).forEach(u => ok.add(u));
        }
        const bySheet = {};
        segs.filter(u => !ok.has(u)).forEach(u => { const k = u.src.replace(/\s*\(read.*$/, '') + (u.foot ? ' (footings)' : ''); bySheet[k] = (bySheet[k] || 0) + 1; });
        const n = Object.values(bySheet).reduce((a, b) => a + b, 0), past = segs.filter(u => ok.has(u) && !(inG(u.a) && inG(u.b))).length;
        // what is still out there is a misread (a detail, legend or tag drawn off the plan): leave it out
        const drop = new Set(segs.filter(u => !ok.has(u)).map(u => u.m || u.f));
        if (drop.size) { project.members = project.members.filter(m => !drop.has(m)); project.footings = project.footings.filter(f => !drop.has(f)); }
        project.info.outsideGrid = 0;
        project.info.outsideList = segs.filter(u => !ok.has(u)).map(u => u.m ? `${u.m.role} ${u.m.size} ${u.m.from} ${u.m.to || ''} ${u.src}` : `Footing ${u.f.mark} ${u.f.at} ${u.src}`);
        if (n) review.push(`Placement check: ${n} pieces landed outside the building, past the grid and tied to nothing in it (details, legends or tags off the plan), so they were left out of the model and the takeoff: ${Object.entries(bySheet).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} from ${k}`).join('; ')}. Everything else is inside or framed into it.`);
        else review.push(`Placement check passed: every piece is inside the grid or framed into something that is${past ? ` (${past} pieces run past the outer grid lines, such as a curved wall or overhang, and connect to the building)` : ''}.`);
      }
    }
    if (badGrids) review.push(`${badGrids} grid labels on the plans don't sit where the master grid (${ref.sheet || ref.title}) has them, or show up on too few sheets to be grid lines (detail and match-line numbers); they were left out when lining the sheets up.`);
    if (dropped) review.push(`${dropped} steel callouts on the foundation plan point to no footing or grid crossing (legends, notes or details), so they were left out as columns.`);
    if (colNote) review.push('Steel sizes on the foundation plan are taken as columns standing on the footings, running to the top floor read. Check column splices and heights on the column schedule.');
    return { project, review };
  }

  // Frame elevations have no plan position: stand each frame beside the building, as many as the view says,
  // so it is counted and seen in 3D; where it sits along the grids is for the estimator to confirm
  function otherFraming(sheets, project, review) {
    // framing the steel reader doesn't count yet (wood, trusses, masonry lintels and bond beams, light gauge):
    // say what is on the drawings instead of leaving a silent zero
      const all = sheets.flatMap(sh => (sh.texts || []).map(t => t.str));
      const hit = (re) => all.filter(x => re.test(x)).length;
      const kinds = [
        [hit(/\b(2|3|4|6|8|10|12)\s*[Xx×]\s*(4|6|8|10|12|14|16)\b(?!\s*(GA|"))/), 'sawn lumber sizes (like 8X12 beams, 2X8 rafters)'],
        [hit(/\bTRUSS(ES)?\b/i), 'wood or metal trusses'],
        [hit(/\b(LVL|PSL|GLB|GLULAM|D\.?F\.?\s*#?\d|SYP|HEM-?FIR)\b/i), 'engineered or graded lumber'],
        [hit(/\b(LINTEL|BOND\s*BEAM|CMU|MASONRY)\b/i), 'masonry lintels, bond beams or CMU walls'],
        [hit(/\b\d+\s*GA\b|\bGAUGE\b/i), 'light-gauge metal framing'],
      ].filter(k => k[0] > 0);
      if (kinds.length) {
        const msg = `The drawings also call out ${kinds.map(k => `${k[1]} (${k[0]} mention${k[0] > 1 ? 's' : ''})`).join(', ')}. This version counts steel shapes, footings and concrete only, so that framing is not in the takeoff yet.`;
        review.push(msg); project.info.otherFraming = msg;
      }
  }

  // slabs: each plan's most-tagged slab-on-grade or deck type (from the schedules) over that plan's own
  // grids, so a sector plan covers its sector; overlaps between plans of one level are cut at grid lines
  // a spread footing read from its tag sits where the tag is, often beside its column: move each footing with no
  // column on it to the nearest column that has none, and turn a long footing to run along the columns it carries
  // a column read on one floor's plan lands a foot or two off the same column read on the floor below
  // (separate sheets, separate scales): an upper column that starts where a lower one stops, within 3 ft, takes its spot
  // Each column line is rebuilt once from what every floor plan says about it, so the separate passes above can't
  // leave overlapping or gapped pieces. A plan's size is the column above its floor; the top plan's is the column
  // below the roof; a size marked BELOW is the column under its floor. Where the top plan and the floor under it
  // disagree and the set has a splice detail, the lower size runs up to the splice and the top size from there.
  function rebuildColumnLines(project, review, sheets) {
    const lv = project.levels.filter(l => !/^-?[\d.]+$/.test(l.name)).slice().sort((a, b) => a.elev - b.elev);
    const named = lv.filter(l => !/FTG|FOOT|FOUND/i.test(l.name)); if (named.length < 2) return;
    const el = n => { const l = project.levels.find(q => q.name === n); return l ? l.elev : +n; }, idx = n => named.findIndex(l => l.name === n);
    const ground = named.find(l => /FIRST|GROUND|1ST|LEVEL 1\b/i.test(l.name)) || named[0], top = named[named.length - 1];
    // a high roof stands on posts over part of the main roof: the building's columns stop at the main roof
    const mainTop = named.find(l => l.name === 'ROOF') || top;
    const sp = (sheets || []).map(x => x.splice).find(Boolean);
    const plan = project.members.filter(m => m.role === 'Column' && m.from && !m.to && (m.planLevel || m.fdnCol) && !m.post);
    plan.forEach(m => { if (!m.planLevel) m.planLevel = 'FOUNDATION'; });
    const P = s => (s.match(/-?[\d.]+/g) || []).map(Number), lines = {}, cen = [];
    plan.forEach(m => { const q = P(m.from); let c = cen.find(o => Math.hypot(o.q[0] - q[0], o.q[1] - q[1]) < 2.5); if (!c) { c = { q, key: m.from }; cen.push(c); } (lines[c.key] = lines[c.key] || []).push(m); });
    // frame elevations draw each frame column with its sizes from the bottom up (basement piece, the size up to
    // the splice, the size above it); the frame's grid is in the view title and the bubbles place each column
    const evAt = {};
    for (const s of sheets || []) {
      const e = s.elev; if (!e || !e.members || !s.ptPerFt) continue;
      const tm = /GRID\s+([A-Z]{1,2}(?:\.\d)?|\d{1,2}(?:\.\d)?)\s*$/.exec(s.title || ''); if (!tm) continue;
      const fg = project.grids.find(g => g.name === tm[1]); if (!fg) continue;
      const along = fg.axis === 'X' ? 'Y' : 'X', f = s.ptPerFt;
      const bub = (e.grids || []).map(b => ({ b, g: project.grids.find(g => g.axis === along && g.name === b.name) })).filter(o => o.g);
      // the bubbles must agree on one scale and direction (a misread name would throw the frame off)
      let fit = null;
      for (const a of bub) for (const c of bub) { if (a === c || Math.abs(c.b.pos - a.b.pos) < f) continue;
        const k = (c.g.at - a.g.at) / ((c.b.pos - a.b.pos) / f); if (Math.abs(Math.abs(k) - 1) < 0.05) { const sg = Math.sign(k), n = bub.filter(o => Math.abs(a.g.at + sg * (o.b.pos - a.b.pos) / f - o.g.at) < 2).length; if (!fit || n > fit.n) fit = { a, sg, n }; } }
      if (!fit) continue;
      // a column past the view's own bubbles (by more than a bay's edge) belongs to the next view on the sheet
      const bx = (e.grids || []).map(b => b.pos), lo = Math.min(...bx) - 4 * f, hi = Math.max(...bx) + 4 * f;
      const cols = e.members.filter(m => m.role === 'Column' && /^W/.test(m.size) && m.a && m.b && m.a[0] >= lo && m.a[0] <= hi);
      const stacks = [];
      cols.forEach(m => { const x = m.a[0]; let st = stacks.find(o => Math.abs(o.x - x) < 3 * f); if (!st) stacks.push(st = { x, ps: [] }); st.ps.push(m); });
      const L1 = (e.levels || []).find(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name));
      for (const st of stacks) {
        const at = fit.a.g.at + fit.sg * (st.x - fit.a.b.pos) / f;
        const gl = project.grids.filter(g => g.axis === along).sort((p, q) => Math.abs(p.at - at) - Math.abs(q.at - at))[0];
        const a2 = gl && Math.abs(gl.at - at) < 5 ? gl.at : +at.toFixed(2);
        const q = fg.axis === 'X' ? [fg.at, a2] : [a2, fg.at];
        // bottom first (page y grows down)
        const ps = st.ps.map(m => ({ size: m.size, lo: Math.max(m.a[1], m.b[1]), hi: Math.min(m.a[1], m.b[1]) })).sort((p, r) => r.lo - p.lo || r.hi - p.hi);
        const j = []; ps.forEach(p => { const l = j[j.length - 1]; if (l && l.size === p.size) l.hi = Math.min(l.hi, p.hi); else j.push(Object.assign({}, p)); });
        if (!j.length) continue;
        const up = j[j.length - 1], low = j.length > 1 ? j[j.length - 2] : null, bs = j.length > 2 ? j[j.length - 3] : null;
        const base = L1 ? L1.y : (low || up).lo;
        evAt[q.join()] = { q, bsmLine: (e.levels || []).some(l => /BASEMENT/i.test(l.name)), upper: up.size, lower: low ? low.size : null, basement: bs ? bs.size : null, zb: low ? (base - (low.hi + up.lo) / 2) / f : null, src: `${s.sheet || s.title} (frame elevation)` };
      }
    }
    if (typeof process !== 'undefined' && process.env.DBGL) console.log('DBGEV', (sheets||[]).filter(x=>x.elev).map(x=>x.title+':'+(x.elev.members||[]).length+':'+(x.elev.grids||[]).length).join(' | '), JSON.stringify(Object.values(evAt)));
    Object.values(evAt).forEach(ev => { const c = cen.find(o => Math.hypot(o.q[0] - ev.q[0], o.q[1] - ev.q[1]) < 3.5); if (c) c.ev = ev; else { const key = `(${ev.q[0]}, ${ev.q[1]})`; cen.push({ q: ev.q, key, ev }); lines[key] = []; } });
    // a lone callout a few feet off an established column line, on a plan that calls nothing at that line itself,
    // is that line's callout with its leader misread (a sheet calls each column once)
    const sheetOf = m => (m.source || '').replace(/ \(.*$/, '') + (/marked BELOW/.test(m.source || '') ? ' below' : ''), strength = c => new Set((lines[c.key] || []).map(m => m.planLevel)).size + (c.ev ? 3 : 0);
    for (const c of cen.slice()) {
      const recs = lines[c.key] || []; if (c.ev || !recs.length || recs.length > 5) continue;
      // (a frame column the elevations draw with that very size takes it even from a sheet that called it already:
      // sector plans overlap and call the same column twice)
      const evHas = o => o.ev && recs.every(r => [o.ev.upper, o.ev.lower, o.ev.basement].includes(r.size));
      const tgt = cen.filter(o => o !== c && strength(o) >= 3 && (evHas(o) || (!o.ev && !(lines[o.key] || []).some(m => recs.some(r => sheetOf(r) === sheetOf(m))))))
        .map(o => ({ o, d: Math.hypot(o.q[0] - c.q[0], o.q[1] - c.q[1]) })).filter(x => x.d < (evHas(x.o) ? 14 : recs.length <= 2 ? 10 : 0)).sort((a, b) => a.d - b.d)[0];
      if (!tgt) continue;
      lines[tgt.o.key] = (lines[tgt.o.key] || []).concat(recs); delete lines[c.key]; c.merged = tgt.o; recs.forEach(m => { m.from = tgt.o.key; });
    }
    let rebuilt = 0; const out = [];
    Object.entries(lines).forEach(([from, recs]) => {
      const ev = (cen.find(c => c.key === from) || {}).ev;
      if (typeof process !== 'undefined' && process.env.DBGL) console.log('DBGL', from, recs.map(m => m.size + '@' + m.planLevel + ':' + (m.source||'').slice(0,30)).join(' ; '));
      // size by floor: seg[i] is the column from named[i] up to named[i + 1]
      const seg = {}, put = (i, size, src, why) => { if (i >= 0 && i < named.length - 1) (seg[i] = seg[i] || []).push({ size, src, why }); };
      recs.forEach(m => { const below = /marked BELOW/.test(m.source || ''), pl = m.planLevel === 'FOUNDATION' ? ground.name : m.planLevel, i = idx(pl);
        if (i < 0) return;
        if (below) put(i - 1, m.size, m.source, 'below');
        else if (m.planLevel === 'FOUNDATION') put(i - 1 >= 0 && named[i - 1].elev < ground.elev ? i - 1 : i, m.size, m.source, 'fdn');
        else if (pl === top.name || pl === mainTop.name) put(i - 1, m.size, m.source, 'top');
        else put(i, m.size, m.source, 'above'); });
      const keys = Object.keys(seg).map(Number).sort((a, b) => a - b); if (!keys.length && !ev) return;
      // a floor told two sizes: BELOW notes win under their floor; the top plan against the floor below splits at the splice
      const pieces = [];
      keys.forEach(i => { const c = seg[i], sizes = [...new Set(c.map(o => o.size))], z0 = named[i].elev, z1 = named[i + 1].elev;
        const pick = w => c.filter(o => o.why === w).map(o => o.size)[0];
        if (sizes.length === 1) { pieces.push({ z0, z1, size: sizes[0], src: c[0].src, below: c.some(o => o.why === 'below') }); return; }
        const tp = pick('top'), ab = pick('above') || pick('fdn'), bl = pick('below');
        if (bl && (pick('above') || pick('fdn')) && i === keys[0]) { pieces.push({ z0, z1, size: bl, src: c.find(o => o.why === 'below').src, below: true }); return; }
        if (tp && ab && sp) { const zs = +(z0 + (sp.below ? -sp.ft : sp.ft)).toFixed(2);
          // the splice sits below this floor: the size under it (previous piece) runs up to the splice
          if (zs < z0 && pieces.length && pieces[pieces.length - 1].z1 === z0) { pieces[pieces.length - 1].z1 = zs; pieces.push({ z0: zs, z1, size: tp, src: c.find(o => o.why === 'top').src }); return; }
          if (zs > z0 && zs < z1) { pieces.push({ z0, z1: zs, size: ab, src: c.find(o => o.size === ab).src }, { z0: zs, z1, size: tp, src: c.find(o => o.why === 'top').src }); return; } }
        pieces.push({ z0, z1, size: tp || ab || sizes[0], src: c[0].src, conflict: sizes }); });
      // join neighbours of one size
      let joined = []; pieces.forEach(p => { const last = joined[joined.length - 1]; if (last && last.size === p.size && Math.abs(last.z1 - p.z0) < 0.05) last.z1 = p.z1; else joined.push(Object.assign({}, p)); });
      // a floor with no callout between two read pieces: the column is continuous, so the piece above runs down to
      // the one below (plans call a size where they show it, not on every sector)
      for (let j = 1; j < joined.length; j++) { const a = joined[j - 1], b = joined[j]; if (b.z0 <= a.z1 + 0.05) continue;
        // two sizes with a gap between them: the change is at the splice under the upper piece's floor
        const zs = sp && a.size !== b.size ? +(b.z0 + (sp.below ? -sp.ft : sp.ft)).toFixed(2) : null;
        if (zs != null && a.z1 > ground.elev + 0.05 && zs > a.z1 && zs <= b.z0) { a.z1 = zs; b.z0 = zs; a.spliced = true; } else b.z0 = a.z1; }
      for (let j = joined.length - 1; j > 0; j--) if (joined[j].size === joined[j - 1].size && Math.abs(joined[j].z0 - joined[j - 1].z1) < 0.05) { joined[j - 1].z1 = joined[j].z1; joined.splice(j, 1); }
      // nothing read below an upper floor, over a footing: the column runs down to the ground floor (plans call a
      // size only where it changes, and a sector plan can miss a callout)
      if (joined.length && joined[0].z0 > ground.elev + 0.5) { const q = P(from); if (project.footings.some(f => { const t = P(f.at || ''); return t.length && Math.hypot(t[0] - q[0], t[1] - q[1]) < 15; })) joined[0].z0 = ground.elev; }
      // a size change at a floor is a splice: with a splice detail it sits that far off the floor (not where a BELOW
      // note puts the change at the floor itself)
      if (sp) for (let j = 1; j < joined.length; j++) { const a = joined[j - 1], b = joined[j];
        if (Math.abs(a.z1 - b.z0) < 0.05 && !a.below && !a.spliced && a.z1 > ground.elev + 0.05 && named.some(l => Math.abs(l.elev - a.z1) < 0.05)) { const zs = +(a.z1 + (sp.below ? -sp.ft : sp.ft)).toFixed(2); if (zs > a.z0 + 1 && zs < b.z1 - 1) { a.z1 = zs; b.z0 = zs; } } }
      // a frame elevation settles the sizes above the ground floor (and the basement piece where it draws one); the
      // splice height comes from the splice detail, off the floor the elevation's size change sits under
      if (ev) {
        const bsm = named.find(l => l.elev < ground.elev - 0.5), np = [];
        if (ev.basement && bsm) np.push({ z0: bsm.elev, z1: ground.elev, size: ev.basement, src: ev.src, below: true });
        else joined.filter(p => p.z1 <= ground.elev + 0.05).forEach(p => np.push(p));
        if (ev.lower) {
          const zb = ev.zb, fl = sp ? (sp.below ? named.find(l => l.elev > zb + 0.5) : named.slice().reverse().find(l => l.elev < zb - 0.5)) : named.slice().sort((a, b) => Math.abs(a.elev - zb) - Math.abs(b.elev - zb))[0];
          let zs = fl ? +(fl.elev + (sp ? (sp.below ? -sp.ft : sp.ft) : 0)).toFixed(2) : null;
          if (zs == null || zs <= ground.elev + 1 || zs >= mainTop.elev - 1) zs = null;
          if (zs != null) np.push({ z0: ground.elev, z1: zs, size: ev.lower, src: ev.src, below: true }, { z0: zs, z1: mainTop.elev, size: ev.upper, src: ev.src });
          else np.push({ z0: ground.elev, z1: mainTop.elev, size: ev.lower, src: ev.src, below: true });
        } else np.push({ z0: ground.elev, z1: mainTop.elev, size: ev.upper, src: ev.src, below: true });
        joined = np;
      }
      const name = z => { const l = project.levels.find(q => Math.abs(q.elev - z) < 0.05 && !/^-?[\d.]+$/.test(q.name)); return l ? l.name : String(z); };
      joined.forEach(p => out.push({ source: p.src.replace(/ \((run down|marked BELOW)[^)]*\)/g, ''), role: 'Column', size: p.size, from, to: '', level: name(p.z0), toLevel: name(p.z1), planLevel: 'rebuilt' }));
      rebuilt++;
    });
    if (!rebuilt) return;
    // frame elevation columns on a rebuilt line repeat what the plans say (their heights read less reliably): dropped
    const onLine = m => cen.some(c => { const q = P(m.from); return Math.hypot(c.q[0] - q[0], c.q[1] - q[1]) < (c.ev ? 3.5 : 2); });
    const dropEv = project.members.filter(m => m.role === 'Column' && m.from && !m.to && /elevation/i.test(m.source || '') && onLine(m)).length;
    project.members = project.members.filter(m => !(m.role === 'Column' && m.from && !m.to && (m.planLevel || /elevation/i.test(m.source || '')) && onLine(m))).concat(out);
    if (dropEv) review.push(`${dropEv} frame elevation columns sit on rebuilt column lines and were counted once, from the plans.`);
    review.push(`${rebuilt} column lines were rebuilt floor by floor from every plan's callouts${sp ? ', with size changes at the splice from the splice detail' : ''}.`);
  }
  function snapFrameBases(project, review, sheets) {
    // a plan column with no column under it, standing on a frame elevation's column line: the elevation shows the
    // column's full height, so the plan column starts where the frame's column does
    { const el = n => { const l = project.levels.find(q => q.name === n); return l ? l.elev : +n; }, P = s => (s.match(/-?[\d.]+/g) || []).map(Number);
      const cols = project.members.filter(m => m.role === 'Column' && m.from && !m.to), ev = cols.filter(m => /elevation/i.test(m.source || '')); let k = 0;
      cols.filter(m => !/elevation/i.test(m.source || '')).forEach(c => { const a = P(c.from), z = el(c.level);
        if (cols.some(d => d !== c && Math.abs(el(d.toLevel) - z) < 0.6 && Math.hypot(...P(d.from).map((v, i) => v - a[i])) < 2)) return;
        const e = ev.filter(o => Math.hypot(...P(o.from).map((v, i) => v - a[i])) < 2 && el(o.level) < z - 0.5 && project.levels.some(l => l.name === o.level)).sort((x, y) => el(x.level) - el(y.level))[0];
        if (e) { c.level = e.level; k++; } });
      if (k) review.push(`${k} plan columns with nothing under them now start where the frame elevation's column on that line starts.`); }
    // two floor plans giving different sizes for one column tier, with a splice detail in the set: the lower plan's
    // size is the column under its floor, running up to the splice; the upper plan's size runs from the splice up
    { const sp = (sheets || []).map(x => x.splice).find(Boolean), el = n => { const l = project.levels.find(q => q.name === n); return l ? l.elev : +n; };
      const lvs = project.levels.slice().sort((a, b) => a.elev - b.elev); let k = 0;
      if (sp) { const g = {}; project.members.filter(m => m.role === 'Column' && m.planLevel && !m.to).forEach(m => { const q = (m.from.match(/-?[\d.]+/g) || []).map(v => Math.round(+v)); (g[q.join()] = g[q.join()] || []).push(m); });
        Object.values(g).forEach(list => {
          // the top pair only: one splice per column line in this detail
          const pairs = []; list.forEach(lo => list.forEach(hi => { if (hi !== lo && hi.size !== lo.size && hi.level === lo.level && hi.toLevel === lo.toLevel && hi.planLevel === lo.toLevel && lo.planLevel === lo.level) pairs.push([lo, hi]); }));
          const pr = pairs.sort((x, y) => el(y[0].level) - el(x[0].level))[0]; if (!pr) return; const [lo, hi] = pr;
          const below = lvs.filter(l => l.elev < el(lo.level) - 0.5 && !/FTG|FOOT|FOUND/i.test(l.name)).pop(); if (!below) return;
          const z = +(el(lo.level) + (sp.below ? -sp.ft : sp.ft)).toFixed(2), orig = lo.level;
          list.filter(o => o !== lo && o.level === orig && o.size !== lo.size).forEach(o => { o.level = String(z); o.from = lo.from; });
          list.filter(o => o !== lo && o.toLevel === orig && o.size === lo.size).forEach(o => { o.toLevel = String(z); });
          if (!list.some(o => o !== lo && o.toLevel === String(z) && o.size === lo.size)) { lo.level = below.name; lo.toLevel = String(z); } else lo.drop = true;
          k++; });
        project.members = project.members.filter(m => !m.drop); }
      if (k) review.push(`${k} column lines change size at the splice in the splice detail (${sp.ft} ft ${sp.below ? 'below' : 'above'} the floor): the lower plan's size runs up to the splice, the upper one from it.`); }
    // one column line read on several floor plans with different sizes is a column that changes size up the
    // building: each plan's size runs from its floor up to the floor where the next size starts
    { const el = n => { const l = project.levels.find(q => q.name === n); return l ? l.elev : +n; }, groups = {};
      project.members.filter(m => m.role === 'Column' && m.from && !m.to && !/elevation/i.test(m.source || '')).forEach(m => { const q = (m.from.match(/-?[\d.]+/g) || []).map(v => Math.round(+v)); (groups[q.join()] = groups[q.join()] || []).push(m); });
      let k = 0;
      // a foundation plan's column callout is the column below the first framed floor: when that floor's own plan
      // gives another size at the same spot, the foundation one runs up to that floor, not past it
      const lvs = project.levels.slice().sort((a, b) => a.elev - b.elev);
      Object.values(groups).forEach(g => g.filter(m => /FOUNDATION/i.test(m.source || '')).forEach(m => {
        if (!g.some(o => o !== m && !/FOUNDATION/i.test(o.source || '') && o.level === m.level && o.size !== m.size)) return;
        const below = lvs.filter(l => l.elev < el(m.level) - 0.5 && !/FTG|FOOT|FOUND/i.test(l.name)).pop() || lvs.filter(l => l.elev < el(m.level) - 0.5).pop();
        if (below) { m.toLevel = m.level; m.level = below.name; k++; } }));
      Object.values(groups).forEach(g => { if (new Set(g.map(m => m.size)).size < 2) return;
        const tiers = [...new Set(g.map(m => m.level))].sort((a, b) => el(a) - el(b));
        g.forEach(m => { if (/^-?[\d.]+$/.test(String(m.level)) || /^-?[\d.]+$/.test(String(m.toLevel))) return; const nxt = tiers.find(t => el(t) > el(m.level) + 0.5 && g.some(o => o.level === t && o.size !== m.size)); if (nxt && el(nxt) < el(m.toLevel) - 0.5) { m.toLevel = nxt; k++; } }); });
      if (k) review.push(`${k} columns change size up the building: each size now runs from its floor to the floor where the next size starts.`); }
    // a frame elevation column whose base came out as a bare height a few feet off a floor (read off the frame's
    // own dimension strings) starts at that floor, so it stacks on the column or footing under it
    { const named = project.levels.filter(l => !/^-?[\d.]+$/.test(l.name)); let k = 0;
      project.members.filter(m => m.role === 'Column' && /^-?[\d.]+$/.test(String(m.level || ''))).forEach(m => {
        const z = +m.level, near = named.slice().sort((a, b) => Math.abs(a.elev - z) - Math.abs(b.elev - z))[0];
        if (near && Math.abs(near.elev - z) <= 6 && near.name !== m.toLevel) { m.level = near.name; k++; } });
      if (k) review.push(`${k} frame columns whose base read as a bare height within 6 ft of a floor now start at that floor.`); }
  }
  function alignColumnStacks(project, review) {
    // a plan column within 2 ft of a grid crossing stands on it (each sheet's scale and offset put it a foot or two off)
    { const gx = project.grids.filter(g => g.axis === 'X').map(g => g.at), gy = project.grids.filter(g => g.axis === 'Y').map(g => g.at); let k = 0;
      project.members.filter(m => m.role === 'Column' && m.from && !m.to && !/elevation/i.test(m.source || '')).forEach(m => { const q = (m.from.match(/-?[\d.]+/g) || []).map(Number);
        const x = gx.slice().sort((a, b) => Math.abs(a - q[0]) - Math.abs(b - q[0]))[0], y = gy.slice().sort((a, b) => Math.abs(a - q[1]) - Math.abs(b - q[1]))[0];
        if (x != null && y != null && Math.abs(x - q[0]) <= 2 && Math.abs(y - q[1]) <= 2 && (Math.abs(x - q[0]) > 0.05 || Math.abs(y - q[1]) > 0.05)) { m.from = `(${x}, ${y})`; k++; } });
      if (k) review.push(`${k} plan columns within 2 ft of a grid crossing were set on it.`); }
    const P = s => (s || '').match(/-?[\d.]+/g), cs = project.members.filter(m => m.role === 'Column' && m.from && !m.to);
    let n = 0;
    cs.forEach(c => { const a = P(c.from).map(Number);
      const below = cs.filter(d => d !== c && d.toLevel === c.level).map(d => ({ d, q: P(d.from).map(Number) })).map(o => Object.assign(o, { dist: Math.hypot(o.q[0] - a[0], o.q[1] - a[1]) })).sort((x, y) => x.dist - y.dist)[0];
      if (below && below.dist > 0.3 && below.dist <= 3) { c.from = below.d.from; n++; } });
    // a column on a grid crossing that starts at an upper floor with no column under it, over a footing: the plans
    // only call the size where it changes, so it runs down to the ground floor (one column line, foundation to top)
    const lv = project.levels.slice().sort((a, b) => a.elev - b.elev), ground = lv.find(l => /FIRST|GROUND|1ST|LEVEL 1\b/i.test(l.name));
    const gx = project.grids.filter(g => g.axis === 'X').map(g => g.at), gy = project.grids.filter(g => g.axis === 'Y').map(g => g.at);
    let ext = 0;
    if (ground) cs.forEach(c => { const a = P(c.from).map(Number), base = lv.find(l => l.name === c.level);
      if (!base || base.elev <= ground.elev + 0.5 || c.post) return;
      if (cs.some(d => d !== c && d.toLevel === c.level && Math.hypot(...P(d.from).map(Number).map((v, i) => v - a[i])) < 0.5)) return;
      if (Math.min(...gx.map(x => Math.abs(x - a[0]))) > 1 || Math.min(...gy.map(y => Math.abs(y - a[1]))) > 1) return;
      if (!project.footings.some(f => { const q = P(f.at); return q && Math.hypot(+q[0] - a[0], +q[1] - a[1]) < 15; })) return;
      c.level = ground.name; c.source = (c.source || '') + ' (run down to the ground floor)'; ext++; });
    if (ext) review.push(`${ext} columns that start at an upper floor on a grid line over a footing, with no column read under them, were run down to the ${ground.name} (plans call a column's size only where it changes). Check the column schedule if the set has one.`);
    if (n) review.push(`${n} columns were lined up with the column under them (read a foot or two apart on separate sheets).`);
  }
  function snapFootings(project, review) {
    const gxa = () => project.grids.filter(g => g.axis === 'X').map(g => g.at), gya = () => project.grids.filter(g => g.axis === 'Y').map(g => g.at);
    const P = s => (s || '').match(/-?[\d.]+/g), cols = [], seen = new Set();
    project.members.filter(m => m.role === 'Column' && m.from && !m.post).forEach(m => { const q = P(m.from).map(Number), k = q.map(v => v.toFixed(1)).join(); if (!seen.has(k)) { seen.add(k); q.light = !/^W/.test(m.size || ''); cols.push(q); } else if (/^W/.test(m.size || '')) { const c = cols.find(o => o.map(v => v.toFixed(1)).join() === k); if (c) c.light = false; } });
    if (!cols.length) return;
    const fts = project.footings.filter(f => f.at && f.L && f.W && !/traced|perimeter|thicken|tie beam|pit|callout/i.test(f.source || ''));
    const box = f => { const [x, y] = P(f.at).map(Number); return { x, y, x1: x - f.L / 2, x2: x + f.L / 2, y1: y - f.W / 2, y2: y + f.W / 2 }; };
    const on = (b, c) => c[0] >= b.x1 - 0.5 && c[0] <= b.x2 + 0.5 && c[1] >= b.y1 - 0.5 && c[1] <= b.y2 + 0.5;
    const taken = c => project.footings.some(f => f.at && f.L && f.W && on(box(f), c));
    let n = 0;
    // a long footing with columns on it: centre it on its column line, along that line
    fts.filter(f => Math.max(f.L, f.W) / Math.min(f.L, f.W) > 2 && cols.some(c => on(box(f), c))).forEach(f => {
      const b = box(f), long = Math.max(f.L, f.W), short = Math.min(f.L, f.W), inn0 = cols.filter(c => on(b, c));
      const xs0 = inn0.map(c => c[0]), ys0 = inn0.map(c => c[1]), sx0 = (Math.max(...xs0) - Math.min(...xs0)) >= (Math.max(...ys0) - Math.min(...ys0));
      // more columns on the same line just past its ends belong to it too, while they fit within its length (the tag
      // can sit off centre, so the footing as first placed may stop short of an end column)
      const lineAt = sx0 ? ys0.reduce((t, v) => t + v, 0) / ys0.length : xs0.reduce((t, v) => t + v, 0) / xs0.length;
      const inn = inn0.slice(); cols.filter(c => !inn.includes(c) && Math.abs((sx0 ? c[1] : c[0]) - lineAt) < 1 && Math.abs((sx0 ? c[0] - b.x : c[1] - b.y)) < long / 2 + 10 && !project.footings.some(o => o !== f && o.at && o.L && o.W && !/traced|perimeter|thicken|tie beam/i.test(o.source || '') && on(box(o), c)))
        .sort((p, q) => Math.abs(sx0 ? p[0] - b.x : p[1] - b.y) - Math.abs(sx0 ? q[0] - b.x : q[1] - b.y)).forEach(c => { const vs = inn.concat([c]).map(o => sx0 ? o[0] : o[1]); if (Math.max(...vs) - Math.min(...vs) <= long - 2) inn.push(c); });
      const xs = inn.map(c => c[0]), ys = inn.map(c => c[1]), sx = (Math.max(...xs) - Math.min(...xs)) >= (Math.max(...ys) - Math.min(...ys));
      const mx = (Math.max(...xs) + Math.min(...xs)) / 2, my = (Math.max(...ys) + Math.min(...ys)) / 2;
      if (inn.length < 2) return;
      f.L = sx ? long : short; f.W = sx ? short : long; f.at = `(${mx.toFixed(2)}, ${my.toFixed(2)})`; n++;
    });
    // a long (combined) footing carrying fewer than two columns: its tag sits beside it, so look for two columns a
    // footing length apart along either axis near the tag and centre it on them, long side along their line
    fts.filter(f => Math.max(f.L, f.W) / Math.min(f.L, f.W) > 2 && cols.filter(c => on(box(f), c)).length < 2).forEach(f => {
      const b = box(f), long = Math.max(f.L, f.W), short = Math.min(f.L, f.W); let best = null;
      for (const c1 of cols) for (const c2 of cols) { if (c1 === c2) continue;
        const dx = Math.abs(c1[0] - c2[0]), dy = Math.abs(c1[1] - c2[1]), alongX = dy < 0.5 && dx > 0.5, alongY = dx < 0.5 && dy > 0.5;
        if (!alongX && !alongY) continue; const span = alongX ? dx : dy; if (span > long - 1 || span < long * 0.4) continue;
        const mx = (c1[0] + c2[0]) / 2, my = (c1[1] + c2[1]) / 2, d = Math.hypot(mx - b.x, my - b.y);
        if (d > long / 2 + 10) continue;
        // both columns free of other footings
        if ([c1, c2].some(c => project.footings.some(o => o !== f && o.at && o.L && o.W && !/traced|perimeter|thicken|tie beam/i.test(o.source || '') && on(box(o), c)))) continue;
        if (!best || d < best.d) best = { d, mx, my, alongX }; }
      if (!best) return;
      f.L = best.alongX ? long : short; f.W = best.alongX ? short : long; f.at = `(${best.mx.toFixed(2)}, ${best.my.toFixed(2)})`; n++;
    });
    // a spread footing with one column on it sits centred under that column
    fts.filter(f => Math.max(f.L, f.W) / Math.min(f.L, f.W) <= 2).forEach(f => { const inn = cols.filter(c => on(box(f), c)); if (inn.length !== 1) return;
      const b = box(f), c = inn[0]; if (Math.hypot(c[0] - b.x, c[1] - b.y) > 0.3) { f.at = `(${c[0]}, ${c[1]})`; n++; } });
    fts.filter(f => !cols.some(c => on(box(f), c))).forEach(f => {
      const b = box(f), lim = Math.max(15, 1.5 * Math.max(f.L, f.W) + 6);
      // a footing 8 ft or more across carries a main column, not a light post (an HSS stair post nearer the tag)
      const big = Math.max(f.L, f.W) >= 8;
      const free = cols.filter(c => !taken(c)).map(c => ({ c, d: Math.hypot(c[0] - b.x, c[1] - b.y) })).filter(o => o.d <= lim).sort((p, q) => (p.d + (big && p.c.light ? 15 : 0)) - (q.d + (big && q.c.light ? 15 : 0)))[0];
      if (!free) return;
      const [cx, cy] = free.c, long = Math.max(f.L, f.W), short = Math.min(f.L, f.W);
      if (long / short > 2) { // long footing: along the column line with more columns inside its length
        const alongX = cols.filter(c => Math.abs(c[1] - cy) < 1 && Math.abs(c[0] - cx) < long).length, alongY = cols.filter(c => Math.abs(c[0] - cx) < 1 && Math.abs(c[1] - cy) < long).length;
        const sx = alongX >= alongY, row = cols.filter(c => sx ? Math.abs(c[1] - cy) < 1 && Math.abs(c[0] - cx) < long : Math.abs(c[0] - cx) < 1 && Math.abs(c[1] - cy) < long);
        const mid = row.reduce((t, c) => t + (sx ? c[0] : c[1]), 0) / row.length;
        f.L = sx ? long : short; f.W = sx ? short : long; f.at = sx ? `(${mid.toFixed(2)}, ${cy})` : `(${cx}, ${mid.toFixed(2)})`;
      } else f.at = `(${cx}, ${cy})`;
      n++;
    });
    // a traced wall footing that runs past the grid edge is cut back to the edge (plus half its width)
    if (gxa().length > 1) { const gx2 = gxa(), gy2 = gya(), X0 = Math.min(...gx2), X1 = Math.max(...gx2), Y0 = Math.min(...gy2), Y1 = Math.max(...gy2);
      project.footings.filter(f => /traced/.test(f.source || '') && f.at).forEach(f => { const b = box(f), h = Math.min(f.L, f.W) / 2;
        const x1 = Math.max(b.x1, X0 - h), x2 = Math.min(b.x2, X1 + h), y1 = Math.max(b.y1, Y0 - h), y2 = Math.min(b.y2, Y1 + h);
        if (x2 - x1 < 0.5 || y2 - y1 < 0.5) { f.drop = true; return; }
        f.L = +(x2 - x1).toFixed(2); f.W = +(y2 - y1).toFixed(2); f.at = `(${((x1 + x2) / 2).toFixed(2)}, ${((y1 + y2) / 2).toFixed(2)})`; });
      project.footings = project.footings.filter(f => !f.drop); }
    // a footing read from its tag that hangs well past the grid edge is slid back in to the edge
    if (gxa().length > 1) { const gx2 = gxa(), gy2 = gya(), X0 = Math.min(...gx2) - 3, X1 = Math.max(...gx2) + 3, Y0 = Math.min(...gy2) - 3, Y1 = Math.max(...gy2) + 3;
      fts.forEach(f => { const b = box(f); let dx = 0, dy = 0;
        // (one centred on an edge column hangs past the grid by design)
        if (cols.some(c => on(b, c) && (Math.abs(c[0] - b.x) < 1 || Math.abs(c[1] - b.y) < 1))) return;
        if (b.x1 < X0 && b.x2 - b.x1 <= X1 - X0) dx = X0 - b.x1; else if (b.x2 > X1 && b.x2 - b.x1 <= X1 - X0) dx = X1 - b.x2;
        if (b.y1 < Y0 && b.y2 - b.y1 <= Y1 - Y0) dy = Y0 - b.y1; else if (b.y2 > Y1 && b.y2 - b.y1 <= Y1 - Y0) dy = Y1 - b.y2;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) { f.at = `(${(b.x + dx).toFixed(2)}, ${(b.y + dy).toFixed(2)})`; n++; } }); }
    // concrete gets the same placement check as steel: a footing past the grid edge with no column on it is left out
    const gx = project.grids.filter(g => g.axis === 'X').map(g => g.at), gy = project.grids.filter(g => g.axis === 'Y').map(g => g.at);
    if (gx.length > 1 && gy.length > 1) {
      const X0 = Math.min(...gx) - 5, X1 = Math.max(...gx) + 5, Y0 = Math.min(...gy) - 5, Y1 = Math.max(...gy) + 5;
      const drop = project.footings.filter(f => { if (!f.at || !f.L || !f.W) return false; const b = box(f); return (b.x < X0 || b.x > X1 || b.y < Y0 || b.y > Y1) && !cols.some(c => on(b, c)); });
      if (drop.length) { project.footings = project.footings.filter(f => !drop.includes(f)); review.push(`${drop.length} footings sat past the grid edge with no column on them, so they were left out (${[...new Set(drop.map(f => f.mark))].join(', ')}).`); }
    }
    if (n) review.push(`${n} footings read from their tags were moved onto the nearest column that had no footing (a tag sits beside its footing); long footings turned to run along their column line.`);
  }
  function addDeckSlabs(project, sheets, review) {
    const decks = Object.assign({}, ...sheets.map(x => x.decks || {})), sogs = Object.assign({}, ...sheets.map(x => x.sogs || {}));
    if (!Object.keys(decks).length && !Object.keys(sogs).length) return;
    const gx = project.grids.filter(g => g.axis === 'X').sort((a, b) => a.at - b.at), gy = project.grids.filter(g => g.axis === 'Y').sort((a, b) => a.at - b.at);
    if (gx.length < 2 || gy.length < 2) return;
    const lv0 = project.levels.filter(l => !/FOUND|FTG|FOOT/i.test(l.name)).sort((a, b) => a.elev - b.elev)[0];
    const full = { x1: gx[0], x2: gx[gx.length - 1], y1: gy[0], y2: gy[gy.length - 1] };
    const ext = x => {
      const pick = (ax, list) => { const n = new Set((x.grids || []).filter(q => q.axis === ax).map(q => q.name)); const h = list.filter(q => n.has(q.name)); return h.length >= 2 ? [h[0], h[h.length - 1]] : null; };
      // an axis the plan spans mostly is taken whole (a plan's own grid list can miss an end line)
      let X = pick('X', gx), Y = pick('Y', gy); if (!X || !Y) return null;
      if (X[1].at - X[0].at >= 0.6 * (full.x2.at - full.x1.at)) X = [full.x1, full.x2];
      if (Y[1].at - Y[0].at >= 0.6 * (full.y2.at - full.y1.at)) Y = [full.y1, full.y2];
      return { x1: X[0], x2: X[1], y1: Y[0], y2: Y[1] };
    };
    // each grid bay of a plan takes the slab type of the nearest slab or deck tag on that plan
    const fit = (x, ax, list) => {
      let P = (x.grids || []).filter(q => q.axis === ax && q.pos != null).map(q => { const m = list.find(o => o.name === q.name); return m ? [q.pos, m.at] : null; }).filter(Boolean);
      for (let k = 0; k < 2 && P.length >= 2; k++) {
        const n = P.length, mx = P.reduce((t, q) => t + q[0], 0) / n, my = P.reduce((t, q) => t + q[1], 0) / n;
        const sl = P.reduce((t, q) => t + (q[0] - mx) * (q[1] - my), 0) / (P.reduce((t, q) => t + (q[0] - mx) ** 2, 0) || 1), f = c => my + sl * (c - mx);
        if (k) return f; const keep = P.filter(q => Math.abs(f(q[0]) - q[1]) < 5); if (keep.length < 2) return f; P = keep;
      }
      return null;
    };
    const cands = [];
    sheets.filter(x => x.level && x.texts && x.kind !== 'elevation').forEach(x => {
      const tags = x.texts.filter(t => { const k = t.str.trim(), d = decks[k]; return sogs[k] || (d && (d.roof || x.level !== 'FOUNDATION')); });
      if (!tags.length) return;
      const lv = tags.some(t => sogs[t.str.trim()]) && x.level === 'FOUNDATION' ? (lv0 && lv0.name) : x.level;
      if (!lv || !project.levels.some(l => l.name === lv)) return;
      const fx = fit(x, 'X', gx), fy = fit(x, 'Y', gy);
      let r = ext(x) || full;
      // a plan whose own grid list lost an end line still covers every bay its slab tags sit in
      if (fx && fy && r !== full) { const tx = tags.map(t => fx((t.x0 + t.x1) / 2)), ty = tags.map(t => fy((t.y0 + t.y1) / 2));
        const lo = (L, v, cur) => L.filter(g => g.at <= v).pop() || L[0], hi = (L, v) => L.find(g => g.at >= v) || L[L.length - 1];
        r = Object.assign({}, r); const mnx = Math.min(...tx), mxx = Math.max(...tx), mny = Math.min(...ty), mxy = Math.max(...ty);
        if (mnx < r.x1.at && mnx > full.x1.at - 5) r.x1 = lo(gx, mnx); if (mxx > r.x2.at && mxx < full.x2.at + 5) r.x2 = hi(gx, mxx);
        if (mny < r.y1.at && mny > full.y1.at - 5) r.y1 = lo(gy, mny); if (mxy > r.y2.at && mxy < full.y2.at + 5) r.y2 = hi(gy, mxy);
        if (r.x2.at - r.x1.at >= 0.6 * (full.x2.at - full.x1.at)) { r.x1 = full.x1; r.x2 = full.x2; }
        if (r.y2.at - r.y1.at >= 0.6 * (full.y2.at - full.y1.at)) { r.y1 = full.y1; r.y2 = full.y2; } }
      if ((r.x2.at - r.x1.at) * (r.y2.at - r.y1.at) < 0.2 * (full.x2.at - full.x1.at) * (full.y2.at - full.y1.at)) return; // an enlarged plan inside a sector
      const pts = tags.map(t => ({ k: t.str.trim(), x: fx ? fx((t.x0 + t.x1) / 2) : null, y: fy ? fy((t.y0 + t.y1) / 2) : null }));
      cands.push({ fx, fy, sheet: x, lv, r, pts, sog: tags.some(t => sogs[t.str.trim()]) });
    });
    const claimed = new Set(), cells = {}, sz = r => (r.x2.at - r.x1.at) * (r.y2.at - r.y1.at);
    cands.sort((a, b) => (b.sog - a.sog) || (sz(a.r) - sz(b.r))).forEach(c => {
      const xs = gx.filter(g => g.at >= c.r.x1.at && g.at <= c.r.x2.at), ys = gy.filter(g => g.at >= c.r.y1.at && g.at <= c.r.y2.at);
      const cnt = {}; c.pts.forEach(p => { cnt[p.k] = (cnt[p.k] || 0) + 1; });
      const most = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
      for (let j = 0; j < ys.length - 1; j++) for (let i = 0; i < xs.length - 1; i++) {
        const key = `${c.lv}|${xs[i].name}|${ys[j].name}`; if (claimed.has(key)) continue; claimed.add(key);
        const cx = (xs[i].at + xs[i + 1].at) / 2, cy = (ys[j].at + ys[j + 1].at) / 2;
        const near = c.pts.filter(p => p.x != null && p.y != null).sort((p, q) => Math.hypot(p.x - cx, p.y - cy) - Math.hypot(q.x - cx, q.y - cy))[0];
        const k = near ? near.k : most;
        ((cells[c.lv] = cells[c.lv] || {})[k] = cells[c.lv][k] || []).push({ i: xs[i], i2: xs[i + 1], j: ys[j], j2: ys[j + 1] });
      }
    });
    const done = [];
    for (const [lv, byMark] of Object.entries(cells)) for (const [mark, list] of Object.entries(byMark)) {
      // join a row's neighbouring bays into one strip
      const rows = {}; list.forEach(q => (rows[q.j.name] = rows[q.j.name] || []).push(q));
      let sf = 0;
      Object.values(rows).forEach(row => { row.sort((a, b) => a.i.at - b.i.at); let st = row[0];
        row.forEach((q, n) => { const nx = row[n + 1]; if (nx && nx.i === q.i2) return;
          const area = `${q.j.name}-${q.j2.name}/${st.i.name}-${q.i2.name}`; sf += (q.i2.at - st.i.at) * (q.j2.at - q.j.at);
          const d = sogs[mark] || decks[mark];
          if (sogs[mark]) project.slabs.push({ source: 'Slab on grade schedule', mark, type: 'Slab on grade', area, t: d.t, top: lv, reinf: d.reinf, vapor: d.vapor });
          else if (d.roof) project.slabs.push({ source: 'Deck schedule', mark, type: 'Roof deck', area, deck: `${d.deck}" roof deck`, top: lv });
          else project.slabs.push({ source: 'Deck schedule', mark, type: 'Slab on deck', area, t: d.t, deckDepth: d.deck, deck: `${d.deck}" composite deck`, top: lv, reinf: d.reinf });
          st = nx; });
      });
      done.push(`${lv} ${mark} ${Math.round(sf)} sf`);
    }
    const th = sheets.map(x => x.thick).find(Boolean), sog = project.slabs.filter(q => q.type === 'Slab on grade');
    if (th && sog.length) {
      const bx = q => { const [ys, xs] = q.area.split('/').map(z => z.split('-')); const at = (L, n) => L.find(g => g.name === n).at; return { lv: q.top, t: q.t, x1: at(gx, xs[0]), x2: at(gx, xs[1]), y1: at(gy, ys[0]), y2: at(gy, ys[1]) }; };
      const B = sog.map(bx), seen = new Set(); let n = 0;
      project.members.filter(m => m.role === 'Column' && m.from).forEach(m => {
        const [x, y] = m.from.match(/-?[\d.]+/g).map(Number), k = `${m.level}|${x.toFixed(1)}|${y.toFixed(1)}`;
        if (seen.has(k) || Math.abs(x - full.x1.at) < 1 || Math.abs(x - full.x2.at) < 1 || Math.abs(y - full.y1.at) < 1 || Math.abs(y - full.y2.at) < 1) return;
        const b = B.find(q => q.lv === m.level && x > q.x1 && x < q.x2 && y > q.y1 && y < q.y2); if (!b || th.t * 12 <= b.t) return;
        seen.add(k); n++;
        project.footings.push({ source: 'Column at thickened slab detail', mark: 'TS', L: th.w, W: th.w, D: +th.t.toFixed(3), top: m.level, bars: '', at: `(${x}, ${y})` });
      });
      if (n) done.push(`${n} thickened slab pads at interior columns, ${th.w} ft square, ${Math.round(th.t * 12)}" deep`);
    }
    // basement perimeter walls: the wall type tagged most on a below-grade plan runs around that plan's slab on grade
    const wsch = Object.assign({}, ...sheets.map(x => x.walls || {})), lvs = project.levels.slice().sort((a, b) => a.elev - b.elev);
    const fdn = lvs.find(l => /FOUND/i.test(l.name)), first = lvs.find(l => /FIRST|GROUND|1ST/i.test(l.name));
    cands.filter(c => c.sog && first && (lvs.find(l => l.name === c.lv) || {}).elev < first.elev - 4).forEach(c => {
      // tags within 10 ft of the plan's edge: the perimeter wall and the footing under it
      const r0 = c.r, edgeD = t => { if (!c.fx || !c.fy) return 0; const x = c.fx((t.x0 + t.x1) / 2), y = c.fy((t.y0 + t.y1) / 2); return Math.min(Math.abs(x - r0.x1.at), Math.abs(x - r0.x2.at), Math.abs(y - r0.y1.at), Math.abs(y - r0.y2.at)); };
      const cnt = {}, fc = {}; c.sheet.texts.forEach(t => { const k = t.str.trim(); if (edgeD(t) > 10) return; if (/^W[A-Z]?\d+[A-Z]?$/.test(k) && (wsch[k] || +k.replace(/\D/g, '') >= 6)) cnt[k] = Math.max(cnt[k] || 0, 100 - edgeD(t)); if (/^[CW]F\d+$/.test(k)) fc[k] = (fc[k] || 0) + 1; });
      // of the wall types tagged near the edge, the thickest is the perimeter (retaining) wall
      const thk = k => (wsch[k] || {}).t || +k.replace(/\D/g, ''), top = Object.entries(cnt).sort((a, b) => thk(b[0]) - thk(a[0]) || b[1] - a[1])[0]; if (!top) return;
      const w = wsch[top[0]] || { t: +top[0].replace(/\D/g, ''), verts: '', horiz: '' }, r = c.r;
      const path = `${r.y1.name}/${r.x1.name}-${r.x2.name}; ${r.y2.name}/${r.x1.name}-${r.x2.name}; ${r.x1.name}/${r.y1.name}-${r.y2.name}; ${r.x2.name}/${r.y1.name}-${r.y2.name}`;
      const fm = Object.entries(fc).sort((a, b) => b[1] - a[1])[0], fr = fm && Object.assign({}, ...sheets.map(x => x.schedSheet ? x.schedule : {}))[fm[0]];
      project.walls = project.walls || [];
      project.walls.push({ source: `${c.sheet.sheet || c.sheet.title} (wall tag ${top[0]}${wsch[top[0]] ? ', wall schedule' : ''})`, mark: top[0], t: w.t, bottom: (fr && fr.cont && lvs.find(l => /FTG|FOOT/i.test(l.name)) || fdn || lvs[0]).name, top: first.name, path, align: 'center', verts: w.verts, horiz: w.horiz });
      if (fr && fr.cont && fr.W) {
        const W = fr.W, D = fr.D || 1, X1 = r.x1.at, X2 = r.x2.at, Y1 = r.y1.at, Y2 = r.y2.at, f2 = v => +v.toFixed(2);
        [[f2((X1 + X2) / 2), Y1, X2 - X1 + W, W], [f2((X1 + X2) / 2), Y2, X2 - X1 + W, W], [X1, f2((Y1 + Y2) / 2), W, Y2 - Y1 - W], [X2, f2((Y1 + Y2) / 2), W, Y2 - Y1 - W]].forEach(([x, y, L, Wd]) =>
          project.footings.push({ source: `${c.sheet.sheet || c.sheet.title} (perimeter wall footing ${fm[0]}, footing schedule)`, mark: fm[0], L: f2(L), W: f2(Wd), D: +D.toFixed(3), top: 'T/FTG', bars: fr.bars || '', at: `(${x}, ${y})` }));
        done.push(`${fm[0]} under it`);
      }
      // the plan's other walls (shafts, cores): traced runs, mapped onto the master grid
      Object.entries(c.sheet.wallRuns || {}).filter(([k]) => k !== top[0]).forEach(([k, runs]) => {
        const ww = wsch[k] || { t: +k.replace(/\D/g, ''), verts: '', horiz: '' }, f2 = v => v.toFixed(2);
        const path = runs.map(q => q.o === 'H' ? `@Y:${f2(c.fy(q.c))}/@X:${f2(c.fx(q.a))}-@X:${f2(c.fx(q.b))}` : `@X:${f2(c.fx(q.c))}/@Y:${f2(c.fy(q.a))}-@Y:${f2(c.fy(q.b))}`).join('; ');
        const lf = runs.reduce((t, q) => t + Math.abs(q.o === 'H' ? c.fx(q.b) - c.fx(q.a) : c.fy(q.b) - c.fy(q.a)), 0);
        project.walls.push({ source: `${c.sheet.sheet || c.sheet.title} (wall tag ${k}, traced${wsch[k] ? ', wall schedule' : ''})`, mark: k, t: ww.t, bottom: (fr && fr.cont && lvs.find(l => /FTG|FOOT/i.test(l.name)) || fdn || lvs[0]).name, top: first.name, path, align: 'center', verts: ww.verts, horiz: ww.horiz });
        done.push(`${k} ${ww.t}" walls traced, ${Math.round(lf)} LF`);
      });
      done.push(`${top[0]} ${w.t}" basement perimeter wall around ${r.y1.name}-${r.y2.name}/${r.x1.name}-${r.x2.name}, ${Math.round(2 * ((r.x2.at - r.x1.at) + (r.y2.at - r.y1.at)))} LF`);
    });
    // tie beams: each plan label "TIE BEAM" runs along its nearest grid line between the grids on either side; once per line and bay
    const tb = sheets.map(x => x.tieBeam).find(Boolean), seenTB = new Set();
    if (tb) cands.forEach(c => { if (!c.fx || !c.fy) return; c.sheet.texts.filter(t => /^(TIE|GRADE) BEAM$/i.test(t.str.trim())).forEach(t => {
      const x = c.fx((t.x0 + t.x1) / 2), y = c.fy((t.y0 + t.y1) / 2);
      const nx = gx.slice().sort((a, b) => Math.abs(a.at - x) - Math.abs(b.at - x))[0], ny = gy.slice().sort((a, b) => Math.abs(a.at - y) - Math.abs(b.at - y))[0];
      const alongY = Math.abs(nx.at - x) <= Math.abs(ny.at - y), line = alongY ? nx : ny, L = alongY ? gy : gx, v = alongY ? y : x;
      const M2 = L.filter(g => !/\./.test(g.name)), lo = M2.filter(g => g.at <= v).pop(), hi = M2.find(g => g.at > v); if (!lo || !hi || Math.abs(line.at - (alongY ? x : y)) > 6) return;
      const key = `${c.lv}|${line.name}`; if (seenTB.has(key)) return; seenTB.add(key);
      const len = hi.at - lo.at, m = (lo.at + hi.at) / 2;
      project.footings.push({ source: `${c.sheet.sheet || c.sheet.title} (tie beam label, tie beam section)`, mark: 'TB', L: +(alongY ? tb.W : len).toFixed(2), W: +(alongY ? len : tb.W).toFixed(2), D: +tb.D.toFixed(3), top: c.lv, bars: tb.bars, at: `(${(alongY ? line.at : m).toFixed(2)}, ${(alongY ? m : line.at).toFixed(2)})` });
      done.push(`tie beam ${Math.round(tb.W * 12)}"x${Math.round(tb.D * 12)}" along ${line.name}/${lo.name}-${hi.name}`);
    }); });
    // elevator pit: slab and walls when a plan gives its size, otherwise flagged
    const pitD = sheets.map(x => x.pit).find(Boolean);
    if (pitD) {
      const pc = cands.find(c => c.sheet.pitPlan && c.fx && c.fy);
      if (pc) { const P = pc.sheet.pitPlan, x = pc.fx(P.at[0]), y = pc.fy(P.at[1]), f2 = v => v.toFixed(2), lvb = lvs.find(l => /FTG|FOOT/i.test(l.name)) || lvs[0];
        project.footings.push({ source: `${pc.sheet.sheet || pc.sheet.title} (elevator pit size, pit section)`, mark: 'PIT', L: +P.L.toFixed(2), W: +P.W.toFixed(2), D: +pitD.slab.toFixed(3), top: lvb.name, bars: '', at: `(${f2(x)}, ${f2(y)})` });
        const X1 = x - P.L / 2, X2 = x + P.L / 2, Y1 = y - P.W / 2, Y2 = y + P.W / 2;
        project.walls = project.walls || []; project.walls.push({ source: 'Elevator pit walls (pit section)', mark: 'PIT WALL', t: pitD.wall, bottom: lvb.name, top: pc.lv, path: `@Y:${f2(Y1)}/@X:${f2(X1)}-@X:${f2(X2)}; @Y:${f2(Y2)}/@X:${f2(X1)}-@X:${f2(X2)}; @X:${f2(X1)}/@Y:${f2(Y1)}-@Y:${f2(Y2)}; @X:${f2(X2)}/@Y:${f2(Y1)}-@Y:${f2(Y2)}`, align: 'center' });
        done.push(`elevator pit ${P.L} x ${P.W} ft, ${Math.round(pitD.slab * 12)}" slab, ${pitD.wall}" walls`);
      } else {
        // the user can type the supplier's pit size; the pit then goes in at the elevator walls (or mid-grid)
        const ew = (project.walls || []).filter(w => /traced/.test(w.source)).flatMap(w => [...w.path.matchAll(/@([XY]):(-?[\d.]+)/g)]);
        const mx = a => a.length ? a.reduce((t, v) => t + v, 0) / a.length : null, ex = mx(ew.filter(m => m[1] === 'X').map(m => +m[2])), ey = mx(ew.filter(m => m[1] === 'Y').map(m => +m[2]));
        const lvb = lvs.find(l => /FTG|FOOT/i.test(l.name)) || lvs[0], lvt = (cands.find(c => c.sog && first && (lvs.find(l => l.name === c.lv) || {}).elev < first.elev - 4) || {}).lv || (first || lvs[0]).name;
        project.info = project.info || {}; (project.info.missing = project.info.missing || []).push({ id: 'pit', label: 'Elevator pit size (set by the elevator supplier)', fields: [['L', 'Length, ft'], ['W', 'Width, ft']], pit: pitD, x: ex != null ? ex : (full.x1.at + full.x2.at) / 2, y: ey != null ? ey : (full.y1.at + full.y2.at) / 2, bottom: lvb.name, top: lvt });
        review.push(`Elevator pit from its section (${Math.round(pitD.depth * 12)}" deep, ${Math.round(pitD.slab * 12)}" slab, ${pitD.wall}" walls): the plans give no pit size (size by elevator supplier), so it is not in the concrete total. Type the supplier's size under "Missing sizes" to add it.`);
      }
    }
    const sw = [...new Set(sheets.flatMap(x => x.siteWalls || []))];
    if (sw.length) review.push(`Site retaining walls in the plan notes (${sw.join('; ')}): not in the concrete total, because their length and retained height come from the civil and architectural drawings.`);
    const strips = sheets.flatMap(x => x.strips || []);
    if (strips.length) {
      const n = { 'stair base': sheets.filter(x => /STAIR/i.test(x.title || '') && x.level === 'FOUNDATION').length, ramp: cands.filter(c => c.sog && c.sheet.texts.some(t => /^RAMP (UP|DOWN)$/i.test(t.str.trim()))).length }, slabT = sog.length ? Math.min(...sog.map(q => q.t)) : 0;
      const calls = sheets.flatMap(x => x.callouts || []);
      const cen = `(${((full.x1.at + full.x2.at) / 2).toFixed(2)}, ${((full.y1.at + full.y2.at) / 2).toFixed(2)})`;
      strips.forEach(q => { const my = calls.filter(c => c.ref === q.ref); if (!q.ref || !my.length) return; n[q.what] = my.length;
        const lf = my.reduce((t, c) => t + (c.lenFt || 0), 0); if (!lf || !q.w || !lv0 || (q.what === 'ramp' && !n.ramp)) return; q.lf = lf;
        // scaled from the plan (not a written dimension): one strip with the measured total length, its full depth (the slab's share is netted out)
        project.footings.push({ source: `${q.what} thickening, length scaled from plan callouts`, mark: q.what === 'ramp' ? 'RT' : 'SB', L: +lf.toFixed(2), W: +q.w.toFixed(3), D: +(q.d / 12).toFixed(3), top: lv0.name, bars: q.bars.replace(/\s*CONT/i, ' cont'), at: cen }); });
      strips.forEach(q => review.push(`${q.what === 'ramp' ? 'Ramp' : 'Stair base'} thickening from its detail: ${q.d}" deep (${q.d - slabT}" below the ${slabT}" slab)${q.w ? `, ${Math.round(q.w * 12)}" wide` : ''}${q.bars ? `, ${q.bars}` : ''}, at ${n[q.what]} place${n[q.what] === 1 ? '' : 's'}${q.lf ? `, ${q.lf.toFixed(1)} LF scaled from the plans (a scaled quantity, not a written dimension)` : '; its length is not measured, so it is not in the concrete total'}.`));
    }
    if (done.length) review.push(`Slabs from the slab and deck schedules, over the grids of each plan that tags them: ${done.join(', ')}. Openings and shafts are not taken out yet.`);
  }
  function placeElevations(project, sheets, review, placer) {
    const el = sheets.filter(s => s.elev && s.elev.members.length);
    if (!el.length) return;
    // the first floor's written elevation (100'-0" on most sets): a frame with only a "TOS EL" mark hangs from it
    const claimedLines = new Set();
    const isL1 = l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name);
    const datumFt = (el.flatMap(s => s.elev.levels || []).find(l => isL1(l) && l.elevFt != null) || {}).elevFt;
    const baseOf = (s, ms) => {
      const L1 = (s.elev.levels || []).find(isL1);
      if (L1) return L1.y;
      const mk = datumFt != null && (s.elev.levels || []).find(l => l.elevFt != null && l.elevFt > datumFt);
      if (mk) return mk.y + (mk.elevFt - datumFt) * s.ptPerFt;
      // a frame keyed on a floor's plan stands on that floor: its lowest beam is that floor's framing
      // (a frame with no beam at its foot, posts standing on the floor, stands on its posts' feet)
      const all = s.elev.members, bms = all.filter(m => m.role === 'Beam'), foot = Math.max(...all.flatMap(m => [m.a[1], m.b[1]]));
      if (s.keyedElev != null && all.length) {
        const lowB = bms.length ? Math.max(...bms.map(m => (m.a[1] + m.b[1]) / 2)) : -Infinity;
        return (foot - lowB <= 3 * s.ptPerFt ? lowB : foot) + s.keyedElev * s.ptPerFt;
      }
      return Math.max(...ms.flatMap(m => [m.a[1], m.b[1]]));
    };
    const pts = project.members.flatMap(m => [m.from, m.to]).filter(Boolean).map(t => t.match(/-?[\d.]+/g).map(Number));
    let y = pts.length ? Math.max(...pts.map(q => q[1])) + 15 : 0;
    const x0 = pts.length ? Math.min(...pts.map(q => q[0])) : 0;
    const r2 = v => +v.toFixed(2);
    // a frame on a grid line shares its beams and columns with the plans of that line: those are
    // counted once, from the plan; what only the elevation shows (braces, frame columns, struts) is added
    const planM = project.members.filter(m => !/elevation/.test(m.source)).map(m => {
      const a = (m.from || '').match(/-?[\d.]+/g), b = (m.to || '').match(/-?[\d.]+/g);
      return { m, a: a && a.map(Number), b: b && b.map(Number), used: false };
    });
    let onlyElev = 0, shared = 0, onGridN = 0, guessed = 0, badMap = 0, fitted = 0, keyed = 0;
    // grid lines only the frame elevations name (a bubble between two plan lines): set off from a plan line
    // bubbled on the same frame by their spacing there, on the side that stays inside the building's grid
    const G = project.grids.slice(), gFind = n => G.find(q => q.name.toUpperCase() === String(n).toUpperCase());
    for (const s of el) {
      const eg = s.elev.grids || [], known = eg.map(e => ({ e, g: gFind(e.name) })).filter(o => o.g);
      if (known.length !== 1) continue;
      const K = known[0];
      eg.filter(e => !gFind(e.name)).forEach(e => {
        const d = Math.abs(e.pos - K.e.pos) / s.ptPerFt; if (d < 2) return;
        const ax = G.filter(q => q.axis === K.g.axis).map(q => q.at), lo = Math.min(...ax), hi = Math.max(...ax);
        const c = [K.g.at - d, K.g.at + d].filter(v => v > lo + 0.5 && v < hi - 0.5);
        if (c.length === 1) G.push({ name: e.name, axis: K.g.axis, at: +c[0].toFixed(2), derived: true });
      });
    }
    const lvEl = n => { const l = project.levels.find(q => q.name === n); return l ? l.elev : null; };
    for (const s of el) {
      const f = s.ptPerFt;
      const gname = ((s.title || '').match(/GRID\s+([A-Z0-9.]+)\s*$/i) || [])[1];
      let gr = gname && gFind(gname);
      // the plans key a frame with its own reference bubble (D4 over S2.02) beside it: the frame stands on the line
      // nearest that key running across its bubbles' lines, on the floor of the lowest plan that keys it
      let markGr = null;
      if (s.elev.ref && placer) {
        const hits = sheets.filter(o => o.level && lvEl(o.level) != null && (o.elevMarks || []).some(k => k.ref === s.elev.ref))
          .map(o => ({ o, pl: placer(o), k: o.elevMarks.find(k => k.ref === s.elev.ref) })).filter(h => h.pl).sort((a, b) => lvEl(a.o.level) - lvEl(b.o.level))
          // an enlarged plan's small grid sets it off by feet: take the overall and sector plans' keys when there are any
          .filter((h, i, all) => !/ENLARGED/i.test(h.o.sheet || '') || all.every(o => /ENLARGED/i.test(o.o.sheet || '')));
        const bax = (s.elev.grids || []).map(e => gFind(e.name)).filter(Boolean).map(g => g.axis);
        if (hits.length) s.keyedElev = lvEl(hits[0].o.level);
        if (hits.length && bax.length && bax.every(a => a === bax[0])) {
          const q = hits[0].pl(hits[0].k.pt), ax = bax[0] === 'X' ? 'Y' : 'X';
          const cs = G.filter(g => g.axis === ax).map(g => ({ g, d: Math.abs(g.at - (ax === 'X' ? q[0] : q[1])) })).sort((a, b) => a.d - b.d), c = cs[0];
          if (c && c.d < 20) markGr = c.g;
          // the key sits a few feet off the frame on the side it is seen from: it settles the line when the next line is twice as far
          if (c && c.d < 20 && (!cs[1] || 2 * c.d < cs[1].d) && !gr) { gr = c.g; keyed++; claimedLines.add((s.elev.grids || []).map(e => e.name.toUpperCase()).sort().join('|') + '@' + gr.name); }
        }
      }
      let startAt = null;
      if (!gr && (s.elev.grids || []).length < 2) {
        const sizes = s.elev.members.filter(m => m.role === 'Beam').map(m => m.size);
        const sc = G.map(q => {
          const hits = planM.filter(pm => pm.m.role === 'Beam' && sizes.includes(pm.m.size) && pm.a && pm.b && [pm.a, pm.b].every(c => Math.abs((q.axis === 'X' ? c[0] : c[1]) - q.at) < 2));
          return { q, n: new Set(hits.map(h => h.m.size)).size, hits };
        }).sort((a, b) => b.n - a.n || b.hits.length - a.hits.length);
        if (sc[0] && sc[0].n >= Math.min(2, new Set(sizes).size) && (!sc[1] || sc[0].n > sc[1].n || sc[0].hits.length > sc[1].hits.length)) {
          gr = sc[0].q; guessed++;
          startAt = Math.min(...sc[0].hits.flatMap(h => [h.a, h.b]).map(c => gr.axis === 'X' ? c[1] : c[0]));
        }
      }
      if (!gr && (s.elev.grids || []).length >= 2) {
        const names = s.elev.grids.map(e => e.name.toUpperCase());
        const crossAx = ['X', 'Y'].map(ax => ({ ax, n: G.filter(q => q.axis === ax && names.includes(q.name.toUpperCase())) })).sort((a, b) => b.n.length - a.n.length)[0];
        if (crossAx.n.length >= 2) {
          const lo = Math.min(...crossAx.n.map(q => q.at)) - 2, hi = Math.max(...crossAx.n.map(q => q.at)) + 2;
          const sizes = s.elev.members.filter(m => m.role === 'Beam').map(m => m.size);
          // two frames drawn between the same pair of bubbles stand on two different lines
          const pairKey = names.slice().sort().join('|');
          const sc = G.filter(q => q.axis !== crossAx.ax && !claimedLines.has(pairKey + '@' + q.name)).map(q => {
            const n = planM.filter(pm => pm.m.role === 'Beam' && sizes.includes(pm.m.size) && pm.a && pm.b && [pm.a, pm.b].every(c => Math.abs((q.axis === 'X' ? c[0] : c[1]) - q.at) < 2 && (q.axis === 'X' ? c[1] : c[0]) > lo && (q.axis === 'X' ? c[1] : c[0]) < hi)).length;
            // and the plan's columns at the crossings of this line with the frame's own grid bubbles
            // each frame column sits at one of the frame's bubbles: the plan should have that same size there
            const ecols = s.elev.members.filter(m => m.role === 'Column').map(m => {
              const b = s.elev.grids.filter(e => Math.abs(e.pos - m.a[0]) < 2 * f).sort((u, v) => Math.abs(u.pos - m.a[0]) - Math.abs(v.pos - m.a[0]))[0];
              const cg = b && crossAx.n.find(c => c.name.toUpperCase() === b.name.toUpperCase());
              return cg ? { size: m.size, at: cg.at } : null;
            }).filter(Boolean);
            const nc = ecols.filter(ec => planM.some(pm => pm.m.role === 'Column' && pm.m.size === ec.size && pm.a && Math.abs((q.axis === 'X' ? pm.a[0] : pm.a[1]) - q.at) < 2 && Math.abs((q.axis === 'X' ? pm.a[1] : pm.a[0]) - ec.at) < 2)).length;
            return { q, n: n + 2 * nc + (markGr === q && n + nc > 0 ? 1 : 0) };
          }).sort((a, b) => b.n - a.n);
          if (sc[0] && sc[0].n > 0 && (!sc[1] || sc[0].n > sc[1].n)) { gr = sc[0].q; guessed++; claimedLines.add(pairKey + '@' + gr.name); }
        }
      }
      if (!gr && markGr) { gr = markGr; keyed++; }
      const onGrid = pm => !gr ? false : [pm.a, pm.b].filter(Boolean).every(q => Math.abs((gr.axis === 'X' ? q[0] : q[1]) - gr.at) < 2);
      const ms = s.elev.members.filter(m => {
        if (!gr || m.role === 'Brace') return true;
        const hit = planM.find(pm => !pm.used && pm.m.role === m.role && pm.m.size === m.size && onGrid(pm)
          && (m.role === 'Column' || (pm.b && Math.abs(Math.hypot(pm.b[0] - pm.a[0], pm.b[1] - pm.a[1]) - m.lenFt) < 3)));
        if (hit) { hit.used = true; shared++; return false; }
        return true;
      });
      onlyElev += ms.length * s.elev.count;
      if (!ms.length) continue;
      // last resort for a frame with no usable title or bubbles: slide its column spacing along every grid
      // line until the columns land on grid crossings where the plans have columns of the same sizes
      const tryFit = () => {
        const cols = ms.filter(m => m.role === 'Column');
        let bestFit = null;
        if (cols.length >= 2) for (const line of G) {
          const crossG = G.filter(q => q.axis !== line.axis);
          for (const d of [1, -1]) for (const c0 of cols) for (const g0 of crossG) {
            const off = g0.at - d * c0.a[0] / f, at = x => off + d * x / f;
            let hit = 0, sizeHit = 0;
            for (const c of cols) {
              const g1 = crossG.find(q => Math.abs(q.at - at(c.a[0])) < 2);
              if (!g1) continue; hit++;
              if (planM.some(pm => pm.m.role === 'Column' && pm.m.size === c.size && pm.a && Math.abs((line.axis === 'X' ? pm.a[0] : pm.a[1]) - line.at) < 2 && Math.abs((line.axis === 'X' ? pm.a[1] : pm.a[0]) - g1.at) < 2)) sizeHit++;
            }
            const xs = ms.flatMap(m => [m.a[0], m.b[0]]).map(at);
            if (Math.min(...xs) < Math.min(...crossG.map(q => q.at)) - 15 || Math.max(...xs) > Math.max(...crossG.map(q => q.at)) + 15) continue;
            const score = hit + 2 * sizeHit;
            if (hit >= Math.max(2, Math.ceil(cols.length / 2)) && sizeHit >= (cols.length >= 3 ? 1 : 0) && (!bestFit || score > bestFit.score)) bestFit = { score, line, off, d };
          }
        }
        if (bestFit) {
          const gr = bestFit.line; fitted++;
          const L1 = (s.elev.levels || []).find(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name));
          const baseY = baseOf(s, ms);
          const at = x => +(bestFit.off + bestFit.d * x / f).toFixed(2), z = y => +((baseY - y) / f).toFixed(2);
          const pt = x => gr.axis === 'X' ? `(${gr.at}, ${at(x)})` : `(${at(x)}, ${gr.at})`;
          for (const m of ms) {
            const [p, q] = m.a[1] >= m.b[1] ? [m.a, m.b] : [m.b, m.a];
            const src = `${s.sheet} (read, elevation fitted to grid ${gr.name})`;
            if (m.role === 'Column') project.members.push({ source: src, role: 'Column', size: m.size, from: pt(p[0]), to: '', level: String(z(p[1])), toLevel: String(z(q[1])) });
            else project.members.push({ source: src, role: m.role, size: m.size, from: pt(p[0]), to: pt(q[0]), level: String(z(p[1])), toLevel: m.role === 'Brace' ? String(z(q[1])) : undefined });
          }
          return true;
        }
        return false;
      };
      if ((!gr || !(s.elev.grids || []).length) && tryFit()) continue;
      // a frame named for a plan grid line stands on that line: its own grid bubbles say where along it
      if (gr) {
        const cross = (s.elev.grids || []).map(e => ({ e, p: G.find(q => q.axis !== gr.axis && q.name.toUpperCase() === e.name.toUpperCase()) })).filter(o => o.p);
        // the pair of bubbles whose spacing matches the plan's best (a misplaced plan grid can't throw it off)
        let two = null, err = 0.1;
        for (let i = 0; i < cross.length; i++) for (let j = i + 1; j < cross.length; j++) {
          const de = cross[j].e.pos - cross[i].e.pos;
          if (Math.abs(de) < 8 * f) continue;
          const e = Math.abs(Math.abs((cross[j].p.at - cross[i].p.at) / de) * f - 1);
          if (e >= 0.1) continue;
          // every other bubble the pair maps must land on its own grid line too
          const kk = (cross[j].p.at - cross[i].p.at) / de, agree = cross.filter(o => Math.abs(cross[i].p.at + (o.e.pos - cross[i].e.pos) * kk - o.p.at) < 3).length;
          if (!two || agree > two.agree || (agree === two.agree && e < err)) { err = e; two = [cross[i], cross[j]]; two.agree = agree; }
        }
        if (two && two.agree < cross.length - Math.floor(cross.length / 3)) two = null; // the bubbles disagree: don't trust any pair
        if (!two && startAt == null) {
          // a titled frame with no bubbles: start it where the plan's beams of its sizes start on that line
          const sizes = s.elev.members.filter(m => m.role === 'Beam').map(m => m.size);
          const hits = planM.filter(pm => pm.m.role === 'Beam' && sizes.includes(pm.m.size) && pm.a && pm.b && [pm.a, pm.b].every(c => Math.abs((gr.axis === 'X' ? c[0] : c[1]) - gr.at) < 2));
          if (hits.length) startAt = Math.min(...hits.flatMap(h => [h.a, h.b]).map(c => gr.axis === 'X' ? c[1] : c[0]));
        }
        if (!two && startAt != null) { const xs = ms.flatMap(m => [m.a[0], m.b[0]]); two = [{ e: { pos: Math.min(...xs) }, p: { at: startAt } }, { e: { pos: Math.min(...xs) + f }, p: { at: startAt + 1 } }]; }
        if (two) {
          const k = (two[1].p.at - two[0].p.at) / (two[1].e.pos - two[0].e.pos); // feet along the plan per point across the elevation
          if (Math.abs(Math.abs(k) * f - 1) < 0.1) {
            const L1 = (s.elev.levels || []).find(l => /^(LEVEL\s*1|FIRST|1ST|GROUND)\b/.test(l.name));
            const baseY = baseOf(s, ms);
            const at = x => +(two[0].p.at + (x - two[0].e.pos) * k).toFixed(2), z = y => +((baseY - y) / f).toFixed(2);
            const pt = x => gr.axis === 'X' ? `(${gr.at}, ${at(x)})` : `(${at(x)}, ${gr.at})`;
            // a frame that would run out past the grid is mapped wrong: leave it unplaced
            const gal = G.filter(q => q.axis !== gr.axis).map(q => q.at), xsAll = ms.flatMap(m => [m.a[0], m.b[0]]).map(at);
            if (gal.length && (Math.min(...xsAll) < Math.min(...gal) - 15 || Math.max(...xsAll) > Math.max(...gal) + 15)) { if (tryFit()) continue; badMap++; }
            else {
            for (const m of ms) {
              const [p, q] = m.a[1] >= m.b[1] ? [m.a, m.b] : [m.b, m.a];
              const src = `${s.sheet} (read, elevation on grid ${gr.name})`;
              if (m.role === 'Column') project.members.push({ source: src, role: 'Column', size: m.size, from: pt(p[0]), to: '', level: String(z(p[1])), toLevel: String(z(q[1])) });
              else project.members.push({ source: src, role: m.role, size: m.size, from: pt(p[0]), to: pt(q[0]), level: String(z(p[1])), toLevel: m.role === 'Brace' ? String(z(q[1])) : undefined });
            }
            onGridN++;
            continue;
            }
          }
        }
      }
      const minX = Math.min(...ms.flatMap(m => [m.a[0], m.b[0]])), maxY = Math.max(...ms.flatMap(m => [m.a[1], m.b[1]]));
      const n = s.elev.count;
      for (let k = 0; k < n; k++) {
        for (const m of ms) {
          const [p, q] = m.a[1] >= m.b[1] ? [m.a, m.b] : [m.b, m.a]; // p is the lower end
          const xp = r2(x0 + (p[0] - minX) / f), xq = r2(x0 + (q[0] - minX) / f), zp = r2((maxY - p[1]) / f), zq = r2((maxY - q[1]) / f);
          const src = `${s.sheet} (read, elevation${n > 1 ? `, frame ${k + 1} of ${n}` : ''})`;
          if (m.role === 'Column') project.members.push({ source: src, role: 'Column', size: m.size, from: `(${xp}, ${r2(y)})`, to: '', level: String(zp), toLevel: String(zq) });
          else project.members.push({ source: src, role: m.role, size: m.size, from: `(${xp}, ${r2(y)})`, to: `(${xq}, ${r2(y)})`, level: String(zp), toLevel: m.role === 'Brace' ? String(zq) : undefined });
        }
        y += 6;
      }
      const tally = {};
      ms.forEach(m => { tally[m.role] = (tally[m.role] || 0) + 1; });
      review.push(`${s.sheet}: ${Object.entries(tally).map(([r, c]) => `${c} ${r.toLowerCase()}${c > 1 ? 's' : ''}`).join(', ')} read from the frame elevation${n > 1 ? `, counted ${n} times from its "(${n} TOTAL)" note` : ', counted once (no total written on the view)'}. The frames stand beside the building in the model; confirm where they go on the plans.`);
      y += 10;
    }
    // one post drawn on two or three frame elevations (the frames that meet at it) is one post: each frame
    // fixes the post exactly across its own grid line, so take x from a frame on an X line and y from one on a Y line
    {
      const P = q => (q || '').match(/-?[\d.]+/g).map(Number);
      const lineOf = m => { const n = ((m.source || '').match(/elevation (?:fitted to|on) grid ([^)\s]+)/) || [])[1]; return n && G.find(q => q.name.toUpperCase() === n.toUpperCase()); };
      const zz = v => { const lv = project.levels.find(l => l.name === v); return lv ? lv.elev : parseFloat(v); };
      const posts = project.members.filter(m => m.role === 'Column' && /^(HSS|PIPE|TS)/i.test(m.size || '') && (m.post || /elevation (fitted to|on) grid/.test(m.source || '')));
      const done = new Set();
      for (const m of posts) {
        if (done.has(m)) continue;
        const [x, y] = P(m.from), z0 = zz(m.level), z1 = zz(m.toLevel);
        const grp = posts.filter(o => !done.has(o) && o.size === m.size && (() => { const [u, v] = P(o.from); return Math.hypot(u - x, v - y) < 4.5; })()
          && Math.min(z1, zz(o.toLevel)) - Math.max(z0, zz(o.level)) > 2);
        if (grp.length < 2) continue;
        grp.forEach(o => done.add(o));
        // a post called on a plan already sits on its grid crossing: it keeps its place and takes the frames' height
        const planPost = grp.find(o => o.post);
        const xs = grp.filter(o => (lineOf(o) || {}).axis === 'X').map(o => P(o.from)[0]), ys = grp.filter(o => (lineOf(o) || {}).axis === 'Y').map(o => P(o.from)[1]);
        const av = a => a.reduce((p, q) => p + q, 0) / a.length;
        const nx = +(xs.length ? av(xs) : av(grp.map(o => P(o.from)[0]))).toFixed(2), ny = +(ys.length ? av(ys) : av(grp.map(o => P(o.from)[1]))).toFixed(2);
        // the post starts where every frame shows it (a hanger or a low strut drawn below one frame isn't the post's base)
        const lo = grp.map(o => ({ o, z: zz(o.level) })).sort((p, q) => q.z - p.z)[0].o, hi = grp.map(o => ({ o, z: zz(o.toLevel) })).sort((p, q) => q.z - p.z)[0].o;
        const keep = planPost || grp[0];
        keep.from = planPost ? planPost.from : `(${nx}, ${ny})`; keep.level = lo.level; keep.toLevel = hi.toLevel;
        keep.source = keep.source + `; also on ${grp.length - 1} other ${planPost ? 'sheet' : 'frame elevation'}${grp.length > 2 ? 's' : ''}, counted once`;
        grp.filter(o => o !== keep).forEach(o => { const i = project.members.indexOf(o); if (i >= 0) project.members.splice(i, 1); });
      }
    }
    project.info.fromElevations = onlyElev;
    if (keyed) review.push(`${keyed} frame elevations whose titles name no grid line were placed where the plans key them (their reference bubble beside the frame), standing on the floor of the lowest plan that keys them.`);
    if (fitted) review.push(`${fitted} frame elevations had no usable grid bubbles, so they were placed where their column spacing lands on grid crossings that have the same column sizes on the plans; check them.`);
    if (badMap) review.push(`${badMap} frame elevations would run out past the grid when lined up by their bubbles, so they were left beside the building; place them by hand.`);
    if (onGridN) review.push(`${onGridN} frame elevations are placed on their own grid lines, lined up by the grid bubbles drawn on them${guessed ? `; for ${guessed} whose title names no grid line, the line is the one whose plan beams match the frame's beams (check these)` : ''}.`);
    review.push(`${onlyElev} members come only from frame elevations${shared ? `; ${shared} more were already on the plans along the same grid and are counted once, from the plan` : ''}.`);
  }

  function addFootings(project, sheets, place, review) {
    const sched = {};
    sheets.forEach(s => Object.assign(sched, s.schedule || {}));
    let any = false, cont = {};
    const sizedByMark = {}, master = {};
    sheets.filter(x => x.schedSheet).forEach(x => Object.assign(master, x.schedule));
    for (const s of sheets) {
      if (!s.footings || !s.footings.length) continue;
      const pl = place(s);
      if (!pl) continue;
      for (const f of s.footings) {
        let row = master[f.mark] || f.row || sched[f.mark];
        // no schedule row, but the mark gives its size in inches (F156 = a 13'-0" square footing)
        const sq = !row && (f.mark.match(/^F(\d{2,3})[A-Z]?$/) || [])[1];
        if (sq && +sq >= 30 && +sq <= 300) { row = { L: +sq / 12, W: +sq / 12, D: 0, bars: '' }; sizedByMark[f.mark] = (sizedByMark[f.mark] || 0) + 1; }
        if (!row) { if (!(s.contRuns || []).some(c => c.mark === f.mark)) review.push(`${s.sheet || s.title}: footing tag ${f.mark} has no schedule row that could be read.`); continue; }
        if (row.cont) { if (!(s.contRuns || []).some(c => c.mark === f.mark)) cont[f.mark] = (cont[f.mark] || 0) + 1; continue; }
        if (!row.D) review.push(`${f.mark}: no thickness read from the schedule; 1'-0" is assumed.`);
        any = true;
        const q = pl(f.at);
        project.footings.push({ source: `${s.sheet || s.title} (read, ${f.how === 'outline' ? 'drawn outline' : 'tag'})`, mark: f.mark, L: +(row.L || row.W).toFixed(3), W: +(row.W || row.L).toFixed(3), D: +(row.D || 1).toFixed(3), top: 'T/FTG', bars: row.bars || '', at: `(${q[0]}, ${q[1]})` });
      }
    }
    // traced continuous footings: one row per wall run, in the run's direction
    if (Object.keys(sizedByMark).length) review.push(`Footings with no schedule row read are sized from their marks, in inches (F156 = 13'-0" square): ${Object.entries(sizedByMark).map(([k, v]) => `${v} ${k}`).join(', ')}. Their thickness and bars come from the schedule, which wasn't read, so 1'-0" thick is assumed; check them.`);
    for (const s of sheets) {
      const pl = (s.contRuns || []).length ? place(s) : null;
      if (!pl) continue;
      for (const c of s.contRuns) {
        // the schedule sheet's row is the real one: a trace made at another width followed the wrong lines
        const mr = master[c.mark];
        if (mr && mr.W && c.row.W && Math.abs(mr.W - c.row.W) > 0.25) { cont[c.mark] = (cont[c.mark] || 0) + c.tags; continue; }
        if (mr) c.row = Object.assign({}, c.row, { D: mr.D || c.row.D, bars: mr.bars || c.row.bars });
        let lf = 0;
        for (const r of c.runs) {
          const len = (r.b - r.a) / s.ptPerFt, mid = (r.a + r.b) / 2;
          const q = pl(r.o === 'H' ? [mid, r.c] : [r.c, mid]);
          // a traced run outside the building's grid is a walk, curb or site wall drawn with the same spacing
          const gx = project.grids.filter(g => g.axis === 'X').map(g => g.at), gy = project.grids.filter(g => g.axis === 'Y').map(g => g.at);
          if (gx.length >= 2 && gy.length >= 2 && (q[0] < Math.min(...gx) - 5 || q[0] > Math.max(...gx) + 5 || q[1] < Math.min(...gy) - 5 || q[1] > Math.max(...gy) + 5)) { c.outside = (c.outside || 0) + len; continue; }
          lf += len; any = true;
          project.footings.push({ source: `${s.sheet || s.title} (read, traced wall footing)`, mark: c.mark, L: +(r.o === 'H' ? len : c.row.W).toFixed(3), W: +(r.o === 'H' ? c.row.W : len).toFixed(3), D: +(c.row.D || 1).toFixed(3), top: 'T/FTG', bars: c.row.bars || '', at: `(${q[0]}, ${q[1]})` });
        }
        if (c.row.fromLines) review.push(`${c.mark}: no schedule row could be read, so its width is taken as ${(c.row.W * 12).toFixed(0)}" from the footing lines drawn that far apart at its tags. Check the schedule for its thickness and bars.`);
        review.push(`${c.mark} (${(c.row.W * 12).toFixed(0)}" wide continuous footing): traced ${lf.toFixed(0)} LF in ${c.runs.length} runs from its ${c.tags} tags on ${s.sheet || s.title}${c.row.D ? '' : `; no thickness in the schedule, so 1'-0" is assumed`}. Check the runs against the plan.${c.outside ? ` Another ${c.outside.toFixed(0)} LF traced outside the grid lines was left out (site walks or walls drawn the same width).` : ''}`);
      }
    }
    // schedule marks with no tag on any plan
    const tagged = new Set(sheets.flatMap(s => (s.footings || []).map(f => f.mark)));
    Object.keys(sched).filter(m => !tagged.has(m)).forEach(m => review.push(`${m} is in the footing schedule but no ${m} tag was found on a plan. Either it is used on another sheet or a detail, or the plan is missing its tags.`));
    Object.entries(cont).forEach(([m, n]) => review.push(`${m} (${sched[m].W ? (sched[m].W * 12).toFixed(0) + '" wide ' : ''}continuous footing) is tagged ${n} times; its length isn't traced yet, so measure it with Length on the Measure tab.`));
    if (any && !project.levels.some(l => l.name === 'T/FTG')) project.levels.unshift({ name: 'T/FTG', elev: Math.min(...project.levels.map(l => l.elev)) - 1.5 });
    // a footing tagged twice on one plan (tag and a keyed note) counts once
    const seen = new Set();
    project.footings = project.footings.filter(f => { const k = f.mark + f.at; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  function buildLoose(sheets, opts, review) {
    const members = [];
    const levels = [{ name: 'LEVEL 1', elev: 0 }, { name: 'ROOF', elev: opts.storyHeight || 13 }];
    for (const s of sheets) {
      const f = s.ptPerFt, fmt = ([x, y]) => `(${+(x / f).toFixed(2)}, ${+(-y / f).toFixed(2)})`;
      const lv = s.level === 'ROOF' ? 'ROOF' : 'LEVEL 1';
      for (const m of s.members) {
        if (m.role === 'Column') members.push({ source: `${s.sheet || s.title} (read)`, role: 'Column', size: m.size, from: fmt(m.at), to: '', level: 'LEVEL 1', toLevel: 'ROOF' });
        else members.push({ source: `${s.sheet || s.title} (read)`, role: 'Beam', size: m.size, from: fmt(m.from), to: fmt(m.to), level: lv });
      }
      s.issues.forEach(i => review.push(`${s.sheet || s.title}: ${i}`));
    }
    const project = { info: { name: opts.name || 'Read from drawings', location: '', drawings: '' }, grids: [], levels, members, runs: [], sections: [], sectionMembers: [], footings: [], piers: [], strips: [], walls: [], slabs: [], settings: {}, rates: {}, resolutions: {} };
    placeElevations(project, sheets, review);
    addFootings(project, sheets, s => s.ptPerFt ? ([x, y]) => [+(x / s.ptPerFt).toFixed(2), +(-y / s.ptPerFt).toFixed(2)] : null, review);
    return { project, review };
  }

  // Text from OCR of a sheet image (Tesseract.js, run on the person's own
  // computer, for sheets saved with no text at all). Words on one line that sit
  // close together become one text, in page points like pdf.js text.
  function textsFromOcr(data, dpi, minConf) {
    const k = 72 / dpi, out = [];
    for (const line of data.lines || []) {
      const words = (line.words || []).filter(w => w.text.trim() && w.confidence >= (minConf || 40)).sort((a, b) => a.bbox.x0 - b.bbox.x0);
      let cur = null;
      const flush = () => { if (cur) { const h = cur.y1 - cur.y0; out.push({ str: cur.str, size: h, x0: cur.x0, x1: cur.x1, y0: cur.y0, y1: cur.y1, ox: cur.x0, oy: cur.y1, dx: 1, dy: 0, ux: 0, uy: -1, len: cur.x1 - cur.x0, ocr: true, conf: Math.round(cur.c / cur.n) }); } cur = null; };
      for (const w of words) {
        const b = { x0: w.bbox.x0 * k, x1: w.bbox.x1 * k, y0: w.bbox.y0 * k, y1: w.bbox.y1 * k };
        const h = b.y1 - b.y0;
        if (cur && b.x0 - cur.x1 < Math.max(h, cur.y1 - cur.y0) * 1.2) { cur.str += ' ' + w.text; cur.x1 = b.x1; cur.y0 = Math.min(cur.y0, b.y0); cur.y1 = Math.max(cur.y1, b.y1); cur.c += w.confidence; cur.n++; }
        else { flush(); cur = Object.assign(b, { str: w.text, c: w.confidence, n: 1 }); }
      }
      flush();
    }
    return out;
  }
  // OCR of the page image turned 90 degrees clockwise reads lettering that runs up the sheet.
  // Map those texts back to the page; keep only confident ones, since that pass also sees ordinary text sideways.
  function textsFromOcrRotated(data, dpi, pageH) {
    return textsFromOcr(data, dpi, 70).filter(t => /[A-Z0-9].*[A-Z0-9]/i.test(t.str)).map(t => {
      const x0 = t.y0, x1 = t.y1, y0 = pageH - t.x1, y1 = pageH - t.x0;
      return Object.assign({}, t, { x0, x1, y0, y1, ox: x0, oy: y1, dx: 0, dy: -1, ux: -1, uy: 0, len: y1 - y0, vertical: true });
    });
  }

  // ---- continuous wall footings: the pair of lines one footing width apart, starting at its tags ----
  function traceContinuous(g, ptPerFt, W, tagPts) {
    const H = [], V = [], s = g.segs, w = W * ptPerFt;
    for (let i = 0; i < s.length; i += 4) {
      const x1 = s[i], y1 = s[i + 1], x2 = s[i + 2], y2 = s[i + 3], L = Math.hypot(x2 - x1, y2 - y1);
      if (L < 1) continue;
      if (Math.abs(y2 - y1) < 0.3) H.push({ a: Math.min(x1, x2), b: Math.max(x1, x2), c: (y1 + y2) / 2 });
      else if (Math.abs(x2 - x1) < 0.3) V.push({ a: Math.min(y1, y2), b: Math.max(y1, y2), c: (x1 + x2) / 2 });
    }
    const gap = 0.6 * ptPerFt, minL = 2 * ptPerFt;
    const lines = arr => {
      arr.sort((p, q) => p.c - q.c || p.a - q.a);
      const out = [];
      for (const d of arr) {
        let l = null;
        for (let k = out.length - 1; k >= 0 && out[k].c > d.c - 0.5; k--) if (Math.abs(out[k].c - d.c) < 0.4 && d.a <= out[k].b + gap && d.b >= out[k].a - gap) { l = out[k]; break; }
        if (l) { l.a = Math.min(l.a, d.a); l.b = Math.max(l.b, d.b); } else out.push(Object.assign({}, d));
      }
      return out.filter(l => l.b - l.a > minL);
    };
    const runs = [];
    for (const [o, arr] of [['H', H], ['V', V]]) {
      const ls = lines(arr);
      for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length && ls[j].c - ls[i].c <= w + 1.5; j++) {
        const A = ls[i], B = ls[j];
        if (Math.abs(B.c - A.c - w) > 1.5) continue;
        const a = Math.max(A.a, B.a), b = Math.min(A.b, B.b);
        if (b - a > minL) runs.push({ o, c: (A.c + B.c) / 2, a, b });
      }
    }
    // the runs a tag points at, then the runs that join them at corners and ends
    const near = (r, x, y, d) => r.o === 'H' ? Math.abs(y - r.c) < d && x > r.a - d && x < r.b + d : Math.abs(x - r.c) < d && y > r.a - d && y < r.b + d;
    const ends = r => r.o === 'H' ? [[r.a, r.c], [r.b, r.c]] : [[r.c, r.a], [r.c, r.b]];
    const pick = new Set(runs.filter(r => tagPts.some(([x, y]) => near(r, x, y, 4 * ptPerFt))));
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of runs) {
        if (pick.has(r)) continue;
        const touch = [...pick].some(q => ends(r).some(([x, y]) => near(q, x, y, w + ptPerFt)) || ends(q).some(([x, y]) => near(r, x, y, w + ptPerFt)));
        if (touch) { pick.add(r); grew = true; }
      }
    }
    // one run per wall: overlapping pieces on one line join
    const merged = [];
    for (const r of [...pick].sort((p, q) => (p.o > q.o ? 1 : p.o < q.o ? -1 : 0) || p.c - q.c || p.a - q.a)) {
      const m = merged.find(q => q.o === r.o && Math.abs(q.c - r.c) < 2 && r.a <= q.b + 1 && r.b >= q.a - 1);
      if (m) { m.a = Math.min(m.a, r.a); m.b = Math.max(m.b, r.b); } else merged.push(Object.assign({}, r));
    }
    return merged;
  }

  // a size the drawings leave to someone else, typed by the user: adds the item it belongs to
  function applyMissing(project, id, vals) {
    const m = ((project.info || {}).missing || []).find(q => q.id === id); if (!m) return false;
    if (id === 'pit') { const L = +vals.L, W = +vals.W; if (!(L > 0 && W > 0)) return false; const f2 = v => v.toFixed(2), P = m.pit;
      project.footings = project.footings.filter(f => f.mark !== 'PIT'); project.walls = (project.walls || []).filter(w => w.mark !== 'PIT WALL');
      project.footings.push({ source: 'Elevator pit (size typed by user, pit section)', mark: 'PIT', L, W, D: +P.slab.toFixed(3), top: m.bottom, bars: '', at: `(${f2(m.x)}, ${f2(m.y)})` });
      const X1 = m.x - L / 2, X2 = m.x + L / 2, Y1 = m.y - W / 2, Y2 = m.y + W / 2;
      project.walls.push({ source: 'Elevator pit walls (size typed by user, pit section)', mark: 'PIT WALL', t: P.wall, bottom: m.bottom, top: m.top, path: `@Y:${f2(Y1)}/@X:${f2(X1)}-@X:${f2(X2)}; @Y:${f2(Y2)}/@X:${f2(X1)}-@X:${f2(X2)}; @X:${f2(X1)}/@Y:${f2(Y1)}-@Y:${f2(Y2)}; @X:${f2(X2)}/@Y:${f2(Y1)}-@Y:${f2(Y2)}`, align: 'center' });
      m.value = { L, W }; return true; }
    return false;
  }
  return { applyMissing, sheetInfo, grids, members, calloutSize, readSheet, buildProject, textsFromOcr, textsFromOcrRotated, traceContinuous, LEVEL_ORDER, _dbg: { footings, corridor, followLeader: (t, s) => followLeader(t, s, endpointIndex(s)), nearestLine, ends } };
});
