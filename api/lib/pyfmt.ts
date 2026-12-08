// Python-compatible number formatting. Python rounds the EXACT binary value of a float half-to-even
// (round(2.675, 2) == 2.67, f"{2.25:.2g}" == "2.2", f"{0.125:.2f}" == "0.12"); JS toFixed/toExponential round exact
// ties up. These helpers reproduce Python exactly using BigInt arithmetic on the float's binary representation.

/** Decompose a finite, non-negative double into mantissa * 2^exp (both integers). */
function decompose(x: number): [bigint, number] {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const biased = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let exp: number;
  if (biased === 0) exp = -1074; // subnormal
  else {
    mant |= 1n << 52n;
    exp = biased - 1075;
  }
  return [mant, exp];
}

/** round_half_even(|x| * 10^decimals), exactly. `decimals` may be negative. */
export function scaleRound(x: number, decimals: number): bigint {
  const [m, e] = decompose(Math.abs(x));
  let num = m;
  let den = 1n;
  if (e >= 0) num <<= BigInt(e);
  else den <<= BigInt(-e);
  if (decimals >= 0) num *= 10n ** BigInt(decimals);
  else den *= 10n ** BigInt(-decimals);
  const q = num / den;
  const r2 = (num % den) * 2n;
  if (r2 > den || (r2 === den && q % 2n === 1n)) return q + 1n;
  return q;
}

/** Python round(x, n) for floats. */
export function pyRoundExact(x: number, digits = 0): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const q = scaleRound(x, digits);
  const v = digits > 0 ? Number(`${q}e-${digits}`) : digits < 0 ? Number(`${q}e${-digits}`) : Number(q);
  return x < 0 ? -v : v;
}

/** Python format(x, f".{n}f"). */
export function pyFixed(x: number, n: number): string {
  if (!Number.isFinite(x)) return String(x);
  const q = scaleRound(x, n).toString().padStart(n + 1, "0");
  const body = n ? `${q.slice(0, -n)}.${q.slice(-n)}` : q;
  const neg = x < 0 || Object.is(x, -0);
  return neg ? `-${body}` : body;
}

/** Python format(x, f".{p}g") (also plain "g" = p 6). */
export function pyG(x: number, p = 6): string {
  if (!Number.isFinite(x)) return x !== x ? "nan" : x > 0 ? "inf" : "-inf";
  if (p === 0) p = 1;
  const sign = x < 0 || Object.is(x, -0) ? "-" : "";
  if (x === 0) return sign + "0";
  let E = Math.floor(Math.log10(Math.abs(x)));
  let q = scaleRound(x, p - 1 - E);
  // log10 can be off by one near powers of ten; fix so q has exactly p digits.
  if (q.toString().length > p) {
    E += 1;
    q = scaleRound(x, p - 1 - E);
  } else if (q.toString().length < p) {
    E -= 1;
    q = scaleRound(x, p - 1 - E);
  }
  if (q.toString().length > p) {
    // rounding carried (e.g. 9.99 -> 10.0)
    E += 1;
    q = q / 10n;
  }
  const digits = q.toString();
  const strip = (s: string) => (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s);
  if (E < -4 || E >= p) {
    const mant = strip(digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits);
    return `${sign}${mant}e${E < 0 ? "-" : "+"}${String(Math.abs(E)).padStart(2, "0")}`;
  }
  let fixed: string;
  if (E >= 0) fixed = digits.length > E + 1 ? `${digits.slice(0, E + 1)}.${digits.slice(E + 1)}` : digits.padEnd(E + 1, "0");
  else fixed = `0.${"0".repeat(-E - 1)}${digits}`;
  return sign + strip(fixed);
}

/** Python str(float): integral floats print with ".0" (1.0), others match JS for everyday magnitudes. */
export function pyFloatStr(x: number): string {
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return `${x}.0`;
  return String(x);
}

/** Python str(x) where x might be int or float in the original code. Pass isFloat when Python had a float. */
export const pyNumStr = (x: number, isFloat: boolean) => (isFloat ? pyFloatStr(x) : String(x));
