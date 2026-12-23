// Contract layout engine.
//
// buildModel(contract, template, settings) -> what to print (strings, already formatted)
// layout(model)                            -> pages of drawing ops, positioned in PDF points
// renderSVG(page) / renderPDF(pages)       -> on-screen preview / downloadable PDF
//
// Both outputs come from the same ops, so the preview is exactly what the PDF will look like.
// All measurements were taken from the original LibreOffice-made KBSP contracts
// (US Letter, JetBrains Mono, 0.9in side margins, 0.8in top/bottom margins, 115% line spacing).

// ---------- page + type metrics ----------
const PAGE_W = 612, PAGE_H = 792;
const ML = 64.8, MR = 547.2, MT = 57.6, MB = 734.4; // margins (content box)
const CW = 0.6;   // JetBrains Mono advance width (em)
const ASC = 1.02; // ascent (em)
const LH = 1.32;  // ascent + descent (em) = single line height
const SPACING = 1.15; // LibreOffice "Proportional 115%"
const CELL_PAD_X = 5.5, CELL_BASE = 10.05, CELL_EXTRA = 1.5, CELL_PARA_GAP = 1.1; // table cell geometry (9.5pt text)

const COLOR = {
  black: [0, 0, 0],
  plum: [102, 58, 84],     // business name + contract title
  navy: [31, 56, 100],     // section headings
  link: [17, 85, 204],     // website
  fill: [226, 230, 235],   // table header row
};

const BLANK = '________________';
const BOX = '☐', BOX_CHECKED = '☒', NBSP = ' ';

const COLS = {
  event: [ML, 172.8, 316.8, 417.6, MR],
  pkg: [ML, 352.8, 453.6, MR],
  pay: [ML, 280.8, 417.6, MR],
};

// Vertical gap (pt) between consecutive blocks, measured from the originals.
const GAPS = {
  'name>hdr': 3.97, 'hdr>hdr': 0, 'hdr>title': 7.96, 'title>heading': 9.92,
  'heading>table': 3.2, 'heading>ctitle': 3.98, 'heading>body': 2.98,
  'table>heading': 10.35, 'table>note': 3.2, 'table>methods': 6.4,
  'note>heading': 10.0, 'methods>heading': 9.94,
  'ctitle>body': 0.98, 'ctitle>bullet': 0.98,
  'body>body': 1.98, 'body>bullet': 1.98, 'bullet>body': 1.98, 'bullet>bullet': 0.95,
  'body>ctitle': 3.97, 'bullet>ctitle': 3.98,
  'body>heading': 9.9, 'bullet>heading': 9.9,
  'body>sig': 13.98, 'sig>sig': 13.98,
};
const gapBetween = (a, b) => (GAPS[a + '>' + b] != null ? GAPS[a + '>' + b] : 2);

// ---------- formatting helpers ----------
const WEEKDAYS = ['Sun.', 'Mon.', 'Tue.', 'Wed.', 'Thu.', 'Fri.', 'Sat.'];
const MONTHS = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'Jun.', 'Jul.', 'Aug.', 'Sep.', 'Oct.', 'Nov.', 'Dec.'];

function fmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return (iso || '').trim();
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

function fmtTime(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
  if (!m) return (t || '').trim();
  let h = +m[1];
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
}

