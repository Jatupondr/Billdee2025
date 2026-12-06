import { afterEach, describe, expect, it } from "bun:test";
import { Posthub } from "../src/domain/billing/posthub";
import * as admin from "../src/domain/billing/posthub-admin";
import { deps } from "../src/domain/billing/service";

const NOW = new Date("2026-12-06T05:00:00Z");
const DAY = 86_400_000;
const realPosthub = deps.posthub;
const realNow = deps.now;

type Call = { method: string; path: string; body: any };

/** เซิร์ฟเวอร์ License ปลอม: บันทึกทุกคำขอ ไม่ยิงของจริง */
function fakeServer(handler: (c: Call) => [number, any]) {
  const calls: Call[] = [];
  const f = (async (url: string, init: any) => {
    expect(init?.headers?.authorization).toBe("Bearer admin-token");
    const c = { method: init?.method ?? "GET", path: new URL(url).pathname, body: init?.body ? JSON.parse(init.body) : null };
    calls.push(c);
    const [status, data] = handler(c);
    return new Response(JSON.stringify(data), { status });
  }) as any;
  deps.posthub = () => new Posthub("https://lic.test", "admin-token", f);
  deps.now = () => NOW;
  return calls;
}

const lic = (over: Record<string, unknown> = {}) => ({
  email: "a@b.co",
  plan: "30d",
  status: "active",
  note: null,
  created_at: "2026-11-20T00:00:00Z",
  activated_at: "2026-11-20T00:00:00Z",
  expires_at: "2026-12-20T00:00:00Z",
  pending_days: 0,
  max_devices: 2,
  devices: [{ n: 1, device: "abcd1234…", bound_at: "2026-11-20T00:00:00Z", last_seen_at: null, last_version: "1.8.1" }],
  ...over,
});

afterEach(() => {
  deps.posthub = realPosthub;
  deps.now = realNow;
});

