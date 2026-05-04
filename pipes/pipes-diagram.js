// <pipes-diagram>: custom element for rendering Pipes-puzzle grids.
//
// Cell-state attribute formats (auto-detected; `.` = empty cell):
//   (a) Row-form:   cells="0: RL L . RLU; 1: D RD LRD LD"
//   (b) Hex (preferred for inline examples; bits U=1 R=2 D=4 L=8):
//                   cells="A28 / 4F1 / 280"
//   (c) Box-glyphs: cells="└─┘ / │.│ / ┌─┐"
//
// Other attributes:
//   size="WxH", source="x,y", locked="x,y; x,y",
//   mark-ends (boolean: × at exposed pipe ends),
//   wrap (boolean: stubs on grid edge wrap to opposite side),
//   caption="..."

const DIRS = { U: { dx: 0, dy: -1, bit: 1 }, R: { dx: 1, dy: 0, bit: 2 }, D: { dx: 0, dy: 1, bit: 4 }, L: { dx: -1, dy: 0, bit: 8 } };
const DIR_ORDER = ['U', 'R', 'D', 'L'];
const OPPOSITE = { U: 'D', R: 'L', D: 'U', L: 'R' };

const GLYPH_TO_MASK = {
  '.': 0, ' ': 0,
  '╵': 1, '╶': 2, '└': 3, '╷': 4, '│': 5, '┌': 6, '├': 7,
  '╴': 8, '┘': 9, '─': 10, '┴': 11, '┐': 12, '┤': 13, '┬': 14, '┼': 15,
};

