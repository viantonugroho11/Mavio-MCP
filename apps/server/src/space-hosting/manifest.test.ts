import { describe, expect, it } from "vitest";
import { BundleRejected } from "./bundle-check.js";
import { parseManifest } from "./manifest.js";

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof BundleRejected ? e.code : "OTHER";
  }
  return undefined;
}

describe("parseManifest", () => {
  it("accepts declared integration.tool references and de-duplicates", () => {
    expect(parseManifest('{"tools":["github.list_prs","jira.create_issue","github.list_prs"]}').tools).toEqual([
      "github.list_prs",
      "jira.create_issue",
    ]);
  });

  it("refuses non-JSON, wrong shapes and bad references", () => {
    expect(code(() => parseManifest("{"))).toBe("BAD_MANIFEST");
    expect(code(() => parseManifest("[]"))).toBe("BAD_MANIFEST");
    expect(code(() => parseManifest('{"tools":"x"}'))).toBe("BAD_MANIFEST");
    expect(code(() => parseManifest('{"tools":[1]}'))).toBe("BAD_MANIFEST");
    expect(code(() => parseManifest('{"tools":["nodot"]}'))).toBe("BAD_MANIFEST");
    expect(code(() => parseManifest('{"tools":["../x.y"]}'))).toBe("BAD_MANIFEST");
  });

  it("caps the number of declared tools", () => {
    const many = Array.from({ length: 101 }, (_, i) => `s.t${i}`);
    expect(code(() => parseManifest(JSON.stringify({ tools: many })))).toBe("BAD_MANIFEST");
  });
});
