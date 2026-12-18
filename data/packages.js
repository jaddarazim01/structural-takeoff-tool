/*
 * Two more fictional drawing packages, entered sheet by sheet the way the sets read.
 * Each has drafting problems planted on purpose so the checks have something to find.
 *
 * 1. Two-story steel medical office (S-sheets): moment frames on grids 1 and 4,
 *    X-braced bays on grids A and C, composite floor at L2, joist roof.
 *    Planted: the moment frame elevation on grid 1 shows W24X68 at L2 A-B where the
 *    plan shows W24X62; the column schedule leaves off the lower column at C/3, so
 *    the upper column, two L2 girders and a brace have nothing under them.
 * 2. Three-story cast-in-place concrete office: footings, stacked concrete columns,
 *    beams and an elevated slab repeated on L2, L3 and the roof, and a stair core.
 *    Planted: the footing schedule leaves C/4 off, and the core wall on grid 4 has no
 *    wall footing under it.
 */
(function (root) {
  const W = (src, role, size, from, to, level, extra) => Object.assign({ source: src, role, size, from, to, level }, extra || {});
  const office = {
    info: { name: 'Two-story steel medical office', location: 'Fictional project', drawings: 'S-001, S-101, S-201, S-202, S-301, S-401 (fictional)' },
    grids: [
      { name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: 30 }, { name: '3', axis: 'X', at: 60 }, { name: '4', axis: 'X', at: 90 },
      { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: 30 }, { name: 'C', axis: 'Y', at: 60 },
    ],
    levels: [{ name: 'T/FTG', elev: -2.67 }, { name: 'T/PIER', elev: -0.67 }, { name: 'SLAB', elev: 0 }, { name: 'L2', elev: 14 }, { name: 'ROOF', elev: 28 }],
    members: [
      // S-201 column schedule (lower tier at C/3 left off by mistake)
      W('S-201 col. sched.', 'Column', 'W14X90', 'A-C/1, A-C/4', '', 'T/PIER', { toLevel: 'ROOF' }),
      W('S-201 col. sched.', 'Column', 'W10X49', 'A-C/2, A-B/3', '', 'T/PIER', { toLevel: 'L2' }),
      W('S-201 col. sched.', 'Column', 'W10X33', 'A-C/2-3', '', 'L2', { toLevel: 'ROOF' }),
      // S-201 second floor framing plan
      W('S-201', 'Girder', 'W24X62', 'A/1', 'B/1', 'L2', { conn: 'Moment' }), W('S-201', 'Girder', 'W24X62', 'B/1', 'C/1', 'L2', { conn: 'Moment' }),
      W('S-201', 'Girder', 'W24X62', 'A/4', 'B/4', 'L2', { conn: 'Moment' }), W('S-201', 'Girder', 'W24X62', 'B/4', 'C/4', 'L2', { conn: 'Moment' }),
      W('S-201', 'Girder', 'W24X55', 'A/2', 'B/2', 'L2', { studs: 30 }), W('S-201', 'Girder', 'W24X55', 'B/2', 'C/2', 'L2', { studs: 30 }),
      W('S-201', 'Girder', 'W24X55', 'A/3', 'B/3', 'L2', { studs: 30 }), W('S-201', 'Girder', 'W24X55', 'B/3', 'C/3', 'L2', { studs: 30 }),
      W('S-201', 'Edge beam', 'W18X35', 'A/1', 'A/2', 'L2'), W('S-201', 'Edge beam', 'W18X35', 'A/2', 'A/3', 'L2'), W('S-201', 'Edge beam', 'W18X35', 'A/3', 'A/4', 'L2'),
      W('S-201', 'Edge beam', 'W18X35', 'C/1', 'C/2', 'L2'), W('S-201', 'Edge beam', 'W18X35', 'C/2', 'C/3', 'L2'), W('S-201', 'Edge beam', 'W18X35', 'C/3', 'C/4', 'L2'),
      // S-202 roof framing plan
      W('S-202', 'Girder', 'W18X40', 'A/1', 'B/1', 'ROOF', { conn: 'Moment' }), W('S-202', 'Girder', 'W18X40', 'B/1', 'C/1', 'ROOF', { conn: 'Moment' }),
      W('S-202', 'Girder', 'W18X40', 'A/4', 'B/4', 'ROOF', { conn: 'Moment' }), W('S-202', 'Girder', 'W18X40', 'B/4', 'C/4', 'ROOF', { conn: 'Moment' }),
      W('S-202', 'Girder', 'W21X44', 'A/2', 'B/2', 'ROOF'), W('S-202', 'Girder', 'W21X44', 'B/2', 'C/2', 'ROOF'),
      W('S-202', 'Girder', 'W21X44', 'A/3', 'B/3', 'ROOF'), W('S-202', 'Girder', 'W21X44', 'B/3', 'C/3', 'ROOF'),
      W('S-202', 'Edge beam', 'W12X19', 'A/1', 'A/2', 'ROOF'), W('S-202', 'Edge beam', 'W12X19', 'A/2', 'A/3', 'ROOF'), W('S-202', 'Edge beam', 'W12X19', 'A/3', 'A/4', 'ROOF'),
      W('S-202', 'Edge beam', 'W12X19', 'C/1', 'C/2', 'ROOF'), W('S-202', 'Edge beam', 'W12X19', 'C/2', 'C/3', 'ROOF'), W('S-202', 'Edge beam', 'W12X19', 'C/3', 'C/4', 'ROOF'),
      // S-402 braced frame elevations, grids A and C, bay 2-3, both stories
      W('S-402 grid A', 'Brace', 'HSS6X6X3/8', 'A/2', 'A/3', 'SLAB', { toLevel: 'L2' }), W('S-402 grid A', 'Brace', 'HSS6X6X3/8', 'A/3', 'A/2', 'SLAB', { toLevel: 'L2' }),
      W('S-402 grid A', 'Brace', 'HSS5X5X5/16', 'A/2', 'A/3', 'L2', { toLevel: 'ROOF' }), W('S-402 grid A', 'Brace', 'HSS5X5X5/16', 'A/3', 'A/2', 'L2', { toLevel: 'ROOF' }),
      W('S-402 grid C', 'Brace', 'HSS6X6X3/8', 'C/2', 'C/3', 'SLAB', { toLevel: 'L2' }), W('S-402 grid C', 'Brace', 'HSS6X6X3/8', 'C/3', 'C/2', 'SLAB', { toLevel: 'L2' }),
      W('S-402 grid C', 'Brace', 'HSS5X5X5/16', 'C/2', 'C/3', 'L2', { toLevel: 'ROOF' }), W('S-402 grid C', 'Brace', 'HSS5X5X5/16', 'C/3', 'C/2', 'L2', { toLevel: 'ROOF' }),
    ],
    runs: [
      // S-201 composite floor beams at 10' o.c., S-202 roof joists at 5' o.c.
      ...['1-2', '2-3', '3-4'].map(b => ({ source: 'S-201', role: 'Beam', size: 'W16X26', bay: `${b}/A-C`, span: 'X', spacing: 10, level: 'L2', studs: 24 })),
      ...['1-2', '2-3', '3-4'].map(b => ({ source: 'S-202', role: 'Joist', size: '20K5', bay: `${b}/A-C`, span: 'X', spacing: 5, level: 'ROOF', bridgingRows: 2 })),
    ],
    sections: [
      { id: '1/S-301', title: 'Typical frame section at grids 2 and 3', at: '2, 3' },
      { id: '1/S-401', title: 'Moment frame elevation, grid 1', at: '1' },
      { id: '2/S-401', title: 'Moment frame elevation, grid 4', at: '4' },
    ],
    sectionMembers: [
      { section: '1/S-301', role: 'Girder', size: 'W24X55', from: 'A', to: 'B', level: 'L2' }, { section: '1/S-301', role: 'Girder', size: 'W24X55', from: 'B', to: 'C', level: 'L2' },
      { section: '1/S-301', role: 'Girder', size: 'W21X44', from: 'A', to: 'B', level: 'ROOF' }, { section: '1/S-301', role: 'Girder', size: 'W21X44', from: 'B', to: 'C', level: 'ROOF' },
      { section: '1/S-301', role: 'Column', size: 'W10X33', from: 'A', to: 'A', level: 'L2', toLevel: 'ROOF' },
      ...['1/S-401', '2/S-401'].flatMap(sec => [
        { section: sec, role: 'Girder', size: sec === '1/S-401' ? 'W24X68' : 'W24X62', from: 'A', to: 'B', level: 'L2', conn: 'Moment' },
        { section: sec, role: 'Girder', size: 'W24X62', from: 'B', to: 'C', level: 'L2', conn: 'Moment' },
        { section: sec, role: 'Girder', size: 'W18X40', from: 'A', to: 'B', level: 'ROOF', conn: 'Moment' },
        { section: sec, role: 'Girder', size: 'W18X40', from: 'B', to: 'C', level: 'ROOF', conn: 'Moment' },
        ...['A', 'B', 'C'].map(g => ({ section: sec, role: 'Column', size: 'W14X90', from: g, to: g, level: 'T/PIER', toLevel: 'ROOF' })),
      ]),
    ],
    footings: [
      { source: 'S-101 ftg. sched.', mark: 'F1', L: 7, W: 7, D: 2, top: 'T/FTG', bars: '8-#6 EW', at: 'A-C/2-3' },
      { source: 'S-101 ftg. sched.', mark: 'F2', L: 9, W: 9, D: 2, top: 'T/FTG', bars: '#6@10 EW', hooks: true, at: 'A-C/1, A-C/4' },
    ],
    piers: [{ source: 'S-101', mark: 'P1', size: '24X24', top: 'T/PIER', verts: '8-#7', ties: '#4@12', at: 'A-C/1-4' }],
    strips: [{ source: 'S-101', mark: 'TE1', type: 'Thickened slab edge', W: 1.5, D: 1.5, top: 'SLAB', path: 'A/1-4, C/1-4, A-C/1, A-C/4', bars: '2-#5 CONT', align: 'inside' }],
    walls: [],
    slabs: [
      { source: 'S-101', mark: 'S1', type: 'Slab on grade', area: '1-4/A-C', t: 5, top: 'SLAB', reinf: 'WWF 6X6-W2.9XW2.9', vapor: true },
      { source: 'S-201', mark: 'S2', type: 'Slab on deck', area: '1-4/A-C', t: 6.25, deckDepth: 3, deck: '3" composite deck, 20 ga', top: 'L2', reinf: 'WWF 6X6-W2.9XW2.9' },
      { source: 'S-202', mark: 'RD', type: 'Roof deck', area: '1-4/A-C', deck: '1.5" type B, 22 ga', top: 'ROOF' },
    ],
    settings: {}, rates: {}, resolutions: {},
  };

  const concrete = {
    info: { name: 'Three-story cast-in-place concrete office', location: 'Fictional project', drawings: 'S-001, S-101, S-201, S-301, S-501 (fictional)' },
    grids: [
      { name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: 24 }, { name: '3', axis: 'X', at: 48 }, { name: '4', axis: 'X', at: 72 },
      { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: 24 }, { name: 'C', axis: 'Y', at: 48 },
    ],
    levels: [{ name: 'T/FTG', elev: -1 }, { name: 'SLAB', elev: 0 }, { name: 'L2', elev: 12 }, { name: 'L3', elev: 24 }, { name: 'ROOF', elev: 36 }],
    members: [], runs: [], sections: [], sectionMembers: [],
    footings: [
      { source: 'S-101 ftg. sched.', mark: 'F1', L: 8, W: 8, D: 2, top: 'T/FTG', bars: '9-#6 EW', at: 'B/2-3' },
      // C/4 left off the schedule by mistake
      { source: 'S-101 ftg. sched.', mark: 'F2', L: 6, W: 6, D: 1.5, top: 'T/FTG', bars: '7-#5 EW', at: 'A/1-4, C/1-3, B/1, B/4' },
    ],
    piers: [
      // S-501 column schedule: one row per tier
      { source: 'S-501 col. sched.', mark: 'C1', size: '18X18', top: 'L2', verts: '8-#8', ties: '#3@16', at: 'A-C/1-4' },
      { source: 'S-501 col. sched.', mark: 'C1', size: '18X18', bottom: 'L2', top: 'L3', verts: '8-#8', ties: '#3@16', at: 'A-C/1-4' },
      { source: 'S-501 col. sched.', mark: 'C2', size: '16X16', bottom: 'L3', top: 'ROOF', verts: '4-#8', ties: '#3@16', at: 'A-C/1-4' },
    ],
    strips: [
      // S-201 typical floor framing plan, applies to L2, L3 and the roof
      { source: 'S-201 typ. floor', mark: 'B1', type: 'Concrete beam', W: 1.33, D: 2, top: 'L2, L3, ROOF', path: 'A/1-4, B/1-4, C/1-4', bars: '3-#7 CONT', bottomBars: '3-#8', stirrups: '#4@10', align: 'center' },
      { source: 'S-201 typ. floor', mark: 'G1', type: 'Concrete beam', W: 1.5, D: 2, top: 'L2, L3, ROOF', path: 'A-C/1, A-C/2, A-C/3, A-C/4', bars: '4-#8 CONT', bottomBars: '4-#8', stirrups: '#4@8', align: 'center' },
      // S-101 wall footing under the stair core (grid 4 side left off)
      { source: 'S-101', mark: 'WF1', type: 'Strip footing', W: 3, D: 1.5, top: 'T/FTG', path: 'B/3-4, C/3-4', bars: '4-#5 CONT', align: 'center' },
    ],
    walls: [
      { source: 'S-301 core', mark: 'W1', path: 'B/3-4, C/3-4, B-C/4', t: 10, bottom: 'T/FTG', top: 'ROOF', verts: '#5@12 EF', horiz: '#4@12 EF', align: 'center' },
    ],
    slabs: [
      { source: 'S-101', mark: 'S1', type: 'Slab on grade', area: '1-4/A-C', t: 5, top: 'SLAB', reinf: '#4@18 EW', vapor: true },
      { source: 'S-201 typ. floor', mark: 'S2', type: 'Elevated slab', area: '1-4/A-C', t: 8, top: 'L2, L3, ROOF', reinf: '#4@12 EW T&B' },
    ],
    settings: {}, rates: {}, resolutions: {},
  };

  const list = [
    { id: 'office', name: 'Two-story steel office', project: office },
    { id: 'concrete', name: 'Three-story concrete office', project: concrete },
  ];
  if (typeof module === 'object' && module.exports) module.exports = list;
  else root.MORE_PACKAGES = list;
})(typeof self !== 'undefined' ? self : this);
