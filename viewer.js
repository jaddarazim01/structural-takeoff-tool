/*
 * 3D view of the takeoff model (three.js r128). Model coordinates: x east,
 * y north, z up, in feet. three.js is y-up, so model (x, y, z) -> (x, z, -y).
 */
(function () {
  'use strict';
  const COLORS = { ok: 0x7d8894, joist: 0x9aa3ad, dup: 0xd89a12, sec: 0x2f7fd8, bad: 0xc8371e, concrete: 0xb9b3a8, sel: 0x111111 };


  function memberColor(m, flagged) {
    if (flagged.has(m.key) || (m.conflict && !m.resolved)) return COLORS.bad;
    if (m.sectionOnly) return COLORS.sec;
    if (m.dupCount) return COLORS.dup;
    return m.cls === 'joist' ? COLORS.joist : COLORS.ok;
  }

  // Flat drawing of the same model, used when the browser can't start WebGL (graphics turned off,
  // an old phone, or too many 3D pages open). Same calls as the 3D view; plan, elevation and a tilted view.
  function create2d(canvas, onPick) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    let r = null, view = 'iso', sel = new Set(), on = { steel: true, joist: true, concrete: true, grid: true }, segs = [], fit = null;
    const hex = n => '#' + n.toString(16).padStart(6, '0');
    function proj(x, y, z) {
      if (view === 'plan') return [x, -y];
      if (view === 'front') return [x, -z];
      const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
      return [(x - y) * c, (x + y) * s * 0.6 - z];
    }
    function render() {
      const dpr = Math.min(2, window.devicePixelRatio || 1), W = canvas.clientWidth, H = canvas.clientHeight;
      if (!W || !H) return;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      segs = [];
      if (!r || r.error) return;
      const flagged = new Set();
      r.flags.forEach(f => { if (f.sev === 'high' && f.members) f.members.forEach(k => flagged.add(k)); });
      const items = [];
      if (on.concrete) r.concrete.elements.forEach(e => { const b = e.box; items.push({ poly: [[b.x1, b.y1, b.z2], [b.x2, b.y1, b.z2], [b.x2, b.y2, b.z2], [b.x1, b.y2, b.z2]], low: [[b.x1, b.y1, b.z1], [b.x2, b.y1, b.z1]], slab: /Slab/.test(e.type) }); });
      r.members.forEach(m => { if (m.cls === 'joist' ? on.joist : on.steel) items.push({ m, a: m.a, b: m.b, color: memberColor(m, flagged) }); });
      const pts = [];
      items.forEach(it => { (it.poly ? it.poly.concat(it.low) : [[it.a.x, it.a.y, it.a.z], [it.b.x, it.b.y, it.b.z]]).forEach(p => pts.push(proj(...p))); });
      if (!pts.length) return;
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys), pad = 30, top = 56, bot = 56; // room for the buttons and the legend
      const k = Math.min((W - 2 * pad) / Math.max(1, x2 - x1), (H - top - bot) / Math.max(1, y2 - y1));
      const T = (p) => [pad + (p[0] - x1) * k + ((W - 2 * pad) - (x2 - x1) * k) / 2, top + (p[1] - y1) * k + ((H - top - bot) - (y2 - y1) * k) / 2];
      const P = (x, y, z) => T(proj(x, y, z));
      if (on.grid && view !== 'front') {
        ctx.strokeStyle = '#8a8278'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1; ctx.fillStyle = '#141210'; ctx.font = '600 11px system-ui,sans-serif';
        const bx = r.members.concat([]).reduce((a, m) => [Math.min(a[0], m.a.x, m.b.x), Math.max(a[1], m.a.x, m.b.x), Math.min(a[2], m.a.y, m.b.y), Math.max(a[3], m.a.y, m.b.y)], [1e9, -1e9, 1e9, -1e9]);
        r.grids.X.forEach(g => { const p = P(g.at, bx[2] - 5, 0), q = P(g.at, bx[3] + 5, 0); ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke(); ctx.fillText(g.name, p[0] - 4, p[1] + 14); });
        r.grids.Y.forEach(g => { const p = P(bx[0] - 5, g.at, 0), q = P(bx[1] + 5, g.at, 0); ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke(); ctx.fillText(g.name, p[0] - 16, p[1] + 4); });
        ctx.setLineDash([]);
      }
      items.forEach(it => {
        if (it.poly) {
          ctx.beginPath(); it.poly.forEach((p, i) => { const q = P(...p); i ? ctx.lineTo(...q) : ctx.moveTo(...q); }); ctx.closePath();
          ctx.fillStyle = it.slab ? 'rgba(185,179,168,.5)' : 'rgba(185,179,168,.8)'; ctx.fill(); ctx.strokeStyle = '#9b958a'; ctx.lineWidth = 1; ctx.stroke(); return;
        }
        const p = P(it.a.x, it.a.y, it.a.z), q = P(it.b.x, it.b.y, it.b.z), hit = sel.has(it.m.key);
        ctx.strokeStyle = hit ? '#111' : hex(it.color); ctx.lineWidth = hit ? 5 : it.m.cls === 'joist' ? 1.2 : 2.5;
        ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke();
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 2) { ctx.fillStyle = ctx.strokeStyle; ctx.fillRect(p[0] - 3, p[1] - 3, 6, 6); }
        segs.push({ p, q, key: it.m.key });
      });
    }
    function near(x, y) {
      let best = null, bd = 8;
      segs.forEach(s => { const dx = s.q[0] - s.p[0], dy = s.q[1] - s.p[1], L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, ((x - s.p[0]) * dx + (y - s.p[1]) * dy) / L)) : 0; const d = Math.hypot(x - s.p[0] - t * dx, y - s.p[1] - t * dy); if (d < bd) { bd = d; best = s; } });
      return best;
    }
    canvas.addEventListener('click', e => { const b = canvas.getBoundingClientRect(), s = near(e.clientX - b.left, e.clientY - b.top); onPick(s ? { key: s.key } : null); });
    new ResizeObserver(render).observe(canvas);
    return {
      flat: true,
      setModel(res) { r = res; render(); },
      setView(v) { view = v; render(); },
      select(keys) { sel = new Set(keys || []); render(); },
      show(layer, v) { if (layer in on) on[layer] = v; render(); },
      render
    };
  }

  function webglOk() {
    try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'))); } catch (e) { return false; }
  }

  function create(canvas, onPick) {
    if (!window.THREE || !webglOk()) return null;
    const T = window.THREE;
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(40, 1, 0.5, 3000);
    const controls = T.OrbitControls ? new T.OrbitControls(camera, canvas) : null;
    if (controls) { controls.enableDamping = true; controls.dampingFactor = 0.12; controls.screenSpacePanning = true; }
    scene.add(new T.HemisphereLight(0xffffff, 0x8a8278, 0.85));
    const sun = new T.DirectionalLight(0xffffff, 0.55); sun.position.set(80, 140, 60); scene.add(sun);
    const groups = { steel: new T.Group(), joist: new T.Group(), concrete: new T.Group(), grid: new T.Group(), marks: new T.Group() };
    Object.values(groups).forEach(g => scene.add(g));
    const P = (x, y, z) => new T.Vector3(x, z, -y);
    let pickables = [], bounds = { x1: 0, x2: 100, y1: 0, y2: 100, z1: -3, z2: 30 }, selected = null, view = 'iso';

    function clear(g) { while (g.children.length) { const c = g.children.pop(); c.geometry && c.geometry.dispose(); if (c.material && c.material.map) c.material.map.dispose(); c.material && c.material.dispose && c.material.dispose(); } }
    function label(text, pos, color, size) {
      const cv = document.createElement('canvas'); cv.width = 128; cv.height = 64;
      const x = cv.getContext('2d');
      x.fillStyle = color || '#c8371e'; x.beginPath(); x.arc(64, 32, 26, 0, Math.PI * 2); x.fill();
      x.fillStyle = '#fff'; x.font = 'bold 30px "Schibsted Grotesk", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 64, 34);
      const sp = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(cv), depthTest: false, transparent: true }));
      sp.position.copy(pos); sp.scale.set(size * 2, size, 1); sp.renderOrder = 5;
      return sp;
    }


    function setModel(r) {
      Object.values(groups).forEach(clear);
      pickables = [];
      if (!r || r.error) { render(); return; }
      const flagged = new Set();
      r.flags.forEach(f => { if (f.sev === 'high' && f.members) f.members.forEach(k => flagged.add(k)); });
      const xs = [], ys = [], zs = [];
      r.members.forEach(m => {
        const a = P(m.a.x, m.a.y, m.a.z), b = P(m.b.x, m.b.y, m.b.z);
        const len = a.distanceTo(b);
        const d = Math.max(0.35, (m.shape.depthIn || 8) / 12), w = Math.max(0.3, (m.shape.widthIn || 6) / 12);
        const isCol = m.cls === 'column';
        const geo = m.cls === 'joist' ? new T.BoxGeometry(0.25, d, len) : new T.BoxGeometry(isCol ? w : Math.max(0.3, w * 0.8), isCol ? d : d, len);
        const mat = new T.MeshLambertMaterial({ color: memberColor(m, flagged) });
        const mesh = new T.Mesh(geo, mat);
        mesh.position.copy(a).add(b).multiplyScalar(0.5);
        mesh.lookAt(b);
        // hang beams below their top of steel line
        if (!isCol && m.cls !== 'brace') mesh.position.y -= d / 2;
        mesh.userData = { key: m.key, base: mat.color.getHex() };
        (m.cls === 'joist' ? groups.joist : groups.steel).add(mesh);
        pickables.push(mesh);
        xs.push(m.a.x, m.b.x); ys.push(m.a.y, m.b.y); zs.push(m.a.z, m.b.z);
      });
      r.concrete.elements.forEach(e => {
        const b = e.box;
        const geo = e.round ? new T.CylinderGeometry((b.x2 - b.x1) / 2, (b.x2 - b.x1) / 2, Math.max(0.05, b.z2 - b.z1), 20) : new T.BoxGeometry(b.x2 - b.x1, Math.max(0.05, b.z2 - b.z1), b.y2 - b.y1);
        const slab = /Slab/.test(e.type);
        const mat = new T.MeshLambertMaterial({ color: COLORS.concrete, transparent: true, opacity: slab ? 0.55 : 0.85, depthWrite: !slab });
        const mesh = new T.Mesh(geo, mat);
        mesh.position.copy(P((b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2, (b.z1 + b.z2) / 2));
        mesh.userData = { concrete: e };
        groups.concrete.add(mesh);
        // a slab's outline, so each floor reads as a solid plate and not a faint haze
        if (slab && T.EdgesGeometry) { const ed = new T.LineSegments(new T.EdgesGeometry(geo), new T.LineBasicMaterial({ color: 0x8f897e })); ed.position.copy(mesh.position); groups.concrete.add(ed); }
        if (!slab) pickables.push(mesh);
        xs.push(b.x1, b.x2); ys.push(b.y1, b.y2); zs.push(b.z1, b.z2);
      });
      if (!xs.length) { render(); return; }
      bounds = { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys), z1: Math.min(...zs), z2: Math.max(...zs) };
      // grid lines and bubbles on the ground
      const G = r.grids, gz = 0.02, pad = 10;
      const lineMat = new T.LineDashedMaterial({ color: 0x8a8278, dashSize: 2, gapSize: 1.2 });
      const addLine = (p, q) => { const g = new T.BufferGeometry().setFromPoints([p, q]); const l = new T.Line(g, lineMat); l.computeLineDistances(); groups.grid.add(l); };
      G.X.forEach(g => { addLine(P(g.at, bounds.y1 - pad, gz), P(g.at, bounds.y2 + pad / 2, gz)); groups.grid.add(label(g.name, P(g.at, bounds.y1 - pad - 2.5, gz), '#141210', 3.2)); });
      G.Y.forEach(g => { addLine(P(bounds.x1 - pad, g.at, gz), P(bounds.x2 + pad / 2, g.at, gz)); groups.grid.add(label(g.name, P(bounds.x1 - pad - 2.5, g.at, gz), '#141210', 3.2)); });
      // gap markers
      r.flags.forEach((f, i) => { if (f.at) { const s = label('!', P(f.at.x, f.at.y, f.at.z + 2.2), '#c8371e', 3.4); s.userData = { flag: i }; groups.marks.add(s); } });
      setView(view, true);
    }

    function setView(v, reset) {
      view = v;
      const cx = (bounds.x1 + bounds.x2) / 2, cy = (bounds.y1 + bounds.y2) / 2, cz = (bounds.z1 + bounds.z2) / 2;
      const span = Math.max(bounds.x2 - bounds.x1, bounds.y2 - bounds.y1, 30);
      const target = P(cx, cy, cz);
      const pos = v === 'plan' ? P(cx, cy + 0.01, cz + span * 1.55) : v === 'front' ? P(cx, cy - span * 1.5, cz + 2) : P(cx + span * 0.75, cy - span * 0.95, cz + span * 0.65);
      camera.position.copy(pos); camera.up.set(0, 1, 0);
      if (controls) { controls.target.copy(target); controls.update(); } else camera.lookAt(target);
      render();
    }

    function select(keys) {
      const set = new Set(keys || []);
      pickables.forEach(m => {
        if (!m.userData.key) return;
        const on = set.has(m.userData.key);
        m.material.color.setHex(on ? COLORS.sel : m.userData.base);
        m.material.emissive && m.material.emissive.setHex(on ? 0xc8371e : 0x000000);
        m.scale.set(on ? 1.8 : 1, on ? 1.8 : 1, 1);
      });
      selected = set; render();
    }

    function show(layer, on) { if (groups[layer]) { groups[layer].visible = on; if (layer === 'grid') groups.marks.visible = on; } render(); }

    function resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); render();
    }
    let frame = 0;
    function render() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (controls && controls.update()) render(); renderer.render(scene, camera); }); }
    if (controls) controls.addEventListener('change', render);
    new ResizeObserver(resize).observe(canvas);

    // picking: a tap that did not drag
    const ray = new T.Raycaster(), ndc = new T.Vector2();
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const vis = pickables.filter(m => m.parent.visible);
      const hit = ray.intersectObjects(vis)[0];
      onPick(hit ? hit.object.userData : null);
    });
    resize();
    return { setModel, setView, select, show, render };
  }
  window.TakeoffViewer = { create, create2d };
})();
