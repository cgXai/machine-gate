import { describe, expect, it } from "vitest";
import { aboveHundredths, HUNDREDTHS_MOST, hundredths, hundredthsOf, hundredthsShown, milliseconds, percent, tenths } from "../src/lock/quantities.ts";

describe("a number of seconds", () => {
  it("is counted in whole milliseconds from its digits, at every edge of its range and one past", () => {
    const read = ["0.001", "1", "1.005", "1.5", "86400", "0", "0.000", "0.0005", "1.0005", "86400.001", "1e3", "-1", ".5", "1.", " 1", "1 ", "+1", "0x10", ""].map((value) => [value, milliseconds(value, 1, 86_400)]);
    expect(read).toStrictEqual([
      ["0.001", 1],
      ["1", 1000],
      ["1.005", 1005],
      ["1.5", 1500],
      ["86400", 86_400_000],
      ["0", undefined],
      ["0.000", undefined],
      ["0.0005", undefined],
      ["1.0005", undefined],
      ["86400.001", undefined],
      ["1e3", undefined],
      ["-1", undefined],
      [".5", undefined],
      ["1.", undefined],
      [" 1", undefined],
      ["1 ", undefined],
      ["+1", undefined],
      ["0x10", undefined],
      ["", undefined],
    ]);
  });

  it("is bounded by the ceiling it is given, the ceiling itself accepted", () => {
    expect([milliseconds("20", 1, 20), milliseconds("20.001", 1, 20), milliseconds("19.999", 1, 20)]).toStrictEqual([20_000, undefined, 19_999]);
  });

  it("is bounded by the floor it is given in milliseconds, the floor itself accepted", () => {
    expect([milliseconds("0.1", 100, 20), milliseconds("0.099", 100, 20), milliseconds("1", 1000, 20), milliseconds("0.999", 1000, 20)]).toStrictEqual([100, undefined, 1000, undefined]);
  });

  it("refuses digits so many that their count of milliseconds would not be exact", () => {
    expect([milliseconds("9".repeat(20), 1, 10 ** 30), milliseconds("9007199254740", 1, 10 ** 30)]).toStrictEqual([undefined, 9_007_199_254_740_000]);
  });

  it("is never 0, whatever floor it is given, one at or below 0 included", () => {
    expect([milliseconds("0", 0, 20), milliseconds("0.000", -5, 20), milliseconds("0.001", 0, 20)]).toStrictEqual([undefined, undefined, 1]);
  });
});

describe("a share of one core", () => {
  it("is counted in whole tenths of a percent, above 0 and at most 100, one decimal at most", () => {
    expect(["0.1", "2", "99.9", "100", "0", "0.0", "100.1", "1.25", "1,5", "x"].map((value) => [value, tenths(value)])).toStrictEqual([
      ["0.1", 1],
      ["2", 20],
      ["99.9", 999],
      ["100", 1000],
      ["0", undefined],
      ["0.0", undefined],
      ["100.1", undefined],
      ["1.25", undefined],
      ["1,5", undefined],
      ["x", undefined],
    ]);
  });
});

describe("a percent", () => {
  it("is a whole number from 0 to 100", () => {
    expect(["0", "30", "100", "101", "300", "25.5", "-1", "07", ""].map((value) => [value, percent(value)])).toStrictEqual([
      ["0", 0],
      ["30", 30],
      ["100", 100],
      ["101", undefined],
      ["300", undefined],
      ["25.5", undefined],
      ["-1", undefined],
      ["07", 7],
      ["", undefined],
    ]);
  });
});

describe("a load or a size in hundredths", () => {
  it("is counted in whole hundredths from its digits, two decimals at most, so that its comparison is exact", () => {
    expect(["0", "15", "14.99", "15.5", "0.01", "14.999", "14.99999999999999999", "12.", ".5", "1e2", "-1"].map((value) => [value, hundredths(value)])).toStrictEqual([
      ["0", 0],
      ["15", 1500],
      ["14.99", 1499],
      ["15.5", 1550],
      ["0.01", 1],
      ["14.999", undefined],
      ["14.99999999999999999", undefined],
      ["12.", undefined],
      [".5", undefined],
      ["1e2", undefined],
      ["-1", undefined],
    ]);
  });

  it("refuses a value past the largest it counts exactly, at the limit and one past", () => {
    expect(HUNDREDTHS_MOST).toBe(1_000_000_000);
    expect([hundredths("10000000"), hundredths("10000000.01")]).toStrictEqual([1_000_000_000, undefined]);
  });
});

describe("aboveHundredths", () => {
  it("compares a load exactly from its digits, a later nonzero decimal above a bound it equals so far", () => {
    expect(["15", "15.00", "15.001", "15.000", "15.01", "14.999", "0", "0.001"].map((value) => aboveHundredths(value, 1500))).toStrictEqual([false, false, true, false, true, false, false, false]);
    expect(aboveHundredths("0.001", 0)).toBe(true);
  });

  it("counts one decimal as tens of hundredths", () => {
    expect([aboveHundredths("1.5", 149), aboveHundredths("1.5", 150), aboveHundredths("0.1", 9), aboveHundredths("0.1", 10)]).toStrictEqual([true, false, true, false]);
  });

  it("refuses what is no decimal, and a count past HUNDREDTHS_MOST", () => {
    expect(["", ".5", "5.", "-1", "1e3", " 1", "10000000.01"].map((value) => aboveHundredths(value, 0))).toStrictEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(aboveHundredths("10000000", 0)).toBe(true);
  });
});

describe("hundredths, checked", () => {
  it("are counted from a checked text's digits, and written back with no trailing zero, from the integer's digits", () => {
    expect(["0", "0.05", "0.5", "7.05", "12", "12.25", "12.50", "99999"].map(hundredthsOf)).toStrictEqual([0, 5, 50, 705, 1200, 1225, 1250, 9_999_900]);
    expect([0, 5, 10, 50, 705, 1200, 1225, 1250, 1201, 9_999_900].map(hundredthsShown)).toStrictEqual(["0", "0.05", "0.1", "0.5", "7.05", "12", "12.25", "12.5", "12.01", "99999"]);
    // Back and forth: every count up to a few thousand is written as the text that counts it again.
    const seen = Array.from({ length: 5000 }, (_entry, count) => count).filter((count) => hundredthsOf(hundredthsShown(count)) !== count);
    expect(seen).toStrictEqual([]);
  });
});