function parseMoney(s) {
  const t = String(s == null ? '' : s).replace(/[$,\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null;
}

function fmtMoney(n) {
  const cents = Math.round(n * 100);
  const whole = cents % 100 === 0;
  return '$' + (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  });
}

const possessive = (s) => (/s$/i.test(s) ? s + "'" : s + "'s");

// Characters the embedded font can draw; anything else becomes "?" so the PDF never has holes.
function sanitize(str) {
  return String(str == null ? '' : str)
    .replace(/\r/g, '')
    .replace(/\t/g, '    ')
    .replace(/[‘’‛]/g, (c) => c) // keep curly quotes (in font)
    .replace(/[^\n -~ -ſ‐-‧‰-›€™←-↓✓☐☒]/g, '?');
}

// ---------- text wrapping (monospace, so character counts are exact) ----------
function maxChars(width, size) {
  return Math.max(1, Math.floor(width / (CW * size) + 1e-6));
}

// Word-wrap like LibreOffice: break at spaces, or after a hyphen inside a word.
function wrap(text, max) {
  const out = [];
  for (const para of String(text).split('\n')) {
    // tokens: word chunks that may end with a hyphen, separated by spaces
    const words = para.split(' ');
    let line = '';
    const pushWord = (w) => {
      if (line === '') { line = w; return; }
      if (line.length + 1 + w.length <= max) { line += ' ' + w; return; }
      // try to break inside w after a hyphen
      const room = max - line.length - 1;
      if (room > 1) {
        const cut = w.lastIndexOf('-', room - 1);
        if (cut > 0 && cut < w.length - 1) {
          out.push(line + ' ' + w.slice(0, cut + 1));
          line = '';
          pushWord(w.slice(cut + 1));
          return;
        }
      }
      out.push(line);
      line = '';
      pushWord(w);
    };
    for (let w of words) {
      while (w.length > max) { // a single unbreakable token longer than the line
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, max));
        w = w.slice(max);
      }
      pushWord(w);
    }
    out.push(line);
  }
  return out;
}

// ---------- model ----------
function substitute(text, ctx) {
  return String(text || '').replace(/\{(\w+)(?:\|(\w+))?\}/g, (_, key, filter) => {
    let v = ctx[key];
    if (v == null || String(v).trim() === '') return BLANK;
    v = String(v).trim();
    if (filter === 'possessive') v = possessive(v);
    if (filter === 'upper') v = v.toUpperCase();
    if (filter === 'lower') v = v.toLowerCase();
    return v;
  });
}

function clauseBlocks(text, ctx) {
  const blocks = [];
  for (const raw of substitute(text, ctx).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^[•\-*]\s+(.*)$/.exec(line);
    blocks.push(m ? { kind: 'bullet', text: m[1] } : { kind: 'body', text: line });
  }
  return blocks;
}

function fieldDisplay(field, value) {
  const type = field.type || 'text';
  if (type === 'checklist') {
    const picked = Array.isArray(value) ? value : [];
    return (field.options || []).map((o) => (picked.includes(o) ? BOX_CHECKED : BOX) + NBSP + o);
  }
  let v = value == null ? '' : String(value);
  if (type === 'date') v = fmtDate(v);
  if (type === 'time') v = fmtTime(v);
  v = v.trim();
  if (!v) return [BLANK];
  return v.split('\n').map((s) => s.trim()).filter(Boolean);
}

function computeTotals(contract) {
  const items = contract.lineItems || [];
  let total = 0, known = items.length > 0, anyNumber = false;
  for (const it of items) {
    const p = String(it.price || '').trim();
    if (!p) { known = false; continue; }
    const n = parseMoney(p);
    if (n != null) { total += n; anyNumber = true; }
  }
  if (!anyNumber) known = false;
  const pct = Number(contract.retainerPct != null ? contract.retainerPct : 40);
  const retainer = known ? Math.round(total * pct) / 100 : null;
  return { known, total, pct, retainer, balance: known ? total - retainer : null };
}

