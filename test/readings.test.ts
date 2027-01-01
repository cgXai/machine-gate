import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseSettings } from "../src/lock/settings.ts";
import { ceilingGiven, ceilingOf, ceilingReader, ceilingWell, DISK_QUERY, diskFloorReader, diskShown, floorReader, freeDiskKiB, freeMemory, GIVEN_SHOWN, lightSlotsReader, load, LOAD_QUERY, type MachineBounds, MEMORY_QUERY, MOST_LIGHT_SLOTS, NO_CEILING, outside, PATH_SHOWN, settingValue } from "../src/lock/readings.ts";

/** The name an invented project's settings give the lock, which every message carries. */
const TOOL = "orchard-gate";

describe("the machine's readings", () => {
  it("read memory_pressure's last line, whole", () => {
    expect(freeMemory("The system has 17179869184 (4194304 pages with a page size of 4096).\nSystem-wide memory free percentage: 41%\n")).toBe(41);
    expect(freeMemory("System-wide memory free percentage: 7%")).toBe(7);
    // A whole percent from 0 to 100, the edges and one past them: no machine has more than all its memory free.
    expect([0, 100].map((edge) => freeMemory(`System-wide memory free percentage: ${String(edge)}%`))).toStrictEqual([0, 100]);
    const refused = ["System-wide memory free percentage: 101%", "System-wide memory free percentage: 150%", "System-wide memory free percentage: 41%\nnone here\n", "System-wide memory free percentage: 41 %", "System-wide memory free percentage: %", "41%", "", undefined];
    expect(refused.map((output) => freeMemory(output))).toStrictEqual(refused.map(() => undefined));
  });

  it("read the first number of sysctl's load, at the start of its output", () => {
    expect(["{ 4.09 5.23 6.48 }\n", "{ 15 1 1 }", "{ 15.55 1 1 }"].map((output) => load(output))).toStrictEqual(["4.09", "15", "15.55"]);
    const refused = ["{ high 1 1 }", " { 4 1 1 }", "x{ 4 1 1 }", "{ 4x09 1 1 }", "{ 4. 1 1 }", "{ .5 1 1 }", "{ 4.09", "{  4 1 1 }", "{", undefined];
    expect(refused.map((output) => load(output))).toStrictEqual(refused.map(() => undefined));
  });

  it("read df's available KiB from the line under its header, its columns padded", () => {
    expect(freeDiskKiB("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 100000000 1 52428800 1% /\n")).toBe(52_428_800);
    expect(freeDiskKiB("Filesystem   1024-blocks      Used Available Capacity  Mounted on\n/dev/disk3s1s1   971350180  11176728  18321548    38%    /\n")).toBe(18_321_548);
    const refused = ["Filesystem 1024-blocks Used Available\n/dev/x 1 1 lots 1% /", "Filesystem 1024-blocks Used Available Capacity Mounted on\n", "a b 1 2 3 x", "/dev/x 12 34 56x 1% /", "/dev/x 12 34 56", " /dev/x 1 2 3 4% /", "", undefined];
    expect(refused.map((output) => freeDiskKiB(output))).toStrictEqual(refused.map(() => undefined));
  });

  it("say the disk in GiB rounded down to a hundredth, the precision of its floor, never up to it", () => {
    // 10_486 KiB is just over a hundredth of a GiB (10_485.76), 10_485 just under; 12.25 GiB is 12_845_056 KiB, and a
    // twentieth of a GiB (52_428.8 KiB) past 12.25 floors to 12.29, not 12.3.
    const kib = [12 * 1_048_576 - 1, 12 * 1_048_576, 0, 10_485, 10_486, 104_858, 12_845_056 - 1, 12_845_056, 12_845_056 + 52_428, 2 ** 40];
    expect(kib.map((count) => diskShown(count))).toStrictEqual(["11.99", "12.00", "0.00", "0.00", "0.01", "0.10", "12.24", "12.25", "12.29", "1048576.00"]);
  });

  it("trim a setting's text at its ends only, as the settings file trims a value, and keep the blanks inside it", () => {
    expect([settingValue(" 1 2\t\n"), settingValue(" 30"), settingValue("30 "), settingValue("30\r\n"), settingValue(undefined)]).toStrictEqual(["1 2", "30", "30", "30", ""]);
  });
});

