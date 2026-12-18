/*
 * Sample drawing set: a fictional one-story steel warehouse, 120' x 75',
 * with a two-bay-deep mezzanine at the office end. Every row names the sheet
 * or view it was read from. A few drafting problems are planted on purpose so
 * the checks have something to find:
 *   - column C/5 is missing from the column schedule (roof girders and a brace frame to it)
 *   - no footing or pier is scheduled at column D/3
 *   - section 2/S-301 calls the grid 1 roof girder B-C a W18X40; the roof plan says W18X35
 *   - the roof plan leaves out the grid 4 girder C-D, which only the typical section shows
 *   - the mezzanine plan tags the grid B and C infill beams separately from the infill run
 */
(function (root) {
  const project = {
    info: { name: 'Sample warehouse with mezzanine', location: 'Fictional project', drawings: 'S-101, S-201, S-202, S-301, S-302 (fictional)' },
    grids: [
      { name: '1', axis: 'X', at: 0 }, { name: '2', axis: 'X', at: 30 }, { name: '3', axis: 'X', at: 60 }, { name: '4', axis: 'X', at: 90 }, { name: '5', axis: 'X', at: 120 },
      { name: 'A', axis: 'Y', at: 0 }, { name: 'B', axis: 'Y', at: 25 }, { name: 'C', axis: 'Y', at: 50 }, { name: 'D', axis: 'Y', at: 75 },
    ],
    levels: [
      { name: 'T/FTG', elev: -3 }, { name: 'T/PIER', elev: -0.67 }, { name: 'SLAB', elev: 0 }, { name: 'MEZZ', elev: 14 }, { name: 'ROOF', elev: 24 },
    ],
    members: [
      // S-201 column schedule (C/5 left off by mistake)
      { source: 'S-201 col. sched.', role: 'Column', size: 'HSS8X8X3/8', from: 'A/1-5, D/1-5, B/1, C/1, B/5', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-201 col. sched.', role: 'Column', size: 'W10X33', from: 'B/2-4, C/2-4', level: 'T/PIER', toLevel: 'ROOF' },
      // S-201 mezzanine framing plan
      { source: 'S-201', role: 'Girder', size: 'W21X44', from: 'A/1', to: 'B/1', level: 'MEZZ' },
      { source: 'S-201', role: 'Girder', size: 'W21X44', from: 'B/1', to: 'C/1', level: 'MEZZ' },
      { source: 'S-201', role: 'Girder', size: 'W21X44', from: 'C/1', to: 'D/1', level: 'MEZZ' },
      { source: 'S-201', role: 'Girder', size: 'W21X44', from: 'A/2', to: 'B/2', level: 'MEZZ' },
      { source: 'S-201', role: 'Girder', size: 'W21X44', from: 'B/2', to: 'C/2', level: 'MEZZ' },
      { source: 'S-201', role: 'Girder', size: 'W21X44', from: 'C/2', to: 'D/2', level: 'MEZZ' },
      { source: 'S-201', role: 'Edge beam', size: 'W14X22', from: 'A/1', to: 'A/2', level: 'MEZZ', studs: 18 },
      { source: 'S-201', role: 'Edge beam', size: 'W14X22', from: 'D/1', to: 'D/2', level: 'MEZZ', studs: 18 },
      { source: 'S-201', role: 'Beam', size: 'W14X22', from: 'B/1', to: 'B/2', level: 'MEZZ', studs: 18 },
      { source: 'S-201', role: 'Beam', size: 'W14X22', from: 'C/1', to: 'C/2', level: 'MEZZ', studs: 18 },
      // S-202 roof framing plan (grid 4 C-D girder missing from the plan)
      { source: 'S-202', role: 'Girder', size: 'W18X35', from: 'A/1', to: 'B/1', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W18X35', from: 'B/1', to: 'C/1', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W18X35', from: 'C/1', to: 'D/1', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'A/2', to: 'B/2', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'B/2', to: 'C/2', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'C/2', to: 'D/2', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'A/3', to: 'B/3', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'B/3', to: 'C/3', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'C/3', to: 'D/3', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'A/4', to: 'B/4', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W24X55', from: 'B/4', to: 'C/4', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W18X35', from: 'A/5', to: 'B/5', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W18X35', from: 'B/5', to: 'C/5', level: 'ROOF' },
      { source: 'S-202', role: 'Girder', size: 'W18X35', from: 'C/5', to: 'D/5', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'A/1', to: 'A/2', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'A/2', to: 'A/3', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'A/3', to: 'A/4', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'A/4', to: 'A/5', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'D/1', to: 'D/2', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'D/2', to: 'D/3', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'D/3', to: 'D/4', level: 'ROOF' },
      { source: 'S-202', role: 'Edge beam', size: 'W16X26', from: 'D/4', to: 'D/5', level: 'ROOF' },
      // S-302 bracing elevations
      { source: 'S-302 elev. 1', role: 'Brace', size: 'HSS6X6X1/4', from: 'A/2', to: 'A/3', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-302 elev. 1', role: 'Brace', size: 'HSS6X6X1/4', from: 'A/3', to: 'A/2', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-302 elev. 2', role: 'Brace', size: 'HSS6X6X1/4', from: 'D/2', to: 'D/3', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-302 elev. 2', role: 'Brace', size: 'HSS6X6X1/4', from: 'D/3', to: 'D/2', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-302 elev. 3', role: 'Brace', size: 'HSS6X6X1/4', from: 'B/5', to: 'C/5', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-302 elev. 3', role: 'Brace', size: 'HSS6X6X1/4', from: 'C/5', to: 'B/5', level: 'T/PIER', toLevel: 'ROOF' },
      { source: 'S-302 elev. 4', role: 'Brace', size: 'HSS5X5X1/4', from: 'B/1', to: 'C/1', level: 'T/PIER', toLevel: 'MEZZ' },
      { source: 'S-302 elev. 4', role: 'Brace', size: 'HSS5X5X1/4', from: 'C/1', to: 'B/1', level: 'T/PIER', toLevel: 'MEZZ' },
    ],
    runs: [
      { source: 'S-201', role: 'Beam', size: 'W14X22', bay: '1-2/A-D', span: 'X', spacing: 8.333, level: 'MEZZ', studs: 18, bridgingRows: 0 },
      { source: 'S-202', role: 'Joist', size: '24K8', bay: '1-2/A-D', span: 'X', spacing: 5, level: 'ROOF', bridgingRows: 2 },
      { source: 'S-202', role: 'Joist', size: '24K8', bay: '2-3/A-D', span: 'X', spacing: 5, level: 'ROOF', bridgingRows: 2 },
      { source: 'S-202', role: 'Joist', size: '24K8', bay: '3-4/A-D', span: 'X', spacing: 5, level: 'ROOF', bridgingRows: 2 },
      { source: 'S-202', role: 'Joist', size: '24K8', bay: '4-5/A-D', span: 'X', spacing: 5, level: 'ROOF', bridgingRows: 2 },
    ],
    sections: [
      { id: '1/S-301', title: 'Typical building section', at: '2, 3, 4' },
      { id: '2/S-301', title: 'Section at mezzanine', at: '1' },
    ],
    sectionMembers: [
      { section: '1/S-301', role: 'Column', size: 'HSS8X8X3/8', from: 'A', level: 'T/PIER', toLevel: 'ROOF' },
      { section: '1/S-301', role: 'Column', size: 'W10X33', from: 'B', level: 'T/PIER', toLevel: 'ROOF' },
      { section: '1/S-301', role: 'Column', size: 'W10X33', from: 'C', level: 'T/PIER', toLevel: 'ROOF' },
      { section: '1/S-301', role: 'Column', size: 'HSS8X8X3/8', from: 'D', level: 'T/PIER', toLevel: 'ROOF' },
      { section: '1/S-301', role: 'Girder', size: 'W24X55', from: 'A', to: 'B', level: 'ROOF' },
      { section: '1/S-301', role: 'Girder', size: 'W24X55', from: 'B', to: 'C', level: 'ROOF' },
      { section: '1/S-301', role: 'Girder', size: 'W24X55', from: 'C', to: 'D', level: 'ROOF' },
      { section: '2/S-301', role: 'Column', size: 'HSS8X8X3/8', from: 'A', level: 'T/PIER', toLevel: 'ROOF' },
      { section: '2/S-301', role: 'Column', size: 'HSS8X8X3/8', from: 'B', level: 'T/PIER', toLevel: 'ROOF' },
      { section: '2/S-301', role: 'Girder', size: 'W21X44', from: 'A', to: 'B', level: 'MEZZ' },
      { section: '2/S-301', role: 'Girder', size: 'W21X44', from: 'B', to: 'C', level: 'MEZZ' },
      { section: '2/S-301', role: 'Girder', size: 'W21X44', from: 'C', to: 'D', level: 'MEZZ' },
      { section: '2/S-301', role: 'Girder', size: 'W18X35', from: 'A', to: 'B', level: 'ROOF' },
      { section: '2/S-301', role: 'Girder', size: 'W18X40', from: 'B', to: 'C', level: 'ROOF' },
      { section: '2/S-301', role: 'Girder', size: 'W18X35', from: 'C', to: 'D', level: 'ROOF' },
    ],
    footings: [
      { source: 'S-101 ftg. sched.', mark: 'F1', L: 8, W: 8, D: 2, top: 'T/FTG', bars: '9-#6 EW', at: 'B/2-4, C/2-4' },
      { source: 'S-101 ftg. sched.', mark: 'F2', L: 6, W: 6, D: 1.5, top: 'T/FTG', bars: '#5@12 EW', at: 'A/2-4, D/2, D/4, B/1, C/1, B/5, C/5' },
      { source: 'S-101 ftg. sched.', mark: 'F3', L: 5, W: 5, D: 1.5, top: 'T/FTG', bars: '6-#5 EW', at: 'A/1, A/5, D/1, D/5' },
    ],
    piers: [
      { source: 'S-101', mark: 'P1', size: '20X20', top: 'T/PIER', verts: '4-#6', ties: '#3@12', at: 'B/2-4, C/2-4, A/1-5, D/1-2, D/4-5, B/1, C/1, B/5, C/5' },
    ],
    strips: [
      { source: 'S-101 det. 4', mark: 'TSE', type: 'Thickened slab edge', W: 1, D: 1, top: 'SLAB', path: 'A/1-5, D/1-5, 1/A-D, 5/A-D', bars: '2-#5 CONT', align: 'inside' },
    ],
    slabs: [
      { source: 'S-101', mark: 'SOG', type: 'Slab on grade', area: '1-5/A-D', t: 6, top: 'SLAB', reinf: '#4@18 EW', vapor: true },
      { source: 'S-201', mark: 'MZ', type: 'Slab on deck', area: '1-2/A-D', t: 5.5, deckDepth: 2, deck: '2" 20 ga composite deck', top: 'MEZZ', reinf: 'WWF 6X6-W2.9XW2.9' },
      { source: 'S-202', mark: 'RD', type: 'Roof deck', area: '1-5/A-D', deck: '1.5" type B 22 ga roof deck', top: 'ROOF' },
    ],
    settings: {},
    rates: {},
    resolutions: {},
  };
  if (typeof module === 'object' && module.exports) module.exports = project;
  else root.SAMPLE_PROJECT = project;
})(typeof self !== 'undefined' ? self : this);
