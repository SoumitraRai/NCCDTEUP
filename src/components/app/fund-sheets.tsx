import type { getDemand } from "@/modules/funds/demands";
import type { headLedger } from "@/modules/funds/ledger";
import { stageOf } from "@/modules/approvals/engine";
import { RouteFull, fundStations } from "./route";
import { day, inr, time } from "./format";
import { dict } from "./i18n";
import { Drawer } from "./ui";
import { BudgetStatus } from "./budget-sheet";
import { BudgetDecision } from "./budget-actions";
import { AttachmentLink, EvidenceUpload } from "./bill-actions";
import { DemandRaiserActions, MoveFunds } from "./fund-forms";
type Demand = Awaited<ReturnType<typeof getDemand>>;
const rupees = (p: string) => (BigInt(p) % 100n ? (Number(p) / 100).toFixed(2) : String(BigInt(p) / 100n));
// One demand: facts, items, documents, the chain, and the actions the
// viewer holds (decide with a sanction amount; cancel or edit as raiser).
export function DemandSheet({ demand: d, locale }: { demand: Demand; locale: string }) {
  const T = dict(locale);
  const t = T.funds;
  const step = d.status === "PENDING" ? stageOf("PUBLIC_FUND", d.stageIndex) : null;
  return (
    <Drawer title={d.purpose.length > 60 ? `${d.purpose.slice(0, 57)}…` : d.purpose} closeKeys={["open"]}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <BudgetStatus status={d.status} locale={locale} />
          {d.rounds.length > 1 && <span className="text-xs text-muted">{t.rounds(d.rounds.length)}</span>}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
          {[
            [t.head, `${d.head.code}, ${d.head.name}`],
            [t.available, inr(d.available)],
            [t.demanded, inr(d.demandedPaise)],
            [t.sanctioned, d.sanctionedPaise ? inr(d.sanctionedPaise) : "–"],
            [t.cfa, t.cfas[d.cfa] ?? d.cfa],
            [t.from, d.formation],
            [t.raisedBy, `${d.raisedBy}, ${day(d.createdAt, locale)}`],
            ...(d.sanctioningHq ? [[t.hq, d.sanctioningHq]] : []),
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
        <section aria-labelledby="items" className="overflow-x-auto rounded-lg border">
          <h3 id="items" className="border-b bg-surface-2 px-4 py-2 text-[13.5px] font-semibold">{t.items}</h3>
          <table className="w-full min-w-[440px] text-[13.5px]">
            <thead className="text-[12.5px] text-muted">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">{t.particulars}</th>
                <th className="px-3 py-1.5 text-left font-medium">{t.accountingUnit}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t.quantity}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t.rate}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t.lineAmount}</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l, i) => (
                <tr key={i} className="border-t">
                  <td className="px-3 py-1.5">{l.particulars}</td>
                  <td className="px-3 py-1.5">{l.accountingUnit}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{l.quantity}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{rupees(l.ratePaise)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{inr(l.amountPaise)}</td>
                </tr>
              ))}
              <tr className="border-t bg-surface-2/60 font-medium">
                <td className="px-3 py-1.5" colSpan={4}>{t.total}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{inr(d.demandedPaise)}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section className="space-y-2">
          <h3 className="text-[13px] text-muted">{t.documents}</h3>
          {d.files.length ? d.files.map((f, i) => <AttachmentLink key={f.id} id={f.id} status={f.status} label={`${t.documents} ${i + 1}`} />) : <p className="text-[13.5px] text-muted">{t.noDocuments}</p>}
          {d.canUpload && <EvidenceUpload resourceId={d.id} institutionId="" resourceType="fund" purpose="DOCUMENT" label={t.upload} />}
        </section>
        <div className="rounded-lg bg-surface-2/70 px-2 py-3">
          <RouteFull stations={fundStations(d, d.route)} locale={locale} />
        </div>
        {d.canDecide && step && <BudgetDecision path={`funds/demands/${d.id}/decision`} version={d.version} kind={step.kind} demandedRupees={rupees(d.demandedPaise)} />}
        {d.canCancel && <DemandRaiserActions id={d.id} version={d.version} canEdit={d.canEdit} />}
        <p className="text-xs text-muted">{t.chain}</p>
      </div>
    </Drawer>
  );
}
// A code head's balance and ledger for the year; keepers allot or withdraw.
export function LedgerSheet({ data, locale }: { data: Awaited<ReturnType<typeof headLedger>>; locale: string }) {
  const t = dict(locale).funds;
  const sign: Record<string, string> = { ALLOT: "+", RELEASE: "+", WITHDRAW: "−", COMMIT: "−", SANCTION: "−" };
  return (
    <Drawer title={t.ledgerTitle(`${data.head.code}, ${data.head.name}`)} closeKeys={["head"]}>
      <div className="space-y-6">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {([[t.allotted, data.balance.allotted], [t.withdrawn, data.balance.withdrawn], [t.committed, data.balance.committed], [t.sanctioned, data.balance.sanctioned], [t.available, data.balance.available]] as const).map(([k, v]) => (
            <div key={k} className="rounded-lg border px-3 py-2">
              <dt className="text-[13px] text-muted">{k}</dt>
              <dd className={`font-semibold tabular-nums ${k === t.available ? "text-primary" : ""}`}>{inr(v)}</dd>
            </div>
          ))}
        </dl>
        {data.head.canKeep && <MoveFunds id={data.head.id} year={data.year} />}
        {data.entries.length === 0 ? (
          <p className="text-[13.5px] text-muted">{t.noEntries}</p>
        ) : (
          <ol className="divide-y rounded-lg border">
            {data.entries.map((e) => (
              <li key={e.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13.5px]">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t.kinds[e.kind]}</p>
                  <p className="text-xs text-muted">{e.by}, {day(e.at, locale)} {time(e.at)}{e.demand ? ` · ${e.demand}` : ""}</p>
                  {e.note && <p className="text-[13px] text-muted">{e.note}</p>}
                </div>
                <span className={`shrink-0 font-medium tabular-nums ${sign[e.kind] === "+" ? "text-success" : ""}`}>{sign[e.kind]}{inr(e.amountPaise)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Drawer>
  );
}