describe("each setting's file against its key", () => {
  it("accepts exactly the values its key accepts in the settings file, at each edge and past it", () => {
    // Blanks inside a value and around it too: the settings file trims a value at its ends only, and so does each file.
    const corpus = ["0", "1", "8", "9", "12", "15", "25", "25.5", "99", "100", "101", "300", "0.5", "1.25", "12.", ".5", "1e2", "-1", "x", "off", "OFF", "Off", "of", "offf", "1 2", "1\t2", " 12", "12 ", "o ff", ""];
    const pairs = [
      ["memory_floor", floorReader(TOOL, "/m")],
      ["load_ceiling", ceilingReader(TOOL, "/c")],
      ["disk_floor", diskFloorReader(TOOL, "/d")],
      ["light_slots", lightSlotsReader(TOOL, "/l")],
    ] as const;
    // -1 is no value any reader gives, so a value read back as it means the file's text was ignored.
    const disagreements = pairs.flatMap(([key, read]) => corpus.filter((value) => value !== "" && ("settings" in parseSettings(`${key} = ${value}\n`, "/s", undefined)) !== (read(value, -1).value !== -1)).map((value) => `${key}: ${value}`));
    expect(disagreements).toStrictEqual([]);
  });

  it("gives what the settings file's key gives for the same text, parsed alike", () => {
    const parsed = (key: string, value: string): unknown => {
      const read = parseSettings(`${key} = ${value}\n`, "/s", undefined);
      return "settings" in read ? read.settings : read.error;
    };
    const floor = parsed("memory_floor", "25");
    const ceiling = parsed("load_ceiling", "7.5");
    const disk = parsed("disk_floor", "12.25");
    const slots = parsed("light_slots", "3");
    expect([
      [floorReader(TOOL, "/m")("25", -1).value, typeof floor === "object" && floor !== null && "memoryFloorPercent" in floor ? floor.memoryFloorPercent : floor],
      [ceilingReader(TOOL, "/c")("7.5", -1).value, typeof ceiling === "object" && ceiling !== null && "loadCeiling" in ceiling ? ceiling.loadCeiling : ceiling],
      [diskFloorReader(TOOL, "/d")("12.25", -1).value, typeof disk === "object" && disk !== null && "diskFloorHundredths" in disk ? disk.diskFloorHundredths : disk],
      [lightSlotsReader(TOOL, "/l")("3", -1).value, typeof slots === "object" && slots !== null && "lightSlots" in slots ? slots.lightSlots : slots],
    ]).toStrictEqual([
      [25, 25],
      [750, 750],
      [1225, 1225],
      [3, 3],
    ]);
  });
});

