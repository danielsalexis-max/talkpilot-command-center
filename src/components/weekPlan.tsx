"use client"

import { useState } from "react"
import Link from "next/link"
import type { Route } from "next"
import type { Scorecard } from "@/lib/supabase"
import { useLocale } from "@/i18n/LocaleProvider"
import { InfoTip } from "@/components/InfoTip"
import {
    momentHref, practiceHref,
    type SkillPick, type LostObjection, type NoNextStep,
} from "@/lib/weekPlan"

/// Home's "What to do this week" (D-929, one list since D-1189). One card,
/// one ranked to-do list: a broken rule first, then one skill per rep, then
/// lost objections, then calls with no next step. Each row is one line of
/// what happened, one line of who and when, and the same two actions on the
/// right. The first rows show; the rest fold behind "Show all". Data is
/// computed in lib/weekPlan.ts.

export interface WeekPlanData {
    days: 7 | 30
    calls: number
    skills: SkillPick[]
    idleReps: string[]
    objections: LostObjection[]
    noNextStep: NoNextStep[]
    nextChecked: number
    breach: Scorecard | null
}

type Kind = "rule" | "skill" | "objection" | "next"
interface Row {
    key: string
    kind: Kind
    title: string
    meta: string
    href: string
    linkLabel: string
    practice: string | null
}

const SHOW = 5
const PILL: Record<Kind, string> = {
    rule: "bg-red-50 text-red-700",
    // Only a broken rule gets color; the rest stay quiet so the eye goes
    // to the one thing that is urgent.
    skill: "bg-[var(--color-line-soft)] text-[var(--color-text-secondary)]",
    objection: "bg-[var(--color-line-soft)] text-[var(--color-text-secondary)]",
    next: "bg-[var(--color-line-soft)] text-[var(--color-text-secondary)]",
}
const LINK = "inline-flex items-center gap-1 text-[12.5px] font-semibold text-[var(--color-accent-deep)] hover:underline underline-offset-2 whitespace-nowrap"
const BTN  = "inline-flex items-center h-8 px-3 rounded-lg text-[12.5px] font-semibold border border-[var(--color-border-strong)] text-[var(--color-text)] bg-[var(--color-surface)] hover:border-[var(--color-accent)] transition-colors whitespace-nowrap"

