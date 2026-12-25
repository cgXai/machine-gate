import { describe, expect, it } from "vitest";
import { escaped } from "../src/escaped.ts";
import { appShare, IDLE_SHARE, idleShare, MACOS_BUNDLE, percentOf, shareOf, tenthsOf, type Idleness } from "../src/lock/idle-app.ts";

/** The lock's default idleness: the macOS bundle detector under the default share, in tenths. */
const DEFAULT: Idleness = { detector: MACOS_BUNDLE, tenths: IDLE_SHARE * 10 };

/** A line of `ps -A -o %cpu=,comm=` as macOS prints it, for a share and a path. */
function line(share: string, path: string): string {
  return `${share.padStart(5)} ${path}`;
}

/** An invented browser's main process, in the form the real ps showed a browser's on 2026-12-09. */
const HERON = "/Applications/Heron Browser.app/Contents/MacOS/Heron Browser";
/** A helper inside its bundle, in the form the real ps showed a browser's helper on 2026-12-09. */
const HELPER =
  "/Applications/Heron Browser.app/Contents/Frameworks/Heron Browser Framework.framework/Versions/158.1.100.62/Helpers/Heron Browser Helper (Aperitif Renderer).app/Contents/MacOS/Heron Browser Helper (Aperitif Renderer)";

describe("appShare", () => {
  it("sums every process inside the app's bundle and nothing else, in tenths of a percent", () => {
    const output = [line("0.7", HERON), line("1.2", HELPER), line("55.0", "/usr/bin/cargo"), line("9.0", "/Applications/Heron Browser Nightly.app/Contents/MacOS/Heron Browser Nightly"), ""].join("\n");
    expect(appShare(output, "Heron Browser")).toStrictEqual({ tenths: 19 });
  });

  it("sums in integers, so that shares a float sum would put under 2% reach it exactly", () => {
    // 0.7 + 0.6 + 0.7 is 1.9999999999999998 in binary floating point.
    expect(appShare(`${line("0.7", HERON)}\n${line("0.6", HELPER)}\n${line("0.7", HELPER)}\n`, "Heron Browser")).toStrictEqual({ tenths: 20 });
  });

  it("reads a comma as a decimal point, as a French locale's ps writes it", () => {
    expect(appShare(`${line("1,5", HERON)}\n${line("0,2", HELPER)}\n`, "Heron Browser")).toStrictEqual({ tenths: 17 });
  });

  it("reads a whole share, any spaces after it, and passes over a line of spaces", () => {
    expect(appShare(`3 ${HERON}\n   \n0.5    ${HELPER}\n`, "Heron Browser")).toStrictEqual({ tenths: 35 });
  });

  it("is 0 for processes of the app that use nothing", () => {
    expect(appShare(`${line("0.0", HERON)}\n${line("0.0", HELPER)}\n`, "Heron Browser")).toStrictEqual({ tenths: 0 });
  });

  it("is none when no process of the app is listed, an empty output included", () => {
    expect([appShare(`${line("80.0", "/usr/bin/rustc")}\n`, "Heron Browser"), appShare("", "Heron Browser"), appShare("\n  \n", "Heron Browser")]).toStrictEqual([undefined, undefined, undefined]);
  });

  it("names the first line it cannot read, anywhere, by its number and its text, escaped and bounded: ps prints one decimal", () => {
    const long = `x${"\u0007".repeat(100)}`;
    for (const bad of ["garbled", "1.5", "-1.0 /x", "1. /x", ".5 /x", "1.5.2 /x", "NaN /x", "0.25 /x", "1,25 /x", long]) {
      expect([bad, appShare(`${line("0.1", HERON)}\n\n${bad}\n${line("0.1", HERON)}\nworse\n`, "Heron Browser")]).toStrictEqual([bad, { unread: `ps line 3 unreadable: '${escaped(bad, 80)}'` }]);
    }
  });
});

describe("shareOf", () => {
  it("gives the share of a reading that exited 0, and why it cannot be read otherwise, each cause in its own words", () => {
    const output = `${line("0.5", HERON)}\n`;
    expect([
      shareOf({ status: 0, stdout: output, stderr: "" }, "Heron Browser", MACOS_BUNDLE),
      shareOf({ status: 1, stdout: output, stderr: "" }, "Heron Browser", MACOS_BUNDLE),
      shareOf({ failed: "timed out", ms: 10_000 }, "Heron Browser", MACOS_BUNDLE),
      shareOf({ failed: "not started", code: "EAGAIN" }, "Heron Browser", MACOS_BUNDLE),
      shareOf({ status: 0, stdout: "garbled\n", stderr: "" }, "Heron Browser", MACOS_BUNDLE),
      shareOf({ status: 0, stdout: "", stderr: "" }, "Heron Browser", MACOS_BUNDLE),
    ]).toStrictEqual([{ tenths: 5 }, { unread: "ps exited 1" }, { unread: "ps did not answer in 10 s" }, { unread: "ps could not start (EAGAIN)" }, { unread: "ps line 1 unreadable: 'garbled'" }, undefined]);
  });
});

describe("idleShare", () => {
  it("is the default 2% of one core", () => {
    expect(IDLE_SHARE).toBe(2);
  });

  it("is idle under the share and not at it or above, on each side of it, in tenths", () => {
    expect([0, 19, 20, 21].map((tenths) => idleShare(tenths, DEFAULT))).toStrictEqual([true, true, false, false]);
  });

  it("judges by the share it is given, on each side of it", () => {
    const given: Idleness = { detector: MACOS_BUNDLE, tenths: 75 };
    expect([74, 75].map((tenths) => idleShare(tenths, given))).toStrictEqual([true, false]);
  });
});

describe("tenthsOf", () => {
  it("reads a share the settings accept as whole tenths of a percent, exactly, where a float product would not be", () => {
    // 1.1 * 10 is 11.000000000000002 in binary floating point.
    expect(["0.1", "1.1", "2", "7.5", "100", "100.0"].map((share) => tenthsOf(share))).toStrictEqual([1, 11, 20, 75, 1000, 1000]);
  });
});

describe("MACOS_BUNDLE", () => {
  it("is the bundle reader, and the seam a reading of the shares goes through", () => {
    expect(MACOS_BUNDLE).toBe(appShare);
    const asked: string[] = [];
    const planted: Idleness = {
      detector: (output, app) => {
        asked.push(`${output}|${app}`);
        return { tenths: 0 };
      },
      tenths: 10,
    };
    expect([shareOf({ status: 0, stdout: "anything", stderr: "" }, "Some App", planted.detector), asked]).toStrictEqual([{ tenths: 0 }, ["anything|Some App"]]);
  });
});

describe("a share written as ps prints one", () => {
  it("is the whole percent, a point and one digit, from 0 to past 100", () => {
    expect([0, 5, 20, 99, 500, 1001].map((tenths) => percentOf(tenths))).toStrictEqual(["0.0", "0.5", "2.0", "9.9", "50.0", "100.1"]);
  });
});
