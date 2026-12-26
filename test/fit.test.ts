import { describe, expect, it } from "vitest";
import { declarationOf, machineSize, secondHeavyRefusal, slotsStale, type Fit } from "../src/lock/fit.ts";

/** 16 GiB in bytes: a machine whose quarter is exactly 4096 MiB, so that the memory edge is exact. */
const SIXTEEN_GIB = 17_179_869_184;

/** A second heavy run that fits: 5 of the 8 cores free beside 2 light slots, 3000 of the 3276.8 MiB above the floor. */
const FITS: Fit = { own: { cores: 4, memoryMiB: 3000 }, first: { cores: 1, memoryMiB: 2048 }, cores: 10, memoryBytes: SIXTEEN_GIB, freePercent: 50, floorPercent: 30, lightSlots: 2 };

describe("a second heavy run's fit", () => {
  it("admits a run whose declared cores and peak memory both fit, and one exactly at each edge", () => {
    expect([secondHeavyRefusal(FITS), secondHeavyRefusal({ ...FITS, own: { cores: 7, memoryMiB: 3000 } }), secondHeavyRefusal({ ...FITS, own: { cores: 4, memoryMiB: 4096 }, floorPercent: 25 })]).toStrictEqual([undefined, undefined, undefined]);
    // Free memory at the floor leaves nothing above it, which a run declaring no memory still fits.
    expect(secondHeavyRefusal({ ...FITS, own: { cores: 1, memoryMiB: 0 }, freePercent: 30 })).toBe(undefined);
  });

  it("refuses one core or one MiB over its edge, saying what was declared and what was free", () => {
    expect(secondHeavyRefusal({ ...FITS, own: { cores: 8, memoryMiB: 3000 } })).toBe("9 cores declared, more than the 8 free beside 2 light slots");
    expect(secondHeavyRefusal({ ...FITS, own: { cores: 4, memoryMiB: 4097 }, floorPercent: 25 })).toBe("4097 MiB declared, more than the 4096 MiB free above the memory floor");
    // No core free beside the light slots, and free memory under the floor, said as none free.
    expect(secondHeavyRefusal({ ...FITS, cores: 2, own: { cores: 1, memoryMiB: 0 } })).toBe("2 cores declared, more than the 0 free beside 2 light slots");
    expect(secondHeavyRefusal({ ...FITS, own: { cores: 1, memoryMiB: 0 }, freePercent: 29 })).toBe("0 MiB declared, more than the 0 MiB free above the memory floor");
  });

  it("refuses a run that leaves a need undeclared, and one beside a first run that did, before any count", () => {
    for (const own of [{}, { cores: 4 }, { memoryMiB: 3000 }]) {
      expect([own, secondHeavyRefusal({ ...FITS, own })]).toStrictEqual([own, "this run does not declare both its cores and its peak memory"]);
    }
    for (const first of [undefined, {}, { cores: 1 }, { memoryMiB: 2048 }]) {
      expect([first, secondHeavyRefusal({ ...FITS, first })]).toStrictEqual([first, "the first heavy run did not declare both its cores and its peak memory"]);
    }
    // The run's own refusal comes first, then the first run's, then the cores, then the memory.
    expect(secondHeavyRefusal({ ...FITS, own: {}, first: undefined })).toBe("this run does not declare both its cores and its peak memory");
    expect(secondHeavyRefusal({ ...FITS, own: { cores: 9, memoryMiB: 9000 } })).toBe("10 cores declared, more than the 8 free beside 2 light slots");
  });
});

describe("a place's declaration, read back", () => {
  it("reads only what the lock writes: the declared needs in their order, one newline after", () => {
    expect(['{"cores":4,"memoryMiB":2048}\n', "{}\n", '{"cores":4}\n', '{"memoryMiB":0}\n', '{"cores":256,"memoryMiB":1048576}\n'].map(declarationOf)).toStrictEqual([{ cores: 4, memoryMiB: 2048 }, {}, { cores: 4 }, { memoryMiB: 0 }, { cores: 256, memoryMiB: 1_048_576 }]);
  });

  it("refuses any other text: none, out of range, another type, another order, another key, other blanks", () => {
    const refused = [undefined, "", "{}", '{"cores":0}\n', '{"cores":257}\n', '{"memoryMiB":1048577}\n', '{"memoryMiB":-1}\n', '{"cores":"4"}\n', '{"cores":4.5}\n', '{"memoryMiB":2048,"cores":4}\n', '{"cores":4,"x":1}\n', "[]\n", "null\n", '{"cores":4} \n', '{ "cores":4}\n', "{\n"];
    expect(refused.filter((text) => declarationOf(text) !== undefined)).toStrictEqual([]);
  });
});

describe("the machine's size", () => {
  it("reads the cores and the bytes of memory sysctl gives, one per line", () => {
    expect([machineSize("10\n17179869184\n"), machineSize("1\n1\n"), machineSize("8\n8589934592")]).toStrictEqual([
      { cores: 10, memoryBytes: SIXTEEN_GIB },
      { cores: 1, memoryBytes: 1 },
      { cores: 8, memoryBytes: 8_589_934_592 },
    ]);
  });

  it("refuses an output with a value missing, zero, written otherwise, or past what a number holds exactly", () => {
    const refused = [undefined, "", "10\n", "0\n1\n", "10\n0\n", "a\nb\n", "010\n1\n", "10\n1\n2\n", "10 17179869184\n", "10\n99999999999999999999\n", "\n10\n1\n", "10\r\n1\r\n"];
    expect(refused.filter((output) => machineSize(output) !== undefined)).toStrictEqual([]);
  });
});

describe("the heavy slots file's age", () => {
  it("counts the file only while it is strictly younger than its most age: equal is stale, one ms less is not", () => {
    expect([slotsStale(1_000_000, 1_000_000, 180_000), slotsStale(1_000_000, 1_179_999, 180_000), slotsStale(1_000_000, 1_180_000, 180_000), slotsStale(1_000_000, 1_400_500, 180_000)]).toStrictEqual([
      undefined,
      undefined,
      "is 180 s old, not younger than 180 s",
      "is 400 s old, not younger than 180 s",
    ]);
  });

  it("reads a file written in the future as stale, by one ms or by a clock jump", () => {
    expect([slotsStale(1_000_001, 1_000_000, 180_000), slotsStale(9_000_000, 1_000_000, 180_000)]).toStrictEqual(["is ahead of the clock", "is ahead of the clock"]);
  });
});
