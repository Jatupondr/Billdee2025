/**
 * หน้าแอดมิน License PostHub (เจ้าของเลือกแบบ ข 2026-12-06)
 *   ดูลูกค้าทั้งหมดจากเซิร์ฟเวอร์ License + เพิ่มวัน / ตั้งวันหมดอายุ / จำนวนเครื่อง / ลบเครื่อง / ระงับ
 *   token อยู่ฝั่ง server เท่านั้น และไม่ส่งข้อความผิดพลาดของ Worker ต่อไปที่เบราว์เซอร์
 *   ลูกค้าเข้าด้วย Google (v1.7.0+) จึงไม่มีปุ่มรีเซ็ต PIN
 */
import { posthubState, PosthubError, type PosthubLicense } from "./posthub";
import { BillingError, deps } from "./service";

const DAY_MS = 86_400_000;
/** Worker รับวันหมดอายุไม่เกิน 3 × 366 วันจากวันนี้ */
const MAX_AHEAD_MS = 3 * 366 * DAY_MS;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AdminLicenseRow = {
  email: string;
  plan: string;
  status: string;
  note: string | null;
  state: ReturnType<typeof posthubState>["state"];
  expiresAt: string | null;
  activatedAt: string | null;
  createdAt: string | null;
  pendingDays: number;
  maxDevices: number;
  devices: { n: number; device: string; boundAt: string | null; lastSeenAt: string | null; lastVersion: string | null }[];
};

function client() {
  const ph = deps.posthub();
  if (!ph) throw new BillingError(503, "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์ PostHub (POSTHUB_LICENSE_URL / POSTHUB_ADMIN_TOKEN)");
  return ph;
}

function cleanEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw new BillingError(400, "อีเมลไม่ถูกต้อง");
  return email;
}

function toRow(lic: PosthubLicense, now: number): AdminLicenseRow {
  return {
    email: lic.email,
    plan: lic.plan,
    status: lic.status,
    note: lic.note,
    state: posthubState(lic, now).state,
    expiresAt: lic.expires_at,
    activatedAt: lic.activated_at,
    createdAt: lic.created_at ?? null,
    pendingDays: lic.pending_days,
    maxDevices: lic.max_devices,
    devices: (Array.isArray(lic.devices) ? lic.devices : []).map((d: any, i) => ({
      n: Number(d?.n) || i + 1,
      device: String(d?.device ?? ""),
      boundAt: d?.bound_at ?? null,
      lastSeenAt: d?.last_seen_at ?? null,
      lastVersion: d?.last_version ?? null,
    })),
  };
}

/** set-expiry ของ Worker ตั้ง status เป็น active เสมอ จึงห้ามใช้กับลูกค้าที่ระงับอยู่ (ไม่งั้นปลดระงับโดยไม่ตั้งใจ) */
function assertNotRevoked(lic: PosthubLicense | null) {
  if (lic?.status === "revoked") throw new BillingError(400, "ลูกค้าถูกระงับอยู่ กดยกเลิกระงับก่อน แล้วค่อยเพิ่มวัน");
}

/** แปลงข้อผิดพลาดจาก Worker เป็นข้อความไทย (ไม่ส่ง body ของ Worker ต่อ) */
async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof BillingError) throw e;
    const code = e instanceof PosthubError ? e.code : "";
    console.error("posthub admin failed", e instanceof Error ? e.message : e);
    if (code === "NOT_FOUND") throw new BillingError(404, "ไม่พบลูกค้าอีเมลนี้ในระบบ PostHub");
    if (code === "BAD_REQUEST") throw new BillingError(400, "ข้อมูลไม่ถูกต้อง เซิร์ฟเวอร์ License ไม่รับ");
    if (code === "UNAUTHORIZED") throw new BillingError(502, "token ของเซิร์ฟเวอร์ License ไม่ถูกต้อง");
    throw new BillingError(502, "ติดต่อเซิร์ฟเวอร์ License ไม่ได้ ลองใหม่อีกครั้ง");
  }
}

export async function listLicenses(): Promise<AdminLicenseRow[]> {
  const ph = client();
  const now = deps.now().getTime();
  const list = await call(() => ph.list());
  return list
    .map((lic) => toRow(lic, now))
    .sort((a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? "") || a.email.localeCompare(b.email));
}