function buildModel(contract, template, settings, options) {
  const f = contract.fields || {};
  const fillableNames = !!(options && options.fillableNames);
  const hasPartner = (template.eventRows || []).flat().some((fd) => fd && fd.key === 'partner_name');
  const tot = computeTotals(contract);
  const vars = {};
  for (const v of template.vars || []) {
    const cv = (contract.vars || {})[v.key];
    vars[v.key] = cv != null ? cv : v.default;
  }

  const ctx = Object.assign({}, vars, {
    retainer_pct: tot.pct + '%',
    balance_pct: (100 - tot.pct) + '%',
    total: tot.known ? fmtMoney(tot.total) : '',
    retainer: tot.known ? fmtMoney(tot.retainer) : '',
    balance: tot.known ? fmtMoney(tot.balance) : '',
    owner_name: settings.ownerName,
    business_name: settings.businessName,
  });
  for (const row of template.eventRows || []) {
    for (const fd of row) {
      if (!fd) continue;
      const val = f[fd.key];
      ctx[fd.key] = Array.isArray(val) ? val.join(', ') : fieldDisplay(fd, val).join(' ').replace(BLANK, '');
    }
  }

  const eventRows = (template.eventRows || []).map((row) =>
    [0, 1].map((i) => {
      const fd = row[i];
      if (!fd) return { label: '', value: [''] };
      const anchor = fillableNames && hasPartner && (fd.key === 'client_name' || fd.key === 'partner_name') ? fd.key : null;
      return {
        label: fd.label,
        value: anchor ? [''] : fieldDisplay(fd, f[fd.key]),
        anchor,
      };
    })
  );

  const items = (contract.lineItems || []).map((it) => {
    const price = String(it.price || '').trim();
    const amount = String(it.amount || '').trim();
    const n = parseMoney(price);
    return {
      desc: String(it.desc || '').trim(),
      amount: amount || (price ? '' : '____'),
      price: price ? (n != null ? fmtMoney(n) : price) : '$____',
    };
  });

  const retainerDue = (contract.retainerDue || 'At signing').trim();
  const balanceDue = (contract.balanceDue || 'Day of shoot').trim();
  const payRows = [
    ['Non-Refundable Retainer (to reserve date)', `${tot.pct}% (${tot.known ? fmtMoney(tot.retainer) : '$_____'})`, retainerDue],
    ['Final Balance', `${100 - tot.pct}% (${tot.known ? fmtMoney(tot.balance) : '$_____'})`, balanceDue],
  ];

  let note = '';
  if (tot.known && contract.showQuoteNote !== false) {
    const due = /^day of (the )?shoot$/i.test(balanceDue) ? 'on the day of the shoot' : 'by ' + balanceDue;
    note = `Quote valid for the date above. Retainer of ${fmtMoney(tot.retainer)} reserves the date; the ${fmtMoney(tot.balance)} balance is due ${due}.`;
  }
  if (contract.extraNote && contract.extraNote.trim()) note = (note ? note + ' ' : '') + contract.extraNote.trim();

  const checkedMethods = contract.paymentChecked || [];
  const methods = 'Accepted payment methods: ' + (settings.paymentMethods || [])
    .map((m) => (checkedMethods.includes(m) ? BOX_CHECKED : BOX) + NBSP + m)
    .join('   ');

  const clauses = (contract.clauses || template.clauses || []).map((c, i) => ({
    title: `${i + 1}. ${substitute(c.title, ctx).toUpperCase()}`,
    blocks: clauseBlocks(c.text, ctx),
  }));

  const clientPrinted = (contract.clientPrintedName || '').trim() || (f.client_name || '').trim() || BLANK;

  return {
    header: {
      name: settings.businessName || '',
      lines: [settings.addressLine, settings.email].filter((s) => s && s.trim()),
      website: (settings.website || '').trim(),
    },
    title: (template.title || '').toUpperCase(),
    eventRows, items,
    total: tot.known ? fmtMoney(tot.total) : '$______',
    note, payRows, methods, clauses,
    photographerName: settings.ownerName || BLANK,
    clientPrinted,
    totals: tot,
  };
}

// ---------- layout ----------
// A "line" is an unbreakable horizontal strip: {h, ops:[...]} with op y values relative to the strip top.
function textOps(str, x, size, font, color, extra) {
  str = sanitize(str);
  const ops = [];
  const plain = str.replace(/[☐☒]/g, ' ').replace(/ /g, ' ');
  if (plain.trim()) ops.push(Object.assign({ t: 'text', x, dy: ASC * size, size, font, color, str: plain }, extra || {}));
  for (let i = 0; i < str.length; i++) {
    if (str[i] === BOX || str[i] === BOX_CHECKED) {
      ops.push({ t: 'box', x: x + i * CW * size, dy: ASC * size, size, checked: str[i] === BOX_CHECKED });
    }
  }
  return ops;
}

