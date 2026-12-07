/**
 * 80x24 VT100/ANSI Terminal Emulator tailored for PTT BBS (ws.ptt.cc/bbs)
 * - Handles Telnet IAC negotiations (TTYPE, NAWS 80x24, ECHO, SGA)
 * - Hybrid UTF-8 / Big5 decoder (pre-login Big5, post-login UTF-8 with Big5 fallback)
 * - East Asian Ambiguous Width = 2 (matches PTT 80-column alignment)
 * - Styled cell grid for both screen parsing and live ANSI terminal rendering
 */

const COLS = 80;
const ROWS = 24;

// Telnet commands & options
const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;

const OPT_ECHO = 1;
const OPT_SGA = 3;
const OPT_TTYPE = 24;
const OPT_NAWS = 31;

/**
 * Determine BBS column width (1 or 2) for a Unicode code point.
 * In PTT (Big5 / UTF-8 BBS mode), CJK, full-width, box-drawing, block elements,
 * arrows, and East Asian ambiguous symbols occupy 2 columns.
 */
export function bbsCharWidth(cp) {
  if (cp < 0x80) return 1;
  // Latin-1 symbols & Bopomofo tone marks (ˇ ˉ ˊ ˋ ˙) commonly wide (2 cols) in Big5/PTT
  if (
    cp === 0x00a7 ||
    cp === 0x00b0 ||
    cp === 0x00b1 ||
    cp === 0x00b7 ||
    cp === 0x00d7 ||
    cp === 0x00f7 ||
    cp === 0x02c7 ||
    cp === 0x02c9 ||
    cp === 0x02ca ||
    cp === 0x02cb ||
    cp === 0x02d9
  ) {
    return 2;
  }
  // Greek, Cyrillic (Big5 maps these as full-width)
  if ((cp >= 0x0391 && cp <= 0x03c9) || (cp >= 0x0401 && cp <= 0x0451)) return 2;
  // General punctuation, arrows, math, box drawing, block elements, geometric shapes, misc symbols
  if (cp >= 0x2010 && cp <= 0x27bf) return 2;
  // CJK radicals, punctuation, Hiragana, Katakana, Bopomofo, Hangul, CJK Unified
  if (cp >= 0x2e80 && cp <= 0xa4cf) return 2;
  // Hangul Syllables
  if (cp >= 0xac00 && cp <= 0xd7a3) return 2;
  // CJK Compatibility Ideographs, Presentation forms, Fullwidth forms
  if (cp >= 0xf900 && cp <= 0xfaff) return 2;
  if (cp >= 0xfe10 && cp <= 0xfe6f) return 2;
  if (cp >= 0xff00 && cp <= 0xff60) return 2;
  if (cp >= 0xffe0 && cp <= 0xffe6) return 2;
  // Supplementary CJK / Emoji
  if (cp >= 0x1f000 && cp <= 0x3ffff) return 2;
  return 1;
}

function makeEmptyCell(bg = 0) {
  return { ch: ' ', fg: 7, bg, bold: false, blink: false, inverse: false, wide: 0 };
}

export class VT100Terminal {
  constructor({ onSendBytes, onUpdate } = {}) {
    this.cols = COLS;
    this.rows = ROWS;
    this.onSendBytes = onSendBytes || (() => {});
    this.onUpdate = onUpdate || (() => {});

    this.encoding = 'big5'; // 'big5' before login, 'utf8' after logging in with comma
    this.big5Decoder = new TextDecoder('big5', { fatal: false });
    this.utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

    this.reset();
  }

  reset() {
    this.grid = Array.from({ length: this.rows }, () =>
      Array.from({ length: this.cols }, () => makeEmptyCell())
    );
    this.row = 0;
    this.col = 0;
    this.savedRow = 0;
    this.savedCol = 0;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;

    this.fg = 7;
    this.bg = 0;
    this.bold = false;
    this.blink = false;
    this.inverse = false;

    // Parser states
    this.telnetState = 0; // 0=normal, 1=IAC, 2=cmd(DO/DONT/WILL/WONT), 3=SB, 4=SB_IAC
    this.telnetCmd = 0;
    this.telnetSbBuf = [];

    this.escState = 0; // 0=normal, 1=ESC, 2=CSI, 3=OSC
    this.csiParams = '';

    // Carry-over buffer for split multi-byte characters across packets
    this.byteCarry = [];

    this.revision = 0;
  }

  setEncoding(enc) {
    this.encoding = enc === 'utf8' ? 'utf8' : 'big5';
    this.byteCarry = [];
  }

