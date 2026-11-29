import { describe, expect, it } from "vitest";
import { consoleUrl } from "./login.controller.js";

describe("consoleUrl", () => {
  it("returns the bare path without MAVIO_WEB_URL", () => {
    expect(consoleUrl("/login?error=domain_not_allowed", {})).toBe("/login?error=domain_not_allowed");
  });

  it("uses only the origin of MAVIO_WEB_URL", () => {
    const env = { MAVIO_WEB_URL: "https://console.acme.com/some/path" };
    expect(consoleUrl("/login?error=state_invalid", env)).toBe("https://console.acme.com/login?error=state_invalid");
    expect(consoleUrl("/space/apps", env)).toBe("https://console.acme.com/space/apps");
  });

  it("falls back to the path when MAVIO_WEB_URL is malformed", () => {
    expect(consoleUrl("/", { MAVIO_WEB_URL: "not a url" })).toBe("/");
  });
});
