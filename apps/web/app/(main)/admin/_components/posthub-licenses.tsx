"use client";

/**
 * License PostHub (แอดมิน) — ดึงจากเซิร์ฟเวอร์ License ผ่าน Billdee API
 * เพิ่มวัน / ตั้งวันหมดอายุ / จำนวนเครื่อง / ลบเครื่อง / ระงับ · ลูกค้าเข้าด้วย Google จึงไม่มี PIN
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import api from "@/hooks/axios";
import { authClient } from "@/lib/auth-client";
import { daysLeft, thaiDate } from "@/lib/billing";
import { cn } from "@/lib/utils";

type Device = { n: number; device: string; boundAt: string | null; lastSeenAt: string | null; lastVersion: string | null };
type Row = {
  email: string;
  plan: string;
  status: string;
  note: string | null;
  state: "none" | "revoked" | "forever" | "waiting" | "expired" | "trial" | "active";
  expiresAt: string | null;
  createdAt: string | null;
  pendingDays: number;
  maxDevices: number;
  devices: Device[];
};
type Dlg = { kind: "extend" | "expiry" | "devices" | "revoke"; row: Row | null } | null;

const DAY_MS = 86_400_000;
const PRESETS = [7, 30, 90, 365];
const btn = "min-h-10 whitespace-nowrap rounded-xl border px-3 text-sm transition active:scale-95 disabled:opacity-50";

const STATE: Record<Row["state"], { label: string; cls: string }> = {
  active: { label: "ใช้งาน", cls: "bg-green-600 text-white" },
  trial: { label: "ทดลอง", cls: "bg-sky-600 text-white" },
  forever: { label: "ถาวร", cls: "bg-violet-600 text-white" },
  waiting: { label: "รอเข้าใช้ครั้งแรก", cls: "bg-amber-500 text-white" },
  expired: { label: "หมดอายุ", cls: "bg-red-600 text-white" },
  revoked: { label: "ระงับ", cls: "bg-zinc-600 text-white" },
  none: { label: "-", cls: "bg-zinc-400 text-white" },
};
const NOTE: Record<string, string> = { trial: "ทดลอง 7 วัน", billdee: "ชำระผ่าน Billdee", admin: "แอดมินให้วัน" };
const TABS: [string, string][] = [
  ["", "ทั้งหมด"],
  ["active", "ใช้งาน"],
  ["trial", "ทดลอง"],
  ["soon", "ใกล้หมด (≤5 วัน)"],
  ["expired", "หมดอายุ"],
  ["revoked", "ระงับ"],
];

const errMsg = (e: any) => e?.response?.data?.message ?? "ทำไม่สำเร็จ ลองใหม่อีกครั้ง";
const isSoon = (r: Row) => (r.state === "active" || r.state === "trial") && !!r.expiresAt && daysLeft(r.expiresAt) <= 5;

export default function PosthubLicenses() {
  const router = useRouter();
  const { data: session, isPending: isSessionPending } = authClient.useSession();
  useEffect(() => {
    if (isSessionPending) return;
    if (session?.user?.role !== "admin") router.push("/");
  }, [session, isSessionPending, router]);

  const qc = useQueryClient();
  const [tab, setTab] = useState("");
  const [search, setSearch] = useState("");
  const [dlg, setDlg] = useState<Dlg>(null);
  const { data, isLoading, error, refetch, isFetching } = useQuery<{ rows: Row[] }>({
    queryKey: ["admin-posthub"],
    queryFn: async () => (await api.get("/billing/admin/posthub")).data,
    enabled: session?.user?.role === "admin",
  });

  const rows = data?.rows ?? [];
  const counts = useMemo(() => {
    const c: Record<string, number> = { "": rows.length, soon: rows.filter(isSoon).length };
    for (const r of rows) c[r.state] = (c[r.state] ?? 0) + 1;
    return c;
  }, [rows]);
  const shown = rows.filter((r) => {
    if (search && !r.email.includes(search.trim().toLowerCase())) return false;
    if (tab === "soon") return isSoon(r);
    return !tab || r.state === tab;
  });

  const act = useMutation({
    mutationFn: async ({ path, body }: { path: string; body: Record<string, unknown> }) =>
      (await api.post(`/billing/admin/posthub/${path}`, body)).data,
    onSuccess: (_r, v) => {
      toast.success(v.path === "extend" ? "เพิ่มวันแล้ว" : "บันทึกแล้ว", { position: "bottom-right" });
      setDlg(null);
      qc.invalidateQueries({ queryKey: ["admin-posthub"] });
    },
    onError: (e: any) => toast.error(errMsg(e), { position: "bottom-right" }),
  });
  const run = (path: string, body: Record<string, unknown>) => act.mutate({ path, body });

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-border/50 bg-white p-5 shadow-xl dark:bg-zinc-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-normal tracking-widest">License PostHub</h1>
          <p className="text-sm text-muted-foreground">ลูกค้า Billdee PostHub ทั้งหมด (เข้าด้วย Google · ข้อมูลจากเซิร์ฟเวอร์ License)</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={cn(btn, "border-border")} onClick={() => refetch()} disabled={isFetching}>
            {isFetching ? "กำลังโหลด..." : "รีเฟรช"}
          </button>
          <button type="button" className={cn(btn, "border-blue-600 bg-blue-600 text-white")} onClick={() => setDlg({ kind: "extend", row: null })}>
            + เพิ่มลูกค้า / ให้วัน
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={cn(btn, tab === k ? "border-blue-600 bg-blue-600 text-white" : "border-border")}
          >
            {label} {counts[k] ?? 0}
          </button>
        ))}
        <Input
          placeholder="ค้นหาอีเมล"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="ml-auto h-10 w-full max-w-xs text-sm"
        />
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-muted-foreground">กำลังโหลดรายชื่อจากเซิร์ฟเวอร์ License...</p>
      ) : error ? (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {errMsg(error)}
          <button type="button" className={cn(btn, "ml-3 border-red-400")} onClick={() => refetch()}>
            ลองใหม่
          </button>
        </div>
      ) : shown.length === 0 ? (
        <p className="py-10 text-center text-muted-foreground">{rows.length ? "ไม่มีรายการที่ตรงกับตัวกรอง" : "ยังไม่มีลูกค้า PostHub"}</p>
      ) : (
        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-3 font-normal">อีเมล</th>
                <th className="py-2 pr-3 font-normal">สถานะ</th>
                <th className="py-2 pr-3 font-normal">หมดอายุ</th>
                <th className="py-2 pr-3 font-normal">เครื่อง</th>
                <th className="py-2 pr-3 font-normal">ที่มา</th>
                <th className="py-2 font-normal">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const left = r.expiresAt ? daysLeft(r.expiresAt) : null;
                return (
                  <tr key={r.email} className="border-b align-top last:border-0">
                    <td className="py-3 pr-3">
                      <div className="font-medium">{r.email}</div>
                      <div className="text-xs text-muted-foreground">สมัคร {thaiDate(r.createdAt)}</div>
                    </td>
                    <td className="py-3 pr-3">
                      <span className={cn("rounded-full px-2 py-1 text-xs", STATE[r.state].cls)}>{STATE[r.state].label}</span>
                    </td>
                    <td className="py-3 pr-3">
                      {r.state === "forever" ? (
                        "ไม่หมดอายุ"
                      ) : r.state === "waiting" ? (
                        <span>{r.pendingDays} วัน (เริ่มนับเมื่อเข้าใช้)</span>
                      ) : (
                        <>
                          <div>{thaiDate(r.expiresAt)}</div>
                          {left !== null && r.state !== "revoked" && (
                            <div className={cn("text-xs", left === 0 ? "text-red-600" : left <= 5 ? "text-orange-500" : "text-muted-foreground")}>
                              {left === 0 ? "หมดแล้ว" : `เหลือ ${left} วัน`}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      {r.devices.length}/{r.maxDevices}
                    </td>
                    <td className="py-3 pr-3 text-muted-foreground">{(r.note && NOTE[r.note]) || r.note || "-"}</td>
                    <td className="py-3">
                      <div className="flex flex-wrap gap-2">
                        {r.state !== "forever" && r.status !== "revoked" && (
                          <button type="button" className={cn(btn, "border-blue-600 text-blue-600")} onClick={() => setDlg({ kind: "extend", row: r })}>
                            เพิ่มวัน
                          </button>
                        )}
                        {r.state !== "forever" && r.status !== "revoked" && (
                          <button type="button" className={cn(btn, "border-border")} onClick={() => setDlg({ kind: "expiry", row: r })}>
                            ตั้งวันหมด
                          </button>
                        )}
                        <button type="button" className={cn(btn, "border-border")} onClick={() => setDlg({ kind: "devices", row: r })}>
                          เครื่อง
                        </button>
                        <button
                          type="button"
                          className={cn(btn, r.status === "revoked" ? "border-green-600 text-green-600" : "border-red-500 text-red-500")}
                          onClick={() => setDlg({ kind: "revoke", row: r })}
                        >
                          {r.status === "revoked" ? "ยกเลิกระงับ" : "ระงับ"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {dlg?.kind === "extend" && <ExtendDialog row={dlg.row} busy={act.isPending} onClose={() => setDlg(null)} onSave={(email, days) => run("extend", { email, days })} />}
      {dlg?.kind === "expiry" && dlg.row && (
        <ExpiryDialog row={dlg.row} busy={act.isPending} onClose={() => setDlg(null)} onSave={(expiresAt) => run("expiry", { email: dlg.row!.email, expiresAt })} />
      )}
      {dlg?.kind === "devices" && dlg.row && (
        <DevicesDialog
          row={dlg.row}
          busy={act.isPending}
          onClose={() => setDlg(null)}
          onMax={(max) => run("devices", { email: dlg.row!.email, max })}
          onRemove={(n) => run("remove-device", { email: dlg.row!.email, n })}
        />
      )}
      {dlg?.kind === "revoke" && dlg.row && (
        <AlertDialog open onOpenChange={(o) => !o && setDlg(null)}>
          <AlertDialogContent className="max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle className="font-normal tracking-widest">
                {dlg.row.status === "revoked" ? "ยกเลิกระงับ" : "ระงับ"} {dlg.row.email}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {dlg.row.status === "revoked"
                  ? "ลูกค้าจะกลับมาใช้ PostHub ได้ตามวันหมดอายุเดิม"
                  : "ลูกค้าจะใช้ PostHub ไม่ได้ทันทีทุกเครื่อง จนกว่าจะยกเลิกระงับ (งานที่กำลังส่งอยู่จะส่งจนจบ)"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={act.isPending}>ปิด</AlertDialogCancel>
              <AlertDialogAction
                disabled={act.isPending}
                className={dlg.row.status === "revoked" ? "" : "bg-destructive text-white hover:bg-destructive/90"}
                onClick={() => run(dlg.row!.status === "revoked" ? "unrevoke" : "revoke", { email: dlg.row!.email })}
              >
                {act.isPending ? "กำลังบันทึก..." : dlg.row.status === "revoked" ? "ยกเลิกระงับ" : "ระงับ"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

function ExtendDialog({ row, busy, onClose, onSave }: { row: Row | null; busy: boolean; onClose: () => void; onSave: (email: string, days: number) => void }) {
  const [email, setEmail] = useState(row?.email ?? "");
  const [days, setDays] = useState(30);
  const valid = Number.isInteger(days) && days >= 1 && days <= 1095;
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  // ยังไม่หมด = ต่อจากวันหมดเดิม, หมดแล้ว/ลูกค้าใหม่ = นับจากวันนี้ (ตรงกับ server)
  const current = row?.expiresAt ? Date.parse(row.expiresAt) : 0;
  const pending = row && !row.expiresAt && row.pendingDays ? row.pendingDays : 0; // วันที่ค้างไว้ของลูกค้าที่ยังไม่เคยเข้าใช้
  const newExp = new Date(Math.max(Date.now(), current) + (pending + (valid ? days : 0)) * DAY_MS);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-normal tracking-widest">{row ? "เพิ่มวันใช้งาน" : "เพิ่มลูกค้า / ให้วัน"}</DialogTitle>
          <DialogDescription>
            {row ? row.email : "ใส่อีเมล Google ของลูกค้า ถ้ายังไม่เคยเป็นลูกค้าจะสร้างให้ใหม่ ลูกค้ากดเข้าด้วย Google ใน PostHub ได้เลย"}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {!row && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="ph-email">อีเมล Google</Label>
              <Input id="ph-email" type="email" placeholder="name@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((d) => (
              <button key={d} type="button" className={cn(btn, days === d ? "border-blue-600 bg-blue-600 text-white" : "border-border")} onClick={() => setDays(d)}>
                +{d} วัน
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ph-days">หรือระบุจำนวนวัน</Label>
            <Input id="ph-days" type="number" min={1} max={1095} value={Number.isNaN(days) ? "" : days} onChange={(e) => setDays(parseInt(e.target.value, 10))} />
          </div>
          <div className="rounded-xl border p-3 text-sm">
            {row?.expiresAt && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">หมดอายุเดิม</span>
                <span>{thaiDate(row.expiresAt)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">หมดอายุใหม่</span>
              <span className="text-blue-600">{thaiDate(newExp)}</span>
            </div>
          </div>
        </div>
        <DialogFooter>
          <button type="button" className={cn(btn, "border-border")} onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="button"
            disabled={!valid || !emailOk || busy}
            className={cn(btn, "border-blue-600 bg-blue-600 text-white")}
            onClick={() => onSave(email.trim().toLowerCase(), days)}
          >
            {busy ? "กำลังบันทึก..." : `เพิ่ม ${valid ? days : 0} วัน`}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExpiryDialog({ row, busy, onClose, onSave }: { row: Row; busy: boolean; onClose: () => void; onSave: (iso: string) => void }) {
  const [date, setDate] = useState(row.expiresAt ? format(new Date(row.expiresAt), "yyyy-MM-dd") : "");
  // สิ้นวันที่เลือก เวลาไทย
  const at = date ? new Date(`${date}T23:59:59+07:00`) : null;
  const valid = !!at && at.getTime() > Date.now() && at.getTime() < Date.now() + 3 * 366 * DAY_MS;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-normal tracking-widest">ตั้งวันหมดอายุ</DialogTitle>
          <DialogDescription>{row.email}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ph-date">ใช้ได้ถึงสิ้นวันที่</Label>
          <Input id="ph-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          {!valid && date && <p className="text-sm text-red-600">ต้องเป็นวันในอนาคต และไม่เกิน 3 ปีจากวันนี้</p>}
        </div>
        <DialogFooter>
          <button type="button" className={cn(btn, "border-border")} onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" disabled={!valid || busy} className={cn(btn, "border-blue-600 bg-blue-600 text-white")} onClick={() => at && onSave(at.toISOString())}>
            {busy ? "กำลังบันทึก..." : "บันทึก"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DevicesDialog({
  row,
  busy,
  onClose,
  onMax,
  onRemove,
}: {
  row: Row;
  busy: boolean;
  onClose: () => void;
  onMax: (max: number) => void;
  onRemove: (n: number) => void;
}) {
  const [max, setMax] = useState(row.maxDevices);
  const [confirmN, setConfirmN] = useState<number | null>(null);
  const validMax = Number.isInteger(max) && max >= 1 && max <= 10;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-normal tracking-widest">เครื่องที่ใช้งาน</DialogTitle>
          <DialogDescription>
            {row.email} · ใช้ {row.devices.length} จาก {row.maxDevices} เครื่อง
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {row.devices.length === 0 && <p className="text-sm text-muted-foreground">ยังไม่มีเครื่องที่เข้าใช้</p>}
          {row.devices.map((d) => (
            <div key={d.n} className="flex items-center justify-between gap-2 rounded-xl border p-3 text-sm">
              <div>
                <div>
                  เครื่อง {d.n} · {d.device}
                </div>
                <div className="text-xs text-muted-foreground">
                  ผูกเมื่อ {thaiDate(d.boundAt)} · ใช้ล่าสุด {thaiDate(d.lastSeenAt)}
                  {d.lastVersion ? ` · v${d.lastVersion}` : ""}
                </div>
              </div>
              {confirmN === d.n ? (
                <button type="button" disabled={busy} className={cn(btn, "border-red-600 bg-red-600 text-white")} onClick={() => onRemove(d.n)}>
                  {busy ? "..." : "ยืนยันลบ"}
                </button>
              ) : (
                <button type="button" className={cn(btn, "border-red-500 text-red-500")} onClick={() => setConfirmN(d.n)}>
                  ลบเครื่อง
                </button>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">ลบเครื่องแล้ว ลูกค้าเข้าด้วย Google ในเครื่องใหม่ได้</p>
          <div className="mt-2 flex items-end gap-2">
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="ph-max">จำนวนเครื่องสูงสุด (1–10)</Label>
              <Input id="ph-max" type="number" min={1} max={10} value={Number.isNaN(max) ? "" : max} onChange={(e) => setMax(parseInt(e.target.value, 10))} />
            </div>
            <button
              type="button"
              disabled={!validMax || max === row.maxDevices || busy}
              className={cn(btn, "border-blue-600 bg-blue-600 text-white")}
              onClick={() => onMax(max)}
            >
              บันทึก
            </button>
          </div>
        </div>
        <DialogFooter>
          <button type="button" className={cn(btn, "border-border")} onClick={onClose}>
            ปิด
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
