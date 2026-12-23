import { expect, it } from "vitest";
import { toolPayload } from "./tool-payload.js";

const text = (v: unknown) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }], isError: false });

it("unwraps the router envelope and one nested MCP result", () => {
  expect(toolPayload(text({ rows: [1] }))).toEqual({ rows: [1] });
  expect(toolPayload(text("plain"))).toBe("plain");
  expect(toolPayload(text(text({ a: 1 })))).toEqual({ a: 1 });
  expect(toolPayload(text({ content: [], structuredContent: { a: 2 } }))).toEqual({ a: 2 });
});

it("leaves data that only resembles an MCP result alone", () => {
  const page = { content: [{ type: "text", text: "x" }], title: "t" };
  expect(toolPayload(text(page))).toEqual(page);
});