  /**
   * Feed raw Uint8Array bytes from WebSocket
   */
  feed(uint8) {
    const cleanBytes = [];

    // 1. Strip & respond to Telnet IAC sequences
    for (let i = 0; i < uint8.length; i++) {
      const b = uint8[i];

      if (this.telnetState === 0) {
        if (b === IAC) {
          this.telnetState = 1;
        } else {
          cleanBytes.push(b);
        }
      } else if (this.telnetState === 1) {
        if (b === IAC) {
          cleanBytes.push(IAC);
          this.telnetState = 0;
        } else if (b === DO || b === DONT || b === WILL || b === WONT) {
          this.telnetCmd = b;
          this.telnetState = 2;
        } else if (b === SB) {
          this.telnetSbBuf = [];
          this.telnetState = 3;
        } else {
          // NOP, AYT, etc.
          this.telnetState = 0;
        }
      } else if (this.telnetState === 2) {
        this._handleTelnetNegotiation(this.telnetCmd, b);
        this.telnetState = 0;
      } else if (this.telnetState === 3) {
        if (b === IAC) {
          this.telnetState = 4;
        } else {
          this.telnetSbBuf.push(b);
        }
      } else if (this.telnetState === 4) {
        if (b === SE) {
          this._handleTelnetSubnegotiation(this.telnetSbBuf);
          this.telnetSbBuf = [];
          this.telnetState = 0;
        } else if (b === IAC) {
          this.telnetSbBuf.push(IAC);
          this.telnetState = 3;
        } else {
          this.telnetState = 0;
        }
      }
    }

    if (cleanBytes.length === 0) return;

    // 2. Process VT100 escape sequences + decode text bytes
    this._processBytes(cleanBytes);
    this.revision++;
    this.onUpdate(this);
  }

  _handleTelnetNegotiation(cmd, opt) {
    if (cmd === DO) {
      if (opt === OPT_TTYPE) {
        this.onSendBytes(new Uint8Array([IAC, WILL, OPT_TTYPE]));
      } else if (opt === OPT_NAWS) {
        this.onSendBytes(
          new Uint8Array([
            IAC,
            WILL,
            OPT_NAWS,
            IAC,
            SB,
            OPT_NAWS,
            0,
            this.cols,
            0,
            this.rows,
            IAC,
            SE,
          ])
        );
      } else if (opt === OPT_SGA || opt === OPT_ECHO) {
        this.onSendBytes(new Uint8Array([IAC, WILL, opt]));
      } else {
        this.onSendBytes(new Uint8Array([IAC, WONT, opt]));
      }
    } else if (cmd === WILL) {
      if (opt === OPT_ECHO || opt === OPT_SGA) {
        this.onSendBytes(new Uint8Array([IAC, DO, opt]));
      } else {
        this.onSendBytes(new Uint8Array([IAC, DONT, opt]));
      }
    }
  }

  _handleTelnetSubnegotiation(buf) {
    // TTYPE SEND (24, 1) -> TTYPE IS "vt100"
    if (buf.length >= 2 && buf[0] === OPT_TTYPE && buf[1] === 1) {
      this.onSendBytes(
        new Uint8Array([IAC, SB, OPT_TTYPE, 0, 118, 116, 49, 48, 48, IAC, SE])
      );
    }
  }

  _processBytes(bytes) {
    // Prepend any carried partial multi-byte sequence
    const stream = this.byteCarry.length ? [...this.byteCarry, ...bytes] : bytes;
    this.byteCarry = [];

    let i = 0;
    while (i < stream.length) {
      const b = stream[i];

      if (this.escState === 0) {
        if (b === 0x1b) {
          this.escState = 1;
          i++;
          continue;
        }
        if (b < 0x80) {
          this._handleAscii(b);
          i++;
          continue;
        }
        // High byte (>= 0x80): decode multi-byte char according to mode
        const consumed = this._decodeHighBytes(stream, i);
        if (consumed === 0) {
          // Incomplete sequence at end of packet -> carry to next packet
          this.byteCarry = stream.slice(i);
          break;
        }
        i += consumed;
      } else if (this.escState === 1) {
        // After ESC
        if (b === 0x5b) {
          // '[' -> CSI
          this.escState = 2;
          this.csiParams = '';
        } else if (b === 0x5d) {
          // ']' -> OSC
          this.escState = 3;
        } else if (b === 0x4d) {
          // ESC M -> Reverse index
          this._reverseIndex();
          this.escState = 0;
        } else if (b === 0x37) {
          // ESC 7 -> Save cursor
          this.savedRow = this.row;
          this.savedCol = this.col;
          this.escState = 0;
        } else if (b === 0x38) {
          // ESC 8 -> Restore cursor
          this.row = this.savedRow;
          this.col = this.savedCol;
          this.escState = 0;
        } else if (b === 0x28 || b === 0x29) {
          // Charset selection ESC ( X -> consume next byte safely
          i++;
          this.escState = 0;
        } else {
          this.escState = 0;
        }
        i++;
      } else if (this.escState === 2) {
        // Inside CSI sequence
        if (b >= 0x40 && b <= 0x7e) {
          this._handleCSI(String.fromCharCode(b), this.csiParams);
          this.escState = 0;
        } else if (b === 0x1b) {
          // Interrupted CSI
          this.escState = 1;
        } else {
          this.csiParams += String.fromCharCode(b);
        }
        i++;
      } else if (this.escState === 3) {
        // Inside OSC until BEL (0x07) or ST (ESC \)
        if (b === 0x07) {
          this.escState = 0;
        } else if (b === 0x1b && i + 1 < stream.length && stream[i + 1] === 0x5c) {
          i++;
          this.escState = 0;
        }
        i++;
      }
    }
  }

