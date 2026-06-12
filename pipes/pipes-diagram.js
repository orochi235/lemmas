// <pipes-diagram>: custom element for rendering Pipes-puzzle grids.
//
// Cell-state attribute formats (auto-detected; `.` = empty cell):
//   (a) Row-form:   cells="0: RL L . RLU; 1: D RD LRD LD"
//   (b) Hex (preferred for inline examples; bits U=1 R=2 D=4 L=8):
//                   cells="A28 / 4F1 / 280"
//   (c) Box-glyphs: cells="└─┘ / │.│ / ┌─┐"
//
// Other attributes:
//   size="WxH"
//   sources="x,y; x,y:#08f; ..." — one or more sources, optional :color per source
//   source="x,y"               — alias for a single source
//   locked="x,y; x,y"
//   mark-ends (boolean: × at exposed pipe ends)
//   wrap (boolean: stubs on grid edge wrap to opposite side)
//   interactive (boolean: clicking a non-locked cell rotates it 90° CW)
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
    return ['size', 'cells', 'source', 'sources', 'locked', 'mark-ends', 'wrap', 'wrapped', 'caption', 'interactive'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._needsReparse = true;
    this._userLocks = new Set();
    this._animatingCells = new Set();
    this.shadowRoot.addEventListener('click', (e) => {
      if (!this.hasAttribute('interactive')) return;
      const target = e.composedPath().find(el => el && el.dataset && el.dataset.cell);
      if (!target) return;
      const key = target.dataset.cell;
      const [x, y] = key.split(',').map(Number);
      if (this._lockedSet && this._lockedSet.has(key)) return;
      if (this._userLocks && this._userLocks.has(key)) return;
      if (!this._masks) return;
      if (this._animatingCells.has(key)) return;
      // Animate the cell-rot group, then update mask and re-render.
      const group = this.shadowRoot.querySelector(`g.cell-rot[data-rot="${key}"]`);
      const ccw = e.shiftKey;
      const finalize = () => {
        this._animatingCells.delete(key);
        const m = this._masks[y][x];
        this._masks[y][x] = ccw ? (((m >> 1) | (m << 3)) & 0xF) : (((m << 1) | (m >> 3)) & 0xF);
        this.render();
      };
      if (group) {
        this._animatingCells.add(key);
        group.addEventListener('transitionend', finalize, { once: true });
        // Force layout, then set transform to trigger transition.
        requestAnimationFrame(() => { group.style.transform = `rotate(${ccw ? -90 : 90}deg)`; });
        // Safety fallback in case transitionend doesn't fire.
        setTimeout(() => {
          if (this._animatingCells.has(key)) finalize();
        }, 400);
      } else {
        finalize();
      }
    });
    this.shadowRoot.addEventListener('contextmenu', (e) => {
      if (!this.hasAttribute('interactive')) return;
      const target = e.composedPath().find(el => el && el.dataset && el.dataset.cell);
      if (!target) return;
      e.preventDefault();
      const key = target.dataset.cell;
      const nowLocked = !this._userLocks.has(key);
      if (nowLocked) this._userLocks.add(key); else this._userLocks.delete(key);
      // Partial DOM update so CSS transitions fire (re-rendering would replace the elements).
      this.shadowRoot.querySelectorAll(`g[data-cellgroup="${key}"]`).forEach(g => {
        g.dataset.locked = nowLocked ? 'true' : 'false';
      });
    });
  }

  connectedCallback() { this.render(); }
  attributeChangedCallback(name) {
    if (name === 'cells' || name === 'size') this._needsReparse = true;
    this.render();
  }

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

  // "x,y" or "x,y:color" — color may contain commas (rgb(...)) so split on first colon only.
  static parseSourceList(s, defaultColor) {
    if (!s) return [];
    return s.split(';').map(t => t.trim()).filter(Boolean).map(tok => {
      const idx = tok.indexOf(':');
      const coordPart = idx === -1 ? tok : tok.slice(0, idx);
      const colorPart = idx === -1 ? defaultColor : tok.slice(idx + 1).trim();
      const [x, y] = coordPart.split(',').map(Number);
      return { x, y, color: colorPart };
    });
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

  // BFS from each source independently, recording distance from each source to every cell.
  // Returns rows×cols of color strings (inverse-distance² weighted blend of source colors),
  // or null if no source reaches the cell.
  static _measureCaption(text) {
    if (!PipesDiagram._captionCtx) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.font = 'italic 13px system-ui, -apple-system, sans-serif';
      PipesDiagram._captionCtx = ctx;
    }
    return PipesDiagram._captionCtx.measureText(text).width;
  }

  static computeConnected(masks, rows, cols, sources, wrap, lBoost = 1, cBoost = 1) {
    if (sources.length === 0) return Array.from({ length: rows }, () => new Array(cols).fill(null));

    const dists = sources.map(() => Array.from({ length: rows }, () => new Array(cols).fill(Infinity)));
    sources.forEach((src, i) => {
      if (!src || src.x < 0 || src.y < 0 || src.x >= cols || src.y >= rows) return;
      dists[i][src.y][src.x] = 0;
      if (masks[src.y][src.x] === 0) return;
      const q = [[src.x, src.y]];
      while (q.length) {
        const [x, y] = q.shift();
        const d = dists[i][y][x];
        const m = masks[y][x];
        for (const dir of DIR_ORDER) {
          if (!(m & DIRS[dir].bit)) continue;
          let nx = x + DIRS[dir].dx, ny = y + DIRS[dir].dy;
          if (wrap) { nx = (nx + cols) % cols; ny = (ny + rows) % rows; }
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          if (!(masks[ny][nx] & DIRS[OPPOSITE[dir]].bit)) continue;
          if (dists[i][ny][nx] !== Infinity) continue;
          dists[i][ny][nx] = d + 1;
          q.push([nx, ny]);
        }
      }
    });

    const srcOKLCh = sources.map(s => rgbToOklch(parseCSSColor(s.color)));
    const rgbMap = Array.from({ length: rows }, () => new Array(cols).fill(null));
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const reachOklch = [];
        const reachW = [];
        for (let i = 0; i < sources.length; i++) {
          const d = dists[i][y][x];
          if (d === Infinity) continue;
          reachOklch.push(srcOKLCh[i]);
          reachW.push(d === 0 ? 1e6 : 1 / d);
        }
        if (reachOklch.length > 0) rgbMap[y][x] = blendOklchToRgb(reachOklch, reachW, lBoost, cBoost);
      }
    }
    return rgbMap;
  }

  render() {
    const cs = getComputedStyle(this);
    const cssNum = (n, f) => { const v = parseFloat(cs.getPropertyValue(n)); return isNaN(v) ? f : v; };
    const cssVar = (n, f) => cs.getPropertyValue(n).trim() || f;

    const C = cssNum('--pp-cell-size', 56);
    const PIPE_W_FRAC = cssNum('--pp-pipe-width', 0.22);
    const BULB_R_FRAC = cssNum('--pp-bulb-radius', 0.30);
    const ELBOW_R_FRAC = cssNum('--pp-elbow-radius', 0.08);
    const WALL_W = cssNum('--pp-wall-width', 3);
    const X_SIZE_FRAC = cssNum('--pp-x-size', 0.10);
    const SOURCE_DOT_FRAC = cssNum('--pp-source-dot', 0.11);
    const BLEND_W = Math.max(0, Math.min(1, cssNum('--pp-blend-width', 1)));
    const COL = {
      bg: cssVar('--pp-bg', '#fff'),
      grid: cssVar('--pp-grid', '#e0e0e0'),
      locked: cssVar('--pp-locked', '#999'),
      empty: cssVar('--pp-empty', '#fff'),
      filled: cssVar('--pp-palette-0', cssVar('--pp-filled', '#7fdcd0')),
      wall: cssVar('--pp-wall', '#000'),
      lockedWall: cssVar('--pp-locked-wall', cssVar('--pp-wall', '#000')),
      source: cssVar('--pp-source', '#1a8a7c'),
      mark: cssVar('--pp-mark', '#c00'),
      caption: cssVar('--pp-caption', '#666'),
    };

    const sizeAttr = this.getAttribute('size');
    const cellsAttr = this.getAttribute('cells') || '';
    const sourcesAttr = this.getAttribute('sources') || this.getAttribute('source') || '';
    const sources = PipesDiagram.parseSourceList(sourcesAttr, COL.filled);
    // Resolve palette references like "p0"–"p9" to CSS vars --pp-palette-N.
    for (const s of sources) {
      const m = /^p(\d)$/.exec(s.color.trim());
      if (m) s.color = cssVar(`--pp-palette-${m[1]}`, s.color);
    }
    const lockedList = PipesDiagram.parseCoordList(this.getAttribute('locked'));
    const markEnds = this.hasAttribute('mark-ends');
    const wrap = this.hasAttribute('wrap') || this.hasAttribute('wrapped');
    const captionText = this.getAttribute('caption') || '';

    if (this._needsReparse || !this._masks) {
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
      this._masks = masks; this._rows = rows; this._cols = cols;
      this._needsReparse = false;
    }
    const masks = this._masks, rows = this._rows, cols = this._cols;

    if (rows === 0 || cols === 0) { this.shadowRoot.innerHTML = ''; return; }

    const lockedSet = new Set(lockedList.map(c => `${c.x},${c.y}`));
    if (this._userLocks) for (const k of this._userLocks) lockedSet.add(k);
    this._lockedSet = lockedSet;
    const sourceColorMap = new Map(sources.map(s => [`${s.x},${s.y}`, s.color]));
    const rgbMap = PipesDiagram.computeConnected(masks, rows, cols, sources, wrap);
    const rgbToCSS = (rgb) => rgb ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})` : null;
    const avgRGB = (a, b) => blendOklchToRgb([rgbToOklch(a), rgbToOklch(b)], [0.5, 0.5]);

    const W = cols * C, H = rows * C;
    const captionH = captionText ? 28 : 0;
    const totalH = H + captionH;
    const captionPxW = captionText ? PipesDiagram._measureCaption(captionText) : 0;
    const svgW = Math.max(W, Math.ceil(captionPxW) + 16);
    const gridDx = (svgW - W) / 2;

    const parts = [];
    const defs = [];
    const uid = (this._uid ||= Math.random().toString(36).slice(2, 8));
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${totalH}" viewBox="0 0 ${svgW} ${totalH}">`);
    parts.push('<defs>__DEFS__</defs>');
    parts.push(`<g transform="translate(${gridDx},0)">`);
    const hatchId = `pp-hatch-${uid}`;
    const HW = Math.max(1, cssNum('--pp-hatch-width', 4));
    defs.push(`<pattern id="${hatchId}" patternUnits="userSpaceOnUse" width="${HW * 2}" height="${HW * 2}" patternTransform="rotate(45)"><rect width="${HW}" height="${HW * 2}" fill="${COL.bg}"/><rect x="${HW}" width="${HW}" height="${HW * 2}" fill="${COL.locked}"/></pattern>`);

    // Cell backgrounds + grid (locked-shade is a separate overlay for fade transitions)
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const isLocked = lockedSet.has(`${x},${y}`);
        parts.push(`<g class="cell-bg" data-cellgroup="${x},${y}" data-locked="${isLocked}">`);
        parts.push(`<rect data-cell="${x},${y}" x="${x * C}" y="${y * C}" width="${C}" height="${C}" fill="${COL.bg}" stroke="${COL.grid}" stroke-width="1"/>`);
        parts.push(`<rect class="locked-shade" pointer-events="none" x="${x * C}" y="${y * C}" width="${C}" height="${C}" fill="url(#${hatchId})"/>`);
        parts.push(`</g>`);
      }
    }

    // Pipes
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const m = masks[y][x];
        if (m === 0) continue;
        const cellRGB = rgbMap[y][x];
        const cellCSS = rgbToCSS(cellRGB) || COL.empty;
        const cx = x * C + C / 2, cy = y * C + C / 2;
        const isLocked = lockedSet.has(`${x},${y}`);
        parts.push(`<g class="cell-rot" data-rot="${x},${y}" data-cellgroup="${x},${y}" data-locked="${isLocked}" style="transform-origin:${cx}px ${cy}px">`);
        let fill = cellCSS;
        let armOverlays = [];
        // Per-cell gradient: pick stub-tip colors as average of (this cell, neighbor cell).
        // 1 stub: 2-stop axis tip→center.  2 stubs: 3-stop tip→center→tip.  3+: solid base + per-arm overlays.
        if (cellRGB) {
          const stubs = DIR_ORDER.filter(d => masks[y][x] & DIRS[d].bit);
          const tipPos = {
            U: [cx, y * C], R: [x * C + C, cy], D: [cx, y * C + C], L: [x * C, cy],
          };
          const tipRGB = {};
          for (const d of stubs) {
            let nx = x + DIRS[d].dx, ny = y + DIRS[d].dy;
            if (wrap) { nx = (nx + cols) % cols; ny = (ny + rows) % rows; }
            const inGrid = nx >= 0 && ny >= 0 && nx < cols && ny < rows;
            const connected = inGrid && (masks[ny][nx] & DIRS[OPPOSITE[d]].bit);
            const nbr = connected ? rgbMap[ny][nx] : null;
            tipRGB[d] = nbr ? avgRGB(cellRGB, nbr) : cellRGB;
          }
          const lo = 50 - 50 * BLEND_W, hi = 50 + 50 * BLEND_W;
          if (stubs.length === 1) {
            const d = stubs[0];
            const id = `pp-${uid}-${x}-${y}`;
            const tc = rgbToCSS(tipRGB[d]);
            defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${tipPos[d][0]}" y1="${tipPos[d][1]}" x2="${cx}" y2="${cy}"><stop offset="0%" stop-color="${tc}"/><stop offset="${lo}%" stop-color="${tc}"/><stop offset="${hi}%" stop-color="${cellCSS}"/><stop offset="100%" stop-color="${cellCSS}"/></linearGradient>`);
            fill = `url(#${id})`;
          } else if (stubs.length === 2) {
            const [a, b] = stubs;
            const id = `pp-${uid}-${x}-${y}`;
            const ta = rgbToCSS(tipRGB[a]), tb = rgbToCSS(tipRGB[b]);
            defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${tipPos[a][0]}" y1="${tipPos[a][1]}" x2="${tipPos[b][0]}" y2="${tipPos[b][1]}"><stop offset="0%" stop-color="${ta}"/><stop offset="${lo}%" stop-color="${ta}"/><stop offset="50%" stop-color="${cellCSS}"/><stop offset="${hi}%" stop-color="${tb}"/><stop offset="100%" stop-color="${tb}"/></linearGradient>`);
            fill = `url(#${id})`;
          } else if (stubs.length >= 3) {
            // Solid base + per-arm linear-gradient overlays (tipRGB opaque → tipRGB transparent at center).
            for (const d of stubs) {
              const id = `pp-${uid}-${x}-${y}-${d}`;
              const tc = rgbToCSS(tipRGB[d]);
              defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${tipPos[d][0]}" y1="${tipPos[d][1]}" x2="${cx}" y2="${cy}"><stop offset="0%" stop-color="${tc}" stop-opacity="1"/><stop offset="${lo}%" stop-color="${tc}" stop-opacity="1"/><stop offset="${hi}%" stop-color="${tc}" stop-opacity="0"/><stop offset="100%" stop-color="${tc}" stop-opacity="0"/></linearGradient>`);
              armOverlays.push(id);
            }
          }
        }
        const r = C * ELBOW_R_FRAC;
        const { fillPath, wallPaths } = pipePaths(m, x * C, y * C, C, PIPE_W_FRAC, BULB_R_FRAC, r);
        parts.push(`<path d="${fillPath}" fill="${fill}" stroke="none" pointer-events="none"/>`);
        for (const id of armOverlays) {
          parts.push(`<path d="${fillPath}" fill="url(#${id})" stroke="none" pointer-events="none"/>`);
        }
        for (const wp of wallPaths) {
          parts.push(`<path class="wall" d="${wp}" fill="none" stroke-width="${WALL_W}" stroke-linejoin="round" stroke-linecap="round" pointer-events="none"/>`);
        }

        const srcColor = sourceColorMap.get(`${x},${y}`);
        if (srcColor) {
          const m = masks[y][x];
          const stubCount = (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);
          // 1-stub source cells already have a bulb in their pipe path; skip extra well.
          if (stubCount !== 1) {
            const rB = C * BULB_R_FRAC;
            const w = C * PIPE_W_FRAC;
            // Well fill (covers pipe walls that fall inside the well)
            parts.push(`<circle cx="${cx}" cy="${cy}" r="${rB}" fill="${cellCSS}" pointer-events="none"/>`);
            // Well wall arcs, skipping stub openings
            for (const arc of buildWellWallArcs(cx, cy, rB, w, m)) {
              parts.push(`<path class="wall" d="${arc}" fill="none" stroke-width="${WALL_W}" stroke-linecap="round" pointer-events="none"/>`);
            }
          }
          // White center dot as the source marker
          parts.push(`<circle cx="${cx}" cy="${cy}" r="${C * SOURCE_DOT_FRAC}" fill="#fff" pointer-events="none"/>`);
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
            const r = C * X_SIZE_FRAC;
            const lines = `<line x1="${tipX - r}" y1="${tipY - r}" x2="${tipX + r}" y2="${tipY + r}"/><line x1="${tipX - r}" y1="${tipY + r}" x2="${tipX + r}" y2="${tipY - r}"/>`;
            parts.push(`<g stroke="#fff" stroke-width="6" stroke-linecap="round" pointer-events="none">${lines}</g>`);
            parts.push(`<g stroke="${COL.mark}" stroke-width="2.5" stroke-linecap="round" pointer-events="none">${lines}</g>`);
          }
        }
        parts.push('</g>');
      }
    }

    parts.push('</g>');
    if (captionText) {
      parts.push(`<text x="${svgW / 2}" y="${H + captionH * 0.7}" text-anchor="middle" fill="${COL.caption}" font-size="13" font-style="italic">${escapeXML(captionText)}</text>`);
    }
    parts.push('</svg>');

    const html = parts.join('').replace('__DEFS__', defs.join(''));
    const css = `
:host{display:inline-block;}
g.cell-rot{transition:transform 180ms ease;}
rect[data-cell]{transition:fill 200ms ease;cursor:default;}
:host([interactive]) g.cell-bg[data-locked="false"] rect[data-cell]{cursor:pointer;}
:host([interactive]) g.cell-bg[data-locked="false"] rect[data-cell]:hover{fill:#eaf4ff;}
.locked-shade{transition:opacity 250ms ease;}
g.cell-bg[data-locked="false"] .locked-shade{opacity:0;}
g.cell-bg[data-locked="true"] .locked-shade{opacity:1;}
.wall{transition:stroke 250ms ease;stroke:var(--pp-wall,#000);}
g.cell-rot[data-locked="true"] .wall{stroke:var(--pp-locked-wall,var(--pp-wall,#000));}
`;
    this.shadowRoot.innerHTML = `<style>${css}</style>${html}`;
  }
}