describe("the settings' files", () => {
  it("say a text that is no value, and its path, escaped and cut at GIVEN_SHOWN and PATH_SHOWN, so that the line stays one", () => {
    expect([GIVEN_SHOWN, PATH_SHOWN]).toStrictEqual([80, 300]);
    const path = `/x\u001b[2J${"p".repeat(400)}`;
    // Trimmed at its ends first, so the escape and the CR inside are what is left before the x; 78 of the x fit after them.
    const said = ceilingReader(TOOL, path)(`\u001b\r${"x".repeat(100)}\n`, 1500).said;
    expect(said).toBe(`${TOOL}: /x\\u001b[2J${"p".repeat(294)}… holds no number with two decimals at most, nor off (\\u001b\\u000d${"x".repeat(78)}…): ignored`);
  });

  it("take the file's value, parsed, else the fallback, and say a text that is no value once until it changes", () => {
    const read = ceilingReader(TOOL, "/c");
    expect(read(undefined, 1500)).toStrictEqual({ value: 1500, said: undefined });
    expect(read("", 1500)).toStrictEqual({ value: 1500, said: undefined });
    expect(read("8.5\n", 1500)).toStrictEqual({ value: 850, said: undefined });
    expect(read("high", 1500)).toStrictEqual({ value: 1500, said: `${TOOL}: /c holds no number with two decimals at most, nor off (high): ignored` });
    expect(read("high", 1500)).toStrictEqual({ value: 1500, said: undefined });
    expect(read("1.2.3", 1500).said).toBe(`${TOOL}: /c holds no number with two decimals at most, nor off (1.2.3): ignored`);
    expect([read("8", 1500).value, read("8.55", 1500).value, read("10.12", 1500).value, read("0.05", 1500).value]).toStrictEqual([800, 855, 1012, 5]);
  });

  it("say a text that is no value again each time it comes back after a value, and after another text that is no value", () => {
    const read = ceilingReader(TOOL, "/c");
    const high = `${TOOL}: /c holds no number with two decimals at most, nor off (high): ignored`;
    expect([read("high", 1500), read("8", 1500), read("high", 1500), read("high", 1500)]).toStrictEqual([
      { value: 1500, said: high },
      { value: 800, said: undefined },
      { value: 1500, said: high },
      { value: 1500, said: undefined },
    ]);
    expect([read("low", 1500).said, read("high", 1500).said]).toStrictEqual([`${TOOL}: /c holds no number with two decimals at most, nor off (low): ignored`, high]);
  });

  it("keep, while a file is empty, the value its last text gave, else the fallback, in silence", () => {
    // A writer that truncates, then writes (`echo 50 > file`), leaves the file empty for a moment: that poll keeps the value in force.
    const read = floorReader(TOOL, "/m");
    expect([read("", 30), read("50\n", 30), read("", 30), read("\n", 30), read(" \t", 30), read("40", 30)]).toStrictEqual([
      { value: 30, said: undefined },
      { value: 50, said: undefined },
      { value: 50, said: undefined },
      { value: 50, said: undefined },
      { value: 50, said: undefined },
      { value: 40, said: undefined },
    ]);
    // A text that is no value puts the fallback in force, which an empty file then keeps.
    expect([read("lots", 30), read("", 30)]).toStrictEqual([
      { value: 30, said: `${TOOL}: /m holds no whole percent from 0 to 100 (lots): ignored` },
      { value: 30, said: undefined },
    ]);
  });

  it("say once that a file which gave a value is gone, the fallback then in force, and nothing of a file absent from the start", () => {
    const read = diskFloorReader(TOOL, "/d\u001b");
    expect([read(undefined, 1200), read("20", 1200), read(undefined, 1200), read(undefined, 1200), read("", 1200)]).toStrictEqual([
      { value: 1200, said: undefined },
      { value: 2000, said: undefined },
      { value: 1200, said: `${TOOL}: /d\\u001b is gone: the settings' value applies` },
      { value: 1200, said: undefined },
      { value: 1200, said: undefined },
    ]);
    // Gone after a text that is no value: the fallback was already in force, and its line already said.
    expect([read("lots", 1200).said, read(undefined, 1200).said]).toStrictEqual([`${TOOL}: /d\\u001b holds no number with two decimals at most (lots): ignored`, undefined]);
  });

  it("read a file of two lines, or a value with a blank inside, as no value, said whole, never as one number made of both", () => {
    const cases = [
      [ceilingReader(TOOL, "/c"), 1500, "8\n12\n", `${TOOL}: /c holds no number with two decimals at most, nor off (8\\u000a12): ignored`],
      [floorReader(TOOL, "/m"), 30, "3\n0\n", `${TOOL}: /m holds no whole percent from 0 to 100 (3\\u000a0): ignored`],
      [floorReader(TOOL, "/m"), 30, "3 0", `${TOOL}: /m holds no whole percent from 0 to 100 (3 0): ignored`],
      [diskFloorReader(TOOL, "/d"), 1200, "12\n20\n", `${TOOL}: /d holds no number with two decimals at most (12\\u000a20): ignored`],
      [lightSlotsReader(TOOL, "/l"), 2, "1\t2", `${TOOL}: /l holds no count of light slots from 1 to 8 (1\\u00092): ignored`],
    ] as const;
    expect(cases.map(([read, fallback, text]) => read(text, fallback))).toStrictEqual(cases.map(([, fallback, , said]) => ({ value: fallback, said })));
  });

  it("read a value with blanks or a carriage return at its ends as the value, as the settings file does", () => {
    const texts = [" 30 ", "30\n", "30\r\n", " 30", "30 ", "\t30\t"];
    expect(texts.map((text) => floorReader(TOOL, "/m")(text, 20))).toStrictEqual(texts.map(() => ({ value: 30, said: undefined })));
  });

  it("hold the memory floor to whole percents and the disk floor to hundredths of a GiB", () => {
    expect(floorReader(TOOL, "/m")("25.5", 30)).toStrictEqual({ value: 30, said: `${TOOL}: /m holds no whole percent from 0 to 100 (25.5): ignored` });
    expect([floorReader(TOOL, "/m")("20", 30).value, floorReader(TOOL, "/m")("0", 30).value, floorReader(TOOL, "/m")("100", 30).value]).toStrictEqual([20, 0, 100]);
    expect([diskFloorReader(TOOL, "/d")("2.5", 1200).value, diskFloorReader(TOOL, "/d")("12.05", 1200).value, diskFloorReader(TOOL, "/d")("0", 1200).value]).toStrictEqual([250, 1205, 0]);
    expect(diskFloorReader(TOOL, "/d")("lots", 1200)).toStrictEqual({ value: 1200, said: `${TOOL}: /d holds no number with two decimals at most (lots): ignored` });
  });

  it("hold the light slots' count to a whole number from 1 to 8, written without a leading zero", () => {
    const read = lightSlotsReader(TOOL, "/s");
    expect([read("1", 2).value, read("4\n", 2).value, read("8", 2).value]).toStrictEqual([1, 4, 8]);
    // The most it accepts is the places' count, and one more is refused.
    expect([read(String(MOST_LIGHT_SLOTS), 2).value, read(String(MOST_LIGHT_SLOTS + 1), 2).value]).toStrictEqual([MOST_LIGHT_SLOTS, 2]);
    for (const text of ["0", "9", "03", "2.5", "10", "four"]) {
      expect(lightSlotsReader(TOOL, "/s")(text, 2)).toStrictEqual({ value: 2, said: `${TOOL}: /s holds no count of light slots from 1 to 8 (${text}): ignored` });
    }
  });

  it("take the variable's ceiling parsed, a number or off, and none for a text that is no ceiling, so that the settings' applies", () => {
    expect([ceilingGiven("20"), ceilingGiven("7.25"), ceilingGiven(NO_CEILING), ceilingGiven("x"), ceilingGiven(undefined), ceilingGiven(""), ceilingGiven("OFF")]).toStrictEqual([2000, 725, "off", undefined, undefined, undefined, undefined]);
  });

  it("take for a ceiling a number or off alone, in lower case, and its file off as well", () => {
    expect(["off", "15", "7.5", "0", "OFF", "Off", "of", "offf", " off", "x", ""].map(ceilingWell)).toStrictEqual([true, true, true, true, false, false, false, false, false, false, false]);
    expect([NO_CEILING, ceilingReader(TOOL, "/c")("off\n", 1500).value, ceilingOf("off"), ceilingOf("15"), ceilingOf("0.01")]).toStrictEqual(["off", "off", "off", 1500, 1]);
  });
});