  _decodeHighBytes(stream, i) {
    const b0 = stream[i];

    if (this.encoding === 'utf8') {
      // Determine expected UTF-8 byte length
      let expected = 0;
      if (b0 >= 0xc2 && b0 <= 0xdf) expected = 2;
      else if (b0 >= 0xe0 && b0 <= 0xef) expected = 3;
      else if (b0 >= 0xf0 && b0 <= 0xf4) expected = 4;

      if (expected > 0) {
        if (i + expected > stream.length) {
          // Check if available bytes so far look like valid continuation bytes
          let validPrefix = true;
          for (let k = 1; k < stream.length - i; k++) {
            if ((stream[i + k] & 0xc0) !== 0x80) {
              validPrefix = false;
              break;
            }
          }
          if (validPrefix) return 0; // wait for rest of UTF-8 char
        } else {
          let validSeq = true;
          for (let k = 1; k < expected; k++) {
            if ((stream[i + k] & 0xc0) !== 0x80) {
              validSeq = false;
              break;
            }
          }
          if (validSeq) {
            try {
              const str = this.utf8FatalDecoder.decode(
                new Uint8Array(stream.slice(i, i + expected))
              );
              for (const ch of str) {
                this._putChar(ch);
              }
              return expected;
            } catch {
              // Fall through to Big5 fallback
            }
          }
        }
      }
    }

    // Big5 2-byte decoding (primary in big5 mode, fallback in utf8 mode)
    if (b0 >= 0x81 && b0 <= 0xfe) {
      if (i + 1 >= stream.length) {
        return 0; // Wait for 2nd Big5 byte
      }
      const b1 = stream[i + 1];
      if ((b1 >= 0x40 && b1 <= 0x7e) || (b1 >= 0xa1 && b1 <= 0xfe)) {
        const str = this.big5Decoder.decode(new Uint8Array([b0, b1]));
        for (const ch of str) {
          this._putChar(ch);
        }
        return 2;
      }
    }

    // Unrecognized single high byte: skip safely
    return 1;
  }

  _handleAscii(b) {
    if (b === 0x00 || b === 0x07) {
      // NUL / BEL
      return;
    }
    if (b === 0x08) {
      // BS
      if (this.col > 0) this.col--;
      return;
    }
    if (b === 0x09) {
      // TAB
      this.col = Math.min(this.cols - 1, (Math.floor(this.col / 8) + 1) * 8);
      return;
    }
    if (b === 0x0a || b === 0x0b || b === 0x0c) {
      // LF / VT / FF
      this._lineFeed();
      return;
    }
    if (b === 0x0d) {
      // CR
      this.col = 0;
      return;
    }
    if (b >= 0x20 && b <= 0x7e) {
      this._putChar(String.fromCharCode(b));
    }
  }