function textLines(text, opts) {
  const { size, font = 'regular', color = COLOR.black, x = ML, width = MR - ML, spacing = SPACING, align, link } = opts;
  const h = LH * size * spacing;
  return wrap(sanitize(text), maxChars(width, size)).map((ln) => {
    let lx = x;
    if (align === 'center') lx = x + (width - ln.length * CW * size) / 2;
    const extra = link ? { link } : null;
    return { h, ops: textOps(ln, lx, size, font, color, extra) };
  });
}

function bulletLines(text) {
  const size = 9.5, h = LH * size * SPACING, tx = 86.4;
  return wrap(sanitize(text), maxChars(MR - tx, size)).map((ln, i) => {
    const ops = textOps(ln, tx, size, 'regular', COLOR.black);
    if (i === 0) ops.push({ t: 'text', x: 75.6, dy: ASC * size, size, font: 'regular', color: COLOR.black, str: '•' });
    return { h, ops };
  });
}

// Table rows: each row is one unbreakable line that draws its own cell borders.
function tableRows(cols, rows, opts) {
  const size = 9.5, lh = LH * size;
  return rows.map((cells, ri) => {
    const header = opts.header && ri === 0;
    const boldRow = header || (opts.boldRows || []).includes(ri);
    // each cell: list of {str, off} where off is the line's offset from the first baseline
    const cellLines = cells.map((cell, ci) => {
      const w = cols[ci + 1] - cols[ci] - 2 * CELL_PAD_X;
      const paras = Array.isArray(cell) ? cell : [cell];
      const lines = [];
      let off = 0;
      paras.forEach((p, pi) => {
        if (pi > 0) off += CELL_PARA_GAP;
        for (const str of wrap(sanitize(p), maxChars(w, size))) { lines.push({ str, off }); off += lh; }
      });
      return { lines, height: off };
    });
    const h = CELL_EXTRA + Math.max(lh, ...cellLines.map((c) => c.height));
    const ops = [];
    if (header) {
      for (let ci = 0; ci < cells.length; ci++) {
        ops.push({ t: 'rect', x: cols[ci], dy: 0, w: cols[ci + 1] - cols[ci], h, fill: COLOR.fill });
      }
    }
    cellLines.forEach((cell, ci) => {
      const bold = boldRow || (opts.boldCols || []).includes(ci);
      cell.lines.forEach((ln) => {
        for (const op of textOps(ln.str, cols[ci] + CELL_PAD_X, size, bold ? 'bold' : 'regular', COLOR.black)) {
          op.dy = CELL_BASE + ln.off;
          ops.push(op);
        }
      });
    });
    const L = cols[0], R = cols[cols.length - 1];
    ops.push({ t: 'line', x1: L - 0.25, y1: 0, x2: R + 0.25, y2: 0 });
    ops.push({ t: 'line', x1: L - 0.25, y1: h, x2: R + 0.25, y2: h });
    for (const cx of cols) ops.push({ t: 'line', x1: cx, y1: -0.25, x2: cx, y2: h + 0.25 });
    const rowAnchors = opts.cellAnchors && opts.cellAnchors[ri];
    if (rowAnchors) {
      rowAnchors.forEach((name, ci) => {
        if (!name) return;
        const padX = 2, padY = 2;
        ops.push({ t: 'anchor', name, x: cols[ci] + padX, dy: padY, w: cols[ci + 1] - cols[ci] - 2 * padX, h: h - 2 * padY });
      });
    }
    return { h, ops };
  });
}

function signatureLines(model) {
  const under = '_'.repeat(38) + ' '.repeat(8) + '_'.repeat(14);
  const group = (who, printed, key) => [
    { h: LH * 9.5 * SPACING, ops: textOps(under, ML, 9.5, 'regular', COLOR.black).concat([
      { t: 'anchor', name: key + '_signature', x: ML, dy: ASC * 9.5 - 22, w: 38 * CW * 9.5, h: 24 },
      { t: 'anchor', name: key + '_date', x: ML + 46 * CW * 9.5, dy: ASC * 9.5 - 16, w: 14 * CW * 9.5, h: 18 },
    ]) },
    { h: LH * 9 * SPACING, ops: textOps(who.padEnd(46) + 'Date', ML, 9, 'bold', COLOR.black) },
    { h: LH * 9 * SPACING, ops: textOps('Printed name: ' + printed, ML, 9, 'regular', COLOR.black) },
  ];
  return [group('Photographer Signature', model.photographerName, 'photographer'), group('Client Signature', model.clientPrinted, 'client')];
}

