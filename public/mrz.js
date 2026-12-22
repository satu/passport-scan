// Reads the two 44-character lines at the bottom of a passport photo page
// (ICAO 9303 "TD3"). No camera or page code in here, so it can be tested on its own.
import { COUNTRIES } from './countries.js';

const value = c => (c === '<' ? 0 : c <= '9' ? +c : c.charCodeAt(0) - 55);
export const checkDigit = s =>
  String([...s].reduce((sum, c, i) => sum + value(c) * [7, 3, 1][i % 3], 0) % 10);

// Look-alikes, applied only where the format says "must be a digit" or "must be a letter"
const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', A: '4', S: '5', G: '6', T: '7', B: '8' };
const TO_LETTER = { 0: 'O', 1: 'I', 2: 'Z', 4: 'A', 5: 'S', 6: 'G', 8: 'B' };
const digits = s => s.replace(/[A-Z]/g, c => TO_DIGIT[c] ?? c);
const letters = s => s.replace(/[0-9]/g, c => TO_LETTER[c] ?? c);

const isCountry = code => code === 'D<<' || code === 'UTO' || code in COUNTRIES;
const country = code => (code === 'D<<' ? 'DEU' : code);

// YYMMDD -> YYYY-MM-DD, or '' if it isn't a real date
function date(s, isBirth) {
  if (!/^\d{6}$/.test(s)) return '';
  let year = 2000 + +s.slice(0, 2);
  const iso = () => `${year}-${s.slice(2, 4)}-${s.slice(4, 6)}`;
  if (isBirth && iso() > new Date().toISOString().slice(0, 10)) year -= 100;
  const d = new Date(`${iso()}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === iso() ? iso() : '';
}

// Where a country's numbers always look the same: A for a letter, 0 for a digit
const PATTERN = { GBR: '000000000', ITA: 'AA0000000' };

// O and 0 look the same in this typeface. If the number fails its check digit and swapping
// exactly one of them puts it right, that is the number.
function settleNumber(number, check, nationality) {
  const pattern = PATTERN[nationality];
  if (pattern) number = [...number].map((c, i) => (pattern[i] === 'A' ? letters(c) : digits(c))).join('');
  if (checkDigit(number) === check) return number;
  const fixes = [...number].flatMap((c, i) => (c === 'O' || c === '0' ? [number.slice(0, i) + (c === 'O' ? '0' : 'O') + number.slice(i + 1)] : []))
    .filter(n => checkDigit(n) === check);
  return fixes.length === 1 ? fixes[0] : '';
}

// Line 2: number, nationality, birth date, sex, expiry. Number and dates carry check digits.
export function readLine2(s) {
  if (s.length !== 44) return null;
  const nationality = letters(s.slice(10, 13));
  if (!isCountry(nationality) || !/[MFX<]/.test(s[20])) return null;
  const birth = digits(s.slice(13, 19)), expiry = digits(s.slice(21, 27));
  const birthDate = date(birth, true), expiryDate = date(expiry, false);
  const number = settleNumber(s.slice(0, 9), digits(s[9]), nationality);
  if (!birthDate || !expiryDate || !/^[A-Z0-9]{5,9}<*$/.test(number)) return null;
  if (checkDigit(birth) !== digits(s[19]) || checkDigit(expiry) !== digits(s[27])) return null;
  return {
    number: number.replace(/<+$/, ''),
    nationality: country(nationality),
    birthDate,
    sex: 'MF'.includes(s[20]) ? s[20] : 'X',
    expiryDate,
  };
}

// Line 1: issuing country and names. No check digit here, so the page asks the person to look.
export function readLine1(s) {
  if ((s.match(/\d/g) ?? []).length > 4) return null; // a few misread letters are fine, a line of numbers isn't a name
  s = letters(s);
  const issuer = s.slice(2, 5);
  if (s.length !== 44 || s[0] !== 'P' || !isCountry(issuer) || !s.includes('<<', 5)) return null;
  const [surname, given = ''] = s.slice(5).split('<<').map(p => p.replace(/</g, ' ').trim());
  return surname ? { issuer: country(issuer), surname, given } : null;
}

// The letters are evenly spaced, 44 to a line. Placing each one on that grid by its position
// removes characters read twice, restores skipped ones, and separates stray marks at the edges.
export function toGrid(symbols) {
  const s = symbols.filter(c => /^[A-Z0-9<]$/.test(c.text));
  if (s.length < 30) return null;
  const x = s.map(c => (c.x0 + c.x1) / 2);
  const steps = x.slice(1).map((v, i) => v - x[i]).sort((a, b) => a - b);
  const pitch = steps[steps.length >> 1];
  const cells = [];
  let col = 0;
  s.forEach((c, i) => {
    const step = i ? (x[i] - x[i - 1]) / pitch : 0;
    if (i && step >= 0.55) col += Math.max(1, Math.round(step));
    if (!cells[col] || c.confidence > cells[col].confidence) cells[col] = { ...c, x: x[i] };
  });
  return { pitch, cells };
}
const cut = ({ cells }, i) => Array.from({ length: 44 }, (_, k) => cells[i + k]?.text ?? '<').join('');

// The rectangle around `count` letters, so the page can show them as the camera saw them
const around = ({ cells }, i, count) => {
  const c = cells.slice(i, i + count).filter(Boolean), min = k => Math.min(...c.map(v => v[k])), max = k => Math.max(...c.map(v => v[k]));
  return { x0: min('x0'), y0: min('y0'), x1: max('x1'), y1: max('y1') };
};

// One camera frame: an array of lines, each an array of { text, confidence, x0, y0, x1, y1 }.
// Returns what each line says, and where in the picture the name and the number are.
export function readFrame(lines) {
  const grids = lines.map(toGrid).filter(Boolean);
  let one = null, two = null, start = null, nameBox, numberBox;
  for (const g of grids) {
    for (let i = 0; !one && i + 40 <= g.cells.length; i++) {
      one = readLine1(cut(g, i));
      if (!one) continue;
      start = g.cells[i].x;
      nameBox = around(g, i + 5, one.surname.length + (one.given && 2 + one.given.length));
    }
  }
  for (const g of grids) {
    for (let i = 0; !two && i + 40 <= g.cells.length; i++) {
      // Both lines begin at the same place on the page
      if (!g.cells[i] || (start !== null && Math.abs(g.cells[i].x - start) > g.pitch * 0.7)) continue;
      two = readLine2(cut(g, i));
      if (two) numberBox = around(g, i, two.number.length);
    }
  }
  return { one, two, nameBox, numberBox };
}

// Gathers readings from several camera frames and answers once two of them agree
export class Reader {
  names = new Map();
  codes = new Map();
  add({ one, two }) {
    if (one) count(this.names, one);
    if (two) count(this.codes, two);
  }
  // Both lines, each read the same way `votes` times. `partly` settles for line 2, whose check
  // digits prove it is real, and leaves the names to be typed in.
  best(votes = 2, partly = false) {
    const [one, two] = [this.names, this.codes].map(top).map(t => (t?.n >= votes ? t.v : null));
    return two && (one || partly) ? { ...one, ...two } : null;
  }
}
const count = (map, v) => {
  const k = JSON.stringify(v);
  map.set(k, { v, n: (map.get(k)?.n ?? 0) + 1 });
};
const top = map => [...map.values()].sort((a, b) => b.n - a.n)[0];
