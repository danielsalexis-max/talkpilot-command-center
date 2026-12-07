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
import { RepTrend } from "@/components/repTrend"
import {
    FILTER_KEYS, STATUS_KEYS, LOAD_LIMIT, type CallsQuery, type StatusFilter,
    readQuery, writeQuery, hasExtraFilters, rangeBounds, matchesStatus, weeklyTrend,
    downloadCsv, localStamp,
} from "@/lib/callsView"

interface MemberInfo { user_id: string; email: string | null; full_name: string | null }
interface PlaybookInfo { id: string; name: string; status: string | null }

// "review" is the old /coaching page folded in (D-615): scored, not excluded,
// last 30 days, with a breach or adherence under 60 — the calls a manager
// should actually open. /coaching redirects here with ?filter=review.
// D-1170: "failed" is grading that gave up; those calls used to be filtered out.
// D-1184: the chips combine with date, rep, playbook and status filters, and
// the whole view lives in the URL so a manager can share it.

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
    const [playbooks, setPlaybooks] = useState<PlaybookInfo[]>([])
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    // Deep-linkable: /calls?filter=review is where the Home attention feed and
    // the old /coaching URL land. Read once at mount; no Suspense needed.
    const [cq, setCq] = useState<CallsQuery>(() =>
        readQuery(typeof window === "undefined" ? "" : window.location.search))
    const { filter, q: query } = cq
    const setFilter = (f: CallsQuery["filter"]) => update({ filter: f })
    const setQuery = (v: string) => update({ q: v })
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

    /// Every change goes to the URL (replace, not push: filters aren't pages).
    function update(patch: Partial<CallsQuery>) {
        setCq(prev => {
            const next = { ...prev, ...patch }
            window.history.replaceState(null, "", `/calls${writeQuery(next)}`)
            return next
        })
    }

    // Dates, rep and playbook go to the database; chips, status and search
    // filter what came back. Changing a server-side filter reloads.
    const serverKey = `${cq.from}|${cq.to}|${cq.rep}|${cq.pb}`
    useEffect(() => { load() }, [serverKey]) // eslint-disable-line react-hooks/exhaustive-deps

    async function load() {
        setRefreshing(true)
        try {
            const { data: { user } } = await supabase.auth.getUser()
            if (!user) { router.replace("/login"); return }
            const { data: ctx } = await supabase.rpc("get_org_context")
            if (!ctx?.org_id) { setLoading(false); return }
            const { gte, lt } = rangeBounds(cq)
            // `too_short` rows are here on purpose (D-324). A rep whose real
            // call was auto-excluded needs to be able to see that it was,
            // and say so — an exclusion nobody can find is a deletion.
            // D-1170: `failed` too, for the same reason: a call grading gave
            // up on was invisible, so nobody knew to retry or ask why.
            let sq = supabase.from("session_scorecards").select("*")
                .eq("org_id", ctx.org_id).in("status", ["scored", "too_short", "not_scored", "failed"])
                .gte("started_at", gte)
            if (lt) sq = sq.lt("started_at", lt)
            if (cq.rep) sq = sq.eq("user_id", cq.rep)
            if (cq.pb === "none") sq = sq.is("playbook_id", null)
            else if (cq.pb) sq = sq.eq("playbook_id", cq.pb)
            const [{ data: scorecards }, { data: mems }, { data: pbs }] = await Promise.all([
                sq.order("started_at", { ascending: false }).limit(LOAD_LIMIT),
                supabase.rpc("get_org_members_with_email", { p_org: ctx.org_id }),
                supabase.from("org_playbooks").select("id, name, status").eq("org_id", ctx.org_id).order("name"),
            ])
            setRole((ctx.member_role as string | null) ?? null)
            setCards((scorecards ?? []) as Scorecard[])
            setMembers((mems ?? []) as MemberInfo[])
            setPlaybooks((pbs ?? []) as PlaybookInfo[])
            setFailedWhy(await loadFailedReasons((scorecards ?? []) as Scorecard[]))
        } finally {
            setLoading(false)
            setRefreshing(false)
        }
    }

    const byUser = useMemo(() => new Map(members.map(m => [m.user_id, m])), [members])
    const label = (id: string) => byUser.get(id)?.full_name || byUser.get(id)?.email || t.common.rep

    const reviewCount = cards.filter(needsReview).length
    const failedCount = cards.filter(c => c.status === "failed").length

    const pbName = useMemo(() => new Map(playbooks.map(p => [p.id, p.name])), [playbooks])
    const trend = useMemo(() => weeklyTrend(cards), [cards])

    const filtered = cards.filter(c => {
        if (!matchesStatus(c, cq.status)) return false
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

    function statusText(c: Scorecard): string {
        if (c.status === "failed") return t.calls.failed
        if (c.excluded_at || c.status !== "scored") return excludedLabel(c, t)
        return t.calls.statusCounted
    }

    function exportCsv() {
        const h = t.calls.csv
        const origin = window.location.origin
        downloadCsv(
            `talkpilot-calls-${localStamp(new Date().toISOString()).slice(0, 10)}.csv`,
            [h.date, h.call, h.rep, h.email, h.playbook, h.minutes, h.talk, h.overall, h.adherence, h.objections, h.accuracy, h.breaches, h.status, h.link],
            filtered.map(c => [
                localStamp(c.started_at),
                c.session_title ?? "",
                label(c.user_id),
                byUser.get(c.user_id)?.email ?? "",
                c.playbook_id ? (pbName.get(c.playbook_id) ?? "") : "",
                c.duration_minutes,
                c.talk_ratio != null ? Math.round(c.talk_ratio * 100) : null,
                c.overall_score,
                c.adherence_score,
                c.objection_score,
                c.accuracy_score,
                (c.guardrail_breaches ?? []).length,
                statusText(c),
                `${origin}/scorecard/${c.id}`,
            ]),
        )
    }

    // Reps: everyone in the workspace, by name. Playbooks: active first, then
    // archived ones (old calls still point at them).
    const repOptions = [...members].sort((a, b) =>
        (a.full_name || a.email || "").localeCompare(b.full_name || b.email || "", intl))
    const pbOptions = [...playbooks].sort((a, b) =>
        Number(a.status !== "active") - Number(b.status !== "active") || a.name.localeCompare(b.name, intl))
    const SELECT = "h-8 px-2 text-xs rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] max-w-[200px]"
    const today = new Date().toLocaleDateString("en-CA")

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
                <div className="flex items-center gap-2">
                    <SearchBox value={query} onChange={setQuery} placeholder={t.calls.searchPlaceholder} />
                    <button onClick={exportCsv} disabled={filtered.length === 0}
                        title={t.calls.exportCsvTip}
                        className="h-9 px-3 text-xs font-medium rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-muted)] disabled:opacity-40 whitespace-nowrap">
                        {t.calls.exportCsv}
                    </button>
                </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-[11px] text-[var(--color-muted)]">
                    {t.calls.fFrom}
                    <input type="date" value={cq.from} max={cq.to || today}
                        onChange={e => update({ from: e.target.value })} className={SELECT} />
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-[var(--color-muted)]">
                    {t.calls.fTo}
                    <input type="date" value={cq.to} min={cq.from || undefined} max={today}
                        onChange={e => update({ to: e.target.value })} className={SELECT} />
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-[var(--color-muted)]">
                    {t.common.rep}
                    <select value={cq.rep} onChange={e => update({ rep: e.target.value })} className={SELECT}>
                        <option value="">{t.calls.fAllReps}</option>
                        {repOptions.map(m => (
                            <option key={m.user_id} value={m.user_id}>{m.full_name || m.email || t.common.rep}</option>
                        ))}
                    </select>
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-[var(--color-muted)]">
                    {t.calls.fPlaybook}
                    <select value={cq.pb} onChange={e => update({ pb: e.target.value })} className={SELECT}>
                        <option value="">{t.calls.fAllPlaybooks}</option>
                        <option value="none">{t.calls.noPlaybook}</option>
                        {pbOptions.map(p => (
                            <option key={p.id} value={p.id}>
                                {p.status === "active" ? p.name : t.calls.fArchived(p.name)}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-[var(--color-muted)]">
                    {t.calls.fStatus}
                    <select value={cq.status} onChange={e => update({ status: e.target.value as StatusFilter })} className={SELECT}>
                        {STATUS_KEYS.map(k => <option key={k} value={k}>{t.calls.statusOptions[k]}</option>)}
                    </select>
                </label>
                {hasExtraFilters(cq) && (
                    <button onClick={() => update({ from: "", to: "", rep: "", pb: "", status: "any", q: "" })}
                        className="h-8 text-xs text-[var(--color-accent-deep)] underline decoration-dotted underline-offset-2">
                        {t.calls.fClear}
                    </button>
                )}
                {refreshing && <span className="h-8 inline-flex items-center text-xs text-[var(--color-muted)]">{t.calls.fLoading}</span>}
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
                            <span className="ml-1.5 font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--color-warn-bg)] text-[var(--color-warn)]">{failedCount}</span>
                        )}
                    </button>
                ))}
            </div>

            {filter === "review" && (
                <p className="text-xs text-[var(--color-text-secondary)]">{t.calls.reviewExplainer}</p>
            )}

            <RepTrend weeks={trend.weeks} rows={trend.rows} label={label} />

            <p className="text-xs text-[var(--color-muted)]">
                {t.calls.showing(filtered.length, cards.length)}
                {cards.length >= LOAD_LIMIT && ` ${t.calls.hitLimit(LOAD_LIMIT)}`}
            </p>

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
                                                className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[var(--color-warn-bg)] text-[var(--color-warn)] whitespace-nowrap">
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