// Build the flow of blocks: {kind, lines, split: 'lines'|'rows'|'none', keepNext}
function buildBlocks(model) {
  const B = [];
  const add = (kind, lines, extra) => { if (lines.length) B.push(Object.assign({ kind, lines, split: 'lines' }, extra || {})); };

  add('name', textLines(model.header.name, { size: 16, font: 'bold', color: COLOR.plum }));
  for (const l of model.header.lines) add('hdr', textLines(l, { size: 9.5 }));
  if (model.header.website) {
    const url = /^https?:\/\//i.test(model.header.website) ? model.header.website : 'https://' + model.header.website;
    add('hdr', textLines(model.header.website, { size: 9.5, color: COLOR.link, link: url }));
  }
  add('title', textLines(model.title, { size: 13, font: 'bold', color: COLOR.plum, align: 'center' }), { keepNext: true });

  const heading = (t) => add('heading', textLines(t, { size: 11, font: 'bold', color: COLOR.navy }), { keepNext: true });

  heading('EVENT DETAILS');
  const eventAnchors = model.eventRows.map((r) => [null, r[0].anchor || null, null, r[1].anchor || null]);
  add('table', tableRows(COLS.event, model.eventRows.map((r) => [r[0].label, r[0].value, r[1].label, r[1].value]), { boldCols: [0, 2], cellAnchors: eventAnchors }), { split: 'rows' });

  heading('PACKAGE & FEES');
  const pkgRows = [['Description', 'Amount', 'Price']]
    .concat(model.items.map((i) => [i.desc, i.amount, i.price]))
    .concat([['TOTAL CONTRACT AMOUNT', '', model.total]]);
  add('table', tableRows(COLS.pkg, pkgRows, { header: true, boldRows: [pkgRows.length - 1] }), { split: 'rows' });
  if (model.note) add('note', textLines(model.note, { size: 8.5, font: 'italic' }));

  heading('PAYMENT SCHEDULE');
  add('table', tableRows(COLS.pay, [['Payment', 'Amount Due', 'Due Date']].concat(model.payRows), { header: true }), { split: 'rows' });
  add('methods', textLines(model.methods, { size: 9 }));

  heading('TERMS & CONDITIONS');
  model.clauses.forEach((c, ci) => {
    const last = ci === model.clauses.length - 1;
    add('ctitle', textLines(c.title, { size: 9.5, font: 'bold' }), { keepNext: true, group: last ? 'end' : undefined });
    for (const b of c.blocks) {
      add(b.kind, b.kind === 'bullet' ? bulletLines(b.text) : textLines(b.text, { size: 9.5 }), { group: last ? 'end' : undefined });
    }
  });

  // The last clause stays on the same page as the acknowledgment + signatures.
  add('heading', textLines('ACKNOWLEDGMENT & SIGNATURES', { size: 11, font: 'bold', color: COLOR.navy }), { group: 'end' });
  add('body', textLines('By signing below, both parties confirm they have read, understood, and agreed to all terms set forth in this contract.', { size: 9.5 }), { group: 'end' });
  for (const g of signatureLines(model)) add('sig', g, { split: 'none', group: 'end' });
  return B;
}

const blockHeight = (b) => b.lines.reduce((s, l) => s + l.h, 0);

