/** Exact decimal arithmetic for prompt-cache cost calculations. Zero imports, zero floats in sums. */

export const PRICE_SCALE = 18;
export const USD_SCALE = 24;
/** An exact amount of US dollars as decimal text, no exponent, no trailing zero: "1.84036". */
export type Usd = string;

const T = 10n;
const U = T ** 24n;
const HUNDRED = 100n * U;
const MICRO = T ** 18n;
const DEC_RE = /^(-)?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const PLAIN_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

/** Parse a plain or exponential decimal string at `scale` fractional digits. Rejects negatives unless `signed`. */
export function parseScaled(text: string, scale: number, signed = false): bigint | null {
  const m = DEC_RE.exec(text);
  if (!m) return null;
  const neg = m[1] === "-", frac = m[3] ?? "", exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isSafeInteger(exp)) return null;
  const raw = (m[2]! + frac).replace(/^0+/, "");
  if (!raw) return 0n;
  if (neg && !signed) return null;
  const shift = exp - frac.length + scale;
  let val: bigint;
  if (shift >= 0) {
    if (shift > 400) return null;
    val = BigInt(raw + "0".repeat(shift));
  } else {
    const cut = -shift;
    if (cut > raw.length || /[^0]/.test(raw.slice(raw.length - cut))) return null;
    val = BigInt(raw.slice(0, raw.length - cut));
  }
  return neg ? -val : val;
}

/** Read a finite non-negative JSON number price ($/1M tokens) into 10^-18 dollars per million tokens. */
export const scaled = (price: number): bigint | null =>
  typeof price === "number" && Number.isFinite(price) && price >= 0 ? (price === 0 ? 0n : parseScaled(String(price), PRICE_SCALE)) : null;

function fmt(amount: bigint, scale: number, commas = false, keepZeros = false): string {
  const neg = amount < 0n, d = (neg ? -amount : amount).toString(), sign = neg ? "-" : "";
  if (!scale) return sign + (commas ? d.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : d);
  const pad = d.length <= scale ? "0".repeat(scale - d.length) + d : d;
  const split = pad.length - scale;
  const whole = split ? pad.slice(0, split) : "0";
  const frac = keepZeros ? pad.slice(split) : pad.slice(split).replace(/0+$/, "");
  const w = commas ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole;
  return frac ? `${sign}${w}.${frac}` : `${sign}${w}`;
}

/** Format a bigint total (10^-24 US dollars) as exact decimal text, no exponent, no trailing zeros. */
export const usd = (amount: bigint): Usd => amount === 0n ? "0" : fmt(amount, USD_SCALE);

/** Parse exact `Usd` text (optional leading `-`) back into signed 10^-24 US dollars. */
export const parseUsd = (amount: Usd): bigint | null =>
  typeof amount === "string" && PLAIN_RE.test(amount) ? parseScaled(amount, USD_SCALE, true) : null;

/** Exact difference `a - b` formatted as `Usd`. */
export function subtractUsd(a: Usd, b: Usd): Usd | null {
  const l = parseUsd(a), r = parseUsd(b);
  return l === null || r === null ? null : usd(l - r);
}

function divEven(num: bigint, den: bigint): bigint {
  const q = num / den, tw = (num % den) * 2n;
  return tw < den ? q : tw > den || q % 2n !== 0n ? q + 1n : q;
}

/** Display a US dollar amount per section 3.11 (half to even). */
export function shown(amount: Usd): string {
  const s = parseUsd(amount);
  if (s === null) return "unknown";
  if (s === 0n) return "$0";
  const neg = s < 0n, abs = neg ? -s : s, pre = neg ? "-" : "";
  if (abs < MICRO) return neg ? "> -$0.000001" : "< $0.000001";
  if (abs >= HUNDRED) return `${pre}$${fmt(divEven(abs, T ** 22n), 2, true, true)}`;
  const dec = Math.max(0, 3 - (abs.toString().length - 1 - USD_SCALE));
  const p = T ** BigInt(USD_SCALE - dec);
  const r = divEven(abs, p);
  if (r * p >= HUNDRED) return `${pre}$100.00`;
  return r.toString().length > 4 && dec > 0
    ? `${pre}$${fmt(r / T, dec - 1, true, true)}`
    : `${pre}$${fmt(r, dec, true, true)}`;
}

/**
 * Format exact fraction `num / den` (`den > 0n`). Terminating decimals up to 18 places are exact;
 * non-terminating round half to even at `maxDecimals` without rounding upward across the next integer.
 */
export function fractionDecimal(num: bigint, den: bigint, maxDecimals = 6): string {
  if (den <= 0n) throw new RangeError("Denominator must be positive");
  if (num === 0n) return "0";
  const neg = num < 0n, abs = neg ? -num : num, whole = abs / den, sign = neg ? "-" : "";
  let rem = abs % den, out = "";
  if (rem === 0n) return sign + whole;
  for (let i = 0; i < 18 && rem; i++) { rem *= T; out += rem / den; rem %= den; }
  if (!rem) return `${sign}${whole}.${out}`;
  const sc = T ** BigInt(maxDecimals), rnd = divEven(abs * sc, den);
  if (!neg && rnd === (whole + 1n) * sc) {
    rem = abs % den; out = "";
    for (let i = 0; i < 36; i++) { rem *= T; const d = rem / den; rem %= den; out += d; if (i + 1 >= maxDecimals && d < 9n) break; }
    return `${whole}.${out}`;
  }
  return fmt(neg ? -rnd : rnd, maxDecimals);
}