describe("outside, at each bound", () => {
  const bounds = { least: 30, most: 1500, room: 1200 };
  const good = { free: 30, load: "15", kib: 12 * 1_048_576 };

  it("lets a run start at each bound exactly, and names the bound one step past it", () => {
    expect(outside(good, bounds)).toBeUndefined();
    expect([outside({ ...good, free: 29 }, bounds), outside({ ...good, load: "15.01" }, bounds), outside({ ...good, kib: 12 * 1_048_576 - 1 }, bounds)]).toStrictEqual(["memory", "load", "disk"]);
  });

  it("never starts on an unread reading, a load that is no number read as unread, but on any load under no ceiling", () => {
    expect([outside({ ...good, free: undefined }, bounds), outside({ ...good, kib: undefined }, bounds), outside({ ...good, load: undefined }, bounds), outside({ ...good, load: "a" }, bounds)]).toStrictEqual(["memory", "disk", "load", "load"]);
    const none: MachineBounds = { ...bounds, most: NO_CEILING };
    expect([outside({ ...good, load: undefined }, none), outside({ ...good, load: "a" }, none), outside({ ...good, load: "999.99" }, none), outside({ ...good, free: 29, load: undefined }, none)]).toStrictEqual([undefined, undefined, undefined, "memory"]);
    expect(outside({ ...good, free: 0, kib: 0 }, { least: 0, most: 1500, room: 0 })).toBeUndefined();
  });

  it("names the first bound the machine is outside of, memory before load before disk, at each edge", () => {
    expect(outside(good, bounds)).toBeUndefined();
    expect([outside({ ...good, free: 29 }, bounds), outside({ ...good, load: "15.01" }, bounds), outside({ ...good, kib: 12 * 1_048_576 - 1 }, bounds)]).toStrictEqual(["memory", "load", "disk"]);
    expect([outside({ free: 29, load: "16", kib: 0 }, bounds), outside({ ...good, load: "16", kib: 0 }, bounds)]).toStrictEqual(["memory", "load"]);
    expect([outside({ ...good, free: undefined }, bounds), outside({ ...good, kib: undefined }, bounds), outside({ ...good, load: undefined }, bounds)]).toStrictEqual(["memory", "disk", "load"]);
    expect(outside({ ...good, load: undefined, kib: undefined }, bounds)).toBe("load");
  });
});