// --- Color blending in OKLCh ----------------------------------------------
// Linear blends in sRGB collapse chroma at the midpoint (red+blue → muddy gray-purple).
// OKLCh keeps L (lightness) and C (chroma) linear and blends h (hue) circularly,
// so saturated mid-points stay saturated.

function srgbToLinear(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function linearToSrgb(c) {
  c = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}
function rgbToOklch([r, g, b]) {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l_ = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m_ = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s_ = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l = Math.cbrt(l_), m = Math.cbrt(m_), s = Math.cbrt(s_);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return [L, Math.hypot(a, bb), Math.atan2(bb, a)];
}
function oklchToRgb([L, C, h]) {
  const a = C * Math.cos(h), bb = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * bb;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * bb;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * bb;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
  ];
}
// Weighted blend of OKLCh colors. Hue is blended via vector sum (weighted by chroma so
// near-gray colors don't yank the hue). Returns RGB.
function blendOklchToRgb(oklchs, weights, lBoost = 1, cBoost = 1) {
  let sumL = 0, sumC = 0, sx = 0, cx = 0, totalW = 0;
  for (let i = 0; i < oklchs.length; i++) {
    const [L, C, h] = oklchs[i];
    const w = weights[i];
    sumL += L * w; sumC += C * w;
    sx += Math.sin(h) * w * C; cx += Math.cos(h) * w * C;
    totalW += w;
  }
  const L = (sumL / totalW) * lBoost, C = (sumC / totalW) * cBoost;
  const h = (sx === 0 && cx === 0) ? 0 : Math.atan2(sx, cx);
  return oklchToRgb([L, C, h]);
}