export function WeekPlan({ data, nameOf }: { data: WeekPlanData; nameOf: (userId: string) => string }) {
    const { t, intl } = useLocale()
    const W = t.home.week
    const [all, setAll] = useState(false)
    const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString(intl, { month: "short", day: "numeric" }) : ""
    const callName = (c: Scorecard) => c.session_title || (c.started_at ? new Date(c.started_at).toLocaleString(intl, { dateStyle: "medium", timeStyle: "short" }) : t.common.scoredCall)
    const dot = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ")

    const rows: Row[] = []
    const rule = data.breach && (data.breach.guardrail_breaches ?? [])[0]
    if (data.breach && rule) {
        rows.push({
            key: `rule-${data.breach.id}`, kind: "rule", title: rule.rule,
            meta: dot(nameOf(data.breach.user_id), callName(data.breach), day(data.breach.started_at)),
            href: momentHref(data.breach.id, null), linkLabel: W.reviewCall, practice: null,
        })
    }
    for (const s of data.skills) {
        if (!s.card || !s.headline) continue
        rows.push({
            key: `skill-${s.userId}`, kind: "skill", title: s.headline,
            meta: dot(nameOf(s.userId), callName(s.card), day(s.card.started_at)),
            href: momentHref(s.card.id, s.moment), linkLabel: s.moment ? W.seeMoment : W.openCall,
            practice: practiceHref({ assignee: s.userId, note: s.headline, from: s.card.id }),
        })
    }
    for (const o of data.objections.slice(0, 5)) {
        // One rep lost it every time: the practice is theirs.
        const onlyRep = o.reps.size === 1 ? Array.from(o.reps)[0] : null
        rows.push({
            key: `obj-${o.key}`, kind: "objection", title: `“${o.text}”`,
            meta: dot(W.objLost(o.lost, o.raised), onlyRep ? nameOf(onlyRep) : null, o.fromLibrary ? W.objLibrary : null),
            href: momentHref(o.latest.scorecardId, o.latest.ts), linkLabel: W.seeLatest,
            practice: practiceHref({ assignee: onlyRep, note: W.objPracticeNote(o.text), from: o.latest.scorecardId }),
        })
    }
    for (const n of data.noNextStep.slice(0, 6)) {
        rows.push({
            key: `next-${n.card.id}`, kind: "next", title: callName(n.card),
            meta: dot(nameOf(n.card.user_id), day(n.card.started_at), n.missed.length > 0 ? W.nextMissing(n.missed.slice(0, 2).join(", ")) : W.nextStage(n.stageName)),
            href: momentHref(n.card.id, n.moment), linkLabel: n.moment === "end" ? W.seeEnding : W.seeMoment,
            practice: practiceHref({ assignee: n.card.user_id, note: W.nextPracticeNote, from: n.card.id }),
        })
    }
    const shown = all ? rows : rows.slice(0, SHOW)

    return (
        <section aria-labelledby="week-title" className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] shadow-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 pt-4 pb-3 border-b border-[var(--color-line-soft)]">
                <h2 id="week-title" className="font-display text-[17px] font-bold text-[var(--color-text)] inline-flex items-center gap-1.5">
                    {W.title}
                    <InfoTip label={W.title}>{W.howItWorks}</InfoTip>
                </h2>
                <p className="text-xs text-[var(--color-muted)]">{data.days === 7 ? W.basis7(data.calls) : W.basis30(data.calls)}</p>
            </div>

            {rows.length === 0 ? (
                <p className="px-5 py-4 text-[13px] text-[var(--color-text-secondary)]">{W.allClear}</p>
            ) : (
                <ul className="divide-y divide-[var(--color-line-soft)]">
                    {shown.map(r => (
                        <li key={r.key} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center gap-x-4 gap-y-2">
                            <span className={`self-start sm:self-center shrink-0 sm:w-[132px] text-center text-[11px] font-semibold rounded-full px-2.5 py-1 ${PILL[r.kind]}`}>
                                {W.kinds[r.kind]}
                            </span>
                            <div className="min-w-0 flex-1">
                                <Link href={r.href as Route} title={r.title}
                                    className="text-[13.5px] font-semibold text-[var(--color-text)] leading-snug line-clamp-2 sm:line-clamp-1 hover:text-[var(--color-accent-deep)]">
                                    {r.title}
                                </Link>
                                <p className="text-xs text-[var(--color-muted)] mt-0.5 truncate" title={r.meta}>{r.meta}</p>
                            </div>
                            {/* Fixed columns so every row's actions line up. */}
                            <div className="flex items-center gap-3 shrink-0">
                                <span className="sm:w-[150px] sm:flex sm:justify-end">
                                    <Link href={r.href as Route} className={LINK}>
                                        {r.linkLabel}
                                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
                                    </Link>
                                </span>
                                <span className="sm:w-[136px] sm:flex sm:justify-end">
                                    {r.practice && <Link href={r.practice as Route} className={BTN}>{W.assignPractice}</Link>}
                                </span>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {(rows.length > SHOW || data.idleReps.length > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2.5 border-t border-[var(--color-line-soft)]">
                    {rows.length > SHOW ? (
                        <button type="button" onClick={() => setAll(v => !v)}
                            className="text-[12.5px] font-semibold text-[var(--color-accent-deep)] hover:underline underline-offset-2 min-h-8">
                            {all ? W.showLess : W.showAll(rows.length)}
                        </button>
                    ) : <span />}
                    {data.idleReps.length > 0 && (
                        <p className="text-xs text-[var(--color-muted)]" title={data.idleReps.join(", ")}>
                            {W.idleReps(data.idleReps.length)}
                        </p>
                    )}
                </div>
            )}
        </section>
    )
}
