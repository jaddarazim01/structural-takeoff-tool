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
  assert.deepEqual(T.parseBars('9-#6 EW'), { count: 9, size: '#6', each: true, cont: false, tb: false });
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