describe("posthub client admin actions", () => {
  it("send the Worker's paths and bodies; errors carry the code", async () => {
    const calls = fakeServer((c) => (c.body?.email === "x@y.co" ? [404, { ok: false, code: "NOT_FOUND" }] : [200, { ok: true, license: lic() }]));
    const ph = deps.posthub()!;
    await ph.setDevices("a@b.co", 3);
    await ph.removeDevice("a@b.co", 1);
    await ph.revoke("a@b.co");
    await ph.unrevoke("a@b.co");
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ["/admin/emails/set-devices", { email: "a@b.co", max: 3 }],
      ["/admin/emails/remove-device", { email: "a@b.co", n: 1 }],
      ["/admin/emails/revoke", { email: "a@b.co" }],
      ["/admin/emails/unrevoke", { email: "a@b.co" }],
    ]);
    await expect(ph.revoke("x@y.co")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("posthub admin service", () => {
  it("list: maps rows, computes state, newest first", async () => {
    fakeServer(() => [
      200,
      {
        ok: true,
        licenses: [
          lic({ email: "old@b.co", created_at: "2026-11-01T00:00:00Z", expires_at: "2026-11-10T00:00:00Z" }),
          lic({ email: "new@b.co", created_at: "2026-12-01T00:00:00Z", note: "trial" }),
        ],
      },
    ]);
    const rows = await admin.listLicenses();
    expect(rows.map((r) => [r.email, r.state])).toEqual([
      ["new@b.co", "trial"],
      ["old@b.co", "expired"],
    ]);
    expect(rows[0].devices[0]).toEqual({ n: 1, device: "abcd1234…", boundAt: "2026-11-20T00:00:00Z", lastSeenAt: null, lastVersion: "1.8.1" });
  });

  it("extend: before expiry adds to the old end date, note admin", async () => {
    const calls = fakeServer((c) => (c.path === "/admin/emails/info" ? [200, { ok: true, license: lic() }] : [200, { ok: true, license: lic({ expires_at: c.body.expiresAt }) }]));
    await admin.extend(" A@B.co ", 30);
    const set = calls.find((c) => c.path === "/admin/emails/set-expiry")!;
    expect(set.body).toEqual({ email: "a@b.co", expiresAt: new Date(Date.parse("2026-12-20T00:00:00Z") + 30 * DAY).toISOString(), note: "admin" });
  });

  it("extend: expired or new customer counts from today", async () => {
    const calls = fakeServer((c) =>
      c.path === "/admin/emails/info" ? [404, { ok: false, code: "NOT_FOUND" }] : [200, { ok: true, license: lic({ expires_at: c.body.expiresAt }) }],
    );
    await admin.extend("new@b.co", 7);
    expect(calls.at(-1)!.body.expiresAt).toBe(new Date(NOW.getTime() + 7 * DAY).toISOString());
  });

  it("extend: refuses forever, bad days, over 3 years; sends nothing", async () => {
    let calls = fakeServer(() => [200, { ok: true, license: lic({ plan: "forever", expires_at: null }) }]);
    await expect(admin.extend("a@b.co", 30)).rejects.toMatchObject({ status: 400 });
    expect(calls.some((c) => c.path === "/admin/emails/set-expiry")).toBe(false);
    calls = fakeServer(() => [200, { ok: true, license: lic({ expires_at: new Date(NOW.getTime() + 1000 * DAY).toISOString() }) }]);
    await expect(admin.extend("a@b.co", 365)).rejects.toMatchObject({ status: 400 });
    expect(calls.some((c) => c.path === "/admin/emails/set-expiry")).toBe(false);
    await expect(admin.extend("a@b.co", 0)).rejects.toMatchObject({ status: 400 });
    await expect(admin.extend("a@b.co", 2.5)).rejects.toMatchObject({ status: 400 });
    await expect(admin.extend("not-an-email", 30)).rejects.toMatchObject({ status: 400 });
  });

  it("revoked customer: add days / set expiry refused, set-expiry never sent (it would un-revoke)", async () => {
    const calls = fakeServer(() => [200, { ok: true, license: lic({ status: "revoked" }) }]);
    await expect(admin.extend("a@b.co", 30)).rejects.toMatchObject({ status: 400 });
    await expect(admin.setExpiryAt("a@b.co", "2027-01-31T00:00:00Z")).rejects.toMatchObject({ status: 400 });
    expect(calls.some((c) => c.path === "/admin/emails/set-expiry")).toBe(false);
  });

  it("extend: a not-yet-signed-in customer keeps the pending days", async () => {
    const calls = fakeServer((c) =>
      c.path === "/admin/emails/info"
        ? [200, { ok: true, license: lic({ expires_at: null, activated_at: null, pending_days: 30 }) }]
        : [200, { ok: true, license: lic({ expires_at: c.body.expiresAt }) }],
    );
    await admin.extend("a@b.co", 7);
    expect(calls.at(-1)!.body.expiresAt).toBe(new Date(NOW.getTime() + 37 * DAY).toISOString());
  });

  it("set expiry: future only, within 3 years", async () => {
    fakeServer((c) => (c.path === "/admin/emails/info" ? [200, { ok: true, license: lic() }] : [200, { ok: true, license: lic() }]));
    await expect(admin.setExpiryAt("a@b.co", "2026-12-01T00:00:00Z")).rejects.toMatchObject({ status: 400 });
    await expect(admin.setExpiryAt("a@b.co", "2030-01-01T00:00:00Z")).rejects.toMatchObject({ status: 400 });
    await expect(admin.setExpiryAt("a@b.co", "nope")).rejects.toMatchObject({ status: 400 });
    await expect(admin.setExpiryAt("a@b.co", "2027-01-31T16:59:59Z")).resolves.toMatchObject({ email: "a@b.co" });
  });

  it("devices / remove / revoke validate input", async () => {
    fakeServer(() => [200, { ok: true, license: lic() }]);
    await expect(admin.setDevices("a@b.co", 0)).rejects.toMatchObject({ status: 400 });
    await expect(admin.setDevices("a@b.co", 11)).rejects.toMatchObject({ status: 400 });
    await expect(admin.removeDevice("a@b.co", 0)).rejects.toMatchObject({ status: 400 });
    await expect(admin.setDevices("a@b.co", 3)).resolves.toMatchObject({ email: "a@b.co" });
    await expect(admin.setRevoked("a@b.co", true)).resolves.toMatchObject({ email: "a@b.co" });
  });

  it("Worker errors become Thai messages without the Worker's body; missing config = 503", async () => {
    fakeServer(() => [404, { ok: false, code: "NOT_FOUND", message: "internal detail" }]);
    await expect(admin.setRevoked("a@b.co", true)).rejects.toMatchObject({ status: 404, message: "ไม่พบลูกค้าอีเมลนี้ในระบบ PostHub" });
    fakeServer(() => [401, { ok: false, code: "UNAUTHORIZED" }]);
    await expect(admin.listLicenses()).rejects.toMatchObject({ status: 502 });
    fakeServer(() => [500, { ok: false, code: "SERVER_ERROR", message: "stack trace" }]);
    const err: any = await admin.setDevices("a@b.co", 2).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).not.toContain("stack");
    deps.posthub = () => null;
    await expect(admin.listLicenses()).rejects.toMatchObject({ status: 503 });
  });
});
