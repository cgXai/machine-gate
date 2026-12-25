/**
 * The grants' records as the store reads them: a grant and a used grant parsed from what a file holds, or why each is
 * none.
 */

import { describe, expect, it } from "vitest";
import { MAX_BY, parseGrant, parseUsed, type Grant, type UsedGrant } from "../src/lock/grant-records.ts";
import { validId } from "../src/lock/state.ts";

/** An instant far from 0: 2026-11-30T12:00:00.000Z. */
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

/** A grant for `/work/m/one`, valid for an hour from `NOW`, every field differing from a default. */
const GRANT: Grant = { id: "grant-abc123", checkout: "/work/m/one", madeAt: NOW, expiresAt: NOW + 3_600_000, by: "operator-a5, train" };

/** `GRANT` used a minute after it was made. */
const USED: UsedGrant = { grant: GRANT, usedAt: NOW + 60_000, ticket: "host-41-tok" };

describe("parseGrant and parseUsed", () => {
  it("take back exactly what was written, at the edges of each field", () => {
    expect(parseGrant(JSON.parse(JSON.stringify(GRANT)), validId)).toStrictEqual(GRANT);
    const edge: Grant = { id: "g", checkout: "/", madeAt: 0, expiresAt: 1, by: "x".repeat(MAX_BY) };
    expect(parseGrant(JSON.parse(JSON.stringify(edge)), validId)).toStrictEqual(edge);
    expect(parseUsed(JSON.parse(JSON.stringify(USED)), validId)).toStrictEqual(USED);
    const usedAtZero: UsedGrant = { ...USED, usedAt: 0 };
    expect(parseUsed(JSON.parse(JSON.stringify(usedAtZero)), validId)).toStrictEqual(usedAtZero);
  });

  it("name what is wrong in a grant, field by field", () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [null, "not an object"],
      [[GRANT], "not an object"],
      ["grant", "not an object"],
      [{ ...GRANT, id: "a/b" }, "no valid id"],
      [{ ...GRANT, id: 7 }, "no valid id"],
      [{ ...GRANT, checkout: "Users/m/one" }, "no absolute checkout"],
      [{ ...GRANT, checkout: 1 }, "no absolute checkout"],
      [{ ...GRANT, madeAt: -1 }, "no valid times"],
      [{ ...GRANT, madeAt: "1" }, "no valid times"],
      [{ ...GRANT, expiresAt: Number.POSITIVE_INFINITY }, "no valid times"],
      [{ ...GRANT, expiresAt: GRANT.madeAt }, "no valid times"],
      [{ ...GRANT, by: "" }, "no valid grantor"],
      [{ ...GRANT, by: "x".repeat(MAX_BY + 1) }, "no valid grantor"],
      [{ ...GRANT, by: "two\nlines" }, "no valid grantor"],
      [{ ...GRANT, by: 3 }, "no valid grantor"],
      [{ ...GRANT, by: ["operator"] }, "no valid grantor"],
    ];
    expect(cases.map(([value]) => parseGrant(value, validId))).toStrictEqual(cases.map(([, reason]) => reason));
  });

  it("name what is wrong in a used grant, field by field", () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [null, "not an object"],
      [{ ...USED, grant: { ...GRANT, by: "" } }, "its grant: no valid grantor"],
      [{ ...USED, usedAt: -1 }, "no valid use time"],
      [{ ...USED, usedAt: Number.NaN }, "no valid use time"],
      [{ ...USED, ticket: "a b" }, "no valid ticket"],
      [{ ...USED, ticket: 4 }, "no valid ticket"],
    ];
    expect(cases.map(([value]) => parseUsed(value, validId))).toStrictEqual(cases.map(([, reason]) => reason));
  });
});
