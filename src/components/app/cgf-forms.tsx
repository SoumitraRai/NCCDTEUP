"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { cgfOptions } from "@/modules/funds/cgf";
import { Alert, Button, ButtonLink, Drawer, Field, api, inputClass, useQueryState } from "./ui";
import { inr } from "./format";
import { useT } from "./i18n-client";
type Options = Awaited<ReturnType<typeof cgfOptions>>;
type Line = { category: string; item: string; quantity: string; amount: string; justification: string };
export type CgfEdit = { id: string; version: number; status: string; headId: string; event: string; cadets: number; start: string; end: string; purpose: string; lines: { category: string; item: string; quantity: number; amountPaise: string; justification: string }[] };
const blank = (): Line => ({ category: "", item: "", quantity: "", amount: "", justification: "" });
const paise = (l: Line) => (/^\d+$/.test(l.amount) ? BigInt(l.amount) * 100n : 0n);
// Raise a CGF demand as a draft, edit a draft, or edit a returned demand
// and send it again. A new draft has one key per opening of the form, so a
// double click or a retry cannot create two; a look-alike must be confirmed.
export function CgfForm({ options, edit }: { options: Options; edit?: CgfEdit }) {
  const router = useRouter();
  const { set } = useQueryState();
  const T = useT();
  const t = T.cgf;
  const [key] = useState(() => crypto.randomUUID());
  const [unitId, setUnitId] = useState(options.units.length === 1 ? options.units[0].id : "");
  const [headId, setHeadId] = useState(edit?.headId ?? (options.heads.length === 1 ? options.heads[0].id : ""));
  const [event, setEvent] = useState(edit?.event ?? "");
  const [cadets, setCadets] = useState(edit ? String(edit.cadets) : "");
  const [start, setStart] = useState(edit?.start ?? "");
  const [end, setEnd] = useState(edit?.end ?? "");
  const [purpose, setPurpose] = useState(edit?.purpose ?? "");
  const [lines, setLines] = useState<Line[]>(edit ? edit.lines.map((l) => ({ category: l.category, item: l.item, quantity: String(l.quantity), amount: String(BigInt(l.amountPaise) / 100n), justification: l.justification })) : [blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [twin, setTwin] = useState(false);
  const returned = edit?.status === "RETURNED";
  const head = options.heads.find((h) => h.id === headId);
  const total = lines.reduce((n, l) => n + paise(l), 0n);
  const over = !!head && !returned && total > BigInt(head.availablePaise);
  const line = (i: number, patch: Partial<Line>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const save = async (confirmDuplicate = false) => {
    setBusy(true);
    setError("");
    setTwin(false);
    const body = { codeHeadId: headId, event, cadets, start, end, purpose, lines };
    try {
      if (returned) {
        await api(`funds/cgf/${edit.id}/resubmit`, "POST", { ...body, version: edit.version, confirmDuplicate });
        set({ editCgf: null });
      } else if (edit) {
        await api(`funds/cgf/${edit.id}`, "PATCH", { ...body, version: edit.version });
        set({ editCgf: null });
      } else {
        const made = await api<{ id: string }>("funds/cgf", "POST", { ...body, unitId, idempotencyKey: key });
        set({ newCgf: null, cgf: made.id });
      }
      router.refresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (message === t.duplicate) setTwin(true);
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer
      title={returned ? t.editTitle : edit ? t.editDraftTitle : t.formTitle}
      closeKeys={edit ? ["editCgf"] : ["newCgf"]}
      footer={
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted">{returned ? t.chain : t.draftHint}</p>
          <div className="flex shrink-0 gap-2">
            {twin && <Button variant="secondary" busy={busy} onClick={() => save(true)}>{t.submitAnyway}</Button>}
            <Button variant="primary" busy={busy} onClick={() => save()}>{returned ? t.resubmit : edit ? t.saveChanges : t.saveDraft}</Button>
          </div>
        </div>
      }
    >
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {error && <Alert>{error}</Alert>}
        {options.heads.length === 0 && <Alert>{t.noHeads}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          {!edit && (
            <Field label={t.unit}>
              <select className={inputClass} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
                {options.units.length !== 1 && <option value="">{T.funds.choose}</option>}
                {options.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
          )}
          <Field label={t.head} hint={head ? T.funds.availableNow(inr(head.availablePaise)) : undefined}>
            <select className={inputClass} value={headId} onChange={(e) => setHeadId(e.target.value)}>
              {options.heads.length !== 1 && <option value="">{T.funds.choose}</option>}
              {options.heads.map((h) => <option key={h.id} value={h.id}>{h.code}, {h.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Field label={t.event}><input className={inputClass} value={event} onChange={(e) => setEvent(e.target.value)} maxLength={150} /></Field>
          <Field label={t.cadets}><input inputMode="numeric" className={`${inputClass} text-right`} value={cadets} onChange={(e) => setCadets(e.target.value.replace(/\D/g, ""))} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t.start}><input type="date" className={inputClass} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label={t.end}><input type="date" className={inputClass} value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <Field label={t.purpose}>
          <textarea rows={2} className={`${inputClass} h-auto py-2`} value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={500} />
        </Field>
        <fieldset className="rounded-lg border">
          <legend className="ml-3 px-1 text-[13px] font-medium">{t.items}</legend>
          <div className="space-y-3 p-3">
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-2 gap-2 rounded-md bg-surface-2/60 p-2 sm:grid-cols-[1.2fr_1.6fr_0.6fr_0.9fr]">
                <Field label={`${t.category} ${i + 1}`}><input className={inputClass} value={l.category} onChange={(e) => line(i, { category: e.target.value })} maxLength={80} /></Field>
                <Field label={t.item}><input className={inputClass} value={l.item} onChange={(e) => line(i, { item: e.target.value })} maxLength={200} /></Field>
                <Field label={t.quantity}><input inputMode="numeric" className={`${inputClass} text-right`} value={l.quantity} onChange={(e) => line(i, { quantity: e.target.value.replace(/\D/g, "") })} /></Field>
                <Field label={t.amount}><input inputMode="numeric" className={`${inputClass} text-right`} value={l.amount} onChange={(e) => line(i, { amount: e.target.value.replace(/\D/g, "") })} /></Field>
                <div className="col-span-2 flex items-end gap-2 sm:col-span-4">
                  <Field label={t.justification} className="flex-1"><input className={inputClass} value={l.justification} onChange={(e) => line(i, { justification: e.target.value })} maxLength={300} /></Field>
                  {lines.length > 1 && (
                    <button type="button" aria-label={t.removeItem(i + 1)} onClick={() => setLines(lines.filter((_, k) => k !== i))} className="mb-0.5 grid size-9 place-items-center rounded-md text-muted hover:bg-surface hover:text-danger">
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>
            ))}
            <Button type="button" variant="ghost" onClick={() => setLines([...lines, blank()])}><Plus size={15} /> {t.addItem}</Button>
          </div>
          <p role="status" className={`border-t px-3 py-2 text-[13.5px] font-medium ${over ? "text-danger" : ""}`}>
            {t.total}: {inr(total)}{over && head ? ` · ${t.overBalance(inr(head.availablePaise))}` : ""}
          </p>
        </fieldset>
      </form>
    </Drawer>
  );
}
// The raiser's actions (submit, edit, delete a draft; cancel or edit a
// returned demand) and the directorate's archive.
export function CgfActions({ d }: { d: { id: string; version: number; status: string; canSubmit: boolean; canEdit: boolean; canDelete: boolean; canCancel: boolean; canArchive: boolean; hasSoc: boolean } }) {
  const router = useRouter();
  const { set } = useQueryState();
  const t = useT().cgf;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [twin, setTwin] = useState(false);
  const run = async (key: string, fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(key);
    setError("");
    setTwin(false);
    try {
      await fn();
      after?.();
      router.refresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (message === t.duplicate) setTwin(true);
      setError(message);
    } finally {
      setBusy("");
    }
  };
  const submit = (confirmDuplicate: boolean) => run("submit", () => api(`funds/cgf/${d.id}/submit`, "POST", { version: d.version, confirmDuplicate }));
  if (!d.canSubmit && !d.canEdit && !d.canDelete && !d.canCancel && !d.canArchive) return null;
  return (
    <div className="space-y-2">
      {error && <Alert>{error}</Alert>}
      {d.canSubmit && !d.hasSoc && <p className="text-[13px] text-muted">{t.socNeeded}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {d.canDelete && <Button variant="danger" busy={busy === "delete"} disabled={!!busy} onClick={() => run("delete", () => api(`funds/cgf/${d.id}`, "DELETE", { version: d.version }), () => set({ cgf: null }))}>{t.deleteDraft}</Button>}
        {d.canCancel && <Button variant="danger" busy={busy === "cancel"} disabled={!!busy} onClick={() => run("cancel", () => api(`funds/cgf/${d.id}/cancel`, "POST", { version: d.version }))}>{t.cancel}</Button>}
        {d.canArchive && <Button busy={busy === "archive"} disabled={!!busy} onClick={() => run("archive", () => api(`funds/cgf/${d.id}/archive`, "POST", { version: d.version }))}>{t.archive}</Button>}
        {d.canEdit && <ButtonLink query={{ editCgf: d.id }} variant={d.canSubmit ? "secondary" : "primary"}>{d.status === "RETURNED" ? t.editResend : t.edit}</ButtonLink>}
        {twin && <Button busy={busy === "submit"} disabled={!!busy} onClick={() => submit(true)}>{t.submitAnyway}</Button>}
        {d.canSubmit && <Button variant="primary" busy={busy === "submit"} disabled={!!busy || !d.hasSoc} onClick={() => submit(false)}>{t.submit}</Button>}
      </div>
    </div>
  );
}
