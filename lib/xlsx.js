/*
 * Tiny dependency-free .xlsx writer plus the takeoff workbook layout.
 * Formulas are written with their computed values stored beside them, so the
 * file previews correctly and Excel recalculates on open.
 * Works in the browser (window.XlsxExport) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.XlsxExport = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- zip (store, no compression) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    const u16 = n => [n & 0xFF, (n >>> 8) & 0xFF];
    const u32 = n => [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF];
    const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
    files.forEach(f => {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const local = [].concat([0x50, 0x4B, 0x03, 0x04], u16(20), u16(0), u16(0), u16(DOS_TIME), u16(DOS_DATE),
        u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      parts.push(Uint8Array.from(local), name, data);
      central.push([].concat([0x50, 0x4B, 0x01, 0x02], u16(20), u16(20), u16(0), u16(0), u16(DOS_TIME), u16(DOS_DATE),
        u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset)), name);
      offset += local.length + name.length + data.length;
    });
    let cdSize = 0;
    central.forEach(c => { const b = Array.isArray(c) ? Uint8Array.from(c) : c; parts.push(b); cdSize += b.length; });
    parts.push(Uint8Array.from([].concat([0x50, 0x4B, 0x05, 0x06], u16(0), u16(0), u16(files.length), u16(files.length), u32(cdSize), u32(offset), u16(0))));
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    parts.forEach(p => { out.set(p, pos); pos += p.length; });
    return out;
  }

  // ---------- workbook model ----------
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // strip characters XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  function colName(c) { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
  const ref = (r, c) => colName(c) + (r + 1);

  const STYLE_NAMES = ['default', 'title', 'meta', 'legend', 'hdr', 'hdrBidder', 'text', 'textBold', 'code', 'qty', 'money', 'plug',
    'flag', 'note', 'totLabel', 'totMoney', 'lowMoney', 'rank', 'unitPrice', 'section', 'textWrapTop', 'lowLabel', 'inputPct', 'inputNum', 'num2', 'totQty', 'flagMed'];
  const S = {}; STYLE_NAMES.forEach((n, i) => { S[n] = i; });

  function stylesXml() {
    const fonts = [
      '<font><sz val="10"/><name val="Arial"/></font>',
      '<font><b/><sz val="10"/><name val="Arial"/></font>',
      '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>',
      '<font><b/><sz val="14"/><color rgb="FF1F3A5F"/><name val="Arial"/></font>',
      '<font><i/><sz val="9"/><color rgb="FF666666"/><name val="Arial"/></font>',
      '<font><sz val="10"/><color rgb="FF0000FF"/><name val="Arial"/></font>',
      '<font><b/><sz val="10"/><color rgb="FF1E6B34"/><name val="Arial"/></font>',
      '<font><sz val="9"/><color rgb="FF9C2A00"/><name val="Arial"/></font>',
      '<font><b/><sz val="11"/><color rgb="FF1F3A5F"/><name val="Arial"/></font>',
    ];
    const fill = rgb => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
    const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>',
      fill('1F3A5F'), fill('FFF2CC'), fill('FDE9E7'), fill('E2F0D9'), fill('F2F2F2'), fill('DCE6F1')];
    const b = 'FFD0D0D0';
    const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>',
      `<border><left style="thin"><color rgb="${b}"/></left><right style="thin"><color rgb="${b}"/></right><top style="thin"><color rgb="${b}"/></top><bottom style="thin"><color rgb="${b}"/></bottom><diagonal/></border>`];
    // [font, fill, border, numFmt, align]
    const X = {
      default: [0, 0, 0, 0, ''], title: [3, 0, 0, 0, ''], meta: [0, 0, 0, 0, ''], legend: [4, 0, 0, 0, ''],
      hdr: [2, 2, 1, 0, '<alignment horizontal="center" vertical="center" wrapText="1"/>'],
      hdrBidder: [1, 7, 1, 0, '<alignment horizontal="center" vertical="center" wrapText="1"/>'],
      text: [0, 0, 1, 0, '<alignment vertical="top" wrapText="1"/>'], textBold: [1, 0, 1, 0, '<alignment vertical="top" wrapText="1"/>'],
      code: [0, 0, 1, 0, '<alignment vertical="top"/>'], qty: [0, 0, 1, 165, '<alignment vertical="top"/>'],
      money: [0, 0, 1, 164, '<alignment vertical="top"/>'], plug: [5, 3, 1, 164, '<alignment vertical="top"/>'],
      flag: [7, 4, 1, 0, '<alignment vertical="top" wrapText="1"/>'], note: [4, 0, 1, 0, '<alignment vertical="top" wrapText="1"/>'],
      totLabel: [1, 6, 1, 0, '<alignment vertical="center"/>'], totMoney: [1, 6, 1, 164, '<alignment vertical="center"/>'],
      lowMoney: [6, 5, 1, 164, '<alignment vertical="center"/>'], rank: [1, 6, 1, 0, '<alignment horizontal="center" vertical="center"/>'],
      unitPrice: [0, 0, 1, 166, '<alignment vertical="top"/>'], section: [8, 0, 0, 0, ''],
      textWrapTop: [0, 0, 1, 0, '<alignment vertical="top" wrapText="1"/>'], lowLabel: [6, 5, 1, 0, '<alignment horizontal="center" vertical="center"/>'],
      inputPct: [5, 3, 1, 167, '<alignment vertical="top"/>'], inputNum: [5, 3, 1, 165, '<alignment vertical="top"/>'],
      num2: [0, 0, 1, 168, '<alignment vertical="top"/>'], totQty: [1, 6, 1, 168, '<alignment vertical="center"/>'],
      flagMed: [0, 3, 1, 0, '<alignment vertical="top" wrapText="1"/>'],
    };
    const xfs = STYLE_NAMES.map(n => {
      const [fo, fi, bo, nf, al] = X[n];
      return `<xf numFmtId="${nf}" fontId="${fo}" fillId="${fi}" borderId="${bo}" xfId="0"${nf ? ' applyNumberFormat="1"' : ''}${fo ? ' applyFont="1"' : ''}${fi ? ' applyFill="1"' : ''}${bo ? ' applyBorder="1"' : ''}${al ? ' applyAlignment="1">' + al + '</xf>' : '/>'}`;
    });
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="5"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0;(&quot;$&quot;#,##0);&quot;-&quot;"/><numFmt numFmtId="165" formatCode="#,##0.##"/><numFmt numFmtId="166" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="167" formatCode="0.0%"/><numFmt numFmtId="168" formatCode="#,##0.00"/></numFmts>' +
      `<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills>` +
      `<borders count="${borders.length}">${borders.join('')}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }

  class Sheet {
    constructor(name) { this.name = name; this.cells = {}; this.cols = []; this.merges = []; this.heights = {}; this.freeze = null; }
    set(r, c, value, style, formula) {
      (this.cells[r] = this.cells[r] || {})[c] = { v: value, s: S[style || 'default'] || 0, f: formula || null };
      return ref(r, c);
    }
    merge(r1, c1, r2, c2) { this.merges.push(ref(r1, c1) + ':' + ref(r2, c2)); }
    xml() {
      const rows = Object.keys(this.cells).map(Number).sort((a, b) => a - b).map(r => {
        const cs = Object.keys(this.cells[r]).map(Number).sort((a, b) => a - b).map(c => {
          const cell = this.cells[r][c];
          const a = ref(r, c);
          if (cell.f) {
            const v = cell.v === null || cell.v === undefined || cell.v === '' ? '' : `<v>${typeof cell.v === 'number' ? cell.v : esc(cell.v)}</v>`;
            const t = typeof cell.v === 'string' ? ' t="str"' : '';
            return `<c r="${a}" s="${cell.s}"${t}><f>${esc(cell.f)}</f>${v}</c>`;
          }
          if (cell.v === null || cell.v === undefined || cell.v === '') return `<c r="${a}" s="${cell.s}"/>`;
          if (typeof cell.v === 'number') return `<c r="${a}" s="${cell.s}"><v>${cell.v}</v></c>`;
          return `<c r="${a}" s="${cell.s}" t="inlineStr"><is><t xml:space="preserve">${esc(cell.v)}</t></is></c>`;
        }).join('');
        const h = this.heights[r] ? ` ht="${this.heights[r]}" customHeight="1"` : '';
        return `<row r="${r + 1}"${h}>${cs}</row>`;
      }).join('');
      const cols = this.cols.length ? '<cols>' + this.cols.map((w, i) => w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : '').join('') + '</cols>' : '';
      const pane = this.freeze ? `<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane xSplit="${this.freeze.c}" ySplit="${this.freeze.r}" topLeftCell="${ref(this.freeze.r, this.freeze.c)}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>`
        : '<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>';
      const merges = this.merges.length ? `<mergeCells count="${this.merges.length}">${this.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
      return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' + pane + '<sheetFormatPr defaultRowHeight="15"/>' + cols + `<sheetData>${rows}</sheetData>` + merges +
        '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
        '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
    }
  }

  function workbook(sheets) {
    const files = [];
    files.push({ name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>' });
    files.push({ name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    files.push({ name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>' +
      (sheets.some(s => s.freeze && s.freeze.r) ? '<definedNames>' + sheets.map((s, i) => s.freeze && s.freeze.r ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${esc(s.name).replace(/'/g, "''")}'!$1:$${s.freeze.r}</definedName>` : '').join('') + '</definedNames>' : '') +
      '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>' });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` });
    files.push({ name: 'xl/styles.xml', data: stylesXml() });
    sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml() }));
    return zip(files);
  }


  // ---------- takeoff workbook ----------
  function buildTakeoffWorkbook(r, project) {
    const info = project.info || {};
    const s = r.settings;
    const X = {}; // exact values stored beside the formulas that feed the Summary

    // Steel
    const st = new Sheet('Steel');
    st.cols = [14, 16, 14, 8, 11, 9, 13, 10];
    st.set(0, 0, 'Structural steel takeoff', 'title');
    st.set(1, 0, 'Grouped by role and size. Weights: AISC nominal (W, C, WT from the designation; HSS, pipe and angles from nominal dimensions); joists from SJI/Vulcraft K-series tables.', 'legend');
    ['Role', 'Size', 'Type', 'Count', 'Total LF', 'lb/ft', 'Weight (lb)', 'Tons'].forEach((h, c) => st.set(3, c, h, 'hdr'));
    let row = 4;
    const structRows = [], joistRows = [];
    let memLbX = 0, joistLbX = 0;
    r.steel.forEach(g => {
      st.set(row, 0, g.role, 'text'); st.set(row, 1, g.size, 'textBold'); st.set(row, 2, g.family, 'text');
      st.set(row, 3, g.count, 'qty'); st.set(row, 4, g.lf, 'qty'); st.set(row, 5, g.lbPerFt || 0, 'num2');
      const w = g.lf * (g.lbPerFt || 0);
      st.set(row, 6, w, 'qty', `E${row + 1}*F${row + 1}`);
      st.set(row, 7, w / 2000, 'num2', `G${row + 1}/2000`);
      (g.cls === 'joist' ? joistRows : structRows).push(row + 1);
      if (g.cls === 'joist') joistLbX += w; else memLbX += w;
      row++;
    });
    const sumOf = rows => rows.length ? rows.map(n => `G${n}`).join('+') : '0';
    row++;
    const memRow = row + 1;
    st.set(row, 5, 'Members', 'totLabel'); st.set(row, 6, memLbX, 'totQty', sumOf(structRows)); row++;
    const allowRow = row + 1;
    st.set(row, 4, s.connectionAllowance / 100, 'inputPct'); st.set(row, 5, 'Connections, plates, misc.', 'text');
    const allowX = memLbX * s.connectionAllowance / 100;
    st.set(row, 6, allowX, 'qty', `G${memRow}*E${allowRow}`); row++;
    const bpRow = row + 1;
    st.set(row, 5, `Base plates (${s.basePlate})`, 'text'); st.set(row, 6, r.quantities.basePlateLb, 'qty'); row++;
    const structTotRow = row + 1;
    st.set(row, 5, 'Structural steel', 'totLabel'); const structLbX = memLbX + allowX + r.quantities.basePlateLb;
    X.structTons = structLbX / 2000;
    st.set(row, 6, structLbX, 'totQty', `G${memRow}+G${allowRow}+G${bpRow}`);
    st.set(row, 7, X.structTons, 'totQty', `G${structTotRow}/2000`); row++;
    const joistTotRow = row + 1;
    st.set(row, 5, 'Steel joists', 'totLabel'); X.joistTons = joistLbX / 2000;
    st.set(row, 6, joistLbX, 'totQty', sumOf(joistRows));
    st.set(row, 7, X.joistTons, 'totQty', `G${joistTotRow}/2000`); row += 2;
    st.set(row, 0, 'The connection allowance (yellow) covers shear tabs, clip angles, gussets and other plate not shown as members. Change it and the totals update.', 'legend');
    st.freeze = { r: 4, c: 0 };

    // Members
    const mb = new Sheet('Members');
    mb.cols = [7, 11, 14, 16, 16, 9, 8, 11, 26, 40];
    mb.set(0, 0, 'Member list (one line per piece in the model)', 'title');
    ['ID', 'Role', 'Size', 'From', 'To', 'Length (ft)', 'lb/ft', 'Weight (lb)', 'Shown on', 'Notes'].forEach((h, c) => mb.set(2, c, h, 'hdr'));
    const gl = p => r.gridLabelOf ? r.gridLabelOf(p) : `(${p.x}, ${p.y}, ${p.z})`;
    r.members.forEach((m, i) => {
      const rr = 3 + i;
      const notes = [];
      if (m.dupCount) notes.push(`Drawn ${m.dupCount + 1} times; counted once`);
      if (m.sectionOnly) notes.push('Only in a section; confirm on plan');
      if (m.conflict) notes.push(`Size conflict: ${m.conflict.join(' vs ')}${m.resolved ? ' (resolved)' : ''}`);
      mb.set(rr, 0, m.id, 'code'); mb.set(rr, 1, m.role, 'text'); mb.set(rr, 2, m.size, 'textBold');
      mb.set(rr, 3, gl(m.a), 'text'); mb.set(rr, 4, gl(m.b), 'text');
      mb.set(rr, 5, m.length, 'num2'); mb.set(rr, 6, m.lbPerFt || 0, 'num2');
      mb.set(rr, 7, m.length * (m.lbPerFt || 0), 'qty', `F${rr + 1}*G${rr + 1}`);
      mb.set(rr, 8, m.sources.join(', '), 'text'); mb.set(rr, 9, notes.join('. '), notes.length ? 'note' : 'text');
    });
    mb.freeze = { r: 3, c: 0 };

    // Connections
    const cn = new Sheet('Connections');
    cn.cols = [38, 9, 9, 10, 34, 44];
    cn.set(0, 0, 'Connections, bolts and welds', 'title');
    cn.set(1, 0, 'Counted from the model for fabricator checking. These are inside the fabricated steel price, so they are not priced again on the Summary.', 'legend');
    ['Connection', 'Count', 'Bolts', 'Weld (LF)', 'Weld', 'Basis'].forEach((h, c) => cn.set(3, c, h, 'hdr'));
    r.connections.rows.forEach((x, i) => {
      const rr = 4 + i;
      cn.set(rr, 0, x.type, 'text'); cn.set(rr, 1, x.count, 'qty'); cn.set(rr, 2, x.bolts, 'qty'); cn.set(rr, 3, x.weldLf, 'qty');
      cn.set(rr, 4, x.weld, 'text'); cn.set(rr, 5, x.note, 'note');
    });
    if (!r.connections.rows.length) { cn.set(4, 0, 'No structural steel in this project', 'note'); cn.set(4, 2, 0, 'qty'); cn.set(4, 3, 0, 'qty'); }
    let cr = 4 + Math.max(1, r.connections.rows.length);
    cn.set(cr, 0, 'Total', 'totLabel'); cn.set(cr, 1, '', 'totLabel');
    cn.set(cr, 2, r.connections.rows.reduce((t, x) => t + x.bolts, 0), 'totQty', `SUM(C5:C${cr})`); cn.set(cr, 3, r.connections.rows.reduce((t, x) => t + x.weldLf, 0), 'totQty', `SUM(D5:D${cr})`);
    cr += 2;
    cn.set(cr, 0, 'Shear studs', 'text'); cn.set(cr, 1, r.quantities.studs, 'qty'); cr++;
    cn.set(cr, 0, 'Anchor rods', 'text'); cn.set(cr, 1, r.quantities.anchorRods, 'qty'); cr++;
    cn.set(cr, 0, 'Joist bridging (LF, top and bottom chord)', 'text'); cn.set(cr, 1, r.quantities.bridgingLf, 'qty');

    // Concrete
    const cc = new Sheet('Concrete');
    cc.cols = [22, 8, 8, 11, 12, 11, 9, 11, 12, 11, 18];
    cc.set(0, 0, 'Concrete takeoff', 'title');
    cc.set(1, 0, 'Overlap: volume already counted in a higher-priority element (footing, then pier, then edge or grade beam, then slab), so corners and crossings are counted once.', 'legend');
    ['Element', 'Mark', 'Count', 'Gross (CY)', 'Overlap (CY)', 'Net (CY)', 'Waste', 'Order (CY)', 'Forms (SFCA)', 'Area (SF)', 'From'].forEach((h, c) => cc.set(3, c, h, 'hdr'));
    let rr = 4;
    const cT = { g: 0, o: 0, n: 0, r: 0 };
    r.concreteSummary.forEach(g => {
      const n = rr + 1;
      cc.set(rr, 0, g.type, 'text'); cc.set(rr, 1, g.mark, 'textBold'); cc.set(rr, 2, g.count, 'qty');
      cc.set(rr, 3, g.grossCy, 'num2'); cc.set(rr, 4, g.overlapCy, 'num2');
      const net = g.grossCy - g.overlapCy, ord = net * (1 + s.concreteWaste / 100);
      cT.g += g.grossCy; cT.o += g.overlapCy; cT.n += net; cT.r += ord;
      cc.set(rr, 5, net, 'num2', `D${n}-E${n}`);
      cc.set(rr, 6, s.concreteWaste / 100, 'inputPct');
      cc.set(rr, 7, ord, 'num2', `F${n}*(1+G${n})`);
      cc.set(rr, 8, g.formSf, 'qty'); cc.set(rr, 9, g.areaSf, 'qty'); cc.set(rr, 10, g.src || '', 'text');
      rr++;
    });
    const ccTot = rr + 1;
    cc.set(rr, 0, 'Total', 'totLabel'); [1, 2, 6, 10].forEach(c => cc.set(rr, c, '', 'totLabel'));
    X.concreteOrderCy = cT.r;
    cc.set(rr, 3, cT.g, 'totQty', `SUM(D5:D${rr})`);
    cc.set(rr, 4, cT.o, 'totQty', `SUM(E5:E${rr})`);
    cc.set(rr, 5, cT.n, 'totQty', `SUM(F5:F${rr})`);
    cc.set(rr, 7, cT.r, 'totQty', `SUM(H5:H${rr})`);
    cc.set(rr, 8, r.concreteSummary.reduce((t, g) => t + g.formSf, 0), 'totQty', `SUM(I5:I${rr})`);
    cc.set(rr, 9, r.concreteSummary.reduce((t, g) => t + g.areaSf, 0), 'totQty', `SUM(J5:J${rr})`);
    rr += 2;
    const extra = [['Slab edge forms where no thickened edge (SFCA)', r.quantities.formSf - r.concreteSummary.reduce((t, g) => t + g.formSf, 0)],
      ['Vapor retarder with laps (SF)', r.quantities.vaporSf], ['Welded wire fabric with laps (SF)', r.quantities.wwfSf],
      ['Slab finishing (SF)', r.quantities.finishSf], ['Composite floor deck with waste (SF)', r.quantities.floorDeckSf],
      ['Roof deck with waste (SF)', r.quantities.roofDeckSf], ['Pour stop (LF)', r.quantities.pourStopLf]];
    extra.forEach(([l, v]) => { if (v) { cc.set(rr, 0, l, 'text'); cc.set(rr, 3, v, 'qty'); rr++; } });
    cc.freeze = { r: 4, c: 0 };

    // Rebar
    const rb = new Sheet('Rebar');
    rb.cols = [8, 7, 9, 11, 11, 8, 11, 46];
    rb.set(0, 0, 'Reinforcing steel takeoff', 'title');
    rb.set(1, 0, `Cover: footings ${s.footingCover}", piers ${s.pierCover}", slabs ${s.slabCover}". Laps ${s.lapDb} bar diameters where a run is longer than ${s.stockLength}' stock. ASTM A615 weights.`, 'legend');
    ['Mark', 'Size', 'Count', 'Length (ft)', 'Total LF', 'lb/ft', 'Weight (lb)', 'Description'].forEach((h, c) => rb.set(3, c, h, 'hdr'));
    rr = 4;
    const bySize = {};
    r.concrete.rebar.forEach(b => {
      const n = rr + 1;
      rb.set(rr, 0, b.mark, 'textBold'); rb.set(rr, 1, b.size, 'code'); rb.set(rr, 2, b.count, 'qty'); rb.set(rr, 3, b.lengthFt, 'num2');
      rb.set(rr, 4, b.count * b.lengthFt, 'num2', `C${n}*D${n}`); rb.set(rr, 5, b.lbPerFt, 'num2');
      rb.set(rr, 6, b.count * b.lengthFt * b.lbPerFt, 'qty', `E${n}*F${n}`);
      const k = bySize[b.size] || (bySize[b.size] = { lf: 0, lb: 0 }); k.lf += b.count * b.lengthFt; k.lb += b.count * b.lengthFt * b.lbPerFt; rb.set(rr, 7, b.note, 'text');
      rr++;
    });
    const lastBar = rr;
    rr += 1;
    rb.set(rr, 0, 'By size', 'section'); rr++;
    ['Size', '', 'Total LF', '', 'Weight (lb)'].forEach((h, c) => h && rb.set(rr, [1, 0, 2, 0, 4][c] , h, 'hdr'));
    rr++;
    const sizeStart = rr + 1;
    r.rebarSizes.forEach(g => {
      rb.set(rr, 1, g.size, 'code');
      rb.set(rr, 2, bySize[g.size].lf, 'qty', `SUMIF($B$5:$B$${lastBar},B${rr + 1},$E$5:$E$${lastBar})`);
      rb.set(rr, 4, bySize[g.size].lb, 'qty', `SUMIF($B$5:$B$${lastBar},B${rr + 1},$G$5:$G$${lastBar})`);
      rr++;
    });
    const sizeEnd = rr;
    const sub = Object.values(bySize).reduce((t, k) => t + k.lb, 0);
    rb.set(rr, 3, 'Subtotal', 'totLabel'); rb.set(rr, 4, sub, 'totQty', `SUM(E${sizeStart}:E${sizeEnd})`); rr++;
    const wasteRow = rr + 1;
    rb.set(rr, 2, s.rebarWaste / 100, 'inputPct'); rb.set(rr, 3, 'Waste', 'text'); rb.set(rr, 4, sub * s.rebarWaste / 100, 'qty', `E${rr}*C${wasteRow}`); rr++;
    const rebarTotRow = rr + 1;
    X.rebarLb = sub * (1 + s.rebarWaste / 100);
    rb.set(rr, 3, 'Total', 'totLabel'); rb.set(rr, 4, X.rebarLb, 'totQty', `E${rr - 1}+E${rr}`);
    rb.freeze = { r: 4, c: 0 };

    // Review
    const rv = new Sheet('Review');
    rv.cols = [10, 18, 110];
    rv.set(0, 0, 'Drawing review: items to resolve before pricing', 'title');
    ['Priority', 'Check', 'Finding'].forEach((h, c) => rv.set(2, c, h, 'hdr'));
    r.flags.forEach((f, i) => {
      rv.set(3 + i, 0, f.sev === 'high' ? 'Fix' : f.sev === 'medium' ? 'Confirm' : 'Info', f.sev === 'high' ? 'flag' : f.sev === 'medium' ? 'flagMed' : 'text');
      rv.set(3 + i, 1, f.kind, 'textBold'); rv.set(3 + i, 2, f.text, 'textWrapTop');
    });
    if (!r.flags.length) rv.set(3, 2, 'No issues found.', 'text');

    // Summary (first sheet), linked to the detail tabs where it can be
    const sm = new Sheet('Summary');
    sm.cols = [58, 12, 8, 12, 14];
    sm.set(0, 0, 'Structural takeoff summary', 'title');
    sm.set(1, 0, `${info.name || 'Project'}${info.location ? ' · ' + info.location : ''}`, 'meta');
    if (info.drawings) sm.set(2, 0, `Drawings: ${info.drawings}`, 'meta');
    sm.set(3, 0, 'Unit costs in yellow are placeholders. Enter your own; totals recalculate.', 'legend');
    ['Item', 'Quantity', 'Unit', 'Unit cost', 'Total'].forEach((h, c) => sm.set(5, c, h, 'hdr'));
    const links = {
      structTons: `Steel!H${structTotRow}`, joistTons: `Steel!H${joistTotRow}`, concreteOrderCy: `Concrete!H${ccTot}`, rebarLb: `Rebar!E${rebarTotRow}`,
    };
    let sr = 6, sumX = 0;
    r.costs.forEach(c => {
      const n = sr + 1;
      sm.set(sr, 0, c.label, 'text');
      const q = links[c.key] ? X[c.key] : c.qty;
      sumX += q * c.rate;
      sm.set(sr, 1, q, c.unit === 'TON' || c.unit === 'CY' ? 'num2' : 'qty', links[c.key] || null);
      sm.set(sr, 2, c.unit, 'code'); sm.set(sr, 3, c.rate, 'plug');
      sm.set(sr, 4, q * c.rate, 'money', `B${n}*D${n}`);
      sr++;
    });
    sm.set(sr, 0, 'Total', 'totLabel'); [1, 2, 3].forEach(c => sm.set(sr, c, '', 'totLabel'));
    sm.set(sr, 4, sumX, 'totMoney', `SUM(E7:E${sr})`);
    sr += 2;
    sm.set(sr, 0, 'Model check', 'section'); sr++;
    const st2 = r.stats;
    [['Members read from drawings (plans, schedules, sections)', st2.candidates], ['Members in the model after merging repeats', st2.members],
      ['Repeats counted once (same piece on more than one view)', st2.merged], ['Members only shown in a section', st2.sectionOnly],
      ['Concrete overlap removed (CY)', st2.overlapCy], ['Items to fix (see Review)', r.flags.filter(f => f.sev === 'high').length],
      ['Items to confirm (see Review)', r.flags.filter(f => f.sev === 'medium').length]].forEach(([l, v]) => { sm.set(sr, 0, l, 'text'); sm.set(sr, 1, v, 'qty'); sr++; });
    sm.freeze = { r: 6, c: 0 };

    return workbook([sm, st, mb, cn, cc, rb, rv]);
  }

  return { buildTakeoffWorkbook, workbook, Sheet };
});
