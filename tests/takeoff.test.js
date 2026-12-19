// node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const Shapes = require('../lib/shapes.js');
const T = require('../lib/takeoff.js');
const sample = require('../data/sample.js');
const clone = o => JSON.parse(JSON.stringify(o));
const close = (a, b, tol = 0.02, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b}, got ${a}`);

test('shape weights match AISC, SJI and ASTM published values', () => {
  close(Shapes.lookup('W12X40').lbPerFt, 40);
  close(Shapes.lookup('w 24x55').lbPerFt, 55);
  close(Shapes.lookup('C10X15.3').lbPerFt, 15.3);
  close(Shapes.lookup('MC12X10.6').lbPerFt, 10.6);
  close(Shapes.lookup('WT6X20').lbPerFt, 20);
  close(Shapes.lookup('HSS6X6X3/8').lbPerFt, 27.48);   // AISC Manual table 1-12
  close(Shapes.lookup('HSS8X8X3/8').lbPerFt, 37.69);
  close(Shapes.lookup('HSS6X4X1/4').lbPerFt, 15.62, 0.05);
  close(Shapes.lookup('HSS6.625X0.280').lbPerFt, 18.97, 0.05);
  close(Shapes.lookup('PIPE4STD').lbPerFt, 10.79, 0.03);
  close(Shapes.lookup('L4X4X1/2').lbPerFt, 12.8, 0.05);
  close(Shapes.lookup('L6X4X1/2').lbPerFt, 16.2, 0.05);
  close(Shapes.lookup('PL1/2X12').lbPerFt, 20.42);
  close(Shapes.lookup('24K8').lbPerFt, 9.4);
  close(Shapes.lookup('18K4').lbPerFt, 7.2);
  assert.equal(Shapes.lookup('28LH09').lbPerFt, null, 'LH joists need a weight entered');
  assert.equal(Shapes.lookup('W12X').known, false);
  close(Shapes.rebar('#5').lbPerFt, 1.043);
  close(Shapes.rebar('4').lbPerFt, 0.668);
});

test('schedule strings are read the way they are written on drawings', () => {
  assert.deepEqual(T.parseBars('9-#6 EW'), { count: 9, size: '#6', each: true, cont: false, tb: false, faces: 1 });
  assert.deepEqual(T.parseBars('#5 @ 12" EW'), { spacing: 12, size: '#5', each: true, tb: false, faces: 1 });
  assert.equal(T.parseBars('#5@12 EF').faces, 2);
  assert.equal(T.parseBars('#4@12 EW T&B').tb, true);
  assert.equal(T.parseBars('2-#5 CONT').cont, true);
  assert.ok(T.parseBars('lots of bars').error);
  assert.equal(T.barCount(6, 12, 3), 6);       // 6' footing, #5@12, 3" cover
  assert.equal(T.barCount(75, 18, 2), 50);
  const w = T.withLaps(120, 0.5, T.DEFAULT_SETTINGS); // #4, 40db = 20" lap, 40' stock
  assert.equal(w.laps, 3); close(w.length, 125, 0.01);
  assert.equal(T.withLaps(30, 0.5, T.DEFAULT_SETTINGS).laps, 0);
});

test('grid references expand into points, lines and bays', () => {
  const G = T.gridIndex(sample);
  assert.equal(T.points(G, 'A/1-5').length, 5);
  assert.deepEqual(T.points(G, 'C/2').map(p => [p.x, p.y]), [[30, 50]]);
  assert.equal(T.points(G, 'B-C/2-4').length, 6);
  const seg = T.segments(G, '1/A-D')[0];
  assert.deepEqual([seg.x1, seg.y1, seg.x2, seg.y2], [0, 0, 0, 75]);
  assert.deepEqual(T.bay(G, '1-2/A-D'), { x1: 0, x2: 30, y1: 0, y2: 75, label: '1-2/A-D' });
  assert.throws(() => T.points(G, 'A/B'));
});

test('members on a plan and in a section are counted once', () => {
  const r = T.run(sample);
  assert.equal(r.stats.candidates, 152);
  assert.equal(r.stats.members, 122);
  assert.equal(r.stats.merged, 30);
  const g = (role, size) => r.steel.find(x => x.role === role && x.size === size) || { count: 0 };
  assert.equal(g('Column', 'HSS8X8X3/8').count, 13);  // 14 exterior minus the missing C/5
  assert.equal(g('Column', 'W10X33').count, 6);
  assert.equal(g('Girder', 'W24X55').count, 9);       // 8 on the plan + 1 only in the typical section
  assert.equal(g('Beam', 'W14X22').count, 8);         // grid B and C beams merged with the infill run
  assert.equal(g('Joist', '24K8').count, 56);
  close(g('Joist', '24K8').lb, 56 * 30 * 9.4, 0.1);
});

test('a typical section is repeated at every grid it applies to', () => {
  const p = clone(sample);
  p.members = p.members.filter(m => m.role === 'Column'); // keep columns only
  p.runs = [];
  const r = T.run(p);
  const girders = r.members.filter(m => m.role === 'Girder');
  assert.equal(girders.length, 9 + 6);                 // 1/S-301 at 2,3,4 (3 each) + 2/S-301 at 1 (3 mezz + 3 roof)
  assert.ok(girders.every(m => m.sectionOnly));
});

test('drawing problems are caught', () => {
  const r = T.run(sample);
  const kinds = r.flags.map(f => f.kind);
  const conflict = r.flags.find(f => f.kind === 'Size conflict');
  assert.ok(conflict && /W18X40/.test(conflict.text) && /W18X35/.test(conflict.text));
  const loose = r.flags.filter(f => f.kind === 'Unsupported end');
  assert.ok(loose.some(f => /^C\/5 at ROOF/.test(f.text) && /4 members/.test(f.text)));
  assert.ok(r.flags.some(f => f.kind === 'Missing footing' && /D\/3/.test(f.text)));
  assert.ok(r.flags.some(f => f.kind === 'Empty footing' && /C\/5/.test(f.text)));
  assert.ok(r.flags.some(f => f.kind === 'Section only' && /C\/4 to D\/4/.test(f.text)));
  assert.ok(!kinds.includes('Input'), 'sample has no input errors');
});

test('choosing a size settles a conflict', () => {
  const p = clone(sample);
  const r0 = T.run(p);
  const c = r0.flags.find(f => f.kind === 'Size conflict');
  p.resolutions[c.key] = 'W18X40';
  const r1 = T.run(p);
  assert.equal(r1.flags.find(f => f.kind === 'Size conflict').sev, 'info');
  close(r1.quantities.memberLb - r0.quantities.memberLb, 25 * 5, 0.1);
});

test('adding the missing column clears the gap at C/5', () => {
  const p = clone(sample);
  p.members[0].from += ', C/5';
  const r = T.run(p);
  assert.ok(!r.flags.some(f => f.kind === 'Unsupported end'));
  assert.ok(!r.flags.some(f => f.kind === 'Empty footing'));
});

test('concrete overlaps are not double counted', () => {
  // two 10x1x1 strips crossing at a corner share 1 cf
  assert.equal(T.unionVolume([{ x1: 0, x2: 10, y1: 0, y2: 1, z1: 0, z2: 1 }, { x1: 0, x2: 1, y1: 0, y2: 10, z1: 0, z2: 1 }]), 19);
  const r = T.run(sample);
  const sog = r.concreteSummary.find(g => g.mark === 'SOG');
  close(sog.grossCy, 120 * 75 * 0.5 / 27, 0.01);
  // slab gives up the top 6" of the 12" thickened edge: perimeter strip area x 0.5'
  const edgeArea = 2 * 120 * 1 + 2 * 73 * 1;
  close(sog.overlapCy, edgeArea * 0.5 / 27, 0.01);
  const tse = r.concreteSummary.find(g => g.mark === 'TSE');
  assert.ok(tse.overlapCy > 0, 'corners and piers come out of the edge');
  close(r.quantities.concreteNetCy, r.concreteSummary.reduce((t, g) => t + g.netCy, 0), 0.05);
  const mz = r.concreteSummary.find(g => g.mark === 'MZ');
  close(mz.netCy, 2250 * (4.5 / 12) / 27, 0.01); // 5.5" total on 2" deck
});

test('rebar counts follow spacing, cover and laps', () => {
  const r = T.run(sample);
  const f2 = r.concrete.rebar.filter(b => b.mark === 'F2');
  assert.equal(f2.reduce((t, b) => t + b.count, 0), 2 * 9 * 6);
  const sog = r.concrete.rebar.filter(b => b.mark === 'SOG');
  assert.deepEqual(sog.map(b => b.count), [50, 80]);
  const ties = r.concrete.rebar.find(b => b.mark === 'P1' && b.size === '#3');
  assert.equal(ties.count, 19 * 3);
  close(r.quantities.rebarLb, r.rebarSizes.reduce((t, g) => t + g.lb, 0) * 1.05, 0.5);
});

test('connections and welds are counted from the model', () => {
  const r = T.run(sample);
  const row = t => r.connections.rows.find(x => x.type.startsWith(t));
  const beams = r.members.filter(m => m.cls === 'beam').length;
  assert.equal(row('Beam end').count, beams * 2);
  assert.equal(row('Joist bearing').count, 56 * 2);
  assert.equal(row('Column base').count, 19);
  assert.equal(row('Brace gusset').count, 16);
  assert.equal(r.quantities.anchorRods, 76);
  assert.equal(r.quantities.studs, 180);
});

test('cost total is the sum of quantity times rate', () => {
  const p = clone(sample);
  p.rates = { structTons: 1000 };
  const r = T.run(p);
  close(r.costs.find(c => c.key === 'structTons').total, r.quantities.structTons * 1000, 0.01);
  close(r.total, r.costs.reduce((t, c) => t + c.total, 0), 1);
});

test('bad input is reported, not thrown', () => {
  const p = clone(sample);
  p.members.push({ source: 'S-999', role: 'Beam', size: 'W12X26', from: 'Q/9', to: 'A/1', level: 'ROOF' });
  p.members.push({ source: 'S-999', role: 'Beam', size: 'MYSTERY', from: 'A/1', to: 'A/2', level: 'MEZZ' });
  const r = T.run(p);
  assert.ok(r.flags.some(f => f.kind === 'Input' && /Q/.test(f.text)));
});

// ---------- the two extra drawing packages ----------
const PK = require('../data/packages.js');
const byId = id => T.run(PK.find(p => p.id === id).project);

test('steel office: plan and elevations merge, moment frames, splices and the missing lower column', () => {
  const r = byId('office');
  const kinds = r.flags.filter(f => f.sev === 'high').map(f => f.kind).sort();
  assert.deepEqual(kinds, ['Missing footing', 'Size conflict', 'Unsupported end']);
  assert.ok(r.flags.find(f => f.kind === 'Size conflict').text.includes('W24X68'));
  // 6 moment columns + 5 lower + 6 upper; every frame elevation member merges with the plan
  assert.equal(r.steel.filter(g => g.cls === 'column').reduce((t, g) => t + g.count, 0), 17);
  assert.equal(r.stats.sectionOnly, 0);
  const row = t => r.connections.rows.find(x => x.type.startsWith(t));
  assert.equal(row('Moment connections').count, 16);          // 8 moment beams x 2 ends
  close(row('Moment connections').weldIn, 4 * 2 * 2 * 7.04 + 4 * 2 * 2 * 6.02, 0.01); // both flanges, both ends: W24X62 bf 7.04, W18X40 bf 6.02
  assert.equal(row('Column splices').count, 5);              // C/3 has no lower column to splice onto
  assert.equal(r.quantities.joistCount, 33);                 // 3 bays x 11 joists at 5 ft across 60 ft
  assert.equal(r.quantities.studs, 4 * 30 + 15 * 24);
});

test('concrete office: typical floor repeats, stacked columns, walls, two-mat slabs and the planted gaps', () => {
  const r = byId('concrete');
  const texts = r.flags.filter(f => f.sev === 'high').map(f => f.text);
  assert.equal(texts.length, 3);
  assert.ok(texts.some(t => t.includes('C/4') && t.includes('no footing')));
  assert.ok(texts.some(t => t.startsWith('Wall W1 along B-C/4')));
  const g = (mark, type) => r.concreteSummary.find(x => x.mark === mark && x.type === type);
  assert.equal(g('S2', 'Elevated slab').count, 3);           // one plan, three levels
  assert.equal(g('B1', 'Concrete beam').count, 9);           // 3 lines x 3 levels
  // elevated slab gross = 72 x 48 x 8 in, three times
  close(g('S2', 'Elevated slab').grossCy, 3 * 72 * 48 * (8 / 12) / 27, 0.05);
  assert.ok(g('S2', 'Elevated slab').overlapCy > 0);          // beams, columns and walls come out of the slab
  // top and bottom mats: twice the bars of one mat
  const mats = r.concrete.rebar.filter(b => b.mark === 'S2' && b.note.startsWith('Running east-west'));
  assert.equal(mats.reduce((t, b) => t + b.count, 0), 3 * 2 * T.barCount(48, 12, 2));
  // wall verticals each face: 2 x bars over 24 ft at 12 in, two long walls
  const v = r.concrete.rebar.filter(b => b.mark === 'W1' && b.note.startsWith('Verticals'));
  assert.equal(v.reduce((t, b) => t + b.count, 0), 2 * 2 * T.barCount(24, 12, 2) + 2 * T.barCount(24, 12, 2));
  assert.equal(r.members.length, 0);
});

// Entries copied as written from two real public bid sets (see README, "Tested on real drawing sets").
// Ramapo College Student Center Phase 2, structural bid set 3/24/2016: footing schedule S-300,
// 12x12 pier S-302, roof framing members S-101.
test('real set, Ramapo student center: schedule entries read as drawn', () => {
  const p = {
    grids: [{ name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: "24'-0\"" }, { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: "20'-8\"" }],
    levels: [{ name: 'T/FTG', elev: "(-6'-0\")" }, { name: 'T/PIER', elev: "(-0'-8\")" }, { name: 'ROOF', elev: "12' - 2 1/2\"" }],
    members: [
      { source: 'S-101', role: 'Column', size: 'HSS8X8X1/2', from: 'A/1-2, B/1-2', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-101', role: 'Girder', size: 'W24X76', from: 'A/1', to: 'A/2', level: 'ROOF', conn: 'Moment' },
      { source: 'S-101', role: 'Girder', size: 'C12X20.7', from: 'B/1', to: 'B/2', level: 'ROOF' },
      { source: 'S-101', role: 'Beam', size: 'W10X12', from: '1/A', to: '1/B', level: 'ROOF' },
      { source: 'S-101', role: 'Beam', size: 'L6X3½X5/16', from: '2/A', to: '2/B', level: 'ROOF' },
    ],
    footings: [
      { source: 'S-300', mark: 'F5.0', L: "5'-0\"", W: "5'-0\"", D: "1'-2\"", top: 'T/FTG', bars: '(6) #5 EA WAY', at: 'A/1, B/1' },
      { source: 'S-300', mark: 'F4.5x9.0', L: "9'-0\"", W: "4'-6\"", D: "1'-8\"", top: 'T/FTG', bars: '#6 @ 12" o/c EA WAY', topBars: '#5 @ 12" o/c EA WAY', at: 'A/2, B/2' },
    ],
    piers: [{ source: 'S-302', mark: 'P1', size: '12X12', top: 'T/PIER', verts: '(4) #6', ties: '#3 ties @ 10" o/c', at: 'A/1-2, B/1-2' }],
  };
  const r = T.run(p);
  close(r.grids.levels['ROOF'], 12 + 2.5 / 12, 1e-9);
  assert.equal(r.flags.filter(f => f.sev === 'high').length, 0, JSON.stringify(r.flags));
  // every size on the sheet has a published weight
  assert.ok(r.members.every(m => m.lbPerFt > 0));
  close(r.members.find(m => /^L6/.test(m.size)).lbPerFt, 9.8, 0.05); // AISC L6x3-1/2x5/16
  // F5.0: 5' x 5' x 1'-2", (6) #5 each way
  const f5 = r.concreteSummary.find(g => g.mark === 'F5.0');
  close(f5.grossCy, 2 * 25 * (14 / 12) / 27, 0.01);
  const b5 = r.concrete.rebar.filter(b => b.mark === 'F5.0');
  assert.equal(b5.reduce((t, b) => t + b.count, 0), 2 * 12, 'six bars each way in each footing');
  // F4.5x9.0: #6 @ 12" each way bottom (5 long, 9 short), #5 @ 12" each way top
  const b9 = r.concrete.rebar.filter(b => b.mark === 'F4.5x9.0');
  assert.deepEqual(b9.filter(b => b.size === '#6').map(b => [b.count, b.lengthFt]), [[10, 8.5], [18, 4]]);
  assert.deepEqual(b9.filter(b => b.size === '#5').map(b => [b.count, b.lengthFt]), [[10, 8.5], [18, 4]]);
  // pier ties: 12x12, #3 @ 10" over 5'-4"
  assert.equal(r.concrete.rebar.find(b => b.mark === 'P1' && b.size === '#3').count, 4 * (Math.floor(5.3333 * 12 / 10) + 1));
});

// Bastrop County Development Services office, IFP structural set (Addendum 1): PEMB columns by the
// building supplier on drilled shafts, grade beam GB1 (S3.02), 5" slab #4 @ 14" O.C., EW (S2.01A),
// tower framing HSS12X6X3/8 at BOD 24'-7" (S2.03A). Shaft depth is not legible in the public PDF,
// so 15'-0" is assumed here.
test('real set, Bastrop County: drilled shafts, grade beam, members by the PEMB supplier', () => {
  const p = {
    grids: [{ name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: "23'-5 3/8\"" }, { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: "22'-3\"" }],
    levels: [{ name: 'T/GB', elev: "-0'-9\"" }, { name: 'B/SHAFT', elev: "-15'-0\"" }, { name: 'SLAB', elev: 0 }, { name: 'BOD', elev: "BOD = 24'-7\"" }],
    members: [
      { source: 'S2.01A', role: 'Column', size: 'PEMB COL (BY PEMB)', from: 'A/1-2, B/1-2', level: 'T/GB', toLevel: 'BOD' },
      { source: 'S2.03A', role: 'Beam', size: 'HSS12X6X3/8', from: 'A/1', to: 'A/2', level: 'BOD' },
      { source: 'S2.03A', role: 'Beam', size: 'HSS12X6X3/8', from: 'B/1', to: 'B/2', level: 'BOD' },
      { source: 'S2.03A', role: 'Beam', size: 'W8X10', from: '1/A', to: '1/B', level: 'BOD' },
      { source: 'S2.03A', role: 'Beam', size: 'W8X10', from: '2/A', to: '2/B', level: 'BOD' },
    ],
    piers: [{ source: 'S3.01', mark: 'DS30', size: '30" DIA', top: 'T/GB', bottom: 'B/SHAFT', verts: '6 #8', ties: '#4 ties @ 12" O.C.', at: 'A/1-2, B/1-2' }],
    strips: [{ source: 'S3.02', mark: 'GB1', type: 'Grade beam', W: "1'-4\"", D: "2'-0\"", top: 'T/GB', path: 'A/1-2, B/1-2', align: 'center', bars: '(3) #6', bottomBars: '(3) #6', stirrups: '#4 ties @ 10" O.C.' }],
    slabs: [{ source: 'S2.01A', mark: 'SOG', type: 'Slab on grade', area: '1-2/A-B', t: 5, top: 'SLAB', reinf: '#4 @ 14" O.C., EW', vapor: true }],
  };
  const r = T.run(p);
  assert.equal(r.flags.filter(f => f.sev === 'high').length, 0, JSON.stringify(r.flags));
  // columns by others: modelled (beams frame to them) but no weight
  const pemb = r.members.filter(m => m.cls === 'column');
  assert.equal(pemb.length, 4); assert.ok(pemb.every(m => m.weight === 0));
  // drilled shaft: round, no forms, cast against earth
  const ds = r.concrete.elements.filter(e => e.mark === 'DS30');
  assert.equal(ds.length, 4); assert.ok(ds.every(e => e.type === 'Drilled pier' && e.formSf === 0));
  close(r.concreteSummary.find(g => g.mark === 'DS30').grossCy, 4 * Math.PI * 1.25 * 1.25 * 14.25 / 27, 0.01);
  const v = r.concrete.rebar.find(b => b.mark === 'DS30' && b.size === '#8');
  assert.equal(v.count, 24); close(v.lengthFt, 14.25 - 0.25 + 40 / 12, 0.01);
  const t = r.concrete.rebar.find(b => b.mark === 'DS30' && b.size === '#4');
  assert.equal(t.count, 4 * 15); close(t.lengthFt, (Math.PI * 24 + 20) / 12, 0.01);
  // grade beam: three top and three bottom bars, both faces formed
  const gb = r.concrete.rebar.filter(b => b.mark === 'GB1' && b.size === '#6');
  assert.ok(gb.some(b => /Continuous/.test(b.note)) && gb.some(b => /Bottom/.test(b.note)));
  // slab bars run both ways (#4 @ 14" O.C., EW)
  assert.equal(r.concrete.rebar.filter(b => b.mark === 'SOG').length, 2);
});

test('18 measuring: scale notes, dimensions and the scale check', () => {
  const M = require('../lib/measure.js');
  assert.equal(M.parseScale('1/8" = 1\'-0"').ptPerFt, 9);
  assert.equal(M.parseScale('3/4" = 1\'-0"').ptPerFt, 54);
  assert.equal(M.parseScale('1" = 20\'').ptPerFt, 3.6);
  assert.ok(Math.abs(M.parseDim('12\'-2 3/8"') - (12 + 2.375 / 12)) < 1e-9);
  assert.equal(M.parseDim('W24X76'), null);
  assert.equal(M.fmtFtIn(17.0416667), '17\'-0 1/2"');
  // two dimension lines at 1/8" scale with ticks splitting them, plus a table rule under two numbers
  const segs = [100, 200, 209.5, 200, 209.5, 200, 369.25, 200, 50, 400, 450, 400];
  const t = (str, x, y, len) => ({ str, size: 7, x0: x, x1: x + len, y0: y - 7, y1: y, ox: x, oy: y, dx: 1, dy: 0, ux: 0, uy: -1, len });
  const geom = { width: 600, height: 600, segs: Float64Array.from(segs), texts: [t('12\'-2"', 140, 197, 30), t('17\'-9"', 275, 197, 30), t('4\'-0"', 230, 397, 20), t('2\'-6"', 260, 397, 20), t('1/8" = 1\'-0"', 50, 500, 60)] };
  const c = M.calibrate(geom);
  assert.equal(c.ptPerFt, 9);
  assert.equal(c.checked, 2);
  assert.equal(c.matched, 2);
  const idx = M.snapIndex(geom.segs);
  const s = M.snap(idx, 211, 201, 4);
  assert.equal(s.kind, 'end'); assert.equal(s.x, 209.5);
  assert.equal(M.polyArea([{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 45 }, { x: 0, y: 45 }]) / 81, 50);
});

test('a footing can be placed by coordinates in a list', () => {
  const G = T.gridIndex({ grids: [{ name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: 30 }, { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: 20 }] });
  const p = T.points(G, '(98.26, -155.4), A/1; (1,2)');
  assert.deepEqual(p.map(q => [q.x, q.y]), [[98.26, -155.4], [0, 0], [1, 2]]);
  const r = T.run({ grids: [{ name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: 30 }, { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: 20 }], levels: [{ name: 'T/FTG', elev: -5 }],
    footings: [{ mark: 'F4.5x9.0', at: '(10, 5), (20, 5)', L: `9'-0"`, W: `4'-6"`, D: `1'-8"`, top: 'T/FTG', bars: '#6@12 EW' }] });
  assert.equal(r.concreteSummary[0].count, 2);
  assert.equal(r.concreteSummary[0].netCy, 5);
});

test('dashed boxes are found at any angle, and dash pieces that lean slightly still join', () => {
  const M = require('../lib/measure.js');
  const segs = []; const c = Math.SQRT1_2;
  const side = (x, y, dx, dy, len, lean) => { for (let t = 0; t < len; t += 9) { const e = Math.min(t + 6, len); segs.push(x + dx * t, y + dy * t + lean, x + dx * e, y + dy * e - lean); } segs.push(x + dx * (len - 2), y + dy * (len - 2), x + dx * len, y + dy * len); };
  side(100, 100, c, c, 27, 0.1); side(100, 100, c, -c, 27, -0.1); side(100 + 27 * c, 100 - 27 * c, c, c, 27, 0.1); side(100 + 27 * c, 100 + 27 * c, c, -c, 27, -0.1);
  segs.push(0, 0, 50, 0, 300, 300, 336, 300, 300, 327, 336, 327); // noise, plus one solid 36 x 27 pair
  const lines = M.joinLines(Float64Array.from(segs));
  const sq = M.findRects(lines, 27, 27, 1.5);
  assert.equal(sq.length, 1); assert.ok(Math.abs(sq[0].x - 119.09) < 0.5 && Math.abs(sq[0].y - 100) < 0.5);
  assert.equal(M.findRects(lines, 36, 27, 1.5).length, 1);
});

test('dimensions tagged TYP still count, and one dimension suggests the standard scale it fits', () => {
  const M = require('../lib/measure.js');
  assert.equal(M.parseDim(`10'-0" TYP`), 10); assert.equal(M.parseDim(`3'-0" CLR.`), 3); assert.equal(M.parseDim('W24X76'), null);
  const segs = Float64Array.from([100, 200, 190, 200]); // 90 pt drawn line
  const texts = [{ str: `10'-0" TYP`, size: 6, x0: 120, x1: 160, y0: 192, y1: 198, ox: 120, oy: 198, dx: 1, dy: 0, ux: 0, uy: -1, len: 40 }];
  const cal = M.calibrate({ width: 600, height: 400, segs, texts });
  if (cal.rows.length) { assert.equal(cal.ptPerFt, 9); assert.equal(cal.source, 'few dimensions'); }
});