  _putChar(ch) {
    const cp = ch.codePointAt(0);
    const width = bbsCharWidth(cp);

    if (this.col >= this.cols) {
      this.col = 0;
      this._lineFeed();
    }
    if (width === 2 && this.col === this.cols - 1) {
      // Clear dangling last column and wrap
      this._clearCell(this.row, this.col);
      this.col = 0;
      this._lineFeed();
    }

    const r = this.row;
    const c = this.col;
    const line = this.grid[r];

    // Clean up any half-overwritten double-width cells
    if (line[c].wide === 2 && c > 0) {
      line[c - 1] = makeEmptyCell(line[c - 1].bg);
    } else if (line[c].wide === 1 && c + 1 < this.cols) {
      line[c + 1] = makeEmptyCell(line[c + 1].bg);
    }

    if (width === 2) {
      if (c + 1 < this.cols) {
        if (line[c + 1].wide === 1 && c + 2 < this.cols) {
          line[c + 2] = makeEmptyCell(line[c + 2].bg);
        }
      }
      line[c] = {
        ch,
        fg: this.fg,
        bg: this.bg,
        bold: this.bold,
        blink: this.blink,
        inverse: this.inverse,
        wide: 1,
      };
      if (c + 1 < this.cols) {
        line[c + 1] = {
          ch: '',
          fg: this.fg,
          bg: this.bg,
          bold: this.bold,
          blink: this.blink,
          inverse: this.inverse,
          wide: 2,
        };
      }
      this.col += 2;
    } else {
      line[c] = {
        ch,
        fg: this.fg,
        bg: this.bg,
        bold: this.bold,
        blink: this.blink,
        inverse: this.inverse,
        wide: 0,
      };
      this.col += 1;
    }
  }