function layout(model) {
  const blocks = buildBlocks(model);
  const pages = [{ ops: [] }];
  let y = MT, prevKind = null, page = pages[0];

  const newPage = () => { page = { ops: [] }; pages.push(page); y = MT; prevKind = null; };
  const place = (line) => {
    for (const op of line.ops) {
      const o = Object.assign({}, op);
      if (o.t === 'line') { o.y1 = y + op.y1; o.y2 = y + op.y2; }
      else { o.y = y + op.dy; delete o.dy; }
      page.ops.push(o);
    }
    y += line.h;
  };
  const gapFor = (kind) => (prevKind ? gapBetween(prevKind, kind) : 0);

  // Height needed for a block plus whatever it must stay with (keep-with-next chain).
  const minLines = (b) => (b.split === 'lines' ? Math.min(b.lines.length, 2) : 1);
  function needFrom(i) {
    let need = 0, k = i, kind = prevKind;
    while (k < blocks.length) {
      const b = blocks[k];
      need += (kind ? gapBetween(kind, b.kind) : 0);
      if (b.keepNext) { need += blockHeight(b); kind = b.kind; k++; continue; }
      need += b.split === 'none' ? blockHeight(b) : b.lines.slice(0, minLines(b)).reduce((s, l) => s + l.h, 0);
      break;
    }
    return need;
  }

  const endIdx = blocks.findIndex((b) => b.group === 'end');

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];

    if (i === endIdx) {
      // keep the final clause + signature section together when it fits on one page
      let h = 0, kind = prevKind;
      for (let k = i; k < blocks.length; k++) { h += (kind ? gapBetween(kind, blocks[k].kind) : 0) + blockHeight(blocks[k]); kind = blocks[k].kind; }
      const fullPage = MB - MT;
      if (y + h > MB && h - gapBetween(prevKind || 'body', blocks[i].kind) <= fullPage) newPage();
    }

    if (prevKind && y + needFrom(i) > MB) newPage();
    y += gapFor(b.kind);

    if (b.split === 'none') {
      if (y + blockHeight(b) > MB && y > MT) { newPage(); }
      b.lines.forEach(place);
    } else if (b.split === 'rows') {
      for (const row of b.lines) {
        if (y + row.h > MB && y > MT) newPage();
        place(row);
      }
    } else {
      // paragraph: widow/orphan control of 2 lines
      let idx = 0;
      while (idx < b.lines.length) {
        const remaining = b.lines.length - idx;
        let fit = 0, hh = 0;
        while (fit < remaining && y + hh + b.lines[idx + fit].h <= MB + 0.01) { hh += b.lines[idx + fit].h; fit++; }
        if (fit >= remaining) { for (; idx < b.lines.length; idx++) place(b.lines[idx]); break; }
        let take = Math.min(fit, remaining - 2);
        if (remaining < 4 || take < 2) take = 0;
        if (take === 0 && y <= MT + 0.01) take = Math.max(1, fit); // page too short: never loop forever
        for (let k = 0; k < take; k++) place(b.lines[idx++]);
        newPage();
      }
    }
    prevKind = b.kind;
  }
  return pages;
}

// ---------- renderers ----------
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Ballot box (☐/☒) geometry, matched to the DejaVu Sans Mono glyph in the originals.
function boxGeom(op) {
  const s = op.size;
  const side = 0.5 * s;
  return { x: op.x + 0.04 * s, y: op.y - 0.52 * s, w: side, h: side, lw: 0.03 * s };
}

