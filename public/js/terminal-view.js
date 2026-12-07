/**
 * Live 80x24 ANSI Color Terminal Renderer & Interactive Keypad
 * Allows seamless fallback to raw PTT BBS controls at any time.
 */

const ANSI_NORMAL = [
  '#11161d', // 0 black
  '#d9534f', // 1 red
  '#3fb950', // 2 green
  '#d29922', // 3 yellow
  '#4493f8', // 4 blue
  '#bc8cff', // 5 magenta
  '#39c5cf', // 6 cyan
  '#c9d1d9', // 7 white
];

const ANSI_BRIGHT = [
  '#6e7681', // 0 bright black (gray)
  '#ff7b72', // 1 bright red
  '#56d364', // 2 bright green
  '#ffe066', // 3 bright yellow
  '#79c0ff', // 4 bright blue
  '#d2a8ff', // 5 bright magenta
  '#56d4dd', // 6 bright cyan
  '#ffffff', // 7 bright white
];

const ANSI_BG = [
  'transparent',
  '#8b1d1d',
  '#196127',
  '#7d5a10',
  '#174680',
  '#5e2c82',
  '#145a64',
  '#8b949e',
];

const KEY_MAP = {
  UP: '\x1b[A',
  DOWN: '\x1b[B',
  RIGHT: '\x1b[C',
  LEFT: '\x1b[D',
  PGUP: '\x1b[5~',
  PGDN: '\x1b[6~',
  ENTER: '\r',
  SPACE: ' ',
  ESC: '\x1b',
  CTRL_P: '\x10',
  CTRL_X: '\x18',
  q: 'q',
  y: 'y',
  n: 'n',
};

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderRunsHtml(runs) {
  let html = '';
  for (const run of runs) {
    const color = run.bold ? ANSI_BRIGHT[run.fg] || '#ffffff' : ANSI_NORMAL[run.fg] || '#c9d1d9';
    const bg = run.bg ? ANSI_BG[run.bg] || 'transparent' : 'transparent';
    const style =
      bg !== 'transparent'
        ? `color:${color};background:${bg}`
        : color !== '#c9d1d9'
          ? `color:${color}`
          : '';
    if (style) {
      html += `<span style="${style}">${escapeHtml(run.text)}</span>`;
    } else {
      html += escapeHtml(run.text);
    }
  }
  return html;
}

export class TerminalView {
  constructor({ screenEl, keypadEl, textFormEl, textInputEl, client }) {
    this.screenEl = screenEl;
    this.keypadEl = keypadEl;
    this.textFormEl = textFormEl;
    this.textInputEl = textInputEl;
    this.client = client;
    this.visible = false;
    this._raf = 0;

    this._bindEvents();
  }

  _bindEvents() {
    this.keypadEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-key]');
      if (!btn) return;
      const code = KEY_MAP[btn.dataset.key];
      if (code) {
        this.client.sendText(code);
      }
    });

    this.textFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = this.textInputEl.value;
      this.client.sendText(val + '\r');
      this.textInputEl.value = '';
    });

    // Direct keyboard input when terminal screen is focused
    this.screenEl.addEventListener('keydown', (e) => {
      if (!this.visible) return;
      if (e.metaKey || e.altKey) return;

      let mapped = null;
      if (e.ctrlKey && e.key.length === 1) {
        const code = e.key.toUpperCase().charCodeAt(0) - 64;
        if (code >= 1 && code <= 26) {
          mapped = String.fromCharCode(code);
        }
      } else {
        switch (e.key) {
          case 'ArrowUp': mapped = '\x1b[A'; break;
          case 'ArrowDown': mapped = '\x1b[B'; break;
          case 'ArrowRight': mapped = '\x1b[C'; break;
          case 'ArrowLeft': mapped = '\x1b[D'; break;
          case 'PageUp': mapped = '\x1b[5~'; break;
          case 'PageDown': mapped = '\x1b[6~'; break;
          case 'Home': mapped = '\x1b[1~'; break;
          case 'End': mapped = '\x1b[4~'; break;
          case 'Enter': mapped = '\r'; break;
          case 'Backspace': mapped = '\x08'; break;
          case 'Escape': mapped = '\x1b'; break;
          case 'Tab': mapped = '\t'; break;
          default:
            if (e.key.length === 1) mapped = e.key;
            break;
        }
      }

      if (mapped !== null) {
        e.preventDefault();
        this.client.sendText(mapped);
      }
    });
  }

  setVisible(flag) {
    this.visible = flag;
    if (flag) {
      this.render();
      this.fitFontSize();
    }
  }

  fitFontSize() {
    if (!this.visible) return;
    const box = this.screenEl.parentElement;
    if (!box) return;
    const availW = Math.max(280, box.clientWidth - 16);
    // 80 half-width chars ~ 48em width
    const size = Math.max(7.5, Math.min(16, availW / 48.8));
    this.screenEl.style.fontSize = `${size.toFixed(2)}px`;
  }

  scheduleRender() {
    if (!this.visible || this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.render();
    });
  }

  render() {
    const term = this.client.term;
    const rowsHtml = [];
    for (let r = 0; r < term.rows; r++) {
      rowsHtml.push(renderRunsHtml(term.getLineRuns(r)));
    }
    this.screenEl.innerHTML = rowsHtml.join('\n');
  }
}
