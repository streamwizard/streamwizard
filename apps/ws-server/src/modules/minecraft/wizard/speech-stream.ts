// His answer streams in as JSON text ({"to":..,"mood":..,"sound":..,"speech":"..",...}, keys in schema order). So he
// can start talking before the answer is complete, this reads the deltas as they come: the characters of the
// top-level "speech" string go out as they are decoded, and the short fields before it (to, mood, sound) once they
// close. Only the top level counts: a "speech" key inside an action would be ignored. Malformed JSON simply yields
// less; the full answer is still parsed at the end.

export interface SpeechStreamHandlers {
  /** Decoded characters of the speech string, in order (one call per delta, possibly empty-free). */
  speech(text: string): void;
  /** A top-level field that closed: its string value, or null for a JSON null (other values: their raw text). */
  field?(key: string, value: string | null): void;
}

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

export class SpeechStream {
  private depth = 0;
  private inString = false;
  private escape = false;
  private unicode: string | null = null;
  private isKey = false;
  private expectValue = false;
  private buffer = "";
  private key = "";
  // A primitive (null, a number, true/false) being read at the top level
  private primitive = "";

  constructor(private readonly handlers: SpeechStreamHandlers) {}

  push(delta: string): void {
    let speech = "";
    for (const ch of delta) {
      if (this.inString) {
        const decoded = this.readStringChar(ch);
        if (decoded === null) continue;
        if (decoded === END) {
          this.inString = false;
          if (this.depth === 1 && this.isKey) {
            this.key = this.buffer;
          } else if (this.depth === 1 && this.expectValue) {
            if (this.key !== "speech") this.handlers.field?.(this.key, this.buffer);
            this.expectValue = false;
          }
          continue;
        }
        if (this.depth === 1 && !this.isKey && this.expectValue) {
          if (this.key === "speech") speech += decoded;
          else this.buffer += decoded;
        } else {
          this.buffer += decoded;
        }
        continue;
      }
      switch (ch) {
        case '"':
          this.inString = true;
          this.buffer = "";
          this.isKey = this.depth === 1 && !this.expectValue;
          break;
        case "{":
        case "[":
          this.depth++;
          break;
        case "}":
        case "]":
          this.closePrimitive();
          this.depth--;
          if (this.depth === 1) this.expectValue = false;
          break;
        case ":":
          if (this.depth === 1) this.expectValue = true;
          break;
        case ",":
          this.closePrimitive();
          if (this.depth === 1) this.expectValue = false;
          break;
        default:
          if (this.depth === 1 && this.expectValue && !/\s/.test(ch)) this.primitive += ch;
      }
    }
    if (speech) this.handlers.speech(speech);
  }

  private closePrimitive(): void {
    if (this.depth !== 1 || !this.primitive) return;
    if (this.key !== "speech") this.handlers.field?.(this.key, this.primitive === "null" ? null : this.primitive);
    this.primitive = "";
    this.expectValue = false;
  }

  /** One character inside a string: its decoded text, null while an escape is incomplete, or END at the closing quote. */
  private readStringChar(ch: string): string | null | typeof END {
    if (this.unicode !== null) {
      this.unicode += ch;
      if (this.unicode.length < 4) return null;
      const code = Number.parseInt(this.unicode, 16);
      this.unicode = null;
      return Number.isNaN(code) ? "" : String.fromCharCode(code);
    }
    if (this.escape) {
      this.escape = false;
      if (ch === "u") {
        this.unicode = "";
        return null;
      }
      return ESCAPES[ch] ?? ch;
    }
    if (ch === "\\") {
      this.escape = true;
      return null;
    }
    if (ch === '"') return END;
    return ch;
  }
}

const END = Symbol("end of string");