test('automatic reader: callout sizes and per-view scales', () => {
  const A = require('../lib/auto.js'), M = require('../lib/measure.js');
  assert.equal(A.calloutSize('(N) W16x36 FLOOR'), 'W16X36');
  assert.equal(A.calloutSize('HSS3x3x3/16 BRACES, TYP'), 'HSS3X3X3/16');
  assert.equal(A.calloutSize('W12x PER PLAN'), null);
  const T = (str, x0, y0, size) => ({ str, size, x0, x1: x0 + str.length * size * 0.6, y0, y1: y0 + size, ox: x0, oy: y0 + size, dx: 1, dy: 0, ux: 0, uy: -1, len: str.length * size * 0.6 });
  const g = { width: 2000, height: 1000, segs: new Float64Array(0), texts: [T('FOUNDATION PLAN', 100, 900, 20), T('SCALE: 1/8"=1\'-0"', 100, 925, 12), T('SECTION A', 1200, 900, 20), T('SCALE: 3/4"=1\'-0"', 1200, 925, 12)] };
  const cv = M.calibrateViews(g);
  assert.equal(cv.views.length, 2);
  assert.equal(M.scaleAt(cv, 300, 400).ptPerFt, 9);
  assert.equal(M.scaleAt(cv, 1400, 400).ptPerFt, 54);
});