/** note "admin" = แอดมินให้วันเอง (ชำระผ่านระบบใช้ "billdee", ทดลองใช้ "trial") */
/** เพิ่มวัน: ยังไม่หมด = ต่อจากวันหมดเดิม, หมดแล้ว/ยังไม่มี = นับจากวันนี้ (ไม่มี = สร้างลูกค้าใหม่) */
export async function extend(rawEmail: unknown, rawDays: unknown): Promise<AdminLicenseRow> {
  const email = cleanEmail(rawEmail);
  const days = Number(rawDays);
  if (!Number.isInteger(days) || days < 1 || days > 1095) throw new BillingError(400, "จำนวนวันต้องเป็น 1–1095");
  const ph = client();
  const now = deps.now().getTime();
  const lic = await call(() => ph.info(email));
  if (lic?.plan === "forever") throw new BillingError(400, "ลูกค้าแบบถาวร ไม่ต้องเพิ่มวัน");
  assertNotRevoked(lic);
  const current = lic?.expires_at ? Date.parse(lic.expires_at) : 0;
  // ยังไม่เคยเข้าใช้ (ระบบเก่า): วันที่ค้างไว้ยังเป็นของลูกค้า set-expiry จะล้าง pending_days จึงบวกให้ก่อน
  const pending = !lic?.expires_at && lic?.pending_days ? lic.pending_days * DAY_MS : 0;
  const expiresAt = new Date(Math.max(now, Number.isFinite(current) ? current : 0) + pending + days * DAY_MS);
  if (expiresAt.getTime() > now + MAX_AHEAD_MS) throw new BillingError(400, "วันหมดอายุใหม่เกิน 3 ปีจากวันนี้ เซิร์ฟเวอร์ไม่รับ");
  return toRow(await call(() => ph.setExpiry(email, expiresAt, "admin")), now);
}

/** ตั้งวันหมดอายุตรงๆ (ต้องเป็นอนาคต ไม่เกิน 3 ปี) */
export async function setExpiryAt(rawEmail: unknown, rawDate: unknown): Promise<AdminLicenseRow> {
  const email = cleanEmail(rawEmail);
  const at = typeof rawDate === "string" ? Date.parse(rawDate) : Number.NaN;
  const now = deps.now().getTime();
  if (!Number.isFinite(at) || at <= now) throw new BillingError(400, "วันหมดอายุต้องเป็นวันในอนาคต");
  if (at > now + MAX_AHEAD_MS) throw new BillingError(400, "วันหมดอายุเกิน 3 ปีจากวันนี้ เซิร์ฟเวอร์ไม่รับ");
  const ph = client();
  const lic = await call(() => ph.info(email));
  if (lic?.plan === "forever") throw new BillingError(400, "ลูกค้าแบบถาวร ไม่ต้องตั้งวันหมดอายุ");
  assertNotRevoked(lic);
  return toRow(await call(() => ph.setExpiry(email, new Date(at), "admin")), now);
}

export async function setDevices(rawEmail: unknown, rawMax: unknown): Promise<AdminLicenseRow> {
  const email = cleanEmail(rawEmail);
  const max = Number(rawMax);
  if (!Number.isInteger(max) || max < 1 || max > 10) throw new BillingError(400, "จำนวนเครื่องต้องเป็น 1–10");
  const ph = client();
  return toRow(await call(() => ph.setDevices(email, max)), deps.now().getTime());
}

export async function removeDevice(rawEmail: unknown, rawN: unknown): Promise<AdminLicenseRow> {
  const email = cleanEmail(rawEmail);
  const n = Number(rawN);
  if (!Number.isInteger(n) || n < 1 || n > 10) throw new BillingError(400, "ลำดับเครื่องไม่ถูกต้อง");
  const ph = client();
  return toRow(await call(() => ph.removeDevice(email, n)), deps.now().getTime());
}

export async function setRevoked(rawEmail: unknown, revoked: boolean): Promise<AdminLicenseRow> {
  const email = cleanEmail(rawEmail);
  const ph = client();
  return toRow(await call(() => (revoked ? ph.revoke(email) : ph.unrevoke(email))), deps.now().getTime());
}