class PipesDiagram extends HTMLElement {
  static get observedAttributes() {
    return ['size', 'cells', 'source', 'locked', 'mark-ends', 'wrap', 'caption'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback() { this.render(); }
  attributeChangedCallback() { this.render(); }

  static parseSize(s) {
    if (!s) return null;
    const [w, h] = s.toLowerCase().split('x').map(Number);
    return { w, h };
  }

  static parseCoord(s) {
    if (!s) return null;
    const [x, y] = s.trim().split(',').map(Number);
    return { x, y };
  }

  static parseCoordList(s) {
    if (!s) return [];
    return s.split(';').map(t => t.trim()).filter(Boolean).map(PipesDiagram.parseCoord);
  }

  // Returns: { masks: number[][], rows, cols }  (masks[y][x] = 4-bit URDL mask)
  static parseCells(s) {
    if (!s || !s.trim()) return { masks: [], rows: 0, cols: 0 };
    const text = s.trim();

    // Format (a): row-form, contains digit-colon pattern
    if (/^\s*\d+\s*:/.test(text)) return PipesDiagram.parseCellsRowForm(text);

    // Format (b): hex digits (and separators) only
    if (/^[0-9A-Fa-f/\s,]+$/.test(text)) return PipesDiagram.parseCellsHex(text);

    // Format (c): box-glyph form
    return PipesDiagram.parseCellsGlyph(text);
  }

  static parseCellsRowForm(text) {
    // Rows separated by ';' or newline. Each row "Y: tok tok tok" where tokens are
    // letter-combos like "RL" or "." (empty).
    const rowChunks = text.split(/[;\n]/).map(t => t.trim()).filter(Boolean);
    const rowMap = new Map();
    let cols = 0;
    for (const chunk of rowChunks) {
      const m = chunk.match(/^(\d+)\s*:\s*(.*)$/);
      if (!m) continue;
      const y = Number(m[1]);
      const tokens = m[2].trim().split(/\s+/).filter(Boolean);
      const row = tokens.map(tok => {
        if (tok === '.') return 0;
        let mask = 0;
        for (const ch of tok.toUpperCase()) {
          if (DIRS[ch]) mask |= DIRS[ch].bit;
        }
        return mask;
      });
      rowMap.set(y, row);
      cols = Math.max(cols, row.length);
    }
    const rows = rowMap.size ? Math.max(...rowMap.keys()) + 1 : 0;
    const masks = [];
    for (let y = 0; y < rows; y++) {
      const r = rowMap.get(y) || [];
      while (r.length < cols) r.push(0);
      masks.push(r);
    }
    return { masks, rows, cols };
  }

  static parseCellsHex(text) {
    const rowChunks = text.split(/[/\n]/).map(t => t.replace(/\s+/g, '')).filter(Boolean);
    const masks = rowChunks.map(rc => Array.from(rc).map(ch => parseInt(ch, 16)));
    const cols = masks.reduce((m, r) => Math.max(m, r.length), 0);
    masks.forEach(r => { while (r.length < cols) r.push(0); });
    return { masks, rows: masks.length, cols };
  }

  static parseCellsGlyph(text) {
    const rowChunks = text.split(/[/\n]/).map(t => t.trimEnd()).filter(s => s.trim());
    const masks = rowChunks.map(rc => Array.from(rc.replace(/^\s+/, '')).map(ch => GLYPH_TO_MASK[ch] ?? 0));
    const cols = masks.reduce((m, r) => Math.max(m, r.length), 0);
    masks.forEach(r => { while (r.length < cols) r.push(0); });
    return { masks, rows: masks.length, cols };
  }

  // BFS from source through valid pipe connections (both cells have stub on shared edge).
  static computeConnected(masks, rows, cols, source, wrap) {
    const filled = Array.from({ length: rows }, () => new Array(cols).fill(false));
    if (!source || source.x < 0 || source.y < 0 || source.x >= cols || source.y >= rows) return filled;
    if (masks[source.y][source.x] === 0) {
      filled[source.y][source.x] = true;
      return filled;
    }
    const queue = [[source.x, source.y]];
    filled[source.y][source.x] = true;
    while (queue.length) {
      const [x, y] = queue.shift();
      const m = masks[y][x];
      for (const d of DIR_ORDER) {
        if (!(m & DIRS[d].bit)) continue;
        let nx = x + DIRS[d].dx, ny = y + DIRS[d].dy;
        if (wrap) { nx = (nx + cols) % cols; ny = (ny + rows) % rows; }
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (filled[ny][nx]) continue;
        if (!(masks[ny][nx] & DIRS[OPPOSITE[d]].bit)) continue;
        filled[ny][nx] = true;
        queue.push([nx, ny]);
      }
    }
    return filled;
  }

  render() {
    const cs = getComputedStyle(this);
    const cssNum = (n, f) => { const v = parseFloat(cs.getPropertyValue(n)); return isNaN(v) ? f : v; };
    const cssVar = (n, f) => cs.getPropertyValue(n).trim() || f;

    const C = cssNum('--pp-cell-size', 56);
    const PIPE_W_FRAC = cssNum('--pp-pipe-width', 0.42);
    const BULB_R_FRAC = cssNum('--pp-bulb-radius', 0.28);
    const WALL_W = cssNum('--pp-wall-width', 4);
    const COL = {
      bg: cssVar('--pp-bg', '#fff'),
      grid: cssVar('--pp-grid', '#e0e0e0'),
      locked: cssVar('--pp-locked', '#eee'),
      empty: cssVar('--pp-empty', '#fff'),
      filled: cssVar('--pp-filled', '#7fdcd0'),
      wall: cssVar('--pp-wall', '#000'),
      source: cssVar('--pp-source', '#1a8a7c'),
      mark: cssVar('--pp-mark', '#c00'),
      caption: cssVar('--pp-caption', '#666'),
    };

    const sizeAttr = this.getAttribute('size');
    const cellsAttr = this.getAttribute('cells') || '';
    const source = PipesDiagram.parseCoord(this.getAttribute('source'));
    const lockedList = PipesDiagram.parseCoordList(this.getAttribute('locked'));
    const markEnds = this.hasAttribute('mark-ends');
    const wrap = this.hasAttribute('wrap');
    const captionText = this.getAttribute('caption') || '';

    let { masks, rows, cols } = PipesDiagram.parseCells(cellsAttr);

    if (sizeAttr) {
      const sz = PipesDiagram.parseSize(sizeAttr);
      if (sz) {
        cols = Math.max(cols, sz.w);
        rows = Math.max(rows, sz.h);
        while (masks.length < rows) masks.push([]);
        masks.forEach(r => { while (r.length < cols) r.push(0); });
      }
    }

    if (rows === 0 || cols === 0) { this.shadowRoot.innerHTML = ''; return; }

    const lockedSet = new Set(lockedList.map(c => `${c.x},${c.y}`));
    const filled = PipesDiagram.computeConnected(masks, rows, cols, source, wrap);

    const W = cols * C, H = rows * C;
    const captionH = captionText ? 28 : 0;
    const totalH = H + captionH;

    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${totalH}" viewBox="0 0 ${W} ${totalH}">`);

    // Cell backgrounds + grid
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const isLocked = lockedSet.has(`${x},${y}`);
        const fill = isLocked ? COL.locked : COL.bg;
        parts.push(`<rect x="${x * C}" y="${y * C}" width="${C}" height="${C}" fill="${fill}" stroke="${COL.grid}" stroke-width="1"/>`);
      }
    }

    // Pipes
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const m = masks[y][x];
        if (m === 0) continue;
        const isFilled = filled[y][x];
        const fill = isFilled ? COL.filled : COL.empty;
        const cx = x * C + C / 2, cy = y * C + C / 2;
        const pathD = pipePath(m, x * C, y * C, C, PIPE_W_FRAC, BULB_R_FRAC);
        parts.push(`<path d="${pathD}" fill="${fill}" stroke="${COL.wall}" stroke-width="${WALL_W}" stroke-linejoin="round" stroke-linecap="round"/>`);

        if (source && source.x === x && source.y === y) {
          parts.push(`<circle cx="${cx}" cy="${cy}" r="${C * 0.12}" fill="${COL.source}"/>`);
        }

        if (markEnds) {
          // × on stubs that exit the grid (no neighbor with matching stub).
          for (const d of DIR_ORDER) {
            if (!(m & DIRS[d].bit)) continue;
            let nx = x + DIRS[d].dx, ny = y + DIRS[d].dy;
            let exposed = false;
            if (wrap) { nx = (nx + cols) % cols; ny = (ny + rows) % rows; }
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) exposed = true;
            else if (!(masks[ny][nx] & DIRS[OPPOSITE[d]].bit)) exposed = true;
            if (!exposed) continue;
            const tipX = cx + DIRS[d].dx * C / 2;
            const tipY = cy + DIRS[d].dy * C / 2;
            const r = C * 0.08;
            parts.push(`<g stroke="${COL.mark}" stroke-width="2.5" stroke-linecap="round"><line x1="${tipX - r}" y1="${tipY - r}" x2="${tipX + r}" y2="${tipY + r}"/><line x1="${tipX - r}" y1="${tipY + r}" x2="${tipX + r}" y2="${tipY - r}"/></g>`);
          }
        }
      }
    }

    if (captionText) {
      parts.push(`<text x="${W / 2}" y="${H + captionH * 0.7}" text-anchor="middle" fill="${COL.caption}" font-size="13" font-style="italic">${escapeXML(captionText)}</text>`);
    }
    parts.push('</svg>');

    this.shadowRoot.innerHTML = `<style>:host{display:inline-block;}</style>${parts.join('')}`;
  }
}

