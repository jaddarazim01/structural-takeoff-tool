// Compare a project the reader built (auto.mjs OUT json) with a set's answer key: node tests/check-ref.js out.json tests/ref/cn78066.json
const fs = require('fs'), T = require('../lib/takeoff.js');
const { project } = JSON.parse(fs.readFileSync(process.argv[2])), ref = JSON.parse(fs.readFileSync(process.argv[3]));
const bad = {}, add = (k, m) => (bad[k] = bad[k] || []).push(m), P = s => (s || '').match(/-?[\d.]+/g);
// grids: names and spacing
for (const ax of ['X', 'Y']) { const got = project.grids.filter(g => g.axis === ax);
  Object.entries(ref.grids[ax]).forEach(([n, at]) => { const g = got.find(q => q.name === n); if (!g) add('missing', `grid ${n}`); else if (Math.abs(g.at - at) > 1) add('wrong size', `grid ${n} at ${g.at} (key ${at})`); });
  got.filter(g => !(g.name in ref.grids[ax])).forEach(g => add('extra', `grid ${g.name}${ax}`)); }
Object.entries(ref.levels).forEach(([n, z]) => { const l = project.levels.find(q => q.name === n); if (!l) add('missing', `level ${n}`); else if (Math.abs(l.elev - z) > 0.5) add('wrong size', `level ${n} at ${l.elev} (key ${z})`); });
// outside the footprint
const F = ref.footprint, out = (x, y) => x < F.x[0] - F.tol || x > F.x[1] + F.tol || y < F.y[0] - F.tol || y > F.y[1] + F.tol;
project.members.forEach(m => [m.from, m.to].filter(Boolean).forEach(s => { const q = P(s); if (q && out(+q[0], +q[1])) add('outside footprint', `${m.size} ${m.role}`); }));
project.footings.forEach(f => { const q = P(f.at); if (q && out(+q[0], +q[1])) add('outside footprint', `footing ${f.mark}`); });
// slabs, walls, footings by mark
ref.slabs.forEach(s => { const g = (project.slabs || []).filter(q => q.top === s.level && q.mark === s.mark); if (!g.length) add('missing', `${s.level} ${s.mark} ${s.type}`); else if (g.some(q => Math.abs(q.t - s.t) > 0.1)) add('wrong size', `${s.level} ${s.mark} thickness`); });
(project.slabs || []).forEach(q => { if (!ref.slabs.some(s => s.level === q.top && s.mark === q.mark) && q.type !== 'Roof deck') add('extra', `${q.top} ${q.mark}`); });
ref.walls.forEach(w => { const g = (project.walls || []).filter(q => q.mark === w.mark); if (!g.length) add('missing', `wall ${w.mark}`); else if (g.some(q => q.t !== w.t)) add('wrong size', `wall ${w.mark} thickness`); });
ref.footings.forEach(f => { const g = project.footings.filter(q => q.mark === f.mark); if (!g.length) { add('missing', `footing ${f.mark}`); return; }
  if (g.some(q => Math.min(Math.abs(q.L - f.W), Math.abs(q.W - f.W)) > 0.3 || Math.abs(q.D - f.D) > 0.2)) add('wrong size', `footing ${f.mark} size`);
  if (f.lf) { const lf = g.reduce((t, q) => t + Math.max(q.L, q.W), 0); if (Math.abs(lf - f.lf) > f.lf * 0.15) add('wrong size', `footing ${f.mark} ${lf.toFixed(0)} LF (key ${f.lf})`); } });
const r = T.run(project), total = Object.values(bad).reduce((t, v) => t + v.length, 0);
console.log(`${ref.set}: ${total} mismatches. Concrete ${r.quantities.concreteNetCy.toFixed(0)} CY, rebar ${Math.round(r.quantities.rebarLb)} lb, steel ${r.quantities.structTons.toFixed(0)} tons.`);
Object.entries(bad).forEach(([k, v]) => { const c = {}; v.forEach(x => c[x] = (c[x] || 0) + 1); console.log(`  ${k}: ${v.length}  ${Object.entries(c).slice(0, 8).map(([x, n]) => n > 1 ? `${x} x${n}` : x).join('; ')}`); });
process.exitCode = total ? 1 : 0;
