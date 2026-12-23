import { describe, expect, it, vi } from "vitest";
import { RbacController } from "./principals.controller.js";

describe("POST /api/rbac/assignments", () => {
  const scope = { workspace: "default", project: undefined, server: "petstore", tool: undefined };

  it.each([
    ["nested, as documented", { scope: { workspace: "default", server: "petstore" } }],
    ["flat, as the console and CLI send it", { workspace: "default", server: "petstore" }],
  ])("keeps the scope when it is %s", async (_name, body) => {
    const assign = vi.fn();
    await new RbacController({ assign } as never).assign({ principalId: "p", roleName: "invoker", ...body });
    expect(assign).toHaveBeenCalledWith({ principalId: "p", roleName: "invoker", scope });
  });
});