  _clearCell(r, c) {
    if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) return;
    this.grid[r][c] = makeEmptyCell(this.bg);
  }

  _lineFeed() {
    if (this.row === this.scrollBottom) {
      this._scrollUp(1);
    } else if (this.row < this.rows - 1) {
      this.row++;
    }
  }

  _reverseIndex() {
    if (this.row === this.scrollTop) {
      this._scrollDown(1);
    } else if (this.row > 0) {
      this.row--;
    }
  }

  _scrollUp(n = 1) {
    for (let k = 0; k < n; k++) {
      this.grid.splice(this.scrollTop, 1);
      this.grid.splice(
        this.scrollBottom,
        0,
        Array.from({ length: this.cols }, () => makeEmptyCell(0))
      );
    }
  }

  _scrollDown(n = 1) {
    for (let k = 0; k < n; k++) {
      this.grid.splice(this.scrollBottom, 1);
      this.grid.splice(
        this.scrollTop,
        0,
        Array.from({ length: this.cols }, () => makeEmptyCell(0))
      );
    }
  }

  _handleCSI(cmd, rawParams) {
    // Ignore private mode prefixes like '?'
    const clean = rawParams.startsWith('?') ? rawParams.slice(1) : rawParams;
    const parts = clean === '' ? [] : clean.split(';').map((p) => (p === '' ? 0 : parseInt(p, 10) || 0));
    const p1 = parts[0] || 0;
    const p2 = parts[1] || 0;

    switch (cmd) {
      case 'H':
      case 'f': {
        const r = Math.max(1, p1 || 1) - 1;
        const c = Math.max(1, p2 || 1) - 1;
        this.row = Math.min(this.rows - 1, r);
        this.col = Math.min(this.cols - 1, c);
        break;
      }
      case 'A':
        this.row = Math.max(0, this.row - (p1 || 1));
        break;
      case 'B':
        this.row = Math.min(this.rows - 1, this.row + (p1 || 1));
        break;
      case 'C':
        this.col = Math.min(this.cols - 1, this.col + (p1 || 1));
        break;
      case 'D':
        this.col = Math.max(0, this.col - (p1 || 1));
        break;
      case 'G':
        this.col = Math.min(this.cols - 1, Math.max(0, (p1 || 1) - 1));
        break;
      case 'd':
        this.row = Math.min(this.rows - 1, Math.max(0, (p1 || 1) - 1));
        break;
      case 'J': {
        if (p1 === 2 || p1 === 3) {
          for (let r = 0; r < this.rows; r++) {
            for (let c = 0; c < this.cols; c++) {
              this.grid[r][c] = makeEmptyCell(0);
            }
          }
        } else if (p1 === 0) {
          for (let c = this.col; c < this.cols; c++) this.grid[this.row][c] = makeEmptyCell(0);
          for (let r = this.row + 1; r < this.rows; r++) {
            for (let c = 0; c < this.cols; c++) this.grid[r][c] = makeEmptyCell(0);
          }
        } else if (p1 === 1) {
          for (let r = 0; r < this.row; r++) {
            for (let c = 0; c < this.cols; c++) this.grid[r][c] = makeEmptyCell(0);
          }
          for (let c = 0; c <= this.col && c < this.cols; c++) {
            this.grid[this.row][c] = makeEmptyCell(0);
          }
        }
        break;
      }
      case 'K': {
        if (p1 === 0) {
          if (this.col > 0 && this.col < this.cols && this.grid[this.row][this.col].wide === 2) {
            this.grid[this.row][this.col - 1] = makeEmptyCell(0);
          }
          for (let c = this.col; c < this.cols; c++) this.grid[this.row][c] = makeEmptyCell(0);
        } else if (p1 === 1) {
          for (let c = 0; c <= this.col && c < this.cols; c++) this.grid[this.row][c] = makeEmptyCell(0);
        } else if (p1 === 2) {
          for (let c = 0; c < this.cols; c++) this.grid[this.row][c] = makeEmptyCell(0);
        }
        break;
      }
      case 'L': {
        const count = p1 || 1;
        for (let k = 0; k < count; k++) {
          this.grid.splice(this.scrollBottom, 1);
          this.grid.splice(
            this.row,
            0,
            Array.from({ length: this.cols }, () => makeEmptyCell(0))
          );
        }
        break;
      }
      case 'M': {
        const count = p1 || 1;
        for (let k = 0; k < count; k++) {
          this.grid.splice(this.row, 1);
          this.grid.splice(
            this.scrollBottom,
            0,
            Array.from({ length: this.cols }, () => makeEmptyCell(0))
          );
        }
        break;
      }
      case 'S':
        this._scrollUp(p1 || 1);
        break;
      case 'T':
        this._scrollDown(p1 || 1);
        break;
      case 'r': {
        const top = Math.max(1, p1 || 1) - 1;
        const bot = Math.min(this.rows, p2 || this.rows) - 1;
        if (top < bot) {
          this.scrollTop = top;
          this.scrollBottom = bot;
        }
        this.row = 0;
        this.col = 0;
        break;
      }
      case 's':
        this.savedRow = this.row;
        this.savedCol = this.col;
        break;
      case 'u':
        this.row = this.savedRow;
        this.col = this.savedCol;
        break;
      case 'm': {
        const list = parts.length ? parts : [0];
        for (const code of list) {
          if (code === 0) {
            this.fg = 7;
            this.bg = 0;
            this.bold = false;
            this.blink = false;
            this.inverse = false;
          } else if (code === 1) {
            this.bold = true;
          } else if (code === 5) {
            this.blink = true;
          } else if (code === 7) {
            this.inverse = true;
          } else if (code === 22) {
            this.bold = false;
          } else if (code === 25) {
            this.blink = false;
          } else if (code === 27) {
            this.inverse = false;
          } else if (code >= 30 && code <= 37) {
            this.fg = code - 30;
          } else if (code === 39) {
            this.fg = 7;
          } else if (code >= 40 && code <= 47) {
            this.bg = code - 40;
          } else if (code === 49) {
            this.bg = 0;
          } else if (code >= 90 && code <= 97) {
            this.fg = code - 90;
            this.bold = true;
          }
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * Plain text of a single row (0..23)
   */
  getLineText(r) {
    if (r < 0 || r >= this.rows) return '';
    const line = this.grid[r];
    let out = '';
    for (let c = 0; c < this.cols; c++) {
      if (line[c].wide !== 2) {
        out += line[c].ch;
      }
    }
    return out;
  }

  /**
   * Column-aligned slice [colStart, colEnd) from a row
   */
  getSlice(r, colStart, colEnd) {
    if (r < 0 || r >= this.rows) return '';
    const line = this.grid[r];
    const start = Math.max(0, colStart);
    const end = Math.min(this.cols, colEnd);
    let out = '';
    for (let c = start; c < end; c++) {
      if (line[c].wide !== 2) {
        out += line[c].ch;
      }
    }
    return out;
  }

  /**
   * Return styled text runs for row r (for colored rendering)
   */
  getLineRuns(r) {
    if (r < 0 || r >= this.rows) return [];
    const line = this.grid[r];
    const runs = [];
    let cur = null;

    for (let c = 0; c < this.cols; c++) {
      const cell = line[c];
      if (cell.wide === 2) continue;
      const fg = cell.inverse ? cell.bg : cell.fg;
      const bg = cell.inverse ? cell.fg : cell.bg;
      const bold = cell.bold;

      if (cur && cur.fg === fg && cur.bg === bg && cur.bold === bold) {
        cur.text += cell.ch;
      } else {
        cur = { text: cell.ch, fg, bg, bold };
        runs.push(cur);
      }
    }
    return runs;
  }

  getLines() {
    const res = [];
    for (let r = 0; r < this.rows; r++) {
      res.push(this.getLineText(r));
    }
    return res;
  }

  getScreenText() {
    return this.getLines().join('\n');
  }
}
