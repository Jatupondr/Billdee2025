/** หน้าแอดมิน License PostHub: เฉพาะแอดมินเท่านั้นที่ไปถึงเซิร์ฟเวอร์ License (session ปลอม, ไม่ยิงของจริง) */
import { afterAll, describe, expect, it, mock } from "bun:test";

let session: any = null;
mock.module("../lib/auth", () => ({
  auth: { api: { getSession: async () => session }, handler: () => new Response("") },
}));

const { billingRoutes } = await import("../src/domain/billing");
const { deps } = await import("../src/domain/billing/service");
const { Posthub } = await import("../src/domain/billing/posthub");

const realPosthub = deps.posthub;
const calls: string[] = [];
deps.posthub = () =>
  new Posthub("https://lic.test", "admin-token", (async (url: string) => {
    calls.push(new URL(url).pathname);
    return new Response(JSON.stringify({ ok: true, licenses: [], license: { email: "a@b.co", plan: "30d", status: "revoked", devices: [] } }));
  }) as any);
afterAll(() => {
  deps.posthub = realPosthub;
});

const req = (method: string, path: string, body?: unknown) =>
  billingRoutes.handle(
    new Request(`http://local/billing${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );

const as = (role: string | null) => {
  session = role ? { user: { id: "u1", role, email: "u@b.co" }, session: { id: "s" } } : null;
};

describe("PostHub admin routes", () => {
  const cases: [string, string, unknown?][] = [
    ["GET", "/admin/posthub"],
    ["POST", "/admin/posthub/extend", { email: "a@b.co", days: 30 }],
    ["POST", "/admin/posthub/expiry", { email: "a@b.co", expiresAt: "2027-01-01T00:00:00Z" }],
    ["POST", "/admin/posthub/devices", { email: "a@b.co", max: 3 }],
    ["POST", "/admin/posthub/remove-device", { email: "a@b.co", n: 1 }],
    ["POST", "/admin/posthub/revoke", { email: "a@b.co" }],
    ["POST", "/admin/posthub/unrevoke", { email: "a@b.co" }],
  ];

  for (const [method, path, body] of cases) {
    it(`${method} ${path}: no login 401, user 403, never reaches the license server`, async () => {
      calls.length = 0;
      as(null);
      expect((await req(method, path, body)).status).toBe(401);
      as("user");
      expect((await req(method, path, body)).status).toBe(403);
      expect(calls).toEqual([]);
    });
  }

  it("admin: list and revoke go through; unknown action is 404", async () => {
    as("admin");
    calls.length = 0;
    const list = await req("GET", "/admin/posthub");
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ rows: [] });
    const revoke = await req("POST", "/admin/posthub/revoke", { email: "a@b.co" });
    expect(revoke.status).toBe(200);
    expect(calls).toEqual(["/admin/emails", "/admin/emails/revoke"]);
    expect((await req("POST", "/admin/posthub/delete", { email: "a@b.co" })).status).toBe(404);
  });
});
