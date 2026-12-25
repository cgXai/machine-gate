/**
 * A turn's records, as the lock's store keeps them (`state.ts`): a turn not yet used and a turn a run consumed, parsed
 * at the store's boundary. The rules of a turn (its claim, what is stale, the command that writes one) belong to the
 * run's hooks (`Hooks.grants` in `run.ts`), so that a lock without them holds none of their rules, only the reading of
 * their files.
 */

/** A grant: one heavy run of `checkout` may go first, once, until `expiresAt`. */
export interface Grant {
  /** Its id, a file name of the store. */
  readonly id: string;
  /** The checkout whose run it is for: an absolute path, compared exactly. */
  readonly checkout: string;
  /** When it was made, in ms. */
  readonly madeAt: number;
  /** When it stops being valid, in ms: a run must ask strictly before. */
  readonly expiresAt: number;
  /** Who granted it, for the log. */
  readonly by: string;
}

/** A grant consumed by a run, kept for a day so that its id stays refused as used. */
export interface UsedGrant {
  /** The grant. */
  readonly grant: Grant;
  /** When a run consumed it, in ms. */
  readonly usedAt: number;
  /** The ticket of the run that consumed it. */
  readonly ticket: string;
}

/** The longest `by` a grant may carry, in characters. */
export const MAX_BY = 200;

/** Whether `value` is a plain object, so that its fields can be read. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a finite number at least 0. */
function time(value: unknown): value is number {
  return Number.isFinite(value) && Number(value) >= 0;
}

/** Whether `text` is a non-empty line of at most `most` characters, with no control character. */
export function line(text: unknown, most: number): text is string {
  return typeof text === "string" && text !== "" && text.length <= most && !/\p{Cc}/u.test(text);
}

/** `value` as a grant, or why it is none; `validId` is the store's rule for ids. */
export function parseGrant(value: unknown, validId: (id: string) => boolean): Grant | string {
  if (!isRecord(value)) {
    return "not an object";
  }
  const { id, checkout, madeAt, expiresAt, by } = value;
  if (typeof id !== "string" || !validId(id)) {
    return "no valid id";
  }
  if (typeof checkout !== "string" || !checkout.startsWith("/")) {
    return "no absolute checkout";
  }
  if (!time(madeAt) || !time(expiresAt) || expiresAt <= madeAt) {
    return "no valid times";
  }
  if (!line(by, MAX_BY)) {
    return "no valid grantor";
  }
  return { id, checkout, madeAt, expiresAt, by };
}

/** `value` as a used grant, or why it is none. */
export function parseUsed(value: unknown, validId: (id: string) => boolean): UsedGrant | string {
  if (!isRecord(value)) {
    return "not an object";
  }
  const grant = parseGrant(value["grant"], validId);
  if (typeof grant === "string") {
    return `its grant: ${grant}`;
  }
  const { usedAt, ticket } = value;
  if (!time(usedAt)) {
    return "no valid use time";
  }
  if (typeof ticket !== "string" || !validId(ticket)) {
    return "no valid ticket";
  }
  return { grant, usedAt, ticket };
}