// Parse any CSS color string into [r, g, b] (0–255). Uses canvas to normalize.
const _colorCache = new Map();
let _colorCanvas;
function parseCSSColor(c) {
  if (_colorCache.has(c)) return _colorCache.get(c);
  if (!_colorCanvas) _colorCanvas = document.createElement('canvas').getContext('2d');
  _colorCanvas.fillStyle = '#000';
  _colorCanvas.fillStyle = c;
  const s = _colorCanvas.fillStyle;
  let rgb = [0, 0, 0];
  if (s.startsWith('#')) {
    rgb = [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
  } else {
    const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (m) rgb = [+m[1], +m[2], +m[3]];
  }
  _colorCache.set(c, rgb);
  return rgb;
}

function escapeXML(s) {
  return s.replace(/[<>&"']/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Build fill + wall paths for a pipe cell.
// Returns { fillPath, wallPaths[] }. Walls don't include stub tips (open at cell edge).
function pipePaths(mask, x0, y0, s, pipeFrac, bulbFrac, r) {
  const w = s * pipeFrac;
  const a = (s - w) / 2;
  const cx = x0 + s / 2, cy = y0 + s / 2;
  const open = { U: !!(mask & 1), R: !!(mask & 2), D: !!(mask & 4), L: !!(mask & 8) };
  const stubCount = (open.U + open.R + open.D + open.L);

  if (stubCount === 1) return bulbPaths(open, x0, y0, s, w, bulbFrac);

  const segs = buildSegs(open, x0, y0, s, a);
  const innerR = Math.min(r, a * 0.95);
  const fillPath = buildClosedPath(segs, innerR, w);
  const wallPaths = buildWallRuns(segs, innerR, w);
  return { fillPath, wallPaths };
}

function buildSegs(open, x0, y0, s, a) {
  const X0 = x0, X1 = x0 + a, X2 = x0 + s - a, X3 = x0 + s;
  const Y0 = y0, Y1 = y0 + a, Y2 = y0 + s - a, Y3 = y0 + s;
  const segs = [];
  let cur = [X1, Y1];
  const go = (to, isTip) => { segs.push({ from: cur, to, isTip }); cur = to; };

  if (open.U) { go([X1, Y0], false); go([X2, Y0], true); go([X2, Y1], false); }
  else go([X2, Y1], false);
  if (open.R) { go([X3, Y1], false); go([X3, Y2], true); go([X2, Y2], false); }
  else go([X2, Y2], false);
  if (open.D) { go([X2, Y3], false); go([X1, Y3], true); go([X1, Y2], false); }
  else go([X1, Y2], false);
  if (open.L) { go([X0, Y2], false); go([X0, Y1], true); go([X1, Y1], false); }
  else go([X1, Y1], false);
  return segs;
}

function unitVec(p, q) {
  const dx = q[0] - p[0], dy = q[1] - p[1];
  const len = Math.hypot(dx, dy) || 1;
  return [dx / len, dy / len];
}

function buildClosedPath(segs, rIn, w) {
  const n = segs.length;
  const verts = segs.map(s => s.from);
  let d = '';
  let started = false;

  for (let i = 0; i < n; i++) {
    const prevSeg = segs[(i - 1 + n) % n];
    const nextSeg = segs[i];
    const v = verts[i];
    const round = !prevSeg.isTip && !nextSeg.isTip;

    let didArc = false;
    if (round) {
      const prev = verts[(i - 1 + n) % n];
      const next = verts[(i + 1) % n];
      const inDir = unitVec(prev, v);
      const outDir = unitVec(v, next);
      const cross = inDir[0] * outDir[1] - inDir[1] * outDir[0];
      if (Math.abs(cross) > 1e-6) {
        const sweep = cross > 0 ? 1 : 0;
        const r = sweep === 1 ? rIn + w : rIn;
        const entry = [v[0] - r * inDir[0], v[1] - r * inDir[1]];
        const exit = [v[0] + r * outDir[0], v[1] + r * outDir[1]];
        if (!started) { d += `M ${entry[0]} ${entry[1]}`; started = true; }
        else d += ` L ${entry[0]} ${entry[1]}`;
        d += ` A ${r} ${r} 0 0 ${sweep} ${exit[0]} ${exit[1]}`;
        didArc = true;
      }
    }
    if (!didArc) {
      // Collinear vertex: skip entirely (no rounding, no segment break needed).
      // For sharp tip-adjacent corners, still emit an L (or M).
      const isCollinearSkip = round; // already-round but collinear — fall through, skip
      if (!isCollinearSkip) {
        if (!started) { d += `M ${v[0]} ${v[1]}`; started = true; }
        else d += ` L ${v[0]} ${v[1]}`;
      }
    }
  }
  d += ' Z';
  return d;
}

function buildWallRuns(segs, rIn, w) {
  const n = segs.length;
  let firstTip = -1;
  for (let i = 0; i < n; i++) if (segs[i].isTip) { firstTip = i; break; }
  if (firstTip === -1) {
    return [buildClosedPath(segs, rIn, w)];
  }

  const runs = [];
  let cur = null;
  for (let k = 1; k <= n; k++) {
    const i = (firstTip + k) % n;
    if (segs[i].isTip) {
      if (cur) { runs.push(cur); cur = null; }
    } else {
      if (!cur) cur = [];
      cur.push(i);
    }
  }
  if (cur) runs.push(cur);

  return runs.map(run => buildOpenRunPath(segs, run, rIn, w));
}

function buildOpenRunPath(segs, runIdxs, rIn, w) {
  const verts = [segs[runIdxs[0]].from];
  for (const idx of runIdxs) verts.push(segs[idx].to);
  const m = verts.length;

  let d = `M ${verts[0][0]} ${verts[0][1]}`;
  for (let i = 1; i < m - 1; i++) {
    const prev = verts[i - 1], v = verts[i], next = verts[i + 1];
    const inDir = unitVec(prev, v);
    const outDir = unitVec(v, next);
    const cross = inDir[0] * outDir[1] - inDir[1] * outDir[0];
    if (Math.abs(cross) < 1e-6) continue;
    const sweep = cross > 0 ? 1 : 0;
    const r = sweep === 1 ? rIn + w : rIn;
    const entry = [v[0] - r * inDir[0], v[1] - r * inDir[1]];
    const exit = [v[0] + r * outDir[0], v[1] + r * outDir[1]];
    d += ` L ${entry[0]} ${entry[1]} A ${r} ${r} 0 0 ${sweep} ${exit[0]} ${exit[1]}`;
  }
  d += ` L ${verts[m - 1][0]} ${verts[m - 1][1]}`;
  return d;
}

// Build wall arcs around a source-cell well of radius rB, skipping where each stub
// of width w enters the well. Returns array of SVG path-d strings (one per arc gap).
function buildWellWallArcs(cx, cy, rB, w, stubMask) {
  const alpha = Math.asin(Math.min(1, (w / 2) / rB));
  const stubAngles = [];
  if (stubMask & 1) stubAngles.push(-Math.PI / 2);  // U
  if (stubMask & 2) stubAngles.push(0);             // R
  if (stubMask & 4) stubAngles.push(Math.PI / 2);   // D
  if (stubMask & 8) stubAngles.push(Math.PI);       // L
  if (stubAngles.length === 0) {
    return [`M ${cx + rB} ${cy} A ${rB} ${rB} 0 1 1 ${cx - rB} ${cy} A ${rB} ${rB} 0 1 1 ${cx + rB} ${cy}`];
  }
  stubAngles.sort((a, b) => a - b);
  const arcs = [];
  for (let i = 0; i < stubAngles.length; i++) {
    let startA = stubAngles[i] + alpha;
    let endA = stubAngles[(i + 1) % stubAngles.length] - alpha;
    if (endA <= startA) endA += 2 * Math.PI;
    const sx = cx + rB * Math.cos(startA);
    const sy = cy + rB * Math.sin(startA);
    const ex = cx + rB * Math.cos(endA);
    const ey = cy + rB * Math.sin(endA);
    const largeArc = (endA - startA) > Math.PI ? 1 : 0;
    arcs.push(`M ${sx} ${sy} A ${rB} ${rB} 0 ${largeArc} 1 ${ex} ${ey}`);
  }
  return arcs;
}

// Single-stub: stub rectangle + circular bulb at center.
function bulbPaths(open, x0, y0, s, w, bulbFrac) {
  const cx = x0 + s / 2, cy = y0 + s / 2;
  const half = w / 2;
  const rB = s * bulbFrac;
  // Clamp bulb radius so bulb sticks out beyond stub width.
  const rB_eff = Math.max(rB, half * 1.15);
  const dAxis = Math.sqrt(rB_eff * rB_eff - half * half);
  const dir = open.U ? 'U' : open.R ? 'R' : open.D ? 'D' : 'L';

  let p1, p2, arcA, arcB, sweep;
  if (dir === 'U') {
    const yi = cy - dAxis;
    p1 = [cx - half, y0]; arcA = [cx - half, yi]; arcB = [cx + half, yi]; p2 = [cx + half, y0]; sweep = 0;
  } else if (dir === 'D') {
    const yi = cy + dAxis;
    p1 = [cx - half, y0 + s]; arcA = [cx - half, yi]; arcB = [cx + half, yi]; p2 = [cx + half, y0 + s]; sweep = 1;
  } else if (dir === 'L') {
    const xi = cx - dAxis;
    p1 = [x0, cy - half]; arcA = [xi, cy - half]; arcB = [xi, cy + half]; p2 = [x0, cy + half]; sweep = 1;
  } else {
    const xi = cx + dAxis;
    p1 = [x0 + s, cy - half]; arcA = [xi, cy - half]; arcB = [xi, cy + half]; p2 = [x0 + s, cy + half]; sweep = 0;
  }

  const fillPath = `M ${p1[0]} ${p1[1]} L ${arcA[0]} ${arcA[1]} A ${rB_eff} ${rB_eff} 0 1 ${sweep} ${arcB[0]} ${arcB[1]} L ${p2[0]} ${p2[1]} Z`;
  // Wall = open path: tip is between p2 and p1, so wall goes p1 → arcA → arc → arcB → p2 (omits the tip segment).
  const wallPath = `M ${p1[0]} ${p1[1]} L ${arcA[0]} ${arcA[1]} A ${rB_eff} ${rB_eff} 0 1 ${sweep} ${arcB[0]} ${arcB[1]} L ${p2[0]} ${p2[1]}`;
  return { fillPath, wallPaths: [wallPath] };
}

customElements.define('pipes-diagram', PipesDiagram);
