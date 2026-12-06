"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { supabase, type Scorecard } from "@/lib/supabase"
import { ScoreRing } from "@/components/ScoreRing"
import { PageSkeleton } from "@/components/homeStates"
import { SearchBox } from "@/components/SearchBox"
import { useLocale } from "@/i18n/LocaleProvider"
import { loadFailedReasons, retryScoring, type FailedReason } from "@/lib/failedCalls"
import { InfoTip } from "@/components/InfoTip"
import { explainCopy } from "@/lib/explainCopy"

interface MemberInfo { user_id: string; email: string | null; full_name: string | null }

// "review" is the old /coaching page folded in (D-615): scored, not excluded,
// last 30 days, with a breach or adherence under 60 — the calls a manager
// should actually open. /coaching redirects here with ?filter=review.
// D-1170: "failed" is grading that gave up; those calls used to be filtered out.
type Filter = "all" | "review" | "breach" | "low" | "top" | "failed"
const FILTER_KEYS: Filter[] = ["all", "review", "breach", "low", "top", "failed"]

function needsReview(c: Scorecard): boolean {
    if (c.status !== "scored" || c.excluded_at) return false
    if (!c.started_at || new Date(c.started_at).getTime() < Date.now() - 30 * 86400e3) return false
    return (c.guardrail_breaches ?? []).length > 0 || (c.adherence_score != null && c.adherence_score < 60)
}

/// D-917: the short badge and tooltip for a call the pipeline chose not to
/// score. `t` is the active dictionary; both locales carry every key.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function excludedLabel(c: Scorecard, t: any): string {
    if (c.exclusion_reason === "too_short") return t.calls.excludedTooShort
    if (c.exclusion_reason === "no_rep_audio") return t.calls.incompleteAudio
    if (c.exclusion_reason === "on_hold") return t.calls.onHold
    if (c.exclusion_reason === "no_transcript") return t.calls.noTranscript
    // D-1155: left out by the workspace's own Settings › Scoring.
    if (c.exclusion_reason === "no_playbook") return t.calls.noPlaybook
    if (c.exclusion_reason === "out_of_scope") return (c.call_type && t.data.callTypes[c.call_type]) || t.calls.outOfScope
    if (c.status === "not_scored") {
        const type = c.call_type && t.data.callTypes[c.call_type]
        return type ?? t.calls.notEvaluated
    }
    return t.calls.excluded
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function excludedWhy(c: Scorecard, t: any): string | undefined {
    if (c.exclusion_reason === "too_short") return t.calls.excludedTooShortWhy
    if (c.exclusion_reason && t.calls.notEvaluatedWhy[c.exclusion_reason]) return t.calls.notEvaluatedWhy[c.exclusion_reason]
    return undefined
}

