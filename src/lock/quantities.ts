/**
 * One parser per quantity the settings, their files and their variables give: each reads the text as written, refuses
 * any other form, and gives the quantity as a whole count of its smallest unit (milliseconds, tenths, hundredths), so
 * that no use multiplies a float and every comparison is exact.
 */

/** Seconds as written: digits, then at most one point and three digits, so that the count of milliseconds is whole. */
const SECONDS = /^[0-9]+(\.[0-9]{1,3})?$/u;

/** A share as `ps` prints one: digits, then at most one point and one digit. */
const SHARE = /^[0-9]+(\.[0-9])?$/u;

/** A whole number: digits only. */
const WHOLE = /^[0-9]+$/u;

/** A number counted in hundredths: digits, then at most one point and two digits. */
const HUNDREDTHS = /^[0-9]+(\.[0-9]{1,2})?$/u;

/**
 * The largest count of hundredths a value may give: 10^9, a load of ten million or a size of ten million GiB, far past
 * any machine, and small enough that the comparisons that scale it (by 1024² for KiB) stay exact under 2^53.
 */
export const HUNDREDTHS_MOST = 1_000_000_000;

/**
 * The whole part of the decimal `value` (digits, then at most one point and digits) and its fraction, the digits after
 * its point, empty when it has none. Its point is found in `value` with one more point after it, so that a value with
 * none is cut at its end, and no default stands for a part a split might not give.
 */
export function wholeAndFraction(value: string): { readonly whole: string; readonly fraction: string } {
  const point = `${value}.`.indexOf(".");
  return { whole: value.slice(0, point), fraction: value.slice(point + 1) };
}

/** The whole units of 10^-`places` that `value` (digits, then at most `places` decimals) holds, counted from its digits. */
function scaled(value: string, places: number): number {
  const { whole, fraction } = wholeAndFraction(value);
  return Number(whole) * 10 ** places + Number(fraction.padEnd(places, "0"));
}

/**
 * The milliseconds the seconds `value` stands for: at least `leastMs` milliseconds (at least 1, so that 0 is never one)
 * and at most `mostS` seconds, counted exactly (a count beyond 2^53 refused), or `undefined` for any other text.
 */
export function milliseconds(value: string, leastMs: number, mostS: number): number | undefined {
  if (!SECONDS.test(value)) {
    return undefined;
  }
  const ms = scaled(value, 3);
  return Number.isSafeInteger(ms) && ms > 0 && ms >= leastMs && ms <= mostS * 1000 ? ms : undefined;
}

/** The tenths of a percent the share `value` stands for: above 0 and at most 100%, or `undefined`. */
export function tenths(value: string): number | undefined {
  if (!SHARE.test(value)) {
    return undefined;
  }
  const count = scaled(value, 1);
  return count > 0 && count <= 1000 ? count : undefined;
}

/** The whole percent `value` stands for, from 0 to 100, or `undefined`. */
export function percent(value: string): number | undefined {
  return WHOLE.test(value) && Number(value) <= 100 ? Number(value) : undefined;
}

/**
 * The hundredths a text `hundredths` accepted stands for, counted from its digits: the conversion of a value already
 * checked, so that it is total and parses nothing again.
 */
export function hundredthsOf(value: string): number {
  return scaled(value, 2);
}

/**
 * Hundredths `count` written as the file would write them, with no trailing zero of the fraction (1225 as 12.25, 1250
 * as 12.5, 1200 as 12), from the integer's digits, so that no float rounding enters what a line says.
 */
export function hundredthsShown(count: number): string {
  const fraction = count % 100;
  const whole = String((count - fraction) / 100);
  return fraction === 0 ? whole : `${whole}.${String(fraction).padStart(2, "0").replace(/0$/u, "")}`;
}

/** The hundredths `value` stands for (a load, a size in GiB), at most `HUNDREDTHS_MOST`, or `undefined`. */
export function hundredths(value: string): number | undefined {
  if (!HUNDREDTHS.test(value)) {
    return undefined;
  }
  const count = scaled(value, 2);
  return count <= HUNDREDTHS_MOST ? count : undefined;
}

/**
 * Whether the decimal `value` (digits, then at most one point and any digits, as `sysctl` prints a load) is above
 * `most` hundredths, compared from its digits: its first two decimals counted, any later nonzero digit making it above
 * a bound it equals so far; `undefined` for any other text or a count past `HUNDREDTHS_MOST`.
 */
export function aboveHundredths(value: string, most: number): boolean | undefined {
  if (!/^[0-9]+(\.[0-9]+)?$/u.test(value)) {
    return undefined;
  }
  const { whole, fraction } = wholeAndFraction(value);
  const counted = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
  if (counted > HUNDREDTHS_MOST) {
    return undefined;
  }
  return counted > most || (counted === most && /[1-9]/u.test(fraction.slice(2)));
}