function renderSVG(page, fontFamily) {
  const fam = fontFamily || 'KB Mono';
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE_W} ${PAGE_H}" class="kb-page">`,
    `<rect x="0" y="0" width="${PAGE_W}" height="${PAGE_H}" fill="#fff"/>`];
  for (const op of page.ops) {
    if (op.t === 'rect') parts.push(`<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" fill="${rgb(op.fill)}"/>`);
  }
  for (const op of page.ops) {
    if (op.t === 'line') {
      parts.push(`<line x1="${op.x1}" y1="${op.y1}" x2="${op.x2}" y2="${op.y2}" stroke="#000" stroke-width="0.5"/>`);
    } else if (op.t === 'text') {
      const weight = op.font === 'bold' ? 700 : 400;
      const style = op.font === 'italic' ? 'italic' : 'normal';
      const t = `<text x="${op.x}" y="${op.y.toFixed(2)}" font-family="${fam}" font-size="${op.size}" font-weight="${weight}" font-style="${style}" fill="${rgb(op.color)}"${op.str.length ? ` textLength="${(op.str.length * CW * op.size).toFixed(2)}" lengthAdjust="spacingAndGlyphs"` : ''} text-rendering="geometricPrecision" xml:space="preserve" style="white-space:pre">${esc(op.str)}</text>`;
      parts.push(op.link ? `<a href="${esc(op.link)}" target="_blank" rel="noopener">${t}</a>` : t);
    } else if (op.t === 'box') {
      const g = boxGeom(op);
      parts.push(`<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" fill="none" stroke="#000" stroke-width="${g.lw}"/>`);
      if (op.checked) {
        parts.push(`<path d="M${g.x + g.w * 0.18} ${g.y + g.h * 0.18}L${g.x + g.w * 0.82} ${g.y + g.h * 0.82}M${g.x + g.w * 0.82} ${g.y + g.h * 0.18}L${g.x + g.w * 0.18} ${g.y + g.h * 0.82}" stroke="#000" stroke-width="${g.lw * 1.3}"/>`);
      }
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

function renderPDF(pages, jsPDFCtor, fonts, meta) {
  const doc = new jsPDFCtor({ unit: 'pt', format: 'letter', compress: true });
  const FONT = { regular: 'JetBrainsMono-Regular', bold: 'JetBrainsMono-Bold', italic: 'JetBrainsMono-Italic' };
  for (const k of Object.keys(FONT)) {
    doc.addFileToVFS(FONT[k] + '.ttf', fonts[k]);
    doc.addFont(FONT[k] + '.ttf', FONT[k], 'normal');
  }
  pages.forEach((page, pi) => {
    if (pi > 0) doc.addPage('letter');
    for (const op of page.ops) {
      if (op.t === 'rect') {
        doc.setFillColor(...op.fill);
        doc.rect(op.x, op.y, op.w, op.h, 'F');
      }
    }
    for (const op of page.ops) {
      if (op.t === 'line') {
        doc.setDrawColor(0, 0, 0); doc.setLineWidth(0.5);
        doc.line(op.x1, op.y1, op.x2, op.y2);
      } else if (op.t === 'text') {
        doc.setFont(FONT[op.font] || FONT.regular, 'normal');
        doc.setFontSize(op.size);
        doc.setTextColor(...op.color);
        doc.text(op.str, op.x, op.y, { baseline: 'alphabetic' });
        if (op.link) {
          const w = op.str.length * CW * op.size;
          doc.link(op.x, op.y - ASC * op.size, w, LH * op.size, { url: op.link });
        }
      } else if (op.t === 'box') {
        const g = boxGeom(op);
        doc.setDrawColor(0, 0, 0); doc.setLineWidth(g.lw);
        doc.rect(g.x, g.y, g.w, g.h, 'S');
        if (op.checked) {
          doc.setLineWidth(g.lw * 1.3);
          doc.line(g.x + g.w * 0.18, g.y + g.h * 0.18, g.x + g.w * 0.82, g.y + g.h * 0.82);
          doc.line(g.x + g.w * 0.82, g.y + g.h * 0.18, g.x + g.w * 0.18, g.y + g.h * 0.82);
        }
      }
    }
  });
  if (meta) doc.setProperties(meta);
  return doc;
}

function fileName(contract, template, settings) {
  const clean = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const parts = [clean(settings.filePrefix) || 'CONTRACT', 'CONTRACT', clean((contract.fields || {}).client_name) || 'CLIENT', clean(template.fileTag || template.name)];
  if (parts[0] === 'CONTRACT') parts.shift();
  return parts.filter(Boolean).join('_') + '.pdf';
}

// Where the signature and date lines ended up (for e-signature fields and the photographer's
// stamped signature). Coordinates in PDF points from the top-left of the page; page is 1-based.
function anchors(pages) {
  const out = [];
  pages.forEach((p, i) => {
    for (const op of p.ops) if (op.t === 'anchor') out.push({ name: op.name, page: i + 1, x: op.x, y: op.y, w: op.w, h: op.h });
  });
  return out;
}

export const KBContract = {
  buildModel, layout, renderSVG, renderPDF, fileName, anchors,
  fmtDate, fmtTime, fmtMoney, parseMoney, computeTotals, wrap, BLANK,
  PAGE_W, PAGE_H,
};
export default KBContract;