function escapeXML(s) {
  return s.replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Build SVG path for a pipe cell at (x0, y0) with side-length s.
// mask: URDL bits.  pipeFrac: pipe width / cell.  bulbFrac: bulb radius / cell.
function pipePath(mask, x0, y0, s, pipeFrac, bulbFrac) {
  const w = s * pipeFrac;
  const a = (s - w) / 2;            // distance from cell edge to pipe edge
  const cx = x0 + s / 2, cy = y0 + s / 2;
  const open = {
    U: !!(mask & 1), R: !!(mask & 2), D: !!(mask & 4), L: !!(mask & 8),
  };
  const stubCount = (open.U + open.R + open.D + open.L);

  // Single-stub: stub rectangle + circular bulb at center.
  if (stubCount === 1) {
    const rB = s * bulbFrac;
    const half = w / 2;
    // Find stub direction
    const d = open.U ? 'U' : open.R ? 'R' : open.D ? 'D' : 'L';
    // Distance from center along stub axis where bulb circle meets stub side:
    const dAxis = Math.sqrt(rB * rB - half * half);
    // Build path: stub rectangle from cell edge inward to bulb intersection,
    // then 270° arc around bulb (going the long way), then close.
    if (d === 'U') {
      const yi = cy - dAxis;
      return `M ${cx - half} ${y0} L ${cx - half} ${yi} A ${rB} ${rB} 0 1 0 ${cx + half} ${yi} L ${cx + half} ${y0} Z`;
    }
    if (d === 'D') {
      const yi = cy + dAxis;
      return `M ${cx - half} ${y0 + s} L ${cx - half} ${yi} A ${rB} ${rB} 0 1 1 ${cx + half} ${yi} L ${cx + half} ${y0 + s} Z`;
    }
    if (d === 'L') {
      const xi = cx - dAxis;
      return `M ${x0} ${cy - half} L ${xi} ${cy - half} A ${rB} ${rB} 0 1 1 ${xi} ${cy + half} L ${x0} ${cy + half} Z`;
    }
    // R
    const xi = cx + dAxis;
    return `M ${x0 + s} ${cy - half} L ${xi} ${cy - half} A ${rB} ${rB} 0 1 0 ${xi} ${cy + half} L ${x0 + s} ${cy + half} Z`;
  }

  // ≥2 stubs: rectilinear polygon traced clockwise. Corners get rounded by stroke-linejoin.
  const X0 = x0, X1 = x0 + a, X2 = x0 + s - a, X3 = x0 + s;
  const Y0 = y0, Y1 = y0 + a, Y2 = y0 + s - a, Y3 = y0 + s;
  const pts = [];
  // U side: from (X1,Y1) walk clockwise
  pts.push([X1, Y1]);
  if (open.U) { pts.push([X1, Y0]); pts.push([X2, Y0]); pts.push([X2, Y1]); }
  else { pts.push([X2, Y1]); }
  if (open.R) { pts.push([X3, Y1]); pts.push([X3, Y2]); pts.push([X2, Y2]); }
  else { pts.push([X2, Y2]); }
  if (open.D) { pts.push([X2, Y3]); pts.push([X1, Y3]); pts.push([X1, Y2]); }
  else { pts.push([X1, Y2]); }
  if (open.L) { pts.push([X0, Y2]); pts.push([X0, Y1]); pts.push([X1, Y1]); }
  // else closes back to start

  // Deduplicate consecutive points (when both adjacent sides are open, the corner
  // between them merges and we don't want collinear redundant vertices).
  const cleaned = [];
  for (const p of pts) {
    if (!cleaned.length || cleaned[cleaned.length - 1][0] !== p[0] || cleaned[cleaned.length - 1][1] !== p[1]) cleaned.push(p);
  }

  let d = `M ${cleaned[0][0]} ${cleaned[0][1]}`;
  for (let i = 1; i < cleaned.length; i++) d += ` L ${cleaned[i][0]} ${cleaned[i][1]}`;
  d += ' Z';
  return d;
}

customElements.define('pipes-diagram', PipesDiagram);