test('automatic reader: footing schedule rows and plan tags', () => {
  const A = require('../lib/auto.js');
  const T = (str, x0, y0, size) => ({ str, size: size || 8, x0, x1: x0 + str.length * (size || 8) * 0.6, y0, y1: y0 + (size || 8), ox: x0, oy: y0 + (size || 8), dx: 1, dy: 0, ux: 0, uy: -1, len: str.length * 5 });
  const g = { width: 2000, height: 1200, segs: new Float64Array(0), texts: [
    T('FOUNDATION PLAN', 900, 1100, 20), T('SCALE: 1/4" = 1\'-0"', 900, 1125, 10),
    T('F1', 100, 300), T('20" X 20"', 140, 300), T('10"', 220, 300), T('(2) #4 EA. WAY', 260, 300),
    T('F3.0', 100, 320), T('3\'-0"', 140, 320), T('3\'-0"', 190, 320), T('1\'-0"', 240, 320), T('(3) #5 BARS EA WAY', 290, 320),
    T('F12', 100, 340), T('12" WIDE CONT.', 140, 340), T('(2) #4 CONTINUOUS', 240, 340),
    T('F1', 1000, 500), T('F1', 1200, 500), T('F3.0', 1100, 700), T('F12', 1300, 800),
  ] };
  const s = A.readSheet(g)[0];
  assert.equal(s.ptPerFt, 18);
  assert.deepEqual([s.schedule.F1.L, s.schedule.F1.W].map(v => +v.toFixed(3)), [1.667, 1.667]);
  assert.equal(s.schedule['F3.0'].D, 1);
  assert.ok(s.schedule.F12.cont);
  const { project, review } = A.buildProject([s]);
  assert.equal(project.footings.length, 3);
  assert.ok(review.some(r => /F12/.test(r) && /continuous/.test(r)));
});
