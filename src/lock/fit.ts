/**
 * What a run declares it needs, and whether a second heavy run fits beside the first: its declared cores and peak
 * memory against what the machine has free. Pure functions of what they are given; a declaration is a claim the lock
 * trusts, never measured or enforced while the run goes.
 */

/** The most cores a run may declare: our choice, beyond any workstation's count, so that a mistyped count is refused. */
export const MOST_CORES = 256;

/** The most peak memory a run may declare, in MiB: our choice, 1 TiB, beyond any workstation's memory. */
export const MOST_MEMORY_MIB = 1_048_576;

/** A whole number as a declaration is written: digits without a leading zero, or 0. */
const WHOLE = /^(?:0|[1-9][0-9]*)$/u;

/** The cores `text` declares, from 1 to MOST_CORES; `undefined` for any other text. */
export function coresOf(text: string): number | undefined {
  const value = Number(text);
  return WHOLE.test(text) && value >= 1 && value <= MOST_CORES ? value : undefined;
}

/** The peak memory `text` declares in MiB, from 0 to MOST_MEMORY_MIB; `undefined` for any other text. */
export function memoryOf(text: string): number | undefined {
  const value = Number(text);
  return WHOLE.test(text) && value <= MOST_MEMORY_MIB ? value : undefined;
}

/**
 * What a run declares it needs: its cores and its peak memory, each only when declared, so that a need left
 * undeclared is told apart from one declared as zero.
 */
export interface Declaration {
  /** The cores it declares, from 1 to MOST_CORES. */
  readonly cores?: number;
  /** The peak memory it declares, in MiB, from 0 to MOST_MEMORY_MIB. */
  readonly memoryMiB?: number;
}

/**
 * The declaration a place's file `declared` holds, read back only exactly as the lock writes it (`JSON.stringify` of
 * the needs declared, cores first, then one newline); `undefined` for any other text, a missing file's included.
 */
export function declarationOf(text: string | undefined): Declaration | undefined {
  let value: unknown;
  try {
    value = JSON.parse(String(text));
  } catch {
    // Left undefined, which the guard below refuses as it refuses every value that is no object.
  }
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const cores: unknown = Reflect.get(value, "cores");
  const memory: unknown = Reflect.get(value, "memoryMiB");
  const declared: Declaration = {
    ...(typeof cores === "number" ? { cores: coresOf(String(cores)) ?? Number.NaN } : {}),
    ...(typeof memory === "number" ? { memoryMiB: memoryOf(String(memory)) ?? Number.NaN } : {}),
  };
  // Written again, it must be the text read: another key, type, order, range or blank is refused.
  return `${JSON.stringify(declared)}\n` === text ? declared : undefined;
}

/** The machine's size as `sysctl -n hw.ncpu hw.memsize` gives it: its logical cores and its memory in bytes. */
export interface Size {
  /** Its logical cores. */
  readonly cores: number;
  /** Its memory, in bytes. */
  readonly memoryBytes: number;
}

/** The machine size's command, by its absolute path with the C locale (`MEMORY_QUERY` in the readings says why). */
export const SIZE_QUERY = ["/usr/bin/env", ["LC_ALL=C", "/usr/sbin/sysctl", "-n", "hw.ncpu", "hw.memsize"]] as const;

/**
 * The size `sysctl -n hw.ncpu hw.memsize` printed: two whole numbers above 0, one per line, the last newline optional,
 * each a number held exactly; `undefined` for any other output.
 */
export function machineSize(output: string | undefined): Size | undefined {
  const found = /^([1-9][0-9]*)\n([1-9][0-9]*)\n?$/u.exec(String(output));
  if (found === null) {
    return undefined;
  }
  const cores = Number(found[1]);
  const memoryBytes = Number(found[2]);
  return Number.isSafeInteger(cores) && Number.isSafeInteger(memoryBytes) ? { cores, memoryBytes } : undefined;
}

/**
 * Why the heavy slots file, changed at `changedMs`, is stale at `nowMs` under its most age `mostMs`, `undefined` while
 * it counts: strictly younger than its most age, so that an age equal to it is stale; a file changed after now (a clock
 * that jumped back, a `touch -t` into the future) is stale too, since its age cannot be known.
 */
export function slotsStale(changedMs: number, nowMs: number, mostMs: number): string | undefined {
  const ageMs = nowMs - changedMs;
  if (ageMs < 0) {
    return "is ahead of the clock";
  }
  return ageMs >= mostMs ? `is ${String(Math.floor(ageMs / 1000))} s old, not younger than ${String(mostMs / 1000)} s` : undefined;
}

/** What a second heavy run's fit is judged on. */
export interface Fit {
  /** What the run asking for the second place declares. */
  readonly own: Declaration;
  /** What the run holding the lock declared, as its place's file gives it; `undefined` when the file gives none. */
  readonly first: Declaration | undefined;
  /** The machine's logical cores. */
  readonly cores: number;
  /** The machine's memory, in bytes. */
  readonly memoryBytes: number;
  /** The free memory now, in percent. */
  readonly freePercent: number;
  /** The memory floor now, in percent. */
  readonly floorPercent: number;
  /** The light slots allowed now, each counted as one core taken. */
  readonly lightSlots: number;
}

/** A MiB, in bytes. */
const MIB = 1_048_576;

/**
 * Why a second heavy run does not fit beside the first, `undefined` when it does: both must declare both needs (an
 * undeclared need is unknown, never zero), their cores together at most the machine's less the light slots allowed now,
 * and its peak memory at most the free memory above the floor. The memory is compared in integers, exactly: equal fits,
 * one MiB more does not.
 */
export function secondHeavyRefusal(fit: Fit): string | undefined {
  const { own, first } = fit;
  if (own.cores === undefined || own.memoryMiB === undefined) {
    return "this run does not declare both its cores and its peak memory";
  }
  if (first?.cores === undefined || first.memoryMiB === undefined) {
    return "the first heavy run did not declare both its cores and its peak memory";
  }
  const coresFree = Math.max(0, fit.cores - fit.lightSlots);
  if (own.cores + first.cores > coresFree) {
    return `${String(own.cores + first.cores)} cores declared, more than the ${String(coresFree)} free beside ${String(fit.lightSlots)} light slots`;
  }
  // Bytes times 100 against percent times bytes: both integers below 2^53 for any declaration and any machine of today.
  const above = (fit.freePercent - fit.floorPercent) * fit.memoryBytes;
  if (own.memoryMiB * MIB * 100 > above) {
    return `${String(own.memoryMiB)} MiB declared, more than the ${String(Math.max(0, Math.floor(above / (MIB * 100))))} MiB free above the memory floor`;
  }
  return undefined;
}
