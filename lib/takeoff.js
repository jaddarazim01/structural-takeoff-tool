/*
 * Structural takeoff engine.
 *
 * Reads a drawing set entered as tables (each row tagged with the sheet or
 * view it came from), builds one 3D model of the structure, and counts from
 * the model, so a member drawn on a plan and again in a section is counted
 * once, a typical section is repeated at every grid it applies to, and
 * members that have nothing to sit on are flagged.
 *
 * Units: feet for coordinates and lengths, inches for section sizes, pounds.
 * Works in the browser (window.Takeoff, needs window.Shapes) and in Node.
 */
(function (root, factory) {
  const Shapes = typeof module === 'object' && module.exports ? require('./shapes.js') : root.Shapes;
  const api = factory(Shapes);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Takeoff = api;
})(typeof self !== 'undefined' ? self : this, function (Shapes) {
  'use strict';

  const TOL = 0.25; // ft, two points closer than this are the same point
  const r2 = x => Math.round(x * 100) / 100;
  const r1 = x => Math.round(x * 10) / 10;

  const DEFAULT_SETTINGS = {
    footingCover: 3, pierCover: 1.5, slabCover: 2, // in
    lapDb: 40, stockLength: 40, rebarWaste: 5, // bar diameters, ft, %
    concreteWaste: 5, deckWaste: 5, vaporLap: 10, wwfLap: 10, // %
    connectionAllowance: 7.5, // % of member weight for plates, clips and misc
    basePlate: 'PL3/4X14X14', anchorRodsPerColumn: 4,
    gussetWeldPerEnd: 36, braceWeldPerEnd: 32, // in of fillet weld
    joistSeatWeldPerEnd: 2, // in (SJI K-series: two 1/8" fillets 1" long)
  };

  const ROLE_CLASS = { Column: 'column', Post: 'column', Girder: 'beam', Beam: 'beam', 'Edge beam': 'beam', Lintel: 'beam', Girt: 'beam', Purlin: 'beam', Joist: 'joist', 'Joist girder': 'beam', Brace: 'brace' };
  const roleClass = role => ROLE_CLASS[role] || 'beam';

  // ---------- grids and points ----------
  function gridIndex(project) {
    const byName = {}, X = [], Y = [];
    (project.grids || []).forEach(g => {
      const name = String(g.name).trim().toUpperCase();
      const axis = String(g.axis).toUpperCase() === 'Y' ? 'Y' : 'X';
      const at = Shapes.ftIn(g.at);
      byName[name] = { name, axis, at };
      (axis === 'X' ? X : Y).push(byName[name]);
    });
    X.sort((a, b) => a.at - b.at); Y.sort((a, b) => a.at - b.at);
    const levels = {};
    (project.levels || []).forEach(l => { levels[String(l.name).trim().toUpperCase()] = Shapes.ftIn(l.elev); });
    return { byName, X, Y, levels };
  }

  function gridRange(G, a, b) {
    const ga = G.byName[a], gb = G.byName[b];
    if (!ga || !gb || ga.axis !== gb.axis) throw new Error(`Grid range ${a}-${b} is not on one axis`);
    const list = ga.axis === 'X' ? G.X : G.Y;
    const i = list.indexOf(ga), j = list.indexOf(gb);
    return list.slice(Math.min(i, j), Math.max(i, j) + 1);
  }
  // "B-C" or "3" -> list of grids
  function gridSpec(G, s) {
    s = s.trim().toUpperCase();
    // a measured line off the grid: @X:12.5 (an X-axis line at 12.5 ft) or a range @Y:3-@Y:20
    const vr = s.match(/^@([XY]):(-?[\d.]+)\s*-\s*@([XY]):(-?[\d.]+)$/), v1 = s.match(/^@([XY]):(-?[\d.]+)$/);
    if (vr) return [{ name: `${vr[1]}${vr[2]}`, axis: vr[1], at: +vr[2] }, { name: `${vr[3]}${vr[4]}`, axis: vr[3], at: +vr[4] }].sort((a, b) => a.at - b.at);
    if (v1) return [{ name: `${v1[1]}${v1[2]}`, axis: v1[1], at: +v1[2] }];
    const m = s.match(/^([A-Z0-9.']+)\s*-\s*([A-Z0-9.']+)$/);
    if (m && G.byName[m[1]] && G.byName[m[2]]) return gridRange(G, m[1], m[2]);
    if (!G.byName[s]) throw new Error(`Unknown grid "${s}"`);
    return [G.byName[s]];
  }
  // "A/1-5, D/2" -> [{x,y,label}]
  function points(G, spec) {
    const out = [];
    String(spec || '').split(/;|,(?![^()]*\))/).map(s => s.trim()).filter(Boolean).forEach(part => {
      const m = part.match(/^\(?\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)?$/);
      if (m) { out.push({ x: +m[1], y: +m[2], label: `(${m[1]}, ${m[2]})` }); return; }
      const [p, q] = part.split('/');
      if (q === undefined) throw new Error(`Point "${part}" needs two grids, like A/1`);
      const A = gridSpec(G, p), B = gridSpec(G, q);
      A.forEach(a => B.forEach(b => {
        if (a.axis === b.axis) throw new Error(`Point "${part}" uses two grids on the same axis`);
        const gx = a.axis === 'X' ? a : b, gy = a.axis === 'Y' ? a : b;
        out.push({ x: gx.at, y: gy.at, label: `${gy.name}/${gx.name}` });
      }));
    });
    return out;
  }
  function point(G, spec) {
    const p = points(G, spec);
    if (p.length !== 1) throw new Error(`"${spec}" should be one point`);
    return p[0];
  }
  // "A/1-5" -> one straight segment along grid A from 1 to 5
  function segments(G, spec) {
    return String(spec || '').split(/;|,(?![^()]*\))/).map(s => s.trim()).filter(Boolean).map(part => {
      const [p, q] = part.split('/');
      const A = gridSpec(G, p), B = gridSpec(G, q);
      let line, run;
      if (A.length === 1 && B.length > 1) { line = A[0]; run = B; } else if (B.length === 1 && A.length > 1) { line = B[0]; run = A; } else throw new Error(`Segment "${part}" should be a grid line and a range, like A/1-5`);
      if (line.axis === run[0].axis) throw new Error(`Segment "${part}" runs along its own axis`);
      const lo = run[0].at, hi = run[run.length - 1].at;
      return line.axis === 'Y'
        ? { label: part, x1: lo, y1: line.at, x2: hi, y2: line.at, along: 'X', lineAt: line.at }
        : { label: part, x1: line.at, y1: lo, x2: line.at, y2: hi, along: 'Y', lineAt: line.at };
    });
  }
  // "1-5/A-D" -> rectangle
  function bay(G, spec) {
    const [p, q] = String(spec).split('/');
    const A = gridSpec(G, p), B = gridSpec(G, q);
    const xs = (A[0].axis === 'X' ? A : B).map(g => g.at), ys = (A[0].axis === 'Y' ? A : B).map(g => g.at);
    if (A[0].axis === B[0].axis) throw new Error(`Bay "${spec}" needs one range on each axis`);
    return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys), label: spec };
  }
  function level(G, name, what) {
    const k = String(name || '').trim().toUpperCase();
    if (k === '') throw new Error(`${what}: level is missing`);
    if (k in G.levels) return G.levels[k];
    const v = Shapes.ftIn(k);
    if (isFinite(v)) return v;
    throw new Error(`${what}: unknown level "${name}"`);
  }

  // "L2, L3, L4" -> one entry per level, so a typical floor plan is entered once
  function levelList(G, name, what) {
    const names = String(name || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);
    if (!names.length) level(G, '', what);
    return names.map(n => ({ name: n, z: level(G, n, what) }));
  }

  // ---------- parsing schedule strings ----------
  // "9-#6 EW", "#5@12 EW", "#4 @ 18 EW", "4-#6", "#3@12"
  // Rebar callouts as drawn: "#5@12 EW", "#5 @ 8" O/C EA WAY", "#4 @ 14" O.C., EW", "(6) #5 EA WAY",
  // "6-#5 CONT", "6 #8", "(8)#7 VERTICAL DOWELS", "#4 TIES @ 10" O.C.", "#4@12 EW T&B", "#5@12 EF"
  function parseBars(s) {
    s = Shapes.fracText(String(s || '')).toUpperCase().replace(/\s+/g, ' ').trim();
    if (!s) return null;
    const each = /\b(?:EW|E\.W\.?|EA\.? ?WAY|EACH WAY|BOTH WAYS)\b/.test(s), tb = /\b(?:T&B|T ?& ?B|TOP (?:&|AND) BOT(?:TOM|T)?\.?|T\/B)(?![A-Z])/.test(s) || /T&B/.test(s);
    const faces = /\b(?:EF|E\.F\.?|EA\.? FACE|EACH FACE)\b/.test(s) ? 2 : 1, cont = /\bCONT/.test(s);
    let m = s.match(/^\(?\s*(\d+)\s*\)?\s*-?\s*(?:NO\.?\s*)?#?\s*(\d{1,2})\b(?!\s*@)/);
    if (m && /#|NO/.test(s.slice(0, m[0].length + 1))) return { count: +m[1], size: '#' + m[2], each, cont, tb, faces };
    m = s.match(/^(?:NO\.?\s*#?|#)\s*(\d{1,2})\b[^@]*@\s*(\d+(?:\.\d+)?)\s*(?:"|IN\.?)?/);
    if (m) return { spacing: +m[2], size: '#' + m[1], each, tb, faces };
    return { error: `Can't read "${s}"` };
  }
  // WWF weight, lb per 100 SF (WRI common styles)
  const WWF = { '6X6-W1.4XW1.4': 21, '6X6-W2.1XW2.1': 29, '6X6-W2.9XW2.9': 42, '6X6-W4.0XW4.0': 58, '4X4-W1.4XW1.4': 31, '4X4-W2.9XW2.9': 62 };

  // bars needed to cover a run at a spacing: first and last bar at cover
  const barCount = (runFt, spacingIn, coverIn) => Math.max(1, Math.floor((runFt * 12 - 2 * coverIn) / spacingIn) + 1);
  // total bar length including lap splices when a run is longer than stock
  function withLaps(lenFt, dia, s) {
    const lap = s.lapDb * dia / 12;
    if (lenFt <= s.stockLength) return { length: lenFt, laps: 0 };
    const pieces = Math.ceil((lenFt - lap) / (s.stockLength - lap));
    return { length: lenFt + (pieces - 1) * lap, laps: pieces - 1 };
  }

  // ---------- members ----------
  const near = (a, b) => Math.abs(a - b) <= TOL;
  const samePt = (p, q) => near(p.x, q.x) && near(p.y, q.y) && near(p.z, q.z);
  function onSegment(p, a, b) {
    const L = dist(a, b); if (L < TOL) return samePt(p, a);
    const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y) + (p.z - a.z) * (b.z - a.z)) / (L * L);
    if (t < -TOL / L || t > 1 + TOL / L) return false;
    const q = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) };
    return dist(p, q) <= TOL;
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const keyPt = p => `${Math.round(p.x / TOL)},${Math.round(p.y / TOL)},${Math.round(p.z / TOL)}`;
  function memberKey(cls, a, b) {
    const ka = keyPt(a), kb = keyPt(b);
    return cls + ':' + (ka < kb ? ka + '|' + kb : kb + '|' + ka);
  }

  // Source priority: plans and schedules beat sections when sizes disagree
  const SRC_RANK = { plan: 0, run: 1, section: 2 };

  function collectCandidates(project, G, flags) {
    const cands = [];
    const add = (c) => cands.push(c);
    const rowErr = (where, e) => flags.push({ sev: 'high', kind: 'Input', text: `${where}: ${e.message}` });

    (project.members || []).forEach((row, i) => {
      const where = `${row.source || 'Framing'} row ${i + 1} (${row.size || '?'})`;
      try {
        const role = row.role || 'Beam';
        const cls = roleClass(role);
        if (cls === 'column') {
          points(G, row.from).forEach(p => add({
            role, size: row.size, a: { x: p.x, y: p.y, z: level(G, row.level, where) }, b: { x: p.x, y: p.y, z: level(G, row.toLevel, where) },
            src: row.source || '', kind: 'plan', studs: +row.studs || 0, label: p.label,
          }));
        } else {
          const a = point(G, row.from), b = point(G, row.to);
          const lv = levelList(G, row.level, where);
          lv.forEach(L => {
            const za = L.z, zb = row.toLevel && lv.length === 1 ? level(G, row.toLevel, where) : za;
            add({ role, size: row.size, a: { x: a.x, y: a.y, z: za }, b: { x: b.x, y: b.y, z: zb }, src: row.source || '', kind: 'plan', studs: +row.studs || 0, label: `${a.label} to ${b.label}`, lbOverride: +row.lbPerFt || 0, conn: String(row.conn || '').toUpperCase() });
          });
        }
      } catch (e) { rowErr(where, e); }
    });

    // Infill runs: members spanning a bay at a spacing, edges excluded
    (project.runs || []).forEach((row, i) => {
      const where = `${row.source || 'Run'} row ${i + 1} (${row.size || '?'} @ ${row.spacing})`;
      try {
        const B = bay(G, row.bay), s = +row.spacing;
        if (!(s > 0)) throw new Error('spacing must be more than 0');
        const spanX = String(row.span || 'X').toUpperCase() !== 'Y';
        const across = spanX ? [B.y1, B.y2] : [B.x1, B.x2];
        const n = Math.round((across[1] - across[0]) / s);
        if (Math.abs(n * s - (across[1] - across[0])) > TOL) flags.push({ sev: 'medium', kind: 'Layout', text: `${where}: ${r2(across[1] - across[0])} ft does not divide evenly at ${s} ft; last space is ${r2((across[1] - across[0]) - (n - 1) * s)} ft.` });
        const count = Math.abs(n * s - (across[1] - across[0])) > TOL ? Math.floor((across[1] - across[0]) / s) : n - 1;
        levelList(G, row.level, where).forEach(({ z }) => { for (let k = 1; k <= count; k++) {
          const c = across[0] + k * s;
          const a = spanX ? { x: B.x1, y: c, z } : { x: c, y: B.y1, z };
          const b = spanX ? { x: B.x2, y: c, z } : { x: c, y: B.y2, z };
          add({ role: row.role || 'Joist', size: row.size, a, b, src: row.source || '', kind: 'run', studs: +row.studs || 0, label: `${row.bay} @ ${s} ft`, runId: i, lbOverride: +row.lbPerFt || 0 });
        } });
      } catch (e) { rowErr(where, e); }
    });

    // Typical sections repeated at every grid they apply to
    const secRows = project.sectionMembers || [];
    (project.sections || []).forEach(sec => {
      let cuts;
      try { cuts = String(sec.at || '').split(/[,;]/).map(s => s.trim()).filter(Boolean).flatMap(s => gridSpec(G, s)); } catch (e) { rowErr(`Section ${sec.id}`, e); return; }
      secRows.filter(r => String(r.section).trim() === String(sec.id).trim()).forEach((row, i) => {
        const where = `Section ${sec.id} row ${i + 1} (${row.size || '?'})`;
        cuts.forEach(cut => {
          try {
            const pt = name => {
              const g = G.byName[String(name).trim().toUpperCase()];
              if (!g) throw new Error(`unknown grid "${name}"`);
              if (g.axis === cut.axis) throw new Error(`grid ${g.name} is parallel to the cut at ${cut.name}`);
              return cut.axis === 'X' ? { x: cut.at, y: g.at, label: `${g.name}/${cut.name}` } : { x: g.at, y: cut.at, label: `${cut.name}/${g.name}` };
            };
            const a = pt(row.from), b = pt(row.to || row.from);
            const lv = levelList(G, row.level, where);
            lv.forEach(L => add({ role: row.role || 'Beam', size: row.size, a: { x: a.x, y: a.y, z: L.z }, b: { x: b.x, y: b.y, z: row.toLevel && lv.length === 1 ? level(G, row.toLevel, where) : L.z }, src: sec.id, kind: 'section', studs: 0, label: a.label === b.label ? a.label : `${a.label} to ${b.label}`, conn: String(row.conn || '').toUpperCase() }));
          } catch (e) { rowErr(where, e); }
        });
      });
    });
    return cands;
  }

  function buildMembers(project, G, flags) {
    const cands = collectCandidates(project, G, flags);
    const res = project.resolutions || {};
    const byKey = new Map();
    const list = [];
    cands.forEach(c => {
      if (dist(c.a, c.b) < TOL) { flags.push({ sev: 'medium', kind: 'Input', text: `${c.src}: ${c.size} at ${c.label} has zero length.` }); return; }
      const cls = roleClass(c.role);
      const key = memberKey(cls, c.a, c.b);
      const ex = byKey.get(key);
      const source = { src: c.src, kind: c.kind, size: Shapes.normalize(c.size) };
      if (ex) {
        ex.seen.push(source);
        if (c.studs && !ex.studs) ex.studs = c.studs;
        if (c.conn === 'MOMENT') ex.conn = 'MOMENT';
        return;
      }
      // Collinear and inside an existing member of the same class: same steel drawn twice
      const host = list.find(m => m.cls === cls && onSegment(c.a, m.a, m.b) && onSegment(c.b, m.a, m.b));
      if (host) { host.seen.push(Object.assign(source, { partial: true })); if (c.conn === 'MOMENT') host.conn = 'MOMENT'; return; }
      const m = { key, cls, role: c.role, a: c.a, b: c.b, label: c.label, studs: c.studs, lbOverride: c.lbOverride, conn: c.conn, seen: [source] };
      byKey.set(key, m); list.push(m);
    });
    // Members that contain an earlier, shorter member (drawn as one piece on a plan)
    list.forEach(m => {
      list.forEach(o => {
        if (o === m || o.absorbed || m.absorbed || o.cls !== m.cls) return;
        if (onSegment(o.a, m.a, m.b) && onSegment(o.b, m.a, m.b) && dist(o.a, o.b) < dist(m.a, m.b) - TOL) {
          o.absorbed = true; m.seen.push(...o.seen.map(s => Object.assign({}, s, { partial: true }))); if (o.conn === 'MOMENT') m.conn = 'MOMENT';
        }
      });
    });
    const members = list.filter(m => !m.absorbed);

    members.forEach(m => {
      const sizes = [...new Set(m.seen.map(s => s.size))];
      const ranked = m.seen.slice().sort((p, q) => SRC_RANK[p.kind] - SRC_RANK[q.kind]);
      m.sources = [...new Set(m.seen.map(s => s.src))];
      m.conflict = sizes.length > 1 ? sizes : null;
      m.size = res[m.key] && sizes.includes(res[m.key]) ? res[m.key] : ranked[0].size;
      // a conflict the drawings settle themselves: a frame elevation (it draws every frame member) agreeing with one
      // plan's size, an enlarged plan over the small-scale plan it enlarges, or one size shown on two sheets against
      // a single other callout. It is counted that way with a note, not left as an item to review.
      if (m.conflict && !res[m.key]) {
        const sheet = x => (x.src || '').replace(/\s*\((read|elevation).*$/i, '').trim(), by = {};
        m.seen.forEach(x => (by[x.size] = by[x.size] || new Set()).add(sheet(x)));
        const isEl = x => /ELEVATION/i.test(x.src || ''), isEnl = x => /ENLARGED/i.test(x.src || '');
        let pick = null, why = '';
        const el = sizes.filter(z => m.seen.some(x => x.size === z && isEl(x)) && m.seen.some(x => x.size === z && !isEl(x)));
        if (el.length === 1) { pick = el[0]; why = 'the frame elevation and a plan agree'; }
        const enl = sizes.filter(z => m.seen.some(x => x.size === z && isEnl(x)));
        if (!pick && enl.length === 1 && m.seen.some(x => !isEnl(x))) { pick = enl[0]; why = 'the enlarged plan shows it at a larger scale'; }
        const two = sizes.filter(z => by[z].size >= 2);
        if (!pick && two.length === 1 && sizes.every(z => z === two[0] || by[z].size === 1)) { pick = two[0]; why = `${by[two[0]].size} sheets show it against one`; }
        if (pick) { m.size = pick; m.note = `${sizes.filter(z => z !== pick).join(', ')} also called out here; ${pick} used because ${why}`; m.conflict = null; }
      }
      m.resolved = !!(m.conflict && res[m.key]);
      m.sectionOnly = m.seen.every(s => s.kind === 'section');
      m.dupCount = m.seen.length - 1;
      const sh = Shapes.lookup(m.size);
      m.shape = sh;
      m.lbPerFt = m.lbOverride || sh.lbPerFt;
      m.length = r2(dist(m.a, m.b));
      m.weight = m.lbPerFt ? m.length * m.lbPerFt : 0;
      if (!m.lbPerFt && !sh.byOthers) flags.push({ sev: 'high', kind: 'Weight', text: `${m.size} at ${m.label}: no published weight in the tool. Enter lb/ft on its row.`, members: [m.key] });
      else if (!sh.known && m.lbOverride) m.note = 'lb/ft entered by user';
    });
    // stable ids, by role then position
    const order = { column: 0, beam: 1, joist: 2, brace: 3 };
    members.sort((p, q) => order[p.cls] - order[q.cls] || Math.min(p.a.z, p.b.z) - Math.min(q.a.z, q.b.z) || p.a.x - q.a.x || p.a.y - q.a.y || p.b.x - q.b.x);
    const prefix = { column: 'C', beam: 'B', joist: 'J', brace: 'X' }, ctr = {};
    members.forEach(m => { ctr[m.cls] = (ctr[m.cls] || 0) + 1; m.id = prefix[m.cls] + ctr[m.cls]; });
    return { members, candidates: cands.length };
  }

  // ---------- checks ----------
  function checkMembers(members, concrete, flags) {
    const cols = members.filter(m => m.cls === 'column');
    const horiz = members.filter(m => m.cls !== 'column');
    members.forEach(m => {
      if (m.conflict) {
        const said = [...new Set(m.seen.map(x => `${x.src} shows ${x.size}`))].join(', ');
        flags.push({ sev: m.resolved ? 'info' : 'high', kind: 'Size conflict', text: `${m.label}: ${said}. ${m.resolved ? `Using ${m.size} (your choice).` : `Counting ${m.size} from the plan until you choose.`}`, members: [m.key], choices: m.conflict, key: m.key });
      }
      if (m.sectionOnly) flags.push({ sev: 'medium', kind: 'Section only', text: `${m.size} ${m.role.toLowerCase()} at ${m.label} is only shown in ${m.sources.join(', ')}, not on a plan. It is counted; confirm it on the framing plan.`, members: [m.key] });
    });
    // A member end is carried by a column it touches, or by a member it lands on between that member's ends.
    // Two beams that only meet end to end, with no column there, are carrying each other: that is a gap.
    const interior = (p, o) => onSegment(p, o.a, o.b) && dist(p, o.a) > TOL && dist(p, o.b) > TOL;
    // members read from a drawing stop where the line work stops, a few inches short of the girder or column they frame into
    const segDist = (p, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0; return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy); };
    const read = m => (m.sources || []).some(x => /\(read/.test(x)) || /\(read/.test(m.src || '');
    const nearReach = (p, self) => read(self) && (cols.some(c => Math.hypot(p.x - c.a.x, p.y - c.a.y) < 1.5 && p.z >= Math.min(c.a.z, c.b.z) - 0.5 && p.z <= Math.max(c.a.z, c.b.z) + 0.5)
      || horiz.some(o => o !== self && Math.abs(o.a.z - p.z) < 1 && Math.abs(o.b.z - p.z) < 1 && segDist(p, o.a, o.b) < 1.25 && dist(p, o.a) > 1.25 && dist(p, o.b) > 1.25));
    const supported = (p, self) => cols.some(c => onSegment(p, c.a, c.b)) || horiz.some(o => o !== self && interior(p, o)) || nearReach(p, self);
    const loose = new Map();
    horiz.forEach(m => {
      [m.a, m.b].forEach(p => {
        if (supported(p, m)) return;
        const k = keyPt(p);
        const g = loose.get(k) || { at: p, list: [] };
        g.list.push(m); loose.set(k, g);
      });
    });
    // ends of members read off a drawing that meet nothing usually land on framing that carries no size tag,
    // so they are one item to check, not one alarm per end
    const readLoose = [...loose.values()].filter(g => g.list.every(read));
    if (readLoose.length) {
      const keys = [...new Set(readLoose.flatMap(g => g.list.map(m => m.key)))];
      flags.push({ sev: 'medium', kind: 'Unconnected ends', text: `${readLoose.length} ends of ${keys.length} members read from the drawings meet no other read member or column. Usually they frame into members whose size isn't written next to them, so those weren't read. Check the framing plan for untagged girders and columns.`, members: keys });
      readLoose.forEach(g => loose.delete(keyPt(g.at)));
    }
    loose.forEach(g => {
      const names = g.list.map(m => `${m.size} ${m.role.toLowerCase()} (${m.label})`);
      flags.push({ sev: 'high', kind: 'Unsupported end', text: `${gridLabel(g.at)}: nothing to frame into. ${names.length === 1 ? 'This member ends' : `These ${names.length} members end`} here with no column under them: ${names.join('; ')}.`, members: g.list.map(m => m.key), at: g.at });
    });
    // columns should sit on a footing or pier
    const inXY = (p, e) => p.x >= e.box.x1 - TOL && p.x <= e.box.x2 + TOL && p.y >= e.box.y1 - TOL && p.y <= e.box.y2 + TOL;
    // a tube or pipe column of a size the foundation plans never call (they call the building's columns) is a light post
    let posts = null; const fdnSizes = new Set(cols.filter(c => (c.sources || []).some(x => /FOUNDATION/i.test(x))).map(c => c.size));
    const overFtg = [], gl = Object.entries((LABEL_GRID && LABEL_GRID.levels) || {}).find(([k]) => /FIRST|GROUND|1ST|LEVEL 1\b/i.test(k)), groundZ = gl ? +gl[1] : null;
    cols.forEach(c => {
      const base = c.a.z < c.b.z ? c.a : c.b;
      // on a footing or pier, on concrete whose top is at the column base, or spliced onto the column below
      const on = concrete.elements.some(e => inXY(base, e) && near(e.box.z2, base.z) && !/Slab/.test(e.type))
        || cols.some(o => o !== c && samePt(base, o.a.z > o.b.z ? o.a : o.b));
      // a footing lower down in the same spot: the pier or column length between them isn't drawn on the plans read
      if (!on && groundZ != null && base.z <= groundZ + 0.5 && concrete.elements.some(e => inXY(base, e) && e.box.z2 < base.z - 0.25 && !/Slab|Wall/.test(e.type))) { overFtg.push(c); return; }
      // a post standing on a floor or roof above ground is carried by the beam it lands on (a roof frame post on the roof girder)
      // (or a hanger whose top hangs from one)
      const onBeam = p => members.some(m => m.cls !== 'column' && m.cls !== 'brace' && m.a && m.b && Math.abs((m.a.z + m.b.z) / 2 - p.z) < 2.5 && Math.abs(m.a.z - m.b.z) < 1 && (() => {
        const dx = m.b.x - m.a.x, dy = m.b.y - m.a.y, L2 = dx * dx + dy * dy; if (!L2) return false;
        const t = ((p.x - m.a.x) * dx + (p.y - m.a.y) * dy) / L2; if (t < -0.05 || t > 1.05) return false;
        return Math.hypot(m.a.x + t * dx - p.x, m.a.y + t * dy - p.y) < 2;
      })());
      if (!on && groundZ != null && base.z > groundZ + 2 && /^(HSS|PIPE|TS|L)/i.test(c.size || '') && (onBeam(base) || onBeam(c.a.z < c.b.z ? c.b : c.a))) return;
      if (!on && fdnSizes.size && !fdnSizes.has(c.size) && /^(HSS|PIPE|TS|L)/i.test(c.size || '')) { (posts = posts || []).push(c); return; }
      if (!on) flags.push({ sev: 'high', kind: 'Missing footing', text: `Column ${c.size} at ${c.label} has nothing under it: no footing, pier or column below.`, members: [c.key], at: base });
    });
    // light posts (stair, canopy or screen posts) often stand on a slab thickening or a beam not on the plans read: one item
    if (posts && posts.length) flags.push({ sev: 'medium', kind: 'Post support', text: `${posts.length} light post${posts.length > 1 ? 's' : ''} (${[...new Set(posts.map(c => c.size))].join(', ')}) stand${posts.length > 1 ? '' : 's'} on no footing read from the plans: ${posts.map(c => c.label).join('; ')}. Check for a slab thickening or a beam under ${posts.length > 1 ? 'them' : 'it'}.`, members: posts.map(c => c.key) });
    if (overFtg.length) flags.push({ sev: 'medium', kind: 'Pier height', text: `${overFtg.length} columns stand over a footing whose top is lower than the column base; the pier or column length between them is not counted. Check the foundation sections for pier sizes.` });
    // a traced wall footing carries a wall, which the read model doesn't hold
    // (thickened slabs, tie beams, stair bases, pits and wall footings carry no column by design)
    concrete.elements.filter(e => e.type === 'Footing' && !/traced wall footing|perimeter|thicken|tie beam|stair|ramp|pit|scaled from plan/i.test(e.src || '')).forEach(f => {
      const cx = (f.box.x1 + f.box.x2) / 2, cy = (f.box.y1 + f.box.y2) / 2;
      // a column standing anywhere on it (a combined footing carries several, none at its centre)
      const carried = cols.some(c => { const b = c.a.z < c.b.z ? c.a : c.b; return inXY(b, f); })
        || concrete.elements.some(e => e !== f && /column|Wall/.test(e.type) && near(e.box.z1, f.box.z2) && inter(e.box, Object.assign({}, f.box, { z2: f.box.z2 + 0.5 })));
      if (!carried) flags.push({ sev: 'medium', kind: 'Empty footing', text: `Footing ${f.mark} at ${f.label} has no column on it.`, at: { x: cx, y: cy, z: f.box.z2 } });
    });
  }
  const ptLabel = p => `(${r1(p.x)}, ${r1(p.y)}) el. ${r2(p.z)}`;
  let LABEL_GRID = null; // set per run
  function gridLabel(p) {
    const G = LABEL_GRID;
    const gx = G && G.X.find(g => near(g.at, p.x)), gy = G && G.Y.find(g => near(g.at, p.y));
    const el = Object.entries((G && G.levels) || {}).find(([, z]) => near(z, p.z));
    return `${gx && gy ? `${gy.name}/${gx.name}` : `(${r1(p.x)}, ${r1(p.y)})`} at ${el ? el[0] : 'el. ' + r2(p.z)}`;
  }

  // ---------- connections and welds ----------
  function connections(members, project, s) {
    const rows = [];
    const add = (type, count, bolts, weldIn, weld, note) => { if (count) rows.push({ type, count, bolts, weldIn, weldLf: r1(weldIn / 12), weld, note }); };
    let tabs = 0, tabBolts = 0, tabWeld = 0, seats = 0, studs = 0, moments = 0, cjpIn = 0;
    members.forEach(m => {
      studs += m.studs || 0;
      if (m.cls === 'beam') {
        const d = m.shape.depthIn || 12;
        const n = Math.max(2, Math.round(d / 3) - 2);
        tabs += 2; tabBolts += 2 * n; tabWeld += 2 * 2 * n * 3;
        if (m.conn === 'MOMENT') { moments += 2; cjpIn += 2 * 2 * (m.shape.widthIn || 6); }
      } else if (m.cls === 'joist') seats += 2;
    });
    add('Beam end shear connections (single plate)', tabs, tabBolts, tabWeld, '1/4" fillet, shop, both sides', 'Bolt rows ≈ depth / 3 − 2, min 2; plate 3" per row');
    add('Moment connections, flanges welded to column (CJP)', moments, 0, cjpIn, 'CJP groove weld, top and bottom flange, field', 'Both flanges, full flange width, each end of moment-frame beams; web uses the shear plate above');
    add('Joist bearing seats', seats, 0, seats * s.joistSeatWeldPerEnd, '1/8" fillet, field', 'SJI K-series: two 1/8" fillets 1" long each end');
    const allCols = members.filter(m => m.cls === 'column');
    const topOf = c => c.a.z > c.b.z ? c.a : c.b, baseOf = c => c.a.z < c.b.z ? c.a : c.b;
    const spliced = allCols.filter(c => allCols.some(o => o !== c && samePt(baseOf(c), topOf(o))));
    const cols = allCols.filter(c => !spliced.includes(c));
    const perim = c => 2 * ((c.shape.depthIn || 8) + (c.shape.widthIn || 8));
    const basePl = Shapes.lookup(s.basePlate.replace(/X(\d+(?:\.\d+)?)$/, '')); // PL3/4X14 lb/ft
    const bpLenFt = (+String(s.basePlate).split('X').pop() || 14) / 12;
    add('Column base plates', cols.length, 0, cols.reduce((t, c) => t + perim(c), 0), '5/16" fillet all around, shop', `${s.basePlate}, ${s.anchorRodsPerColumn} anchor rods each`);
    add('Column splices', spliced.length, spliced.length * 8, spliced.reduce((t, c) => t + 2 * (c.shape.widthIn || 8), 0), 'PJP groove weld at flanges, or bolted splice plates', 'Where a column sits on the column below; 8 bolts each assumed for erection');
    const tops = allCols.filter(c => !allCols.some(o => o !== c && samePt(baseOf(o), topOf(c))) && members.some(o => o.cls === 'beam' && (samePt(o.a, c.a.z > c.b.z ? c.a : c.b) || samePt(o.b, c.a.z > c.b.z ? c.a : c.b))));
    add('Column cap plates', tops.length, 0, tops.reduce((t, c) => t + perim(c), 0), '1/4" fillet all around, shop', 'Where beams frame at the column top');
    const braces = members.filter(m => m.cls === 'brace');
    add('Brace gusset connections', braces.length * 2, 0, braces.length * 2 * (s.gussetWeldPerEnd + s.braceWeldPerEnd), '1/4" fillet, gusset to frame and brace to gusset', `${s.gussetWeldPerEnd}" + ${s.braceWeldPerEnd}" of weld per end`);
    return {
      rows, studs, anchorRods: cols.length * s.anchorRodsPerColumn,
      basePlateLb: basePl.lbPerFt ? r1(cols.length * basePl.lbPerFt * bpLenFt) : 0,
      bolts: rows.reduce((t, r) => t + r.bolts, 0), weldLf: r1(rows.reduce((t, r) => t + r.weldIn, 0) / 12),
    };
  }

  // ---------- concrete ----------
  const boxVol = b => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1) * Math.max(0, b.z2 - b.z1);
  function inter(a, b) {
    const o = { x1: Math.max(a.x1, b.x1), x2: Math.min(a.x2, b.x2), y1: Math.max(a.y1, b.y1), y2: Math.min(a.y2, b.y2), z1: Math.max(a.z1, b.z1), z2: Math.min(a.z2, b.z2) };
    return o.x2 - o.x1 > 1e-9 && o.y2 - o.y1 > 1e-9 && o.z2 - o.z1 > 1e-9 ? o : null;
  }
  // volume of a union of boxes by coordinate compression
  function unionVolume(boxes) {
    if (!boxes.length) return 0;
    const ax = k => [...new Set(boxes.flatMap(b => [b[k + '1'], b[k + '2']]))].sort((p, q) => p - q);
    const X = ax('x'), Y = ax('y'), Z = ax('z');
    let v = 0;
    for (let i = 0; i < X.length - 1; i++) for (let j = 0; j < Y.length - 1; j++) for (let k = 0; k < Z.length - 1; k++) {
      const cx = (X[i] + X[i + 1]) / 2, cy = (Y[j] + Y[j + 1]) / 2, cz = (Z[k] + Z[k + 1]) / 2;
      if (boxes.some(b => cx > b.x1 && cx < b.x2 && cy > b.y1 && cy < b.y2 && cz > b.z1 && cz < b.z2)) v += (X[i + 1] - X[i]) * (Y[j + 1] - Y[j]) * (Z[k + 1] - Z[k]);
    }
    return v;
  }

  function buildConcrete(project, G, s, flags) {
    const els = [], rebar = [], other = [];
    const bar = (mark, where, sizeStr, count, lenFt, note) => {
      const b = Shapes.rebar(sizeStr);
      if (!b) { flags.push({ sev: 'high', kind: 'Rebar', text: `${mark}: unknown bar size ${sizeStr}` }); return; }
      if (!(count > 0) || !(lenFt > 0)) return;
      const L = r2(lenFt), ex = rebar.find(x => x.mark === mark && x.size === b.size && x.lengthFt === L && x.note === (note || ''));
      if (ex) { ex.count += count; ex.lf = r1(ex.count * L); ex.lb = r1(ex.count * L * b.lbPerFt); return; }
      rebar.push({ mark, where, size: b.size, count, lengthFt: L, lf: r1(count * L), lbPerFt: b.lbPerFt, lb: r1(count * L * b.lbPerFt), note: note || '' });
    };
    const ctr = (G.X.length ? (G.X[0].at + G.X[G.X.length - 1].at) / 2 : 0), ctrY = (G.Y.length ? (G.Y[0].at + G.Y[G.Y.length - 1].at) / 2 : 0);

    // Footings (priority 0)
    (project.footings || []).forEach((f, i) => {
      const where = `${f.source || 'Footing'} ${f.mark || 'row ' + (i + 1)}`;
      try {
        const L = Shapes.ftIn(f.L), W = Shapes.ftIn(f.W), D = Shapes.ftIn(f.D), top = level(G, f.top, where);
        points(G, f.at).forEach(p => {
          els.push({ type: 'Footing', mark: f.mark, label: p.label, src: f.source, prio: 0, box: { x1: p.x - L / 2, x2: p.x + L / 2, y1: p.y - W / 2, y2: p.y + W / 2, z1: top - D, z2: top }, formSf: 2 * (L + W) * D });
        });
        const n = points(G, f.at).length;
        const bp = parseBars(f.bars);
        if (bp && bp.error) flags.push({ sev: 'high', kind: 'Rebar', text: `${where}: ${bp.error}` });
        else if (bp) {
          const c = s.footingCover, hook = f.hooks ? 2 * 12 * (Shapes.rebar(bp.size) || { diaIn: 0 }).diaIn / 12 : 0;
          const longBars = bp.count || barCount(W, bp.spacing, c), shortBars = bp.count || barCount(L, bp.spacing, c);
          bar(f.mark, where, bp.size, n * longBars, L - 2 * c / 12 + hook, `Bottom, long way, ${n} footings`);
          if (bp.each || bp.count) bar(f.mark, where, bp.size, n * shortBars, W - 2 * c / 12 + hook, `Bottom, short way, ${n} footings`);
        }
        // top mat: "T&B" on the bottom bars repeats them on top; topBars gives a different top mat
        const tp = f.topBars ? parseBars(f.topBars) : (bp && !bp.error && bp.tb ? bp : null);
        if (tp && tp.error) flags.push({ sev: 'high', kind: 'Rebar', text: `${where} top bars: ${tp.error}` });
        else if (tp) {
          const c = s.footingCover;
          const longBars = tp.count || barCount(W, tp.spacing, c), shortBars = tp.count || barCount(L, tp.spacing, c);
          bar(f.mark, where, tp.size, n * longBars, L - 2 * c / 12, `Top, long way, ${n} footings`);
          if (tp.each || tp.count || f.topBars) bar(f.mark, where, tp.size, n * shortBars, W - 2 * c / 12, `Top, short way, ${n} footings`);
        }
      } catch (e) { flags.push({ sev: 'high', kind: 'Input', text: `${where}: ${e.message}` }); }
    });

    // Piers (priority 1), bottom at the top of the footing beneath
    (project.piers || []).forEach((pr, i) => {
      const where = `${pr.source || 'Pier'} ${pr.mark || 'row ' + (i + 1)}`;
      try {
        const sz = Shapes.fracText(String(pr.size)).toUpperCase().replace(/"/g, '');
        const rd = sz.match(/^(?:[Ø⌀]\s*)?(\d+(?:\.\d+)?)\s*(?:IN\.?\s*)?(?:Ø|⌀|DIA\.?|DIAM\w*|ROUND)?$/);
        const round = /Ø|⌀|DIA|ROUND/.test(sz) && rd;
        const [a, b] = round ? [+rd[1], +rd[1]] : sz.split('X').map(Number);
        if (!(a > 0) || !(b > 0)) throw new Error(`can't read pier size "${pr.size}"; use 24X24 or 30 DIA`);
        const top = level(G, pr.top, where);
        const upper = String(pr.bottom || '').trim() !== '';
        // a round pier with its own bottom is a drilled shaft: it is a foundation in itself, cast against earth
        const drilled = round && upper && (top <= 0.5 || /drill|shaft|caisson/i.test(pr.type || ''));
        points(G, pr.at).forEach(p => {
          let ftg = null, bot;
          if (upper) bot = level(G, pr.bottom, where);
          else {
            ftg = els.find(e => e.type === 'Footing' && p.x >= e.box.x1 && p.x <= e.box.x2 && p.y >= e.box.y1 && p.y <= e.box.y2);
            if (!ftg) { flags.push({ sev: 'high', kind: 'Missing footing', text: `${top > 0.5 ? 'Column' : 'Pier'} ${pr.mark} at ${p.label} has no footing under it.`, at: { x: p.x, y: p.y, z: top } }); return; }
            bot = ftg.box.z2;
          }
          const h = top - bot;
          if (upper && !drilled && !els.some(e => e !== undefined && near(e.box.z2, bot) && p.x >= e.box.x1 - TOL && p.x <= e.box.x2 + TOL && p.y >= e.box.y1 - TOL && p.y <= e.box.y2 + TOL))
            flags.push({ sev: 'high', kind: 'Missing support', text: `Concrete column ${pr.mark} at ${p.label} starts at ${pr.bottom} with no column, wall or footing under it.`, at: { x: p.x, y: p.y, z: bot } });
          const areaSf = round ? Math.PI * a * a / 576 : a * b / 144;
          els.push({ type: drilled ? 'Drilled pier' : upper || top > 0.5 ? 'Concrete column' : 'Pier', mark: pr.mark, label: p.label, src: pr.source, prio: 1, box: { x1: p.x - a / 24, x2: p.x + a / 24, y1: p.y - b / 24, y2: p.y + b / 24, z1: bot, z2: top },
            volOverride: round ? areaSf * h : undefined, round, formSf: drilled ? 0 : round ? Math.PI * a / 12 * h : 2 * (a + b) / 12 * h, note: drilled ? `${a}" diameter drilled shaft, cast against earth (no forms)` : round ? `${a}" round, tube forms` : undefined });
          const v = parseBars(pr.verts), t = parseBars(pr.ties);
          if (v && v.count) {
            const db = Shapes.rebar(v.size).diaIn;
            if (ftg) bar(pr.mark, where, v.size, v.count, h + (ftg.box.z2 - ftg.box.z1) - 2 * s.footingCover / 12 + 12 * db / 12, 'Verticals, hooked into footing');
            else if (drilled) bar(pr.mark, where, v.size, v.count, h - s.footingCover / 12 + s.lapDb * db / 12, `Verticals, full shaft depth plus ${s.lapDb} bar diameters into the cap or column above`);
            else bar(pr.mark, where, v.size, v.count, h + s.lapDb * db / 12, `Verticals, lapped ${s.lapDb} bar diameters into the column above`);
          }
          if (t && t.spacing) {
            const db = Shapes.rebar(t.size).diaIn, cv = s.pierCover;
            const cvr = drilled ? s.footingCover : cv;
            const len = round ? (Math.PI * (a - 2 * cvr) + s.lapDb * db) / 12 : (2 * (a - 2 * cv) + 2 * (b - 2 * cv) + 2 * Math.max(6 * db, 3)) / 12;
            bar(pr.mark, where, t.size, Math.floor(h * 12 / t.spacing) + 1, len, round ? `Circular ties, lapped ${s.lapDb} bar diameters` : 'Ties');
          }
        });
      } catch (e) { flags.push({ sev: 'high', kind: 'Input', text: `${where}: ${e.message}` }); }
    });

    // Strip footings, grade beams, thickened slab edges (priority 2)
    (project.strips || []).forEach((st, i) => {
      const where = `${st.source || 'Strip'} ${st.mark || 'row ' + (i + 1)}`;
      try {
        const W = Shapes.ftIn(st.W), D = Shapes.ftIn(st.D);
        const isBeam = /beam/i.test(st.type || '') && !/grade/i.test(st.type || '');
        levelList(G, st.top, where).forEach(({ z: top }) => {
        const segs = segments(G, st.path);
        const ends = [];
        segs.forEach(sg => {
          let o1, o2; // offset across the line
          if (String(st.align || 'inside').toLowerCase() === 'center') { o1 = -W / 2; o2 = W / 2; }
          else { const inward = (sg.along === 'X' ? ctrY : ctr) >= sg.lineAt ? 1 : -1; o1 = inward > 0 ? 0 : -W; o2 = inward > 0 ? W : 0; }
          const box = sg.along === 'X'
            ? { x1: sg.x1, x2: sg.x2, y1: sg.lineAt + o1, y2: sg.lineAt + o2, z1: top - D, z2: top }
            : { x1: sg.lineAt + o1, x2: sg.lineAt + o2, y1: sg.y1, y2: sg.y2, z1: top - D, z2: top };
          const len = Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1);
          els.push({ type: st.type || 'Strip', mark: st.mark, label: sg.label, src: st.source, prio: 2, box, formSf: isBeam ? len * (2 * D + W) : 2 * len * D, lengthFt: isBeam ? 0 : len, beamLen: isBeam ? len : 0, beamW: W });
          ends.push(`${r1(sg.x1)},${r1(sg.y1)}`, `${r1(sg.x2)},${r1(sg.y2)}`);
        });
        const corners = Object.values(ends.reduce((m, k) => (m[k] = (m[k] || 0) + 1, m), {})).filter(n => n > 1).length;
        const bp = parseBars(st.bars);
        if (bp && bp.count) {
          const db = Shapes.rebar(bp.size).diaIn;
          segs.forEach(sg => {
            const len = Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1) - 2 * 3 / 12;
            const w = withLaps(len, db, s);
            bar(st.mark, where, bp.size, bp.count, w.length, `Continuous along ${sg.label}${w.laps ? `, ${w.laps} lap splice${w.laps > 1 ? 's' : ''} per bar` : ''}`);
          });
          if (corners) bar(st.mark, where, bp.size, corners * bp.count, 2 * s.lapDb * db / 12, `Corner bars, ${corners} corners`);
        }
        const bb = parseBars(st.bottomBars);
        if (bb && bb.count) {
          const db = Shapes.rebar(bb.size).diaIn;
          segs.forEach(sg => { const w = withLaps(Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1) - 2 * 3 / 12, db, s); bar(st.mark, where, bb.size, bb.count, w.length, `Bottom bars along ${sg.label}`); });
        }
        const sp = parseBars(st.stirrups);
        if (sp && sp.spacing) {
          const db = Shapes.rebar(sp.size).diaIn, cv = 1.5;
          const len = (2 * (W * 12 - 2 * cv) + 2 * (D * 12 - 2 * cv) + 2 * Math.max(6 * db, 3)) / 12;
          segs.forEach(sg => bar(st.mark, where, sp.size, Math.floor((Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1) * 12 - 4) / sp.spacing) + 1, len, `Stirrups along ${sg.label}`));
        }
        });
      } catch (e) { flags.push({ sev: 'high', kind: 'Input', text: `${where}: ${e.message}` }); }
    });

    // Concrete walls (priority 2, after strips so they give up the footing below)
    (project.walls || []).forEach((w, i) => {
      const where = `${w.source || 'Wall'} ${w.mark || 'row ' + (i + 1)}`;
      try {
        const t = (+w.t || 0) / 12, bot = level(G, w.bottom, where), top = level(G, w.top, where), h = top - bot;
        if (!(t > 0) || !(h > 0)) throw new Error('needs a thickness and a top above its bottom');
        const unsup = [];
        segments(G, w.path).forEach(sg => {
          const o1 = String(w.align || 'center').toLowerCase() === 'center' ? -t / 2 : ((sg.along === 'X' ? ctrY : ctr) >= sg.lineAt ? 0 : -t), o2 = o1 + t;
          const box = sg.along === 'X' ? { x1: sg.x1, x2: sg.x2, y1: sg.lineAt + o1, y2: sg.lineAt + o2, z1: bot, z2: top } : { x1: sg.lineAt + o1, x2: sg.lineAt + o2, y1: sg.y1, y2: sg.y2, z1: bot, z2: top };
          const len = Math.hypot(sg.x2 - sg.x1, sg.y2 - sg.y1);
          els.push({ type: 'Wall', mark: w.mark, label: sg.label, src: w.source, prio: 2, box, formSf: 2 * len * h });
          // how much of the wall's length sits on a footing, grade beam or wall whose top is at the wall's bottom
          const flat = b => ({ x1: b.x1, x2: b.x2, y1: b.y1, y2: b.y2, z1: 0, z2: 1 });
          const pieces = els.filter(e => near(e.box.z2, bot) && !/Slab/.test(e.type)).map(e => inter(flat(box), flat(e.box))).filter(Boolean);
          const frac = unionVolume(pieces) / boxVol(flat(box));
          if (frac < 0.8) unsup.push({ sg, frac, len, at: { x: (sg.x1 + sg.x2) / 2, y: (sg.y1 + sg.y2) / 2, z: bot } });
          const c = 2, v = parseBars(w.verts), hz = parseBars(w.horiz);
          if (v && v.spacing) { const db = Shapes.rebar(v.size).diaIn; bar(w.mark, where, v.size, v.faces * barCount(len, v.spacing, c), h + s.lapDb * db / 12, `Verticals${v.faces > 1 ? ', each face' : ''}, lapped at the base, along ${sg.label}`); }
          if (hz && hz.spacing) { const db = Shapes.rebar(hz.size).diaIn, L = withLaps(len - 2 * c / 12, db, s); bar(w.mark, where, hz.size, hz.faces * barCount(h, hz.spacing, c), L.length, `Horizontals${hz.faces > 1 ? ', each face' : ''} along ${sg.label}${L.laps ? `, ${L.laps} lap${L.laps > 1 ? 's' : ''} per bar` : ''}`); }
        });
        // one wall, one item: its runs that sit on nothing are listed together
        if (unsup.length === 1) { const u = unsup[0]; flags.push({ sev: 'high', kind: 'Missing footing', text: `Wall ${w.mark} along ${u.sg.label}: ${u.frac > 0.01 ? `only ${Math.round(u.frac * 100)}% of its length sits` : 'nothing sits'} on a footing or wall at ${w.bottom}.`, at: u.at }); }
        else if (unsup.length) flags.push({ sev: 'high', kind: 'Missing footing', text: `Wall ${w.mark}: ${unsup.length} runs (${Math.round(unsup.reduce((a, u) => a + u.len, 0))} LF) don't sit on a footing or wall at ${w.bottom}. Check what carries them (a pit slab or footing not on the plans read).`, at: unsup[0].at });
      } catch (e) { flags.push({ sev: 'high', kind: 'Input', text: `${where}: ${e.message}` }); }
    });

    // Slabs on grade (priority 3), slabs on deck and roof deck
    (project.slabs || []).forEach((sl, i) => {
      const where = `${sl.source || 'Slab'} ${sl.mark || 'row ' + (i + 1)}`;
      try {
        const B = bay(G, sl.area);
        levelList(G, sl.top, where).forEach(({ z: top }) => {
        const area = (B.x2 - B.x1) * (B.y2 - B.y1), perim = 2 * ((B.x2 - B.x1) + (B.y2 - B.y1));
        const type = sl.type || 'Slab on grade';
        const t = (+sl.t || 0) / 12, deck = (+sl.deckDepth || 0) / 12;
        if (type === 'Roof deck') { other.push({ kind: 'deck', mark: sl.mark, label: sl.area, src: sl.source, sf: area, deck: sl.deck || 'Roof deck', perim, top }); return; }
        if (type === 'Elevated slab') {
          els.push({ type, mark: sl.mark, label: sl.area, src: sl.source, prio: 3, box: { x1: B.x1, x2: B.x2, y1: B.y1, y2: B.y2, z1: top - t, z2: top }, areaSf: area, perim, formSf: area + perim * t, note: 'Forms: soffit plus edges' });
        } else
        if (type === 'Slab on deck') {
          // concrete above the deck plus about half the rib depth (ribs are roughly half void)
          const eff = t - deck / 2;
          els.push({ type, mark: sl.mark, label: sl.area, src: sl.source, prio: 4, box: { x1: B.x1, x2: B.x2, y1: B.y1, y2: B.y2, z1: top - t + (t > 0 ? 0 : 0), z2: top }, volOverride: area * eff, areaSf: area, perim, note: `${sl.t}" total on ${sl.deckDepth}" deck; volume uses ${r2(eff * 12)}" average thickness` });
          other.push({ kind: 'deck', mark: sl.mark, label: sl.area, src: sl.source, sf: area, deck: sl.deck || 'Composite floor deck', perim, top, pourStop: perim });
        } else {
          els.push({ type, mark: sl.mark, label: sl.area, src: sl.source, prio: 3, box: { x1: B.x1, x2: B.x2, y1: B.y1, y2: B.y2, z1: top - t, z2: top }, areaSf: area, perim, vapor: !!sl.vapor });
        }
        const r = String(sl.reinf || '').toUpperCase().trim();
        if (r.startsWith('WWF')) {
          const style = r.replace(/^WWF\s*/, '').replace(/\s+/g, '');
          const lbCsf = WWF[style];
          other.push({ kind: 'wwf', mark: sl.mark, label: sl.area, src: sl.source, style: 'WWF ' + style, sf: area * (1 + s.wwfLap / 100), lb: lbCsf ? area * (1 + s.wwfLap / 100) * lbCsf / 100 : 0 });
        } else if (r) {
          const bp = parseBars(r);
          if (!bp || bp.error || !bp.spacing) flags.push({ sev: 'high', kind: 'Rebar', text: `${where}: can't read reinforcing "${sl.reinf}"` });
          else {
            const db = Shapes.rebar(bp.size).diaIn, c = s.slabCover;
            const Lx = B.x2 - B.x1 - 2 * c / 12, Ly = B.y2 - B.y1 - 2 * c / 12;
            const wx = withLaps(Lx, db, s), wy = withLaps(Ly, db, s);
            const mats = bp.tb ? 2 : 1, mt = bp.tb ? ', top and bottom mats' : '';
            bar(sl.mark, where, bp.size, mats * barCount(B.y2 - B.y1, bp.spacing, c), wx.length, `Running east-west${mt}${wx.laps ? `, ${wx.laps} lap${wx.laps > 1 ? 's' : ''} per bar` : ''}`);
            if (bp.each) bar(sl.mark, where, bp.size, mats * barCount(B.x2 - B.x1, bp.spacing, c), wy.length, `Running north-south${mt}${wy.laps ? `, ${wy.laps} lap${wy.laps > 1 ? 's' : ''} per bar` : ''}`);
          }
        }
        });
      } catch (e) { flags.push({ sev: 'high', kind: 'Input', text: `${where}: ${e.message}` }); }
    });

    // Net volumes: each element gives up the space already taken by higher-priority elements
    els.forEach((e, i) => {
      e.grossCf = e.volOverride != null ? e.volOverride : boxVol(e.box);
      if (e.volOverride != null) { e.netCf = e.grossCf; return; }
      const overl = [];
      els.forEach((o, j) => {
        if (j === i || o.volOverride != null) return;
        if (o.prio < e.prio || (o.prio === e.prio && j < i)) { const x = inter(e.box, o.box); if (x) overl.push(x); }
      });
      e.netCf = e.grossCf - unionVolume(overl);
    });
    // concrete beams under an elevated slab: sides are formed below the slab only, and the slab soffit skips the beam
    els.filter(e => e.beamLen).forEach(b => {
      const sl = els.find(o => o.type === 'Elevated slab' && near(o.box.z2, b.box.z2) && inter(b.box, o.box));
      if (!sl) return;
      const t = sl.box.z2 - sl.box.z1;
      b.formSf -= 2 * b.beamLen * t;
      sl.formSf -= b.beamLen * b.beamW;
    });
    // strips form only where no slab edge is formed; slab edge form where no strip runs
    const stripLen = els.filter(e => e.prio === 2).reduce((t, e) => t + e.lengthFt, 0);
    els.filter(e => e.type === 'Slab on grade').forEach(e => { e.edgeFormLf = Math.max(0, e.perim - stripLen); });
    return { elements: els, rebar, other };
  }

  // ---------- roll-up ----------
  function rollup(members, conn, concrete, project, s) {
    const steelGroups = {};
    members.forEach(m => {
      const fam = m.cls === 'joist' ? 'Steel joists' : m.shape.family;
      const k = m.role + '|' + m.size;
      const g = steelGroups[k] || (steelGroups[k] = { role: m.role, size: m.size, family: fam, cls: m.cls, count: 0, lf: 0, lbPerFt: m.lbPerFt, lb: 0, studs: 0 });
      g.count++; g.lf += m.length; g.lb += m.weight; g.studs += m.studs || 0;
    });
    const steel = Object.values(steelGroups).map(g => Object.assign(g, { lf: r1(g.lf), lb: r1(g.lb) }))
      .sort((p, q) => ({ column: 0, beam: 1, brace: 2, joist: 3 })[p.cls] - ({ column: 0, beam: 1, brace: 2, joist: 3 })[q.cls] || q.lb - p.lb);
    // exact arithmetic on the rounded lengths shown, so the page and the Excel file agree to the cent
    const structLb = steel.filter(g => g.cls !== 'joist').reduce((t, g) => t + g.lf * (g.lbPerFt || 0), 0);
    const joistLb = steel.filter(g => g.cls === 'joist').reduce((t, g) => t + g.lf * (g.lbPerFt || 0), 0);
    const allowLb = structLb * s.connectionAllowance / 100;
    const bridging = (project.runs || []).filter(r => +r.bridgingRows > 0).reduce((t, r) => {
      try { const B = bay(gridIndex(project), r.bay); const across = String(r.span || 'X').toUpperCase() !== 'Y' ? B.y2 - B.y1 : B.x2 - B.x1; return t + 2 * (+r.bridgingRows) * across; } catch (e) { return t; }
    }, 0);

    const conc = {};
    concrete.elements.forEach(e => {
      const k = e.type + '|' + e.mark;
      const g = conc[k] || (conc[k] = { type: e.type, mark: e.mark, src: e.src, count: 0, grossCf: 0, netCf: 0, formSf: 0, areaSf: 0, note: e.note || '' });
      g.count++; g.grossCf += e.grossCf; g.netCf += e.netCf; g.formSf += e.formSf || 0; g.areaSf += e.areaSf || 0;
    });
    const concrete2 = Object.values(conc).map(g => Object.assign(g, { grossCy: r2(g.grossCf / 27), netCy: r2(g.netCf / 27), overlapCy: r2((g.grossCf - g.netCf) / 27), orderCy: r2(g.netCf / 27 * (1 + s.concreteWaste / 100)), formSf: Math.round(g.formSf), areaSf: Math.round(g.areaSf) }));
    const rebarBySize = {};
    concrete.rebar.forEach(b => { const g = rebarBySize[b.size] || (rebarBySize[b.size] = { size: b.size, lf: 0, lb: 0, lbPerFt: b.lbPerFt }); g.lf += b.lf; g.lb += b.lb; });
    const rebarSizes = Object.values(rebarBySize).sort((p, q) => parseInt(p.size.slice(1)) - parseInt(q.size.slice(1))).map(g => Object.assign(g, { lf: r1(g.lf), lb: r1(g.lb), lbWithWaste: r1(g.lb * (1 + s.rebarWaste / 100)) }));

    const decks = concrete.other.filter(o => o.kind === 'deck');
    const wwf = concrete.other.filter(o => o.kind === 'wwf');
    const sog = concrete.elements.filter(e => e.type === 'Slab on grade');
    const q = {
      structTons: (structLb + allowLb + conn.basePlateLb) / 2000, memberLb: r1(structLb), allowLb: r1(allowLb), basePlateLb: conn.basePlateLb,
      joistTons: joistLb / 2000, joistLb: r1(joistLb), joistCount: members.filter(m => m.cls === 'joist').length,
      bridgingLf: r1(bridging),
      floorDeckSf: Math.round(decks.filter(d => d.pourStop).reduce((t, d) => t + d.sf, 0) * (1 + s.deckWaste / 100)),
      roofDeckSf: Math.round(decks.filter(d => !d.pourStop).reduce((t, d) => t + d.sf, 0) * (1 + s.deckWaste / 100)),
      pourStopLf: r1(decks.reduce((t, d) => t + (d.pourStop || 0), 0)),
      studs: conn.studs, anchorRods: conn.anchorRods,
      concreteNetCy: r2(concrete2.reduce((t, g) => t + g.netCy, 0)), concreteGrossCy: r2(concrete2.reduce((t, g) => t + g.grossCy, 0)),
      concreteOrderCy: concrete2.reduce((t, g) => t + (g.grossCy - g.overlapCy), 0) * (1 + s.concreteWaste / 100),
      formSf: Math.round(concrete2.reduce((t, g) => t + g.formSf, 0) + sog.reduce((t, e) => t + (e.edgeFormLf || 0) * (e.box.z2 - e.box.z1), 0)),
      rebarLb: concrete.rebar.reduce((t, b) => t + b.count * b.lengthFt * b.lbPerFt, 0) * (1 + s.rebarWaste / 100),
      wwfSf: Math.round(wwf.reduce((t, w) => t + w.sf, 0)),
      finishSf: Math.round(concrete.elements.filter(e => /Slab/.test(e.type)).reduce((t, e) => t + e.areaSf, 0)),
      vaporSf: Math.round(sog.filter(e => e.vapor).reduce((t, e) => t + e.areaSf, 0) * (1 + s.vaporLap / 100)),
    };
    return { steel, concreteSummary: concrete2, rebarSizes, quantities: q };
  }

  // Cost lines: quantity source key, unit, editable rate
  const DEFAULT_COSTS = [
    { key: 'structTons', label: 'Structural steel, fabricated and erected (members, plates, connections)', unit: 'TON', rate: 5200 },
    { key: 'joistTons', label: 'Steel joists, furnished and erected', unit: 'TON', rate: 4400 },
    { key: 'bridgingLf', label: 'Joist bridging', unit: 'LF', rate: 3.5 },
    { key: 'roofDeckSf', label: 'Metal roof deck, furnished and installed', unit: 'SF', rate: 4.25 },
    { key: 'floorDeckSf', label: 'Composite floor deck, furnished and installed', unit: 'SF', rate: 6.5 },
    { key: 'pourStopLf', label: 'Pour stop', unit: 'LF', rate: 9 },
    { key: 'studs', label: 'Shear studs', unit: 'EA', rate: 4.5 },
    { key: 'anchorRods', label: 'Anchor rods, set', unit: 'EA', rate: 45 },
    { key: 'concreteOrderCy', label: 'Concrete, furnished and placed (net + waste)', unit: 'CY', rate: 245 },
    { key: 'formSf', label: 'Formwork', unit: 'SFCA', rate: 12 },
    { key: 'rebarLb', label: 'Reinforcing steel, furnished and installed (with waste)', unit: 'LB', rate: 1.35 },
    { key: 'wwfSf', label: 'Welded wire fabric (with laps)', unit: 'SF', rate: 0.85 },
    { key: 'vaporSf', label: 'Vapor retarder (with laps)', unit: 'SF', rate: 0.45 },
    { key: 'finishSf', label: 'Slab finishing', unit: 'SF', rate: 1.25 },
  ];

  function run(project) {
    const flags = [];
    const s = Object.assign({}, DEFAULT_SETTINGS, project.settings || {});
    let G;
    try { G = gridIndex(project); } catch (e) { return { error: e.message, flags: [] }; }
    const { members, candidates } = buildMembers(project, G, flags);
    LABEL_GRID = G;
    const concrete = buildConcrete(project, G, s, flags);
    checkMembers(members, concrete, flags);
    const conn = connections(members, project, s);
    const roll = rollup(members, conn, concrete, project, s);
    const rates = Object.assign({}, project.rates || {});
    const costs = DEFAULT_COSTS.map(c => {
      const qty = roll.quantities[c.key] || 0;
      const rate = rates[c.key] != null ? +rates[c.key] : c.rate;
      return Object.assign({}, c, { qty, rate, total: Math.round(qty * rate * 100) / 100 });
    }).filter(c => c.qty > 0);
    const sevOrder = { high: 0, medium: 1, info: 2 };
    flags.sort((a, b) => sevOrder[a.sev] - sevOrder[b.sev]);
    const merged = members.reduce((t, m) => t + m.dupCount, 0);
    const stats = {
      candidates, members: members.length, merged,
      fromSections: members.filter(m => m.seen.some(x => x.kind === 'section')).length,
      sectionOnly: members.filter(m => m.sectionOnly).length,
      overlapCy: r2(roll.concreteSummary.reduce((t, g) => t + g.overlapCy, 0)),
    };
    return { gridLabelOf: gridLabel, settings: s, grids: G, members, concrete, connections: conn, ...roll, costs, total: Math.round(costs.reduce((t, c) => t + c.total, 0)), flags, stats };
  }

  return { run, parseBars, barCount, withLaps, unionVolume, points, segments, bay, gridIndex, DEFAULT_SETTINGS, DEFAULT_COSTS, WWF };
});
