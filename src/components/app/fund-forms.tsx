"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { demandOptions } from "@/modules/funds/demands";
import { Alert, Button, ButtonLink, Drawer, Field, api, inputClass, useQueryState } from "./ui";
import { inr } from "./format";
import { useT } from "./i18n-client";
type Options = Awaited<ReturnType<typeof demandOptions>>;
type Line = { particulars: string; accountingUnit: string; quantity: string; rate: string };
export type DemandEdit = { id: string; version: number; headId: string; cfa: string; purpose: string; sanctioningHq: string; lines: { particulars: string; accountingUnit: string; quantity: number; ratePaise: string }[] };
const blank = (): Line => ({ particulars: "", accountingUnit: "Nos", quantity: "", rate: "" });
const amount = (l: Line) => (/^\d+$/.test(l.quantity) && /^\d+$/.test(l.rate) ? BigInt(l.quantity) * BigInt(l.rate) * 100n : 0n);
// Raise a public fund demand, or edit a returned one and send it again.
// Each opening of the form has one submission key, so a double click or a
// retry cannot file twice; a look-alike open demand must be confirmed.
export function DemandForm({ options, edit }: { options: Options; edit?: DemandEdit }) {
  const router = useRouter();
  const { set } = useQueryState();
  const t = useT().funds;
  const [key] = useState(() => crypto.randomUUID());
  const [formation, setFormation] = useState(options.formations.length === 1 ? `${options.formations[0].level}:${options.formations[0].id}` : "");
  const [headId, setHeadId] = useState(edit?.headId ?? (options.heads.length === 1 ? options.heads[0].id : ""));
  const [cfa, setCfa] = useState(edit?.cfa ?? "");
  const [purpose, setPurpose] = useState(edit?.purpose ?? "");
  const [hq, setHq] = useState(edit?.sanctioningHq ?? "");
  const [lines, setLines] = useState<Line[]>(edit ? edit.lines.map((l) => ({ particulars: l.particulars, accountingUnit: l.accountingUnit, quantity: String(l.quantity), rate: String(BigInt(l.ratePaise) / 100n) })) : [blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [twin, setTwin] = useState(false);
  const head = options.heads.find((h) => h.id === headId);
  const total = lines.reduce((n, l) => n + amount(l), 0n);
  const over = !!head && !edit && total > BigInt(head.availablePaise);
  const line = (i: number, patch: Partial<Line>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const save = async (confirmDuplicate = false) => {
    setBusy(true);
    setError("");
    setTwin(false);
    const body = { cfa, purpose, sanctioningHq: hq, lines: lines.map((l) => ({ ...l })) };
    try {
      if (edit) {
        await api(`funds/demands/${edit.id}`, "PATCH", { ...body, version: edit.version });
        set({ edit: null });
      } else {
        const [level, id] = formation.split(":");
        const made = await api<{ id: string }>("funds/demands", "POST", { ...body, codeHeadId: headId, formation: { level, id }, idempotencyKey: key, confirmDuplicate });
        set({ new: null, open: made.id });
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
      title={edit ? t.editTitle : t.formTitle}
      closeKeys={edit ? ["edit"] : ["new"]}
      footer={
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted">{t.chain}</p>
          <div className="flex shrink-0 gap-2">
            {twin && <Button variant="secondary" busy={busy} onClick={() => save(true)}>{t.submitAnyway}</Button>}
            <Button variant="primary" busy={busy} onClick={() => save()}>{edit ? t.resubmit : t.submit}</Button>
          </div>
        </div>
      }
    >
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {error && <Alert>{error}</Alert>}
        {!edit && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t.raisingFor}>
              <select className={inputClass} value={formation} onChange={(e) => setFormation(e.target.value)}>
                {options.formations.length !== 1 && <option value="">{t.choose}</option>}
                {options.formations.map((f) => <option key={`${f.level}:${f.id}`} value={`${f.level}:${f.id}`}>{f.name}</option>)}
              </select>
            </Field>
            <Field label={t.head} hint={head ? t.availableNow(inr(head.availablePaise)) : undefined}>
              <select className={inputClass} value={headId} onChange={(e) => setHeadId(e.target.value)}>
                {options.heads.length !== 1 && <option value="">{t.choose}</option>}
                {options.heads.map((h) => <option key={h.id} value={h.id}>{h.code}, {h.name}</option>)}
              </select>
            </Field>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t.cfa}>
            <select className={inputClass} value={cfa} onChange={(e) => setCfa(e.target.value)}>
              <option value="">{t.choose}</option>
              {options.cfas.map((c) => <option key={c} value={c}>{t.cfas[c]}</option>)}
            </select>
          </Field>
          <Field label={t.sanctioningHq}><input className={inputClass} value={hq} onChange={(e) => setHq(e.target.value)} maxLength={120} /></Field>
        </div>
        <Field label={t.purpose}>
          <textarea rows={2} className={`${inputClass} h-auto py-2`} value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={500} />
        </Field>
        <fieldset className="rounded-lg border">
          <legend className="ml-3 px-1 text-[13px] font-medium">{t.items}</legend>
          <div className="space-y-3 p-3">
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-md bg-surface-2/60 p-2 sm:grid-cols-[2fr_0.7fr_0.7fr_1fr_auto]">
                <Field label={`${t.particulars} ${i + 1}`} className="col-span-2 sm:col-span-1"><input className={inputClass} value={l.particulars} onChange={(e) => line(i, { particulars: e.target.value })} maxLength={200} /></Field>
                <Field label={t.accountingUnit}><input className={inputClass} value={l.accountingUnit} onChange={(e) => line(i, { accountingUnit: e.target.value })} maxLength={30} /></Field>
                <Field label={t.quantity}><input inputMode="numeric" className={`${inputClass} text-right`} value={l.quantity} onChange={(e) => line(i, { quantity: e.target.value.replace(/\D/g, "") })} /></Field>
                <Field label={t.rate}><input inputMode="numeric" className={`${inputClass} text-right`} value={l.rate} onChange={(e) => line(i, { rate: e.target.value.replace(/\D/g, "") })} /></Field>
                <div className="flex items-end justify-end gap-2 pb-1">
                  <span className="text-[13px] tabular-nums">{inr(amount(l))}</span>
                  {lines.length > 1 && (
                    <button type="button" aria-label={t.removeItem(i + 1)} onClick={() => setLines(lines.filter((_, k) => k !== i))} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface hover:text-danger">
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>
            ))}
            <Button type="button" variant="ghost" onClick={() => setLines([...lines, blank()])}><Plus size={15} /> {t.addItem}</Button>
          </div>
          <p role="status" className={`border-t px-3 py-2 text-[13.5px] ${over ? "font-medium text-danger" : "font-medium"}`}>
            {t.total}: {inr(total)}{over && head ? ` · ${t.overBalance(inr(head.availablePaise))}` : ""}
          </p>
        </fieldset>
      </form>
    </Drawer>
  );
}
// The raiser cancels a pending or returned demand, or edits a returned one.
export function DemandRaiserActions({ id, version, canEdit }: { id: string; version: number; canEdit: boolean }) {
  const router = useRouter();
  const t = useT().funds;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="space-y-2">
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="danger" busy={busy} onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await api(`funds/demands/${id}/cancel`, "POST", { version });
            router.refresh();
          } catch (e) {
            setError(e instanceof Error ? e.message : "");
          } finally {
            setBusy(false);
          }
        }}>{t.cancel}</Button>
        {canEdit && <ButtonLink query={{ edit: id }} variant="primary">{t.edit}</ButtonLink>}
      </div>
    </div>
  );
}
// A keeper adds a code head.
export function HeadForm() {
  const router = useRouter();
  const { set } = useQueryState();
  const t = useT().funds;
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState("PUBLIC");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api("funds/heads", "POST", { code, name, kind });
      set({ newHead: null });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer title={t.headTitle} closeKeys={["newHead"]} footer={<div className="flex items-center justify-between gap-3"><p className="text-xs text-muted">{t.keepers}</p><Button variant="primary" busy={busy} onClick={save}>{t.save}</Button></div>}>
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
          <Field label={t.headCode}><input className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} maxLength={30} /></Field>
          <Field label={t.headName}><input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        </div>
        <Field label={t.headKind}>
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
            {(["PUBLIC", "CGF"] as const).map((k) => <option key={k} value={k}>{t.headKinds[k]}</option>)}
          </select>
        </Field>
      </form>
    </Drawer>
  );
}
// A keeper allots money into a head or withdraws it, with a note.
export function MoveFunds({ id, year }: { id: string; year: string }) {
  const router = useRouter();
  const t = useT().funds;
  const [kind, setKind] = useState<"ALLOT" | "WITHDRAW">("ALLOT");
  const [amountText, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h3 className="text-[13px] font-semibold">{t.move}</h3>
      {error && <Alert>{error}</Alert>}
      <fieldset className="inline-flex rounded-md border bg-surface-2 p-0.5">
        <legend className="sr-only">{t.move}</legend>
        {(["ALLOT", "WITHDRAW"] as const).map((k) => (
          <label key={k} className={`cursor-pointer rounded px-3 py-1.5 text-[13px] font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary ${kind === k ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}>
            <input type="radio" name="move" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
            {k === "ALLOT" ? t.allot : t.withdraw}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
        <Field label={t.amount}><input inputMode="decimal" className={inputClass} value={amountText} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label={t.moveNote} hint={t.moveNoteHint}><input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      </div>
      <div className="flex justify-end">
        <Button variant="primary" busy={busy} onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await api(`funds/heads/${id}/entries`, "POST", { kind, amount: amountText, note, year });
            setAmount("");
            setNote("");
            router.refresh();
          } catch (e) {
            setError(e instanceof Error ? e.message : "");
          } finally {
            setBusy(false);
          }
        }}>{kind === "ALLOT" ? t.allot : t.withdraw}</Button>
      </div>
    </section>
  );
}
