import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN_KEY, API } from "./env";

const user = { username: "smoke", password: randomBytes(12).toString("hex") };
const headers = { authorization: `Bearer ${ADMIN_KEY}` };

let backend: Server;
let specUrl: string;
let lastRequest: { headers: IncomingHttpHeaders; body: string };

const spec = {
  openapi: "3.0.0",
  servers: [{ url: "/v1" }],
  paths: {
    "/pets": {
      post: {
        operationId: "addPet",
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } },
      },
    },
  },
  components: { schemas: { Pet: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } },
};

async function post(request: APIRequestContext, path: string, data: unknown): Promise<{ id: string }> {
  const res = await request.post(`${API}${path}`, { headers, data });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json();
}

test.beforeAll(async ({ request }) => {
  backend = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/openapi.json") return res.end(JSON.stringify(spec));
      // The server's health prober sends HEAD to the base URL at any moment.
      if (req.method !== "POST" || req.url !== "/v1/pets") return res.writeHead(404).end();
      lastRequest = { headers: req.headers, body };
      return res.end(JSON.stringify({ added: JSON.parse(body) }));
    });
  });
  await new Promise<void>((r) => backend.listen(0, "127.0.0.1", r));
  specUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}/v1/openapi.json`;

  const created = await post(request, "/api/auth/local/users", user);
  // The principal exists only after the first sign-in. Plain fetch, so the
  // session cookie stays out of `request`.
  const login = await fetch(`${API}/auth/local/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(user),
  });
  expect(login.ok).toBe(true);
  await post(request, "/api/rbac/assignments", {
    principalId: `local:${created.id}`,
    roleName: "admin",
  });
});
test.afterAll(() => new Promise((r) => backend.close(r)));

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username").fill(user.username);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}

test("a wrong password is refused", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username").fill(user.username);
  await page.getByLabel("Password").fill("not-it");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.getByText(/don’t match/)).toBeVisible();
});

test("sign in, import, approve, connect an account and run a tool", async ({ page }) => {
  await signIn(page);

  await page.goto("/imports");
  await page.getByLabel("Server id").fill("pets");
  await page.getByLabel("Spec URL").fill(specUrl);
  await page.getByLabel("Users supply their own key").check();
  await page.getByRole("button", { name: "Import OpenAPI" }).click();

  await page.waitForURL("**/imports/pending");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/Approved pets/)).toBeVisible();

  await page.goto("/servers");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("API key").fill("my-own-key");
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog).toBeHidden();

  await fetch(specUrl.replace("/openapi.json", ""), { method: "HEAD" }); // same as a health probe
  await page.goto("/playground?server=pets&tool=addPet");
  // The starting arguments come from the referenced body schema.
  await expect(page.getByLabel("Arguments")).toHaveValue(/"name": ""/);
  await page.getByLabel("Arguments").fill('{"body":{"name":"Rex"}}');
  await page.getByRole("button", { name: "Run tool" }).click();
  await expect(page.getByText("OK", { exact: true })).toBeVisible();
  expect(lastRequest.body).toBe('{"name":"Rex"}');
  expect(lastRequest.headers.authorization).toBe("Bearer my-own-key");
});