export default function CallsPage() {
    const router = useRouter()
    const { t, intl, locale } = useLocale()
    const xc = explainCopy(locale)
    const [cards, setCards]     = useState<Scorecard[]>([])
    const [members, setMembers] = useState<MemberInfo[]>([])
    const [loading, setLoading] = useState(true)
    const [query, setQuery]     = useState("")
    // Deep-linkable: /calls?filter=review is where the Home attention feed and
    // the old /coaching URL land. Read once at mount; no Suspense needed.
    const [filter, setFilter]   = useState<Filter>(() => {
        if (typeof window === "undefined") return "all"
        const f = new URLSearchParams(window.location.search).get("filter")
        return (FILTER_KEYS as string[]).includes(f ?? "") ? (f as Filter) : "all"
    })
    const [role, setRole]       = useState<string | null>(null)
    const [busy, setBusy]       = useState<string | null>(null)
    const [failedWhy, setFailedWhy] = useState<Record<string, FailedReason>>({})
    const [retried, setRetried] = useState<Record<string, "sent" | "error">>({})

    // Only an owner or manager may exclude. A rep excluding their own calls is
    // the delete problem wearing a different hat — the worst calls are exactly
    // the ones somebody would want gone, and exactly the ones coaching is for.
    const canExclude = role === "owner" || role === "admin" || role === "manager"

    async function toggleExcluded(card: Scorecard, excluded: boolean) {
        setBusy(card.id)
        const { error } = await supabase.rpc("set_scorecard_excluded", {
            p_scorecard: card.id, p_excluded: excluded, p_reason: null,
        })
        setBusy(null)
        if (!error) await load()
    }

    async function retry(card: Scorecard) {
        setBusy(card.id)
        const ok = await retryScoring(card.id)
        setBusy(null)
        setRetried(r => ({ ...r, [card.id]: ok ? "sent" : "error" }))
        // The list query has no `pending` rows, so a reload would drop the call
        // the manager just retried. Flip it here and say it was sent.
        if (ok) setCards(cs => cs.map(x => x.id === card.id ? { ...x, status: "pending" } : x))
    }

    useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

    async function load() {
        try {
            const { data: { user } } = await supabase.auth.getUser()
            if (!user) { router.replace("/login"); return }
            const { data: ctx } = await supabase.rpc("get_org_context")
            if (!ctx?.org_id) { setLoading(false); return }
            const [{ data: scorecards }, { data: mems }] = await Promise.all([
                // `too_short` rows are here on purpose (D-324). A rep whose real
                // call was auto-excluded needs to be able to see that it was,
                // and say so — an exclusion nobody can find is a deletion.
                // D-1170: `failed` too, for the same reason: a call grading gave
                // up on was invisible, so nobody knew to retry or ask why.
                supabase.from("session_scorecards").select("*")
                    .eq("org_id", ctx.org_id).in("status", ["scored", "too_short", "not_scored", "failed"])
                    .gte("started_at", new Date(Date.now() - 90 * 86400e3).toISOString())
                    .order("started_at", { ascending: false }).limit(300),
                supabase.rpc("get_org_members_with_email", { p_org: ctx.org_id }),
            ])
            setRole((ctx.member_role as string | null) ?? null)
            setCards((scorecards ?? []) as Scorecard[])
            setMembers((mems ?? []) as MemberInfo[])
            setFailedWhy(await loadFailedReasons((scorecards ?? []) as Scorecard[]))
        } finally {
            setLoading(false)
        }
    }

    const byUser = useMemo(() => new Map(members.map(m => [m.user_id, m])), [members])
    const label = (id: string) => byUser.get(id)?.full_name || byUser.get(id)?.email || t.common.rep

    const reviewCount = cards.filter(needsReview).length
    const failedCount = cards.filter(c => c.status === "failed").length

    const filtered = cards.filter(c => {
        if (filter === "review" && !needsReview(c)) return false
        if (filter === "breach" && (c.guardrail_breaches ?? []).length === 0) return false
        if (filter === "low" && !(c.adherence_score != null && c.adherence_score < 60)) return false
        if (filter === "top" && !(c.overall_score != null && c.overall_score >= 80)) return false
        if (filter === "failed" && c.status !== "failed") return false
        if (query) {
            const hay = `${c.session_title ?? ""} ${label(c.user_id)}`.toLowerCase()
            if (!hay.includes(query.toLowerCase())) return false
        }
        return true
    })

    if (loading) return <PageSkeleton rows={2} />

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold text-[var(--color-text)]">{t.calls.title}</h1>
                    <p className="text-sm text-[var(--color-text-secondary)] mt-1">
                        {t.calls.sub}
                    </p>
                </div>
                <SearchBox value={query} onChange={setQuery} placeholder={t.calls.searchPlaceholder} />
            </div>

            <div className="flex flex-wrap gap-2">
                {FILTER_KEYS.map(f => (
                    <button key={f} onClick={() => setFilter(f)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                            filter === f
                                ? "bg-[var(--color-accent-subtle)] border-[var(--color-accent-light)] text-[var(--color-accent-deep)] font-semibold"
                                : "bg-[var(--color-surface)] border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-muted)]"
                        }`}
                    >
                        {t.calls.filters[f]}
                        {f === "review" && reviewCount > 0 && (
                            <span className="ml-1.5 font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-red-50 text-red-700">{reviewCount}</span>
                        )}
                        {f === "failed" && failedCount > 0 && (
                            <span className="ml-1.5 font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700">{failedCount}</span>
                        )}
                    </button>
                ))}
            </div>

            {filter === "review" && (
                <p className="text-xs text-[var(--color-text-secondary)]">{t.calls.reviewExplainer}</p>
            )}

            <div className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] shadow-sm overflow-x-auto">
                <table className="w-full text-sm">
                    <thead>
                        <tr className="text-left text-[10.5px] uppercase tracking-wide text-[var(--color-muted)] border-b border-[var(--color-border)]">
                            <th className="px-4 py-3 font-semibold">{t.calls.colCall}</th>
                            <th className="px-3 py-3 font-semibold hidden sm:table-cell">{t.common.rep}</th>
                            <th className="px-3 py-3 font-semibold hidden md:table-cell">{t.calls.colDate}</th>
                            <th className="px-3 py-3 font-semibold hidden lg:table-cell">{t.calls.colLength}</th>
                            <th className="px-3 py-3 font-semibold hidden lg:table-cell">{t.calls.colTalk}</th>
                            <th className="px-3 py-3 font-semibold"><span className="inline-flex items-center gap-1">{t.common.overall}<InfoTip label={xc.about(t.common.overall)}>{xc.score.overall}</InfoTip></span></th>
                            <th className="px-3 py-3 font-semibold hidden sm:table-cell"><span className="inline-flex items-center gap-1">{t.common.adherence}<InfoTip label={xc.about(t.common.adherence)}>{xc.score.adherence}</InfoTip></span></th>
                            <th className="px-3 py-3 font-semibold"></th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-line-soft)]">
                        {filtered.length === 0 && (
                            <tr><td colSpan={8} className="px-4 py-10 text-center text-sm text-[var(--color-muted)]">
                                {cards.length === 0 ? (
                                    <>
                                        {t.calls.emptyNoCalls1}{" "}
                                        <Link href="/team?tab=members" className="text-[var(--color-accent-deep)] font-medium hover:underline">{t.calls.emptyCheckJoined}</Link>
                                    </>
                                ) : filter === "review" ? (
                                    <>
                                        {t.coaching.queueEmpty}{" "}
                                        <Link href="/playbook" className="text-[var(--color-accent-deep)] font-medium hover:underline">{t.coaching.tightenPlaybook}</Link>
                                    </>
                                ) : (
                                    t.calls.emptyNoMatch
                                )}
                            </td></tr>
                        )}
                        {filtered.map(c => (
                            <tr key={c.id} onClick={() => router.push(`/scorecard/${c.id}`)}
                                className={`cursor-pointer hover:bg-[var(--color-hover)] transition-colors ${c.excluded_at ? "opacity-55" : ""}`}>
                                <td className="px-4 py-3">
                                    <span className="font-medium text-[var(--color-text)] block truncate max-w-[320px]">
                                        {c.session_title || (c.started_at ? new Date(c.started_at).toLocaleString(intl, { dateStyle: "medium", timeStyle: "short" }) : t.common.scoredCall)}
                                    </span>
                                    <span className="text-xs text-[var(--color-muted)] sm:hidden">{label(c.user_id)}</span>
                                </td>
                                <td className="px-3 py-3 hidden sm:table-cell">
                                    <Link href={`/team/${c.user_id}`} onClick={e => e.stopPropagation()}
                                        className="text-[var(--color-text-secondary)] hover:text-[var(--color-accent-deep)]">
                                        {label(c.user_id)}
                                    </Link>
                                </td>
                                <td className="px-3 py-3 font-mono text-xs text-[var(--color-text-secondary)] hidden md:table-cell">
                                    {c.started_at ? new Date(c.started_at).toLocaleDateString(intl, { month: "short", day: "numeric" }) : "—"}
                                </td>
                                <td className="px-3 py-3 font-mono text-xs text-[var(--color-text-secondary)] hidden lg:table-cell">
                                    {c.duration_minutes ? t.common.min(c.duration_minutes) : "—"}
                                </td>
                                <td className="px-3 py-3 font-mono text-xs text-[var(--color-text-secondary)] hidden lg:table-cell">
                                    {c.talk_ratio != null ? `${Math.round(c.talk_ratio * 100)}%` : "—"}
                                </td>
                                <td className="px-3 py-3"><ScoreRing score={c.overall_score} size="sm" /></td>
                                <td className="px-3 py-3 hidden sm:table-cell"><ScoreRing score={c.adherence_score} size="sm" /></td>
                                <td className="px-3 py-3">
                                    <div className="flex items-center justify-end gap-2">
                                        {(c.guardrail_breaches ?? []).length > 0 &&
                                            <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-red-50 text-red-700 whitespace-nowrap">
                                                {t.calls.nBreaches(c.guardrail_breaches.length)}
                                            </span>}
                                        {c.status === "failed" && (
                                            <span title={t.calls.failedWhy[failedWhy[c.id] ?? "unknown"]}
                                                className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 whitespace-nowrap">
                                                {retried[c.id] === "error" ? t.calls.retryFailed : t.calls.failed}
                                            </span>
                                        )}
                                        {c.status === "pending" && retried[c.id] === "sent" && (
                                            <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[var(--color-hover)] text-[var(--color-muted)] whitespace-nowrap">
                                                {t.calls.retrySent}
                                            </span>
                                        )}
                                        {c.excluded_at && (
                                            <span title={excludedWhy(c, t)}
                                                className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[var(--color-hover)] text-[var(--color-muted)] whitespace-nowrap">
                                                {excludedLabel(c, t)}
                                            </span>
                                        )}
                                        {/* No Retry for an empty transcript: grading it again cannot help. */}
                                        {canExclude && c.status === "failed" && failedWhy[c.id] !== "no_transcript" && (
                                            <button
                                                onClick={e => { e.stopPropagation(); retry(c) }}
                                                disabled={busy === c.id}
                                                className="text-[11px] text-[var(--color-accent-deep)] underline decoration-dotted underline-offset-2 whitespace-nowrap disabled:opacity-40"
                                            >{busy === c.id ? t.calls.retrying : t.calls.retry}</button>
                                        )}
                                        {canExclude && c.status !== "failed" && (
                                            <button
                                                onClick={e => { e.stopPropagation(); toggleExcluded(c, !c.excluded_at) }}
                                                disabled={busy === c.id}
                                                className="text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-accent-deep)] underline decoration-dotted underline-offset-2 whitespace-nowrap disabled:opacity-40"
                                            >{c.excluded_at ? t.calls.includeAgain : t.calls.excludeAction}</button>
                                        )}
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    )
}
