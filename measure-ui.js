/* Measure PDF tab: open a vector drawing, read its scale, click to measure. */
(function () {
  'use strict';
  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const say = m => { $('mStatus').textContent = m; };
  const app = () => window.TakeoffApp || {};

  let lib = null, doc = null, pageNo = 1, page = null, geom = null, idx = null, cal = null, lines = null;
  let ptPerFt = null, zoom = 1, fit = 1, tool = 'length', draft = [], hover = null, renderTask = null;
  const items = []; // { label, kind, value, unit, page, pts, ptPerFt }
  let fileName = 'drawing';

  function loadLib() {
    if (lib) return Promise.resolve(lib);
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = () => { lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; res(lib); };
      s.onerror = () => rej(new Error('The PDF reader did not load. Check the connection and try again.'));
      document.head.appendChild(s);
    });
  }

  $('pdfInput').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    fileName = f.name.replace(/\.pdf$/i, '');
    try {
      say('Opening the PDF…');
      await loadLib();
      doc = await lib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
      const sel = $('mPage'); sel.innerHTML = '';
      for (let i = 1; i <= doc.numPages; i++) sel.add(new Option(`Page ${i}`, i));
      sel.disabled = false;
      await openPage(1);
    } catch (err) { say(err.message || 'That file could not be opened as a PDF.'); }
  });
  $('mPage').addEventListener('change', e => openPage(+e.target.value));

  async function openPage(n) {
    pageNo = n; draft = []; hover = null;
    say(`Reading the line work on page ${n}…`);
    page = await doc.getPage(n);
    geom = await Measure.readPage(page, lib);
    idx = Measure.snapIndex(geom.segs); lines = null;
    cal = Measure.calibrate(geom);
    // page title from the largest text, for the scale list
    const notes = {};
    geom.texts.forEach(t => { const s = Measure.parseScale(t.str); if (s) { const k = s.ptPerFt.toFixed(4); (notes[k] = notes[k] || { ...s, n: 0 }).n++; } });
    const sel = $('mScale'); sel.innerHTML = '';
    Object.values(notes).sort((a, b) => b.n - a.n).forEach(s => sel.add(new Option(`${s.label}${s.n > 1 ? ` (${s.n} views)` : ''}`, s.ptPerFt)));
    if (cal.fitted) sel.add(new Option(`From the dimensions (${(cal.fitted / 72).toFixed(4)}" per ft)`, cal.fitted));
    // the usual printed scales, for sheets whose words are drawn as lines and can't be read
    const common = document.createElement('optgroup'); common.label = 'Scale printed on the sheet';
    Measure.STANDARD_SCALES
      .filter(([, v]) => !Object.keys(notes).includes(v.toFixed(4))).forEach(([t, v]) => common.appendChild(new Option(t, v)));
    sel.appendChild(common);
    sel.add(new Option('Set by a known length…', 'set'));
    sel.disabled = false;
    ptPerFt = cal.ptPerFt;
    if (ptPerFt) {
      sel.value = String(cal.source === 'dimensions' ? cal.fitted : ptPerFt);
      if (cal.source === 'few dimensions') say(cal.warning);
    } else sel.value = 'set';
    drawCheck();
    const vw = $('mView').clientWidth - 2;
    fit = Math.max(0.1, vw / geom.width); zoom = fit;
    await render();
    status();
  }

  $('mScale').addEventListener('change', e => {
    if (e.target.value === 'set') { setTool('calibrate'); return; }
    ptPerFt = +e.target.value; redrawItems(); status();
  });

  function status() {
    if (!geom) return;
    const segs = geom.segs.length / 4;
    if (segs < 50) { say('This page has almost no line work, so it is probably a scan. Use Set scale and measure by clicking, without snapping.'); return; }
    if (!ptPerFt) { say("No scale could be read on this sheet (its words may be drawn as lines). Pick the scale printed under the view title from the Scale list, or pick Set scale and click two ends of a known length."); return; }
    const sc = $('mScale').selectedOptions[0];
    let m = `Scale ${sc ? sc.textContent : ''}.`;
    if (cal.checked) m += ` ${cal.matched} of ${cal.checked} written dimensions measure within 1/2" at this scale.`;
    if (cal.warning) m += ' ' + cal.warning;
    m += tool === 'calibrate' ? ' Click two ends of a length you know.' : tool === 'count' ? ' Click each item, then Finish.' : ' Click points, then double click or Finish.';
    say(m);
  }

  function drawCheck() {
    const rows = cal.rows || [];
    $('mCheckWrap').hidden = !rows.length;
    if (!rows.length) return;
    const bad = rows.filter(r => !r.ok).length;
    $('mCheckSum').textContent = `Scale check: ${rows.length - bad} of ${rows.length} written dimensions match the drawn length${bad ? `, ${bad} to look at` : ''}`;
    $('mCheck').innerHTML = '<tr><th>Written</th><th>Measured</th><th>Difference</th></tr>' + rows
      .sort((a, b) => (a.ok - b.ok) || (b.ft - a.ft))
      .map(r => `<tr><td>${esc(r.text)}</td><td>${Measure.fmtFtIn(r.measFt)}</td><td class="${r.ok ? '' : 'bad'}">${r.diffIn >= 0 ? '+' : ''}${r.diffIn.toFixed(2)}"</td></tr>`).join('');
  }

  async function render() {
    const c = $('mPdf'), o = $('mOver');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxSide = 8000;
    const k = Math.min(zoom * dpr, maxSide / Math.max(geom.width, geom.height));
    const vp = page.getViewport({ scale: k });
    c.width = vp.width; c.height = vp.height;
    const W = geom.width * zoom, H = geom.height * zoom;
    c.style.width = W + 'px'; c.style.height = H + 'px';
    o.width = Math.round(W * dpr); o.height = Math.round(H * dpr); o.style.width = W + 'px'; o.style.height = H + 'px';
    if (renderTask) try { renderTask.cancel(); } catch (e) { /* already done */ }
    renderTask = page.render({ canvasContext: c.getContext('2d'), viewport: vp });
    try { await renderTask.promise; } catch (e) { /* cancelled by a newer zoom */ }
    redrawItems();
  }

  document.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.mzoom != null && geom) {
      const d = +t.dataset.mzoom, view = $('mView');
      const cx = (view.scrollLeft + view.clientWidth / 2) / zoom, cy = (view.scrollTop + view.clientHeight / 2) / zoom;
      zoom = d === 0 ? fit : Math.max(fit / 2, Math.min(8, zoom * (d > 0 ? 1.6 : 1 / 1.6)));
      render().then(() => { view.scrollLeft = cx * zoom - view.clientWidth / 2; view.scrollTop = cy * zoom - view.clientHeight / 2; });
    }
    if (t.dataset.mtool) setTool(t.dataset.mtool);
    if (t.dataset.mdel != null) { items.splice(+t.dataset.mdel, 1); list(); redrawItems(); }
  });
  function setTool(name) {
    finish(); tool = name; draft = [];
    document.querySelectorAll('[data-mtool]').forEach(b => b.classList.toggle('on', b.dataset.mtool === name));
    status(); redrawItems();
  }

  function toPt(ev) {
    const r = $('mOver').getBoundingClientRect();
    const x = (ev.clientX - r.left) / zoom, y = (ev.clientY - r.top) / zoom;
    return ev.altKey || !idx ? { x, y, kind: 'free' } : Measure.snap(idx, x, y, 9 / zoom);
  }
  let raf = 0;
  $('mOver').addEventListener('pointermove', ev => {
    if (!geom) return;
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; hover = toPt(ev); redrawItems(); });
  });
  $('mOver').addEventListener('click', ev => {
    if (!geom) return;
    const p = toPt(ev);
    if (ev.detail === 2) return; // the double click finishes
    draft.push(p);
    if (tool === 'calibrate' && draft.length === 2) return calibrateFrom(draft);
    $('mFinish').disabled = false;
    redrawItems();
  });
  $('mOver').addEventListener('dblclick', () => finish());
  $('mFinish').addEventListener('click', () => finish());
  document.addEventListener('keydown', e => {
    if ($('tab-measure').hidden) return;
    if (e.key === 'Enter') finish();
    if (e.key === 'Escape') { draft = []; redrawItems(); }
    if (e.key === 'Backspace' && draft.length && e.target === document.body) { draft.pop(); redrawItems(); }
  });

  function calibrateFrom(pts) {
    const pt = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    draft = [];
    const ans = window.prompt('How long is that, as drawn? For example 24\'-6" or 30.5', '');
    const ft = ans && window.Shapes ? Shapes.ftIn(ans) : parseFloat(ans);
    if (!ft || !isFinite(ft) || ft <= 0 || pt < 1) { say('Scale not changed. Pick Set scale and try again.'); setTool('length'); return; }
    ptPerFt = pt / ft;
    const sel = $('mScale');
    const o = new Option(`Set from ${Measure.fmtFtIn(ft)} (${(ptPerFt / 72).toFixed(4)}" per ft)`, ptPerFt);
    sel.add(o, sel.options.length - 1); sel.value = String(ptPerFt);
    setTool('length');
  }

  function finish() {
    if (!geom || !draft.length) return;
    if (!ptPerFt) { say('Set the scale first: pick Set scale and click two ends of a known length.'); draft = []; redrawItems(); return; }
    const pts = draft.slice(); draft = [];
    $('mFinish').disabled = true;
    let it = null;
    if (tool === 'length' && pts.length >= 2) it = { kind: 'Length', value: Measure.polyLength(pts) / ptPerFt, unit: 'ft' };
    else if (tool === 'area' && pts.length >= 3) it = { kind: 'Area', value: Measure.polyArea(pts) / ptPerFt / ptPerFt, unit: 'sf', perim: Measure.polyLength(pts.concat([pts[0]])) / ptPerFt };
    else if (tool === 'count') it = { kind: 'Count', value: pts.length, unit: 'ea' };
    if (it) {
      Object.assign(it, { label: `${it.kind} ${items.filter(x => x.kind === it.kind).length + 1}`, page: pageNo, pts, ptPerFt });
      items.push(it); list();
    }
    redrawItems();
  }

  // Find every box of one size on the sheet (footings, pads, piers), solid or dashed, at any angle
  // ---- read the whole set automatically ----
  // Tesseract.js 5 and its English data ship with the tool (vendor/tesseract), so OCR needs no outside site
  const TESS_DIR = new URL('vendor/tesseract/', location.href).href;
  const TESS = TESS_DIR + 'tesseract.min.js';
  let tessLoad = null;
  function loadTess() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    return tessLoad || (tessLoad = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = TESS;
      s.onload = () => res(window.Tesseract); s.onerror = () => { tessLoad = null; rej(new Error('the OCR reader did not load')); };
      document.head.appendChild(s);
    }));
  }
  // OCR of one page, for sheets saved with no text: runs here, on this computer
  async function ocrPage(pg, worker) {
    const dpi = 200, vp = pg.getViewport({ scale: dpi / 72 });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    // CAD lettering renders as thin grey hairlines; make every inked pixel solid black so OCR sees whole strokes
    const img = ctx.getImageData(0, 0, c.width, c.height), px = img.data;
    for (let i = 0; i < px.length; i += 4) { const v = (px[i] * 3 + px[i + 1] * 6 + px[i + 2]) / 10 < 215 ? 0 : 255; px[i] = px[i + 1] = px[i + 2] = v; }
    ctx.putImageData(img, 0, 0);
    const { data } = await worker.recognize(c, {}, { blocks: true });
    const out = AutoTakeoff.textsFromOcr(data, dpi);
    // a second pass with the sheet turned a quarter turn reads lettering that runs up the page (tags along side walls)
    const r = document.createElement('canvas'); r.width = c.height; r.height = c.width;
    const rx = r.getContext('2d'); rx.translate(r.width, 0); rx.rotate(Math.PI / 2); rx.drawImage(c, 0, 0);
    c.width = c.height = 0;
    const turned = await worker.recognize(r, {}, { blocks: true });
    r.width = r.height = 0;
    return out.concat(AutoTakeoff.textsFromOcrRotated(turned.data, dpi, pg.getViewport({ scale: 1 }).height));
  }
  $('mAuto').addEventListener('click', async () => {
    if (!doc) { say('Open a drawing PDF first.'); return; }
    const btn = $('mAuto'); btn.disabled = true;
    const sheets = [], notes = [], geoms = [], need = [];
    const workers = [];
    const t0 = performance.now();
    try {
      // first every page's own text and lines (fast), then OCR only for pages saved with no text
      for (let i = 1; i <= doc.numPages; i++) {
        say(`Reading page ${i} of ${doc.numPages}…`);
        const pg = await doc.getPage(i);
        const g = await Measure.readPage(pg, lib);
        geoms[i] = g;
        if (g.texts.length < 30) need.push({ i, pg });
      }
      if (need.length) {
        // two OCR workers side by side on computers with 4 or more cores; one page per worker at a time
        const nW = Math.min(need.length, (navigator.hardwareConcurrency || 2) >= 4 ? 2 : 1);
        let done = 0;
        const tick = () => say(`${need.length} page${need.length > 1 ? 's have' : ' has'} no text in the PDF, so the lettering is being read with OCR on this computer: ${done} of ${need.length} done…`);
        tick();
        try {
          const T = await loadTess();
          for (let k = 0; k < nW; k++) { const w = await T.createWorker('eng', 1, { workerPath: TESS_DIR + 'worker.min.js', corePath: TESS_DIR, langPath: TESS_DIR + 'lang', gzip: true }); await w.setParameters({ tessedit_pageseg_mode: '11' }); workers.push(w); }
          const queue = need.slice();
          await Promise.all(workers.map(async w => {
            for (let job = queue.shift(); job; job = queue.shift()) {
              const ts = performance.now();
              try {
                const add = await ocrPage(job.pg, w); geoms[job.i].texts.push(...add);
                const sc = add.filter(t => /SCALE/i.test(t.str)).map(t => `"${t.str}"`).slice(0, 3).join(', ');
                job.note = `Page ${job.i}: no text in the PDF, so ${add.length} lines of lettering were read with OCR in ${Math.round((performance.now() - ts) / 1000)} s. ${sc ? `It read the scale note as ${sc}.` : 'It found no scale note.'} Check sizes it read against the sheet.`;
              } catch (e) { job.note = `Page ${job.i}: no text in the PDF, and OCR could not run (${e.message}).`; }
              done++; tick();
            }
          }));
        } catch (e) { need.forEach(j => { j.note = j.note || `Page ${j.i}: no text in the PDF, and OCR could not run (${e.message}).`; }); }
        need.forEach(j => notes.push(j.note));
        notes.push(`OCR read ${need.length} page${need.length > 1 ? 's' : ''} in ${Math.round((performance.now() - t0) / 1000)} s using ${workers.length || 1} worker${workers.length > 1 ? 's' : ''}.`);
      }
      for (let i = 1; i <= doc.numPages; i++) for (const sh of AutoTakeoff.readSheet(geoms[i])) { sh.page = i; sheets.push(sh); }
    } finally { workers.forEach(w => w.terminate()); btn.disabled = false; }
    const { project, review } = AutoTakeoff.buildProject(sheets, { name: fileName });
    const rows = sheets.map(sh => `<tr><td>${sh.page}</td><td>${esc(sh.sheet || sh.title || '')}</td><td>${esc(sh.level || '')}</td><td>${sh.ptPerFt ? esc((sh.views.find(v => v.ptPerFt === sh.ptPerFt) || {}).label || (sh.ptPerFt / 72).toFixed(4) + '" per ft') : 'none'}</td><td>${sh.grids.length}</td><td>${sh.members.length}</td><td>${(sh.footings || []).length}</td></tr>`).join('');
    $('mAutoBody').innerHTML = `<table class="tbl"><thead><tr><th>Page</th><th>Sheet</th><th>Floor</th><th>Scale</th><th>Grids</th><th>Members</th><th>Footings</th></tr></thead><tbody>${rows}</tbody></table>` +
      `<h4>To check</h4><ul>${notes.concat(review).map(r => `<li>${esc(r)}</li>`).join('')}</ul>` +
      (((project && project.info && project.info.missing) || []).length ? `<h4>Missing sizes</h4><p>The drawings leave these to someone else. Type the size you're given and the takeoff updates.</p>` + project.info.missing.map(m => `<div class="row" data-miss="${esc(m.id)}">${esc(m.label)}: ${m.fields.map(([k, l]) => `<label>${esc(l)} <input type="number" step="0.1" min="0" data-k="${esc(k)}" style="width:6em"></label>`).join(' ')} <button type="button" class="btn" data-addmiss="${esc(m.id)}">Add</button></div>`).join('') : '');
    $('mAutoBody').querySelectorAll('[data-addmiss]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.addmiss, row = b.closest('[data-miss]'), vals = {}; row.querySelectorAll('input[data-k]').forEach(i => { vals[i.dataset.k] = i.value; });
      if (!AutoTakeoff.applyMissing(project, id, vals)) { say('Type a size above zero in each box first.'); return; }
      app().loadProject && app().loadProject(project, 'Added with the size you typed. See the Takeoff tab.'); say('Added with the size you typed. The takeoff and 3D model now include it.');
    }));
    $('mAutoOut').hidden = false; $('mAutoOut').open = true;
    const n = project ? project.members.length + project.footings.length : 0;
    if (!n) { say('Nothing could be placed from this set. The list below says what was read on each page.'); return; }
    app().loadProject && app().loadProject(project, `Read ${project.members.length} members and ${project.footings.length} footings from ${fileName}. See the Takeoff tab.`);
    const stories = project.levels.filter(l => !/T\/FTG|FOUNDATION|ROOF/i.test(l.name)).length || 1;
    say(`Read ${project.members.length} steel members and ${project.footings.length} footings, ${stories} stor${stories > 1 ? 'ies' : 'y'} plus the roof. The takeoff and 3D model now show them; the list below says what to check.${project.info && project.info.otherFraming ? ` ${project.info.otherFraming}` : ''}`);
  });

  $('mFind').addEventListener('click', () => {
    if (!geom) { say('Open a drawing PDF first.'); return; }
    if (!ptPerFt) { say('Set the scale first: pick Set scale and click two ends of a known length.'); return; }
    const txt = window.prompt('Size to find, like 4\'-0" x 2\'-6" (a footing or pad):', lastFind);
    if (!txt) return;
    const parts = txt.split(/\s*[xX×]\s*/);
    let L, W;
    try { L = Shapes.ftIn(parts[0]); W = Shapes.ftIn(parts[1] || parts[0]); } catch (e) { L = NaN; }
    if (!(L > 0) || !(W > 0)) { say(`Couldn't read "${txt}". Type it like 4'-0" x 2'-6".`); return; }
    lastFind = txt;
    finish();
    if (!lines) lines = Measure.joinLines(geom.segs);
    const tol = Math.max(2, ptPerFt / 4); // 3 in of drafting slop
    const rects = Measure.findRects(lines, Math.max(L, W) * ptPerFt, Math.min(L, W) * ptPerFt, tol);
    const label = `${Measure.fmtFtIn(Math.max(L, W))} x ${Measure.fmtFtIn(Math.min(L, W))} boxes`;
    if (!rects.length) { say(`No ${label.replace(' boxes', '')} boxes found on page ${pageNo}. Outlines broken by walls or hatching can be missed: measure those with Area.`); return; }
    items.push({ kind: 'Count', value: rects.length, unit: 'ea', label, page: pageNo, ptPerFt, pts: rects.map(r => ({ x: r.x, y: r.y })), rects });
    list(); redrawItems();
    say(`Found ${rects.length} ${label} on page ${pageNo}, outlined in green. Check them against the plan: outlines broken by walls or hatching can be missed, and two drawings of one box count once.`);
  });
  let lastFind = `4'-0" x 4'-0"`;

  function fmtVal(it) {
    if (it.kind === 'Length') return `${Measure.fmtFtIn(it.value)} (${it.value.toFixed(2)} ft)`;
    if (it.kind === 'Area') return `${it.value.toFixed(1)} sf, perimeter ${it.perim.toFixed(1)} ft`;
    return `${it.value} ea`;
  }
  function list() {
    $('mCsv').disabled = $('mClear').disabled = !items.length;
    $('mList').innerHTML = items.length ? '<tr><th>Label</th><th>Sheet</th><th>Measured</th><th></th></tr>' + items.map((it, i) =>
      `<tr><td><input data-mlabel="${i}" value="${esc(it.label)}" aria-label="Label"></td><td>Page ${it.page}</td><td>${fmtVal(it)}</td><td><button type="button" class="mini" data-mdel="${i}" aria-label="Delete">Delete</button></td></tr>`).join('')
      : '<tr><td class="sub">Nothing measured yet.</td></tr>';
  }
  $('mList').addEventListener('input', e => { if (e.target.dataset.mlabel != null) items[+e.target.dataset.mlabel].label = e.target.value; });
  $('mClear').addEventListener('click', () => { items.length = 0; list(); redrawItems(); });
  $('mCsv').addEventListener('click', () => {
    const q = v => /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v;
    const rows = [['Label', 'Type', 'Page', 'Quantity', 'Unit', 'Feet-inches', 'Perimeter ft']].concat(items.map(it =>
      [it.label, it.kind, it.page, it.kind === 'Count' ? it.value : it.value.toFixed(2), it.unit, it.kind === 'Length' ? Measure.fmtFtIn(it.value) : '', it.perim ? it.perim.toFixed(2) : '']));
    const blob = new Blob([rows.map(r => r.map(q).join(',')).join('\n') + '\n'], { type: 'text/csv' });
    const dl = app().download; if (dl) dl(`${fileName}-measurements.csv`, blob);
  });

  function redrawItems() {
    const o = $('mOver'); if (!geom) return;
    const ctx = o.getContext('2d'), s = o.width / geom.width;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, o.width, o.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    const lw = 2 / zoom, dpr = o.width / (geom.width * zoom);
    const label = (txt, x, y) => {
      ctx.save(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '600 13px system-ui,sans-serif';
      const w = ctx.measureText(txt).width + 8, X = x * zoom + 6, Y = y * zoom - 22;
      ctx.fillStyle = 'rgba(20,18,16,.85)'; ctx.fillRect(X, Y, w, 18); ctx.fillStyle = '#fff'; ctx.fillText(txt, X + 4, Y + 13); ctx.restore();
    };
    const path = (pts, close, color, fill) => {
      if (!pts.length) return;
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); pts.slice(1).forEach(p => ctx.lineTo(p.x, p.y)); if (close) ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.stroke();
    };
    const dot = (p, color) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, 4 / zoom, 0, 7); ctx.fill(); };
    items.filter(it => it.page === pageNo).forEach(it => {
      if (it.rects) it.rects.forEach((r, i) => {
        const a = r.angle * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a), h = r.L / 2, w = r.W / 2;
        path([[-h, -w], [h, -w], [h, w], [-h, w]].map(([u, v]) => ({ x: r.x + u * c - v * sn, y: r.y + u * sn + v * c })), true, '#1a9b4b', 'rgba(26,155,75,.15)');
        if (i === 0) label(it.label, r.x, r.y);
      });
      else if (it.kind === 'Count') it.pts.forEach((p, i) => { dot(p, '#1f5fa8'); if (i === 0) label(it.label, p.x, p.y); });
      else { path(it.pts, it.kind === 'Area', '#c8371e', it.kind === 'Area' ? 'rgba(200,55,30,.12)' : null); label(`${it.label}: ${it.kind === 'Length' ? Measure.fmtFtIn(it.value) : it.value.toFixed(0) + ' sf'}`, it.pts[it.pts.length - 1].x, it.pts[it.pts.length - 1].y); }
    });
    const live = hover && tool !== 'count' ? draft.concat([hover]) : draft;
    if (tool === 'count') draft.forEach(p => dot(p, '#1f5fa8'));
    else path(live, tool === 'area' && live.length > 2, '#e8b23a', tool === 'area' ? 'rgba(232,178,58,.15)' : null);
    if (hover) {
      const r = 5 / zoom; ctx.strokeStyle = hover.kind === 'end' ? '#1a9b4b' : hover.kind === 'line' ? '#1f5fa8' : '#888'; ctx.lineWidth = lw;
      ctx.strokeRect(hover.x - r, hover.y - r, 2 * r, 2 * r);
      if (draft.length && tool !== 'count' && ptPerFt) {
        const len = Measure.polyLength(live) / ptPerFt;
        label(tool === 'area' && live.length > 2 ? `${(Measure.polyArea(live) / ptPerFt / ptPerFt).toFixed(1)} sf` : Measure.fmtFtIn(len), hover.x, hover.y);
      }
    }
  }
  list();
})();
