import type { getCgf } from "@/modules/funds/cgf";
import { stageOf } from "@/modules/approvals/engine";
import { RouteFull, cgfStations } from "./route";
import { day, inr } from "./format";
import { dict } from "./i18n";
import { Drawer } from "./ui";
import { BudgetStatus } from "./budget-sheet";
import { BudgetDecision } from "./budget-actions";
import { AttachmentLink, EvidenceUpload } from "./bill-actions";
import { CgfActions } from "./cgf-forms";
type Demand = Awaited<ReturnType<typeof getCgf>>;
const rupees = (p: string) => (BigInt(p) % 100n ? (Number(p) / 100).toFixed(2) : String(BigInt(p) / 100n));
// One CGF demand: the event, items, documents by kind, the chain, and the
// actions the viewer holds.
export function CgfSheet({ demand: d, locale }: { demand: Demand; locale: string }) {
  const T = dict(locale);
  const t = T.cgf;
  const step = d.status === "PENDING" ? stageOf("CGF", d.stageIndex) : null;
  const dates = d.start === d.end ? day(d.start, locale) : `${day(d.start, locale)} – ${day(d.end, locale)}`;
  const uploads = [
    [d.canUpload.soc, "SOC", t.uploadSoc],
    [d.canUpload.cdrR, "CDR_R", t.uploadCdrR],
    [d.canUpload.noting, "NOTING", t.uploadNoting],
  ] as const;
  return (
    <Drawer title={d.event.length > 60 ? `${d.event.slice(0, 57)}…` : d.event} closeKeys={["cgf"]}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <BudgetStatus status={d.status} locale={locale} />
          {d.archived && <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-muted">{t.archived}</span>}
          {d.rounds.length > 1 && <span className="text-xs text-muted">{t.rounds(d.rounds.length)}</span>}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
          {[
            [t.unit, `${d.unit}, ${d.group}`],
            [t.raisedBy, `${d.raisedBy}, ${day(d.createdAt, locale)}`],
            [t.dates, dates],
            [t.cadets, String(d.cadets)],
            [t.head, `${d.head.code}, ${d.head.name}`],
            [t.available, inr(d.available)],
            [t.demanded, inr(d.demandedPaise)],
            [t.sanctioned, d.sanctionedPaise ? inr(d.sanctionedPaise) : "–"],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-[13px] text-muted">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
          <div className="col-span-2">
            <dt className="text-[13px] text-muted">{t.purpose}</dt>
            <dd className="font-medium whitespace-pre-line">{d.purpose}</dd>
          </div>
        </dl>
        <section aria-labelledby="cgf-items" className="overflow-x-auto rounded-lg border">
          <h3 id="cgf-items" className="border-b bg-surface-2 px-4 py-2 text-[13.5px] font-semibold">{t.items}</h3>
          <table className="w-full min-w-[480px] text-[13.5px]">
            <thead className="text-[12.5px] text-muted">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">{t.category}</th>
                <th className="px-3 py-1.5 text-left font-medium">{t.item}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t.quantity}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t.amount}</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l, i) => (
                <tr key={i} className="border-t align-top">
                  <td className="px-3 py-1.5">{l.category}</td>
                  <td className="px-3 py-1.5">{l.item}{l.justification && <p className="text-xs text-muted">{l.justification}</p>}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{l.quantity}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{rupees(l.amountPaise)}</td>
                </tr>
              ))}
              <tr className="border-t bg-surface-2/60 font-medium">
                <td className="px-3 py-1.5" colSpan={3}>{t.total}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{inr(d.demandedPaise)}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section className="space-y-2">
          <h3 className="text-[13px] text-muted">{t.documents}</h3>
          {d.files.length ? (
            d.files.map((f) => {
              const n = d.files.filter((g) => g.purpose === f.purpose).indexOf(f);
              const label = t.purposes[f.purpose] ?? f.purpose;
              return <AttachmentLink key={f.id} id={f.id} status={f.status} label={n ? `${label} ${n + 1}` : label} />;
            })
          ) : (
            <p className="text-[13.5px] text-muted">{t.noDocuments}</p>
          )}
          {uploads.map(([may, purpose, label]) => may && <EvidenceUpload key={purpose} resourceId={d.id} institutionId="" resourceType="cgf" purpose={purpose} label={label} />)}
        </section>
        {d.status !== "DRAFT" && (
          <div className="rounded-lg bg-surface-2/70 px-2 py-3">
            <RouteFull stations={cgfStations(d, d.route)} locale={locale} />
          </div>
        )}
        {d.canDecide && step && <BudgetDecision path={`funds/cgf/${d.id}/decision`} version={d.version} kind={step.kind} demandedRupees={rupees(d.demandedPaise)} />}
        <CgfActions d={{ id: d.id, version: d.version, status: d.status, canSubmit: d.canSubmit, canEdit: d.canEdit, canDelete: d.canDelete, canCancel: d.canCancel, canArchive: d.canArchive, hasSoc: d.files.some((f) => f.purpose === "SOC") }} />
        <p className="text-xs text-muted">{d.status === "DRAFT" ? t.draftHint : t.chain}</p>
      </div>
    </Drawer>
  );
}
