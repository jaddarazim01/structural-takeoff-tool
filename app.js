/* Page logic: editing the drawing inputs, running the takeoff, drawing results. */
{
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 0) => (n == null || isNaN(n)) ? '' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const money = n => '$' + fmt(n, 0);
  const clone = o => JSON.parse(JSON.stringify(o));
  const STORE = 'structural-takeoff-v1';

  let project = null, result = null, viewer = null, isSample = true, selFlag = -1, pkgId = 'warehouse';
  const PACKAGES = [{ id: 'warehouse', name: 'One-story steel warehouse', project: window.SAMPLE_PROJECT }].concat(window.MORE_PACKAGES || []);
  const NOTES = {
    warehouse: "Sample package: a fictional 120' × 75' steel warehouse with a mezzanine, read from five fictional sheets. Planted mistakes: a column left off the schedule, a column with no footing, a section that disagrees with the plan, and a girder shown only in a section.",
    office: "Sample package: a fictional 90' × 60' two-story steel medical office with moment frames, X-braced bays, a composite second floor and a joist roof. Planted mistakes: a moment frame elevation that disagrees with the plan, and a lower column left off the schedule.",
    concrete: "Sample package: a fictional 72' × 48' three-story cast-in-place concrete office, with one typical floor plan used for three levels, stacked columns and a stair core. Planted mistakes: a footing left off the schedule, and a core wall with no footing under it.",
  };

  // ---------- input tables ----------
  const ROLES = ['Column', 'Girder', 'Beam', 'Edge beam', 'Joist', 'Joist girder', 'Brace', 'Lintel', 'Girt', 'Purlin', 'Post'];
  const EDITORS = [
    { key: 'grids', title: 'Grids', hint: 'Numbered grids run north-south (X axis); lettered grids run east-west (Y axis). Location in feet.', cols: [['name', 'Grid', 'narrow'], ['axis', 'Axis', 'sel', ['X', 'Y']], ['at', 'Location (ft or 24\'-6")', 'num']] },
    { key: 'levels', title: 'Levels', hint: 'Top of steel, top of footing, top of pier and so on, in feet from top of slab.', cols: [['name', 'Level'], ['elev', 'Elevation (ft or -2\'-9")', 'num']] },
    { key: 'members', title: 'Framing plans and column schedule', hint: 'One row per piece, or a list of points for columns (A/1-5). Braces go from a point and level to another point and level. A typical floor plan can list several levels: L2, L3, L4. Mark moment-frame beams Moment.', cols: [['source', 'Sheet'], ['role', 'Role', 'sel', ROLES], ['size', 'Size'], ['from', 'From'], ['to', 'To'], ['level', 'Level(s)'], ['toLevel', 'To level'], ['conn', 'Connection', 'sel', ['Shear', 'Moment']], ['studs', 'Studs', 'num'], ['lbPerFt', 'lb/ft if not listed', 'num']] },
    { key: 'runs', title: 'Infill beams and joists at a spacing', hint: 'Members spanning a bay at a spacing, like "24K8 @ 5\'-0" o.c.". The bay edges are not included.', cols: [['source', 'Sheet'], ['role', 'Role', 'sel', ROLES], ['size', 'Size'], ['bay', 'Bay'], ['span', 'Spans along', 'sel', ['X', 'Y']], ['spacing', 'Spacing (ft)', 'num'], ['level', 'Level(s)'], ['studs', 'Studs each', 'num'], ['bridgingRows', 'Bridging rows', 'num'], ['lbPerFt', 'lb/ft if not listed', 'num']] },
    { key: 'sections', title: 'Sections', hint: 'A typical section is repeated at every grid listed.', cols: [['id', 'Section'], ['title', 'Title'], ['at', 'Applies at grids']] },
    { key: 'sectionMembers', title: 'Members shown in sections', hint: 'From and to are the grids across the section (A, B, C...).', cols: [['section', 'Section'], ['role', 'Role', 'sel', ROLES], ['size', 'Size'], ['from', 'From grid', 'narrow'], ['to', 'To grid', 'narrow'], ['level', 'Level(s)'], ['toLevel', 'To level'], ['conn', 'Connection', 'sel', ['Shear', 'Moment']]] },
    { key: 'footings', title: 'Footing schedule', hint: 'Size in feet or as drawn (4\'-6"). Bars as written on the schedule: 9-#6 EW, (6) #5 EA WAY or #5 @ 12" O.C. EW.', cols: [['source', 'Sheet'], ['mark', 'Mark', 'narrow'], ['L', 'L (ft)', 'num'], ['W', 'W (ft)', 'num'], ['D', 'Depth (ft)', 'num'], ['top', 'Top level'], ['bars', 'Bottom bars'], ['topBars', 'Top bars'], ['at', 'Locations']] },
    { key: 'piers', title: 'Piers and concrete columns', hint: 'Size in inches: 24X24, or 30 DIA for a round pier. A round pier with a bottom level is a drilled shaft. Leave Bottom empty to start at the footing under it; give a bottom level for an upper-story column. One row per story tier.', cols: [['source', 'Sheet'], ['mark', 'Mark', 'narrow'], ['size', 'Size (in or DIA)'], ['bottom', 'Bottom level'], ['top', 'Top level'], ['verts', 'Verticals'], ['ties', 'Ties'], ['at', 'Locations']] },
    { key: 'strips', title: 'Concrete beams, grade beams, strip footings and thickened edges', hint: 'Width and depth in feet; depth is measured down from the top level. Path is grid lines like A/1-5. A typical floor can list several levels.', cols: [['source', 'Sheet'], ['mark', 'Mark', 'narrow'], ['type', 'Type', 'sel', ['Thickened slab edge', 'Grade beam', 'Strip footing', 'Concrete beam']], ['W', 'W (ft)', 'num'], ['D', 'Depth (ft)', 'num'], ['top', 'Top level(s)'], ['path', 'Path'], ['bars', 'Top / cont. bars'], ['bottomBars', 'Bottom bars'], ['stirrups', 'Stirrups'], ['align', 'Sits', 'sel', ['inside', 'center']]] },
    { key: 'walls', title: 'Concrete walls', hint: 'Thickness in inches, from a bottom level to a top level. Bars as #5@12 EF (each face).', cols: [['source', 'Sheet'], ['mark', 'Mark', 'narrow'], ['path', 'Path'], ['t', 'Thick (in)', 'num'], ['bottom', 'Bottom level'], ['top', 'Top level'], ['verts', 'Verticals'], ['horiz', 'Horizontals'], ['align', 'Sits', 'sel', ['center', 'inside']]] },
    { key: 'slabs', title: 'Slabs and deck', hint: 'Thickness in inches (total, for slab on deck). Reinforcing as #4@18 EW, #4@12 EW T&B (two mats) or WWF 6X6-W2.9XW2.9.', cols: [['source', 'Sheet'], ['mark', 'Mark', 'narrow'], ['type', 'Type', 'sel', ['Slab on grade', 'Slab on deck', 'Elevated slab', 'Roof deck']], ['area', 'Bay'], ['t', 'Thick (in)', 'num'], ['deckDepth', 'Deck depth (in)', 'num'], ['deck', 'Deck'], ['top', 'Top level(s)'], ['reinf', 'Reinforcing'], ['vapor', 'Vapor retarder', 'chk']] },
  ];

  function renderEditors() {
    $('editors').innerHTML = EDITORS.map(ed => {
      const rows = project[ed.key] || [];
      return `<div class="editor"><div class="row-between"><h3>${esc(ed.title)}</h3><span class="sub">${rows.length} row${rows.length === 1 ? '' : 's'}</span></div><p class="sub">${esc(ed.hint)}</p>
        <div class="scroll"><table><thead><tr>${ed.cols.map(c => `<th>${esc(c[1])}</th>`).join('')}<th></th></tr></thead><tbody>
        ${rows.map((r, i) => `<tr>${ed.cols.map(([k, , t, opts]) => {
          const id = `in-${ed.key}-${i}-${k}`;
          if (t === 'sel') return `<td><select id="${id}" data-t="${ed.key}" data-i="${i}" data-k="${k}" aria-label="${esc(k)}">${opts.map(o => `<option${String(r[k] || opts[0]) === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></td>`;
          if (t === 'chk') return `<td><input type="checkbox" id="${id}" data-t="${ed.key}" data-i="${i}" data-k="${k}" style="min-width:0;width:24px"${r[k] ? ' checked' : ''} aria-label="${esc(k)}"></td>`;
          return `<td><input id="${id}" class="${t === 'narrow' || t === 'num' ? 'narrow' : ''}" ${t === 'num' && !['at', 'elev', 'L', 'W', 'D'].includes(k) ? 'inputmode="decimal"' : ''} data-t="${ed.key}" data-i="${i}" data-k="${k}" value="${esc(r[k])}" aria-label="${esc(k)}"></td>`;
        }).join('')}<td><button type="button" class="del" data-del="${ed.key}" data-i="${i}" aria-label="Delete row">×</button></td></tr>`).join('')}
        </tbody></table></div><button type="button" class="add" data-add="${ed.key}">Add row</button> <button type="button" class="add" data-csv="${ed.key}">Import CSV</button> <button type="button" class="add" data-tpl="${ed.key}">CSV template</button></div>`;
    }).join('');
  }

  // ---------- settings ----------
  const SETTINGS = [
    ['footingCover', 'Footing cover (in)'], ['pierCover', 'Pier tie cover (in)'], ['slabCover', 'Slab edge cover (in)'],
    ['lapDb', 'Lap splice (bar diameters)'], ['stockLength', 'Rebar stock length (ft)'], ['rebarWaste', 'Rebar waste (%)'],
    ['concreteWaste', 'Concrete waste (%)'], ['deckWaste', 'Deck waste (%)'], ['vaporLap', 'Vapor retarder laps (%)'], ['wwfLap', 'Wire fabric laps (%)'],
    ['connectionAllowance', 'Connection plates and misc. (% of member weight)'], ['basePlate', 'Base plate (PL t X b X n)'],
    ['anchorRodsPerColumn', 'Anchor rods per column'], ['gussetWeldPerEnd', 'Gusset weld per brace end (in)'], ['braceWeldPerEnd', 'Brace-to-gusset weld per end (in)'],
  ];
  function renderSettings() {
    const s = Object.assign({}, Takeoff.DEFAULT_SETTINGS, project.settings);
    $('settingsForm').innerHTML = SETTINGS.map(([k, l]) => `<label>${esc(l)}<input id="set-${k}" data-set="${k}" value="${esc(s[k])}" ${k === 'basePlate' ? '' : 'inputmode="decimal"'}></label>`).join('');
  }

  // ---------- run + draw ----------
  function run() {
    result = Takeoff.run(project);
    $('sampleNote').hidden = !isSample;
    $('sampleNote').textContent = NOTES[pkgId] || '';
    drawStats(); drawFlags(); drawTakeoff(); drawMembers();
    if (viewer) viewer.setModel(result);
    save();
  }

  function drawStats() {
    const s = result.stats, q = result.quantities;
    const fix = result.flags.filter(f => f.sev === 'high').length;
    $('stats').innerHTML = [
      ...(s.candidates ? [[`${s.candidates} → ${s.members}`, `pieces on the drawings → in the model`], [s.merged, 'repeats counted once']]
        : [[result.concrete.elements.length, 'concrete pieces in the model'], [result.concrete.rebar.length, 'bar marks on the bar list']]),
      [fmt(q.structTons + q.joistTons, 1), 'tons of steel and joists'],
      [fmt(q.concreteNetCy, 0), `CY concrete, ${fmt(s.overlapCy, 1)} CY overlap removed`],
      [fmt(q.rebarLb / 2000, 2), 'tons of rebar'],
      [fix, `item${fix === 1 ? '' : 's'} to fix before pricing`],
      [money(result.total), 'priced at sample rates', 'money'],
    ].map(([b, t, c]) => `<div class="stat ${c || ''}"><b>${esc(b)}</b><span>${esc(t)}</span></div>`).join('');
  }

  function drawFlags() {
    const fl = result.flags;
    $('reviewTitle').textContent = fl.length ? `Drawing review: ${fl.length} item${fl.length > 1 ? 's' : ''}` : 'Drawing review';
    const label = { high: 'Fix', medium: 'Confirm', info: 'Settled' };
    $('flags').innerHTML = fl.length ? fl.map((f, i) => `<li class="flag ${f.sev}${i === selFlag ? ' sel' : ''}" data-flag="${i}" tabindex="0"><b>${label[f.sev]}: ${esc(f.kind)}</b>${esc(f.text)}
      ${f.choices ? `<div class="choose">${f.choices.map(c => `<button type="button" data-res="${esc(f.key)}" data-size="${esc(c)}" class="${(project.resolutions || {})[f.key] === c ? 'on' : ''}">Use ${esc(c)}</button>`).join('')}</div>` : ''}</li>`).join('')
      : '<li class="ok">No conflicts or gaps found. Every member lands on a support and every column has a footing.</li>';
  }

  function drawTakeoff() {
    const q = result.quantities;
    $('costTable').innerHTML = `<thead><tr><th>Item</th><th class="n">Quantity</th><th>Unit</th><th class="n">Unit cost</th><th class="n">Total</th></tr></thead><tbody>
      ${result.costs.map(c => `<tr><td>${esc(c.label)}</td><td class="n">${fmt(c.qty, c.unit === 'TON' || c.unit === 'CY' ? 2 : 0)}</td><td>${c.unit}</td>
        <td class="n"><input class="rate" id="rate-${c.key}" data-rate="${c.key}" value="${c.rate}" inputmode="decimal" aria-label="Unit cost for ${esc(c.label)}"></td><td class="n">${money(c.total)}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td></td><td></td><td></td><td class="n big">${money(result.total)}</td></tr></tbody>`;
    $('steelTable').innerHTML = `<thead><tr><th>Size</th><th>Role</th><th class="n">Count</th><th class="n">LF</th><th class="n">lb/ft</th><th class="n">lb</th></tr></thead><tbody>
      ${result.steel.map(g => `<tr><td><b>${esc(g.size)}</b></td><td>${esc(g.role)}</td><td class="n">${g.count}</td><td class="n">${fmt(g.lf, 0)}</td><td class="n">${fmt(g.lbPerFt, 2)}</td><td class="n">${fmt(g.lf * (g.lbPerFt || 0), 0)}</td></tr>`).join('')}
      <tr><td colspan="5">Connection plates and misc. (${result.settings.connectionAllowance}%)</td><td class="n">${fmt(q.allowLb, 0)}</td></tr>
      <tr><td colspan="5">Base plates</td><td class="n">${fmt(q.basePlateLb, 0)}</td></tr>
      <tr class="tot"><td colspan="4">Structural steel</td><td colspan="2" class="n">${fmt(q.structTons, 2)} tons</td></tr>
      <tr class="tot"><td colspan="4">Steel joists (${q.joistCount})</td><td colspan="2" class="n">${fmt(q.joistTons, 2)} tons</td></tr></tbody>`;
    const cn = result.connections;
    $('connTable').innerHTML = `<thead><tr><th>Connection</th><th class="n">Count</th><th class="n">Bolts</th><th class="n">Weld LF</th></tr></thead><tbody>
      ${cn.rows.map(r => `<tr><td>${esc(r.type)}<br><span class="sub">${esc(r.weld)}</span></td><td class="n">${r.count}</td><td class="n">${r.bolts || ''}</td><td class="n">${fmt(r.weldLf, 1)}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td></td><td class="n">${cn.bolts}</td><td class="n">${fmt(cn.weldLf, 1)}</td></tr>
      <tr><td>Shear studs</td><td class="n">${q.studs}</td><td></td><td></td></tr><tr><td>Anchor rods</td><td class="n">${q.anchorRods}</td><td></td><td></td></tr>
      <tr><td>Joist bridging (LF)</td><td class="n">${fmt(q.bridgingLf, 0)}</td><td></td><td></td></tr></tbody>`;
    $('concTable').innerHTML = `<thead><tr><th>Element</th><th class="n">Count</th><th class="n">Gross CY</th><th class="n">Overlap</th><th class="n">Net CY</th><th class="n">SFCA</th></tr></thead><tbody>
      ${result.concreteSummary.map(g => `<tr><td><b>${esc(g.mark)}</b> ${esc(g.type)}</td><td class="n">${g.count}</td><td class="n">${fmt(g.grossCy, 2)}</td><td class="n">${g.overlapCy ? '−' + fmt(g.overlapCy, 2) : ''}</td><td class="n">${fmt(g.grossCy - g.overlapCy, 2)}</td><td class="n">${fmt(g.formSf, 0)}</td></tr>`).join('')}
      <tr class="tot"><td>Net, plus ${result.settings.concreteWaste}% waste</td><td></td><td></td><td></td><td class="n">${fmt(q.concreteOrderCy, 1)}</td><td class="n">${fmt(q.formSf, 0)}</td></tr>
      ${q.finishSf ? `<tr><td colspan="4">Slab finishing</td><td colspan="2" class="n">${fmt(q.finishSf)} SF</td></tr>` : ''}
      ${q.vaporSf ? `<tr><td colspan="4">Vapor retarder with laps</td><td colspan="2" class="n">${fmt(q.vaporSf)} SF</td></tr>` : ''}
      ${q.roofDeckSf ? `<tr><td colspan="4">Roof deck with waste</td><td colspan="2" class="n">${fmt(q.roofDeckSf)} SF</td></tr>` : ''}
      ${q.floorDeckSf ? `<tr><td colspan="4">Floor deck with waste</td><td colspan="2" class="n">${fmt(q.floorDeckSf)} SF</td></tr>` : ''}</tbody>`;
    $('rebarTable').innerHTML = `<thead><tr><th>Size</th><th class="n">LF</th><th class="n">lb/ft</th><th class="n">lb</th></tr></thead><tbody>
      ${result.rebarSizes.map(g => `<tr><td><b>${g.size}</b></td><td class="n">${fmt(g.lf, 0)}</td><td class="n">${g.lbPerFt}</td><td class="n">${fmt(g.lb, 0)}</td></tr>`).join('')}
      <tr class="tot"><td>With ${result.settings.rebarWaste}% waste</td><td></td><td></td><td class="n">${fmt(q.rebarLb, 0)}</td></tr>
      ${q.wwfSf ? `<tr><td colspan="3">Welded wire fabric with laps (SF)</td><td class="n">${fmt(q.wwfSf)}</td></tr>` : ''}</tbody>`;
    $('barList').innerHTML = `<thead><tr><th>Mark</th><th>Size</th><th class="n">Count</th><th class="n">Length</th><th class="n">lb</th><th>Description</th></tr></thead><tbody>
      ${result.concrete.rebar.map(b => `<tr><td>${esc(b.mark)}</td><td>${b.size}</td><td class="n">${b.count}</td><td class="n">${fmt(b.lengthFt, 2)}'</td><td class="n">${fmt(b.lb, 0)}</td><td>${esc(b.note)}</td></tr>`).join('')}</tbody>`;
  }

  function memberTags(m) {
    return [m.dupCount ? `<span class="tag dup">drawn ${m.dupCount + 1}×</span>` : '', m.sectionOnly ? '<span class="tag sec">section only</span>' : '',
      m.conflict ? `<span class="tag bad">${m.resolved ? 'chosen' : 'conflict'}: ${esc(m.conflict.join(' / '))}</span>` : ''].join('');
  }
  function drawMembers() {
    const f = ($('memberFilter').value || '').trim().toUpperCase();
    const gl = result.gridLabelOf;
    const rows = result.members.filter(m => !f || [m.id, m.size, m.role, gl(m.a), gl(m.b), m.sources.join(' ')].join(' ').toUpperCase().includes(f));
    $('memberCount').textContent = `Member list: ${rows.length} of ${result.members.length}`;
    $('memberTable').innerHTML = `<thead><tr><th>ID</th><th>Size</th><th>Role</th><th>From</th><th>To</th><th class="n">Length</th><th class="n">lb</th><th>Shown on</th></tr></thead><tbody>
      ${rows.slice(0, 400).map(m => `<tr data-member="${esc(m.key)}"><td>${m.id}</td><td><b>${esc(m.size)}</b></td><td>${esc(m.role)}</td><td>${esc(gl(m.a))}</td><td>${esc(gl(m.b))}</td><td class="n">${fmt(m.length, 2)}'</td><td class="n">${fmt(m.weight, 0)}</td><td>${esc(m.sources.join(', '))} ${memberTags(m)}</td></tr>`).join('')}</tbody>`;
  }

  function showPick(data) {
    const box = $('pick');
    if (!data) { box.hidden = true; viewer && viewer.select([]); return; }
    if (data.concrete) {
      const e = data.concrete;
      box.innerHTML = `<button class="x" type="button" data-close aria-label="Close">×</button><h4>${esc(e.mark)} ${esc(e.type)}</h4><dl><dt>At</dt><dd>${esc(e.label)}</dd><dt>Gross</dt><dd>${fmt(e.grossCf / 27, 2)} CY</dd><dt>Net</dt><dd>${fmt(e.netCf / 27, 2)} CY</dd><dt>Sheet</dt><dd>${esc(e.src)}</dd></dl>`;
      box.hidden = false; viewer && viewer.select([]); return;
    }
    const m = result.members.find(x => x.key === data.key);
    if (!m) return;
    box.innerHTML = `<button class="x" type="button" data-close aria-label="Close">×</button><h4>${m.id} · ${esc(m.size)}</h4><dl>
      <dt>Role</dt><dd>${esc(m.role)}</dd><dt>From</dt><dd>${esc(result.gridLabelOf(m.a))}</dd><dt>To</dt><dd>${esc(result.gridLabelOf(m.b))}</dd>
      <dt>Length</dt><dd>${fmt(m.length, 2)} ft</dd><dt>Weight</dt><dd>${fmt(m.weight, 0)} lb (${fmt(m.lbPerFt, 2)} lb/ft)</dd>
      <dt>Shown on</dt><dd>${esc(m.sources.join(', '))}</dd></dl><div>${memberTags(m)}</div>`;
    box.hidden = false; viewer && viewer.select([m.key]);
  }

  // ---------- state ----------
  function save() { try { localStorage.setItem(STORE, JSON.stringify({ project, isSample, pkgId })); } catch (e) { /* storage may be blocked */ } }
  function load(p, sample, id) {
    project = Object.assign({ settings: {}, rates: {}, resolutions: {} }, clone(p)); isSample = !!sample; pkgId = id || (sample ? 'warehouse' : ''); selFlag = -1;
    $('pkgSelect').value = PACKAGES.some(x => x.id === pkgId) ? pkgId : '';
    renderEditors(); renderSettings(); $('pick').hidden = true; run();
  }
  $('pkgSelect').innerHTML = PACKAGES.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('') + '<option value="" disabled>Your project</option>';
  $('pkgSelect').addEventListener('change', e => { const p = PACKAGES.find(x => x.id === e.target.value); if (p) { load(p.project, true, p.id); toast(`${p.name} loaded.`); } });
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => ({ v: 1, project, isSample, pkgId }));

  let timer = 0;
  const rerun = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
  const numKeys = new Set(['at', 'elev', 'studs', 'lbPerFt', 'spacing', 'bridgingRows', 'L', 'W', 'D', 't', 'deckDepth']); // 'L2, L3' level lists stay text

  document.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.t) {
      const row = project[t.dataset.t][+t.dataset.i];
      const k = t.dataset.k;
      row[k] = t.type === 'checkbox' ? t.checked : (numKeys.has(k) && t.value !== '' && !isNaN(+t.value) ? +t.value : t.value); // 4'-6" stays text; the engine reads feet and inches
      isSample = false; pkgId = ''; $('pkgSelect').value = ''; rerun();
    } else if (t.dataset.rate) { const v = parseFloat(t.value); if (!isNaN(v)) { project.rates[t.dataset.rate] = v; clearTimeout(timer); timer = setTimeout(() => { result = Takeoff.run(project); drawStats(); const f = document.activeElement && document.activeElement.id; drawTakeoff(); if (f && $(f)) { $(f).focus(); const el = $(f); el.setSelectionRange && el.setSelectionRange(el.value.length, el.value.length); } save(); }, 400); } }
    else if (t.dataset.set) { const v = t.value; project.settings[t.dataset.set] = t.dataset.set === 'basePlate' ? v : (isNaN(+v) || v === '' ? Takeoff.DEFAULT_SETTINGS[t.dataset.set] : +v); rerun(); }
    else if (t.id === 'memberFilter') drawMembers();
  });
  document.addEventListener('change', e => { if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') e.target.dispatchEvent(new Event('input', { bubbles: true })); });

  document.addEventListener('click', e => {
    const t = e.target.closest('button, [data-flag], [data-member]');
    if (!t) return;
    if (t.dataset.res) { project.resolutions[t.dataset.res] = t.dataset.size; run(); toast(`Using ${t.dataset.size}. The choice is saved with the project.`); return; }
    if (t.dataset.flag != null) {
      selFlag = +t.dataset.flag; const f = result.flags[selFlag];
      document.querySelectorAll('.flag').forEach(el => el.classList.toggle('sel', +el.dataset.flag === selFlag));
      if (viewer) { viewer.select(f.members || []); $('pick').hidden = true; }
      if (window.innerWidth < 900) $('viewer').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (t.dataset.member) { document.querySelector('[data-tab="takeoff"]').click(); showPick({ key: t.dataset.member }); $('viewer').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    if (t.dataset.add) { const ed = EDITORS.find(x => x.key === t.dataset.add); project[ed.key] = project[ed.key] || []; const last = project[ed.key][project[ed.key].length - 1]; project[ed.key].push(last ? Object.assign({}, last) : {}); isSample = false; renderEditors(); run(); return; }
    if (t.dataset.del) { project[t.dataset.del].splice(+t.dataset.i, 1); isSample = false; renderEditors(); run(); return; }
    if (t.dataset.csv) { csvTarget = t.dataset.csv; $('csvInput').click(); return; }
    if (t.dataset.tpl) { const ed = EDITORS.find(x => x.key === t.dataset.tpl); download(`${ed.key}-template.csv`, new Blob([ed.cols.map(c => c[1]).join(',') + '\n'], { type: 'text/csv' })); return; }
    if (t.dataset.close != null) { showPick(null); return; }
    if (t.dataset.view) { document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b === t)); viewer && viewer.setView(t.dataset.view); return; }
    if (t.dataset.layer) { t.classList.toggle('on'); viewer && viewer.show(t.dataset.layer, t.classList.contains('on')); return; }
    if (t.dataset.tab) {
      document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b === t)));
      document.querySelectorAll('.tab').forEach(s => { s.hidden = s.id !== 'tab-' + t.dataset.tab; });
    }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.flag != null) e.target.click(); });

  // ---------- files ----------
  let platformDownloads = null;
  if (window.claude && typeof window.claude.use === 'function') window.claude.use('downloads').then(d => { platformDownloads = d; }).catch(() => {});
  function download(name, blob) {
    if (platformDownloads) return platformDownloads.save({ filename: name, data: blob }).then(() => true, err => {
      const code = err && err.code;
      toast(code === 'declined' ? 'Download cancelled.' : code === 'rate_limited' ? 'A download prompt is already open.' : 'Downloads are not available in this view.');
      return false;
    });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    return Promise.resolve(true);
  }
  const slug = () => ((project.info && project.info.name) || 'takeoff').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'takeoff';
  // a project read from drawings on the Measure tab
  function loadProject(p, note) { load(p, false, ''); save(); toast(note || 'Takeoff built from the drawings.'); }
  window.TakeoffApp = { download, toast, loadProject };
  $('btnExport').addEventListener('click', () => {
    const bytes = XlsxExport.buildTakeoffWorkbook(result, project);
    const open = result.flags.filter(f => f.sev === 'high').length;
    download(`Structural-Takeoff-${slug()}.xlsx`, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      .then(ok => ok && toast(open ? `Exported. ${open} item${open > 1 ? 's' : ''} on the Review tab still need fixing.` : 'Exported to Excel.'));
  });
  $('btnSave').addEventListener('click', () => download(`${slug()}.takeoff.json`, new Blob([JSON.stringify(project, null, 1)], { type: 'application/json' })).then(ok => ok && toast('Project saved.')));
  $('fileInput').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then(txt => { const p = JSON.parse(txt); if (!p.grids) throw new Error('no grids'); load(p, false); toast('Project opened.'); })
      .catch(() => toast('That file is not a takeoff project.')).finally(() => { e.target.value = ''; });
  });

  // CSV import: header names match the column titles (or keys); rows are added to that table.
  let csvTarget = null;
  function parseCsv(txt) {
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < txt.length; i++) {
      const c = txt[i];
      if (q) { if (c === '"' && txt[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter(r => r.some(v => v.trim()));
  }
  const csvInput = document.createElement('input'); csvInput.type = 'file'; csvInput.accept = '.csv,text/csv'; csvInput.id = 'csvInput'; csvInput.hidden = true; document.body.appendChild(csvInput);
  csvInput.addEventListener('change', () => {
    const f = csvInput.files[0]; const ed = EDITORS.find(x => x.key === csvTarget); if (!f || !ed) return;
    f.text().then(txt => {
      const [head, ...rows] = parseCsv(txt);
      const norm = v => String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
      const map = head.map(h => { const c = ed.cols.find(c => norm(c[0]) === norm(h) || norm(c[1]) === norm(h)); return c ? c[0] : null; });
      if (!map.some(Boolean)) throw new Error('no matching columns');
      const add = rows.map(r => { const o = {}; map.forEach((k, i) => { if (k && r[i] != null && r[i].trim() !== '') { const v = r[i].trim(); o[k] = numKeys.has(k) && !isNaN(+v) ? +v : (k === 'vapor' ? /^(y|yes|true|1|x)$/i.test(v) : v); } }); return o; });
      project[ed.key] = (project[ed.key] || []).concat(add); isSample = false; renderEditors(); run();
      toast(`Added ${add.length} row${add.length === 1 ? '' : 's'} to ${ed.title}.`);
    }).catch(() => toast('That CSV has no columns matching this table. Use the CSV template.')).finally(() => { csvInput.value = ''; });
  });

  let toastT = 0;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200); }

  // ---------- start ----------
  function start(saved) {
    let why = '';
    if (!window.THREE) why = 'the 3D library did not load';
    try { viewer = window.TakeoffViewer.create($('scene'), showPick); } catch (e) { viewer = null; }
    if (!viewer && !why) why = 'this browser has 3D graphics (WebGL) turned off or busy';
    if (!viewer) {
      // a canvas that tried WebGL can't draw in 2D, so swap in a fresh one for the flat view
      const old = $('scene'), cv = old.cloneNode(false); old.replaceWith(cv);
      try { viewer = window.TakeoffViewer.create2d(cv, showPick); } catch (e) { viewer = null; }
    }
    $('loading').hidden = !!viewer;
    if (!viewer) $('loading').textContent = `The model view could not start (${why}). The takeoff below still works.`;
    else if (viewer.flat) toast(`Showing a flat view of the model because ${why}. Plan, Elevation and the tilted view still work.`);
    let stored = saved && saved.project ? saved : null;
    if (!stored) { try { stored = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { stored = null; } }
    if (stored && stored.project && stored.project.grids) load(stored.project, stored.isSample, stored.pkgId); else load(window.SAMPLE_PROJECT, true, 'warehouse');
  }
  if (hot && hot.ready) hot.ready(start); else start(hot && hot.data);
}
