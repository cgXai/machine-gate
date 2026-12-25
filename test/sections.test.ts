import { describe, expect, it } from "vitest";
import { section } from "../gates/sections.ts";

describe("a document's generated section", () => {
  it("is the text between its markers, an empty one included", () => {
    expect([section("a\n<!-- t:begin -->\nrow\n<!-- t:end -->\nb", "t"), section("<!-- t:begin -->\n<!-- t:end -->", "t")]).toStrictEqual([{ text: "row\n" }, { text: "" }]);
  });

  it("refuses a marker missing, given twice, out of order, of another name or not at a line's start", () => {
    expect(
      [
        "row\n<!-- t:end -->",
        "<!-- t:begin -->\nrow\n",
        "<!-- t:begin -->\n<!-- t:begin -->\n<!-- t:end -->",
        "<!-- t:begin -->\n<!-- t:end -->\n<!-- t:end -->",
        "<!-- t:end -->\n<!-- t:begin -->\n",
        "<!-- u:begin -->\nrow\n<!-- u:end -->",
        "<!-- t:begin -->\nrow <!-- t:end -->",
        "<!-- t:begin -->row\n<!-- t:end -->",
      ].map((text) => section(text, "t")),
    ).toStrictEqual([
      { error: "the section t needs one begin marker and one end marker (found 0 and 1)" },
      { error: "the section t needs one begin marker and one end marker (found 1 and 0)" },
      { error: "the section t needs one begin marker and one end marker (found 2 and 1)" },
      { error: "the section t needs one begin marker and one end marker (found 1 and 2)" },
      { error: "the section t ends before it begins" },
      { error: "the section t needs one begin marker and one end marker (found 0 and 0)" },
      { error: "the section t's end marker is not at the start of a line" },
      { error: "the section t needs one begin marker and one end marker (found 0 and 1)" },
    ]);
  });
});
