import Link from "next/link";
import { Plus } from "lucide-react";
import { getLocale } from "@/lib/localization/messages";
import { DEMAND_QUEUES, demandOptions, getDemand, listDemands, type DemandQueue } from "@/modules/funds/demands";
import { headLedger, listCodeHeads } from "@/modules/funds/ledger";
import { currentActor } from "@/components/app/session";
import { dict } from "@/components/app/i18n";
import { ago, day, inr } from "@/components/app/format";
import { RouteStrip, cgfStations, fundStations } from "@/components/app/route";
import { ButtonLink, ListControls } from "@/components/app/ui";
import { BudgetStatus } from "@/components/app/budget-sheet";
import { DemandSheet, LedgerSheet } from "@/components/app/fund-sheets";
import { DemandForm, HeadForm } from "@/components/app/fund-forms";
import { CGF_QUEUES, cgfOptions, getCgf, listCgf, type CgfQueue } from "@/modules/funds/cgf";
import { CgfSheet } from "@/components/app/cgf-sheet";
import { CgfForm } from "@/components/app/cgf-forms";
const VIEWS = ["demands", "cgf", "heads"] as const;
export async function generateMetadata({ params }: PageProps<"/[locale]/dashboard/funds">) {
  return { title: dict((await params).locale).funds.title };
}
export default async function Funds({ params, searchParams }: PageProps<"/[locale]/dashboard/funds">) {
  const locale = getLocale((await params).locale);
  const sp = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const actor = await currentActor(locale);
  const T = dict(locale);
  const t = T.funds;
  const view = VIEWS.find((v) => v === sp.view) ?? "demands";
  const queue: DemandQueue = DEMAND_QUEUES.find((q) => q === sp.queue) ?? "pending";
  const cgfQueue: CgfQueue = CGF_QUEUES.find((q) => q === sp.queue) ?? "pending";
  const [list, heads, options, cgf, cgfOpts] = await Promise.all([
    listDemands(actor, { year: sp.year, q: sp.q, queue }),
    listCodeHeads(actor, sp.year),
    demandOptions(actor),
    view === "cgf" ? listCgf(actor, { year: sp.year, q: sp.q, queue: cgfQueue }) : null,
    cgfOptions(actor),
  ]);
  const [open, ledger, cgfOpen] = await Promise.all([
    sp.open ? getDemand(actor, sp.open).catch(() => null) : null,
    sp.head ? headLedger(actor, sp.head, sp.year).catch(() => null) : null,
    sp.cgf ? getCgf(actor, sp.cgf).catch(() => null) : null,
  ]);
  const C = T.cgf;
  const href = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => !!e[1]));
    for (const [k, v] of Object.entries(updates)) if (v) next.set(k, v); else next.delete(k);
    return `?${next}`;
  };
  const tiles: [string, string, DemandQueue | null][] = [
    [t.queues.pending, String(list.counts.pending), "pending"],
    [t.queues.process, String(list.counts.process), "process"],
    [t.queues.disposed, String(list.counts.disposed), "disposed"],
    [t.sanctionedYear, inr(list.sanctionedPaise), null],
  ];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
          <p className="mt-1 text-muted">{t.intro(list.year)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {view === "heads" && heads.canKeep && (
            <ButtonLink query={{ newHead: "1", head: null }} variant="secondary"><Plus size={16} /> {t.addHead}</ButtonLink>
          )}
          {view === "cgf"
            ? cgfOpts.canRaise && <ButtonLink query={{ newCgf: "1", cgf: null, editCgf: null }} variant="primary"><Plus size={16} /> {C.raise}</ButtonLink>
            : options.canRaise && <ButtonLink query={{ new: "1", open: null, edit: null }} variant="primary"><Plus size={16} /> {t.raise}</ButtonLink>}
        </div>
      </div>
      <nav aria-label={t.title} className="inline-flex rounded-md border bg-surface-2 p-0.5">
        {VIEWS.map((v) => (
          <Link key={v} href={href({ view: v === "demands" ? null : v, open: null, head: null, cgf: null, queue: null })} scroll={false} aria-current={v === view ? "page" : undefined}
            className={`rounded px-3 py-1.5 text-[13px] font-medium ${v === view ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}>
            {t.views[v]}
          </Link>
        ))}
      </nav>
      {view === "cgf" && cgf ? (
        <>
          <p className="text-[13.5px] text-muted">{C.intro}</p>
          <ul className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {[...Object.entries(cgf.tiles).map(([k, v]) => [C.tiles[k], String(v)]), [C.sanctionedYear, inr(cgf.sanctionedPaise)]].map(([label, v]) => (
              <li key={label} className="rounded-xl border bg-surface px-4 py-3">
                <p className="text-[13px] text-muted">{label}</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{v}</p>
              </li>
            ))}
          </ul>
          <nav aria-label={C.queues.pending} className="flex flex-wrap gap-1 border-b">
            {CGF_QUEUES.map((q) => (
              <Link key={q} href={href({ queue: q === "pending" ? null : q, cgf: null })} scroll={false} aria-current={q === cgfQueue ? "page" : undefined}
                className={`-mb-px border-b-2 px-3 py-2 text-[13.5px] font-medium ${q === cgfQueue ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink"}`}>
                {C.queues[q]} <span className="tabular-nums">({cgf.counts[q]})</span>
              </Link>
            ))}
          </nav>
          <ListControls placeholder={C.search} />
          {cgf.rows.length === 0 ? (
            <div className="rounded-xl border bg-surface px-6 py-14 text-center">
              <p className="font-medium">{C.none}</p>
              <p className="mt-1 text-muted">{C.noneHint}</p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border bg-surface">
              <ul className="divide-y md:hidden">
                {cgf.rows.map((r) => (
                  <li key={r.id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <Link href={href({ cgf: r.id })} scroll={false} className="font-medium hover:text-primary">{r.event}</Link>
                      <BudgetStatus status={r.status} locale={locale} />
                    </div>
                    <p className="text-[13px] text-muted">{r.unit} · {day(r.start, locale)}</p>
                    <p className="text-[13px] tabular-nums">{C.demanded} {inr(r.demandedPaise)}{r.sanctionedPaise ? ` · ${C.sanctioned} ${inr(r.sanctionedPaise)}` : ""}</p>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[980px] text-left">
                  <thead className="bg-surface-2 text-[13px] text-muted">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">{C.event}</th>
                      <th className="px-5 py-2.5 font-medium">{C.unit}</th>
                      <th className="px-5 py-2.5 font-medium">{C.dates}</th>
                      <th className="px-5 py-2.5 text-right font-medium">{C.demanded}</th>
                      <th className="px-5 py-2.5 text-right font-medium">{C.sanctioned}</th>
                      <th className="px-5 py-2.5 font-medium">{t.route}</th>
                      <th className="px-5 py-2.5 font-medium">{T.common.status}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cgf.rows.map((r) => (
                      <tr key={r.id} className="border-t">
                        <td className="max-w-[300px] px-5 py-3">
                          <Link href={href({ cgf: r.id })} scroll={false} className="block truncate font-medium hover:text-primary" title={r.event}>{r.event}</Link>
                          <p className="text-[13px] text-muted">{r.cadets} {C.cadets.toLowerCase()} · {r.head.code}</p>
                        </td>
                        <td className="px-5 py-3">{r.unit}<p className="text-[13px] text-muted">{r.raisedBy}</p></td>
                        <td className="px-5 py-3 text-[13.5px] whitespace-nowrap">{day(r.start, locale)}{r.end !== r.start && <p className="text-muted">{day(r.end, locale)}</p>}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{inr(r.demandedPaise)}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{r.sanctionedPaise ? inr(r.sanctionedPaise) : "–"}</td>
                        <td className="px-5 py-3">{r.status !== "DRAFT" && <RouteStrip stations={cgfStations(r)} locale={locale} />}</td>
                        <td className="px-5 py-3">
                          <BudgetStatus status={r.status} locale={locale} />
                          {(r.status === "PENDING" || r.status === "RETURNED") && <p className="mt-1 text-xs text-muted">{T.approvals.waiting(ago(r.waitingSince, locale))}</p>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : view === "demands" ? (
        <>
          <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map(([label, v, q]) => (
              <li key={label}>
                {q ? (
                  <Link href={href({ queue: q === "pending" ? null : q, open: null })} scroll={false} aria-current={q === queue ? "true" : undefined}
                    className={`block rounded-xl border px-4 py-3 ${q === queue ? "border-primary bg-primary-soft ring-1 ring-primary" : "bg-surface hover:bg-surface-2/70"}`}>
                    <p className={`text-[13px] ${q === queue ? "font-medium text-primary" : "text-muted"}`}>{label}</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums">{v}</p>
                  </Link>
                ) : (
                  <div className="rounded-xl border bg-surface px-4 py-3">
                    <p className="text-[13px] text-muted">{label}</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums">{v}</p>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <ListControls placeholder={t.search} />
          {list.rows.length === 0 ? (
            <div className="rounded-xl border bg-surface px-6 py-14 text-center">
              <p className="font-medium">{t.none}</p>
              <p className="mt-1 text-muted">{t.noneHint}</p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border bg-surface">
              <ul className="divide-y md:hidden">
                {list.rows.map((r) => (
                  <li key={r.id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <Link href={href({ open: r.id })} scroll={false} className="font-medium hover:text-primary">{r.purpose}</Link>
                      <BudgetStatus status={r.status} locale={locale} />
                    </div>
                    <p className="text-[13px] text-muted">{r.head.code} · {r.formation}</p>
                    <p className="text-[13px] tabular-nums">{t.demanded} {inr(r.demandedPaise)}{r.sanctionedPaise ? ` · ${t.sanctioned} ${inr(r.sanctionedPaise)}` : ""}</p>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[980px] text-left">
                  <thead className="bg-surface-2 text-[13px] text-muted">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">{t.demand}</th>
                      <th className="px-5 py-2.5 font-medium">{t.from}</th>
                      <th className="px-5 py-2.5 text-right font-medium">{t.demanded}</th>
                      <th className="px-5 py-2.5 text-right font-medium">{t.sanctioned}</th>
                      <th className="px-5 py-2.5 font-medium">{t.route}</th>
                      <th className="px-5 py-2.5 font-medium">{T.common.status}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.rows.map((r) => (
                      <tr key={r.id} className="border-t">
                        <td className="max-w-[320px] px-5 py-3">
                          <Link href={href({ open: r.id })} scroll={false} className="block truncate font-medium hover:text-primary" title={r.purpose}>{r.purpose}</Link>
                          <p className="text-[13px] text-muted">{r.head.code}, {r.head.name}</p>
                        </td>
                        <td className="px-5 py-3">{r.formation}<p className="text-[13px] text-muted">{r.raisedBy}</p></td>
                        <td className="px-5 py-3 text-right tabular-nums">{inr(r.demandedPaise)}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{r.sanctionedPaise ? inr(r.sanctionedPaise) : "–"}</td>
                        <td className="px-5 py-3"><RouteStrip stations={fundStations(r)} locale={locale} /></td>
                        <td className="px-5 py-3">
                          <BudgetStatus status={r.status} locale={locale} />
                          <p className="mt-1 text-xs text-muted">{T.approvals.waiting(ago(r.waitingSince, locale))}</p>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-[13.5px] text-muted">{t.headsIntro}</p>
          {heads.heads.length === 0 ? (
            <div className="rounded-xl border bg-surface px-6 py-14 text-center">
              <p className="font-medium">{t.noHeads}</p>
              <p className="mt-1 text-muted">{t.noHeadsHint}</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border bg-surface">
              <table className="w-full min-w-[880px] text-left">
                <thead className="bg-surface-2 text-[13px] text-muted">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">{t.head}</th>
                    <th className="px-5 py-2.5 text-right font-medium">{t.allotted}</th>
                    <th className="px-5 py-2.5 text-right font-medium">{t.withdrawn}</th>
                    <th className="px-5 py-2.5 text-right font-medium">{t.committed}</th>
                    <th className="px-5 py-2.5 text-right font-medium">{t.sanctioned}</th>
                    <th className="px-5 py-2.5 text-right font-medium">{t.available}</th>
                    <th className="px-5 py-2.5"><span className="sr-only">{t.ledger}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {heads.heads.map((h) => (
                    <tr key={h.id} className="border-t">
                      <td className="px-5 py-3"><p className="font-medium">{h.code}{h.kind === "CGF" && <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-muted">CGF</span>}</p><p className="text-[13px] text-muted">{h.name}</p></td>
                      <td className="px-5 py-3 text-right tabular-nums">{inr(h.allotted)}</td>
                      <td className="px-5 py-3 text-right tabular-nums">{inr(h.withdrawn)}</td>
                      <td className="px-5 py-3 text-right tabular-nums">{inr(h.committed)}</td>
                      <td className="px-5 py-3 text-right tabular-nums">{inr(h.sanctioned)}</td>
                      <td className="px-5 py-3 text-right font-semibold text-primary tabular-nums">{inr(h.available)}</td>
                      <td className="px-5 py-3 text-right">
                        <ButtonLink query={{ head: h.id }} variant="ghost">{t.ledger}<span className="sr-only">, {h.code}</span></ButtonLink>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {sp.new && options.canRaise && <DemandForm options={options} />}
      {sp.newHead && heads.canKeep && <HeadForm />}
      {sp.newCgf && cgfOpts.canRaise && <CgfForm options={cgfOpts} />}
      {cgfOpen && sp.editCgf && cgfOpen.canEdit ? (
        <CgfForm key={cgfOpen.id} options={cgfOpts} edit={{ id: cgfOpen.id, version: cgfOpen.version, status: cgfOpen.status, headId: cgfOpen.head.id, event: cgfOpen.event, cadets: cgfOpen.cadets, start: cgfOpen.start, end: cgfOpen.end, purpose: cgfOpen.purpose, lines: cgfOpen.lines }} />
      ) : (
        cgfOpen && <CgfSheet demand={cgfOpen} locale={locale} />
      )}
      {ledger && <LedgerSheet data={ledger} locale={locale} />}
      {open && sp.edit && open.canEdit ? (
        <DemandForm key={open.id} options={options} edit={{ id: open.id, version: open.version, headId: open.head.id, cfa: open.cfa, purpose: open.purpose, sanctioningHq: open.sanctioningHq, lines: open.lines }} />
      ) : (
        open && <DemandSheet demand={open} locale={locale} />
      )}
    </div>
  );
}
