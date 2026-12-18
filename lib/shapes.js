/*
 * Steel shape and rebar weights.
 *
 * W, S, M, HP, C, MC, WT, MT and ST shapes: the AISC designation carries the
 * nominal weight (W12X40 = 40 lb/ft), so it is read from the name.
 * HSS (rectangular and round), pipe, angles and plate: computed from AISC
 * nominal dimensions at 490 lb/ft3 (3.4028 lb/ft per in2). Rectangular HSS
 * use AISC's corner radius of 2t, which reproduces the Manual's tabulated
 * weights (HSS6X6X3/8 = 27.48, HSS8X8X3/8 = 37.69).
 * K-series joists: approximate weights from the SJI / Vulcraft K-series load
 * tables. Joist weights vary by manufacturer; confirm with the joist supplier.
 * Rebar: ASTM A615 / A706 nominal weights.
 * Works in the browser (window.Shapes) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Shapes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STEEL_LB_PER_IN2_FT = 490 / 144; // 3.4028

  // SJI / Vulcraft ASD K-series load tables, approximate weight (lb/ft).
  const K_JOISTS = {
    '10K1': 5.0, '12K1': 5.0, '12K3': 5.7, '12K5': 7.1, '14K1': 5.2, '14K3': 6.0, '14K4': 6.7, '14K6': 7.7,
    '16K2': 5.5, '16K3': 6.3, '16K4': 7.0, '16K5': 7.5, '16K6': 8.1, '16K7': 8.6, '16K9': 10.0,
    '18K3': 6.4, '18K4': 7.2, '18K5': 7.7, '18K6': 8.4, '18K7': 8.9, '18K9': 10.1, '18K10': 11.6,
    '20K3': 6.5, '20K4': 7.2, '20K5': 7.7, '20K6': 8.4, '20K7': 8.9, '20K9': 10.1, '20K10': 11.6,
    '22K4': 7.3, '22K5': 7.7, '22K6': 8.5, '22K7': 9.0, '22K9': 10.2, '22K10': 11.7, '22K11': 11.9,
    '24K4': 7.8, '24K5': 7.9, '24K6': 8.5, '24K7': 9.0, '24K8': 9.4, '24K9': 10.3, '24K10': 11.7, '24K12': 13.5,
    '26K5': 8.1, '26K6': 8.6, '26K7': 9.0, '26K8': 9.7, '26K9': 10.4, '26K10': 11.8, '26K12': 13.7,
    '28K6': 8.9, '28K7': 9.2, '28K8': 9.8, '28K9': 10.5, '28K10': 11.8, '28K12': 14.5,
    '30K7': 9.6, '30K8': 10.0, '30K9': 10.6, '30K10': 11.9, '30K11': 13.3, '30K12': 15.0,
  };

  // AISC standard pipe: nominal OD and nominal wall (in).
  const PIPES = {
    '2 STD': [2.375, 0.154], '2-1/2 STD': [2.875, 0.203], '3 STD': [3.5, 0.216], '3-1/2 STD': [4.0, 0.226],
    '4 STD': [4.5, 0.237], '5 STD': [5.563, 0.258], '6 STD': [6.625, 0.280], '8 STD': [8.625, 0.322],
    '10 STD': [10.75, 0.365], '12 STD': [12.75, 0.375],
    '2 XS': [2.375, 0.218], '3 XS': [3.5, 0.300], '4 XS': [4.5, 0.337], '5 XS': [5.563, 0.375],
    '6 XS': [6.625, 0.432], '8 XS': [8.625, 0.500], '10 XS': [10.75, 0.500], '12 XS': [12.75, 0.500],
  };

  // ASTM A615 bar size -> [nominal diameter in, weight lb/ft]
  const REBAR = {
    '#3': [0.375, 0.376], '#4': [0.500, 0.668], '#5': [0.625, 1.043], '#6': [0.750, 1.502], '#7': [0.875, 2.044],
    '#8': [1.000, 2.670], '#9': [1.128, 3.400], '#10': [1.270, 4.303], '#11': [1.410, 5.313], '#14': [1.693, 7.650], '#18': [2.257, 13.600],
  };

  // "3/8", "1/2", "0.375", "1-1/4" -> number
  function num(s) {
    s = String(s).trim();
    let m = s.match(/^(\d+)-(\d+)\/(\d+)$/);
    if (m) return +m[1] + m[2] / m[3];
    m = s.match(/^(\d+)\/(\d+)$/);
    if (m) return m[1] / m[2];
    return parseFloat(s);
  }

  // Unicode fractions as drawn on sheets: ½ ¼ ¾ ⅜ ⅝ ⅛ ⅞ ⅝ ...
  const UFRAC = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8', '⅓': '1/3', '⅔': '2/3', '⅙': '1/6', '⅕': '1/5' };
  function fracText(s) {
    return String(s).replace(/(\d)\s*([½¼¾⅛⅜⅝⅞⅓⅔⅙⅕])/g, (m, d, f) => d + '-' + UFRAC[f]).replace(/[½¼¾⅛⅜⅝⅞⅓⅔⅙⅕]/g, f => UFRAC[f]);
  }
  function normalize(size) {
    let s = fracText(String(size || '')).toUpperCase().replace(/\s+/g, ' ').replace(/×/g, 'X').trim()
      .replace(/^(W|S|M|HP|C|MC|WT|MT|ST|HSS|L|PL)\s+/, '$1');
    // 6" STD PIPE, 6 STD PIPE, PIPE6STD -> PIPE 6 STD
    let m = s.match(/^(\d+(?:-\d+\/\d+)?)\s*(?:"|IN\.?)?\s*(STD|XS)\.?\s*PIPE$/);
    if (m) s = `PIPE ${m[1]} ${m[2]}`;
    // 2-L4X4X1/2, (2) L4X4X1/2, 2 L4X4X1/2 -> 2L4X4X1/2
    s = s.replace(/^\(?2\)?\s*-?\s*L(?=\d)/, '2L');
    // a size marked as supplied by others: W12X26 (BY PEMB), BY PEMB
    return s;
  }
  // Members furnished by others (PEMB supplier, owner) are modelled for supports but carry no weight
  const BY_OTHERS = /\bBY\s+(?:OTHERS|PEMB|MBM|MFR|MANUF\w*|OWNER|VENDOR)\b|\bN\.?I\.?C\.?\b|^PEMB\b/;

  // Classify a size and return { family, label, lbPerFt, depthIn, widthIn, known }
  // Flange widths bf (in) for common W shapes, AISC Shapes Database v15. Others are estimated from depth.
  const W_BF = { W8X10: 3.94, W8X18: 5.25, W8X31: 8.0, W10X12: 3.96, W10X19: 4.02, W10X22: 5.75, W10X33: 7.96, W10X49: 10.0, W12X19: 4.01, W12X26: 6.49,
    W12X40: 8.01, W12X50: 8.08, W12X65: 12.0, W14X22: 5.0, W14X30: 6.73, W14X48: 8.03, W14X68: 10.0, W14X90: 14.5, W16X26: 5.5, W16X31: 5.53, W16X40: 7.0,
    W18X35: 6.0, W18X40: 6.02, W18X50: 7.5, W21X44: 6.5, W21X50: 6.53, W21X62: 8.24, W24X55: 7.01, W24X62: 7.04, W24X68: 8.97, W24X76: 8.99, W27X84: 10.0,
    W30X99: 10.5, W36X135: 12.0 };
  function lookup(sizeRaw) {
    const size = normalize(sizeRaw);
    let m;
    if (BY_OTHERS.test(size)) return { family: 'By others', label: size, lbPerFt: 0, depthIn: 10, widthIn: 6, known: true, byOthers: true };
    // Designations that carry the nominal weight
    if ((m = size.match(/^(W|S|M|HP|C|MC|WT|MT|ST)(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)$/))) {
      const fam = m[1], d = +m[2], wt = +m[3];
      const width = { W: Math.max(4, Math.min(16, d * 0.45 + 2)), S: d * 0.4, M: d * 0.45, HP: d, C: d * 0.3, MC: d * 0.35, WT: d * 0.9, MT: d * 0.8, ST: d * 0.6 }[fam];
      const family = { W: 'W shape', S: 'S shape', M: 'M shape', HP: 'HP pile', C: 'Channel', MC: 'Channel', WT: 'Tee', MT: 'Tee', ST: 'Tee' }[fam];
      const bf = fam === 'W' ? W_BF[size] : null;
      return { family, label: size, lbPerFt: wt, depthIn: d, widthIn: bf || width, bfKnown: !!bf, known: true };
    }
    // Rectangular / square HSS: HSS8X6X3/8
    if ((m = size.match(/^HSS(\d+(?:\.\d+)?|\d+-\d+\/\d+)X(\d+(?:\.\d+)?|\d+-\d+\/\d+)X(\d+(?:-\d+)?\/\d+|\d*\.\d+)$/))) {
      const H = num(m[1]), B = num(m[2]), t = num(m[3]);
      if (2 * t >= Math.min(H, B)) return unknown(size);
      const rOut = 2 * t, rIn = t, k = 1 - Math.PI / 4;
      const A = H * B - (H - 2 * t) * (B - 2 * t) - 4 * rOut * rOut * k + 4 * rIn * rIn * k;
      return { family: 'HSS', label: size, lbPerFt: round2(A * STEEL_LB_PER_IN2_FT), depthIn: H, widthIn: B, known: true };
    }
    // Round HSS: HSS6.625X0.280 or HSS6X0.25
    if ((m = size.match(/^HSS(\d+(?:\.\d+)?)X(\d*\.\d+|\d+\/\d+)$/))) {
      const D = +m[1], t = num(m[2]);
      if (2 * t >= D) return unknown(size);
      const A = Math.PI * (D - t) * t;
      return { family: 'HSS', label: size, lbPerFt: round2(A * STEEL_LB_PER_IN2_FT), depthIn: D, widthIn: D, known: true };
    }
    // Pipe: PIPE4STD, PIPE 4 STD, PIPE4XS
    if ((m = size.match(/^PIPE\s*(\d+(?:-\d+\/\d+)?)\s*(STD|XS)$/))) {
      const p = PIPES[m[1] + ' ' + m[2]];
      if (!p) return unknown(size);
      const [D, t] = p;
      return { family: 'Pipe', label: `PIPE ${m[1]} ${m[2]}`, lbPerFt: round2(Math.PI * (D - t) * t * STEEL_LB_PER_IN2_FT), depthIn: D, widthIn: D, known: true };
    }
    // Angles: L4X4X1/2, L6X4X3/8, double angle 2L4X4X1/2
    if ((m = size.match(/^(2)?L(\d+(?:\.\d+)?|\d+-\d+\/\d+)X(\d+(?:\.\d+)?|\d+-\d+\/\d+)X(\d+(?:-\d+)?\/\d+|\d*\.\d+)$/))) {
      const n = m[1] ? 2 : 1, a = num(m[2]), b = num(m[3]), t = num(m[4]);
      const A = t * (a + b - t);
      return { family: 'Angle', label: size, lbPerFt: round2(n * A * STEEL_LB_PER_IN2_FT), depthIn: a, widthIn: n * b, known: true };
    }
    // Plate: PL3/4X12 (thickness x width, lb per foot of length)
    if ((m = size.match(/^PL(\d+(?:-\d+)?\/\d+|\d*\.?\d+)X(\d+(?:\.\d+)?)$/))) {
      const t = num(m[1]), w = +m[2];
      return { family: 'Plate', label: size, lbPerFt: round2(t * w * STEEL_LB_PER_IN2_FT), depthIn: w, widthIn: t, known: true };
    }
    // K-series joists
    if ((m = size.match(/^(\d+)K(\d+)$/))) {
      const wt = K_JOISTS[size];
      return { family: 'Steel joist', label: size, lbPerFt: wt || null, depthIn: +m[1], widthIn: 4, known: !!wt };
    }
    // LH / DLH joists and joist girders: depth known, weight must be entered
    if ((m = size.match(/^(\d+)(LH|DLH)(\d+)$/))) return { family: 'Steel joist', label: size, lbPerFt: null, depthIn: +m[1], widthIn: 5, known: false };
    if ((m = size.match(/^(\d+)G/))) return { family: 'Joist girder', label: size, lbPerFt: null, depthIn: +m[1], widthIn: 8, known: false };
    return unknown(size);
  }
  // Length or elevation as drawn: 12.5, 12'-2 1/2", -2'-9", (+0'-8"), EL 31'-3½", 1'-0", 30" -> feet
  function ftIn(v) {
    if (typeof v === 'number') return v;
    let s = fracText(String(v == null ? '' : v)).toUpperCase().replace(/^\s*(EL\.?|ELEV\.?|T\/\w+\s*=?|BOD\s*=?)\s*/, '').replace(/[()\s]/g, ' ').trim().replace(/\s+/g, ' ');
    if (s === '') return NaN;
    if (/^[+-]?\d*\.?\d+$/.test(s)) return +s;
    const sign = /^-/.test(s) ? -1 : 1; s = s.replace(/^[+-]\s*/, '');
    const m = s.match(/^(?:(\d+(?:\.\d+)?)\s*'\s*-?\s*)?(?:(\d+(?:\.\d+)?)(?:[ -](\d+)\/(\d+))?|(\d+)\/(\d+))?\s*(?:"|'')?$/);
    if (!m || (m[1] === undefined && m[2] === undefined && m[5] === undefined)) return NaN;
    const ft = +(m[1] || 0), inch = +(m[2] || 0) + (m[3] ? m[3] / m[4] : 0) + (m[5] ? m[5] / m[6] : 0);
    return sign * (ft + inch / 12);
  }
  function unknown(size) { return { family: 'Other', label: size, lbPerFt: null, depthIn: 8, widthIn: 6, known: false }; }
  function round2(x) { return Math.round(x * 100) / 100; }

  function rebar(sizeRaw) {
    const s = String(sizeRaw || '').trim().replace(/^NO\.?\s*/i, '#');
    const r = REBAR[s.startsWith('#') ? s : '#' + s];
    return r ? { size: s.startsWith('#') ? s : '#' + s, diaIn: r[0], lbPerFt: r[1] } : null;
  }

  return { lookup, rebar, normalize, num, fracText, ftIn, K_JOISTS, REBAR, PIPES, STEEL_LB_PER_IN2_FT };
});