describe("outside, compared in whole numbers", () => {
  it("holds a load exactly at its ceiling, and one a thousandth past it, as their digits say", () => {
    const bounds = { least: 30, most: 1550, room: 1200 };
    const at = (loaded: string): ReturnType<typeof outside> => outside({ free: 50, load: loaded, kib: 100_000_000 }, bounds);
    expect(["15.50", "15.5", "15.501", "15.49"].map(at)).toStrictEqual([undefined, undefined, "load", undefined]);
  });

  it("holds the disk at its floor to the KiB: 12.1 GiB is 12687769.6 KiB, so 12687769 is under it and 12687770 is not", () => {
    const bounds = { least: 0, most: 9900, room: 1210 };
    expect([12_687_769, 12_687_770].map((kib) => outside({ free: 50, load: "1.00", kib }, bounds))).toStrictEqual(["disk", undefined]);
  });
});

describe("the readings' commands", () => {
  it("are each an absolute path under /usr/bin/env with the C locale", () => {
    expect([MEMORY_QUERY, LOAD_QUERY, DISK_QUERY].map(([env, words]) => [env, ...words].join(" "))).toStrictEqual([
      "/usr/bin/env LC_ALL=C /usr/bin/memory_pressure",
      "/usr/bin/env LC_ALL=C /usr/sbin/sysctl -n vm.loadavg",
      "/usr/bin/env LC_ALL=C /bin/df -k /",
    ]);
  });

  it("read the real load under a comma locale as a load: the pin restores the point the locale replaces", () => {
    const comma = { ...process.env, LC_ALL: "fr_FR.UTF-8" };
    const [env, words] = LOAD_QUERY;
    // The emulation first: under this locale the unpinned command writes a comma, which is no load.
    const unpinned = spawnSync(words[1], words.slice(2), { env: comma, encoding: "utf8" });
    const pinned = spawnSync(env, [...words], { env: comma, encoding: "utf8" });
    expect([unpinned.status, unpinned.stdout.includes(","), load(unpinned.stdout), pinned.status, pinned.stdout.includes(","), typeof load(pinned.stdout)]).toStrictEqual([0, true, undefined, 0, false, "string"]);
  });

  it("never read a load a comma locale writes: such a text is no load, which the pinned locale keeps from coming", () => {
    expect([load("{ 6,66 6,78 7,42 }\n"), load("{ 6.66 6.78 7.42 }\n")]).toStrictEqual([undefined, "6.66"]);
  });
});
