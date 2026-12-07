"use client"

import Link from "next/link"
import type { Route } from "next"
import { useEffect, useState } from "react"
import { useLocale, useT } from "@/i18n/LocaleProvider"
import { supabase } from "@/lib/supabase"
import { track } from "@/lib/teamsAnalytics"

/// The first-run life of the Home page (D-175, reshaped). A brand-new org
/// spends its whole trial with an empty dashboard, which is exactly when the
/// product is being judged. The old shape stacked TWO task-looking cards
/// (checklist + waiting room) whenever an org was set up but call-less — it
/// read as "here's more homework" twice over. Now Home has ONE first-run
/// surface, HomeSetupCard, with two halves:
///
///   - the checklist  — only steps the owner can do with their own hands;
///     rep-side outcomes (joining, making the first call) are NOT tasks here.
///   - a status strip — the value the dashboard already provides at zero:
///     "no coaching sessions to review", "no guardrail breaches", who's in.
///
/// The checklist half retires itself the moment every item is done; the
/// status half retires itself the moment real scorecards exist.

// ── Loading skeleton (replaces the bare "Loading…" text everywhere) ─────────

export function PageSkeleton({ rows = 3 }: { rows?: number }) {
    const t = useT()
    return (
        <div className="space-y-4 animate-pulse" aria-label={t.homeStates.loadingAria} role="status">
            <div className="h-7 w-48 rounded-lg bg-[var(--color-line-soft)]" />
            <div className="h-4 w-72 rounded bg-[var(--color-line-soft)]" />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="h-20 rounded-xl bg-[var(--color-line-soft)]" />
                ))}
            </div>
            {Array.from({ length: rows }).map((_, i) => (
                <div key={i} className="h-32 rounded-xl bg-[var(--color-line-soft)]" />
            ))}
        </div>
    )
}

// ── State 1: setup checklist ────────────────────────────────────────────────

export interface SetupState {
    activePlaybooks: number
    objections: number
    knowledge: number
    /// Activation, as distinct from configuration. The content half of this
    /// checklist self-satisfies the moment the /start wizard applies a starter
    /// kit, so an owner who finished the wizard saw a checklist that was
    /// already done and no next step at all — while the workspace still had
    /// nobody in it and no call ever scored.
    members: number
    pendingInvites: number
    scoredCalls: number
}

export type SetupCheckKey =
    | "playbook" | "objections" | "knowledge" | "invite"

export interface SetupCheck {
    key: SetupCheckKey; done: boolean; required: boolean
    href: Route
}

/// Label/hint copy lives in the dictionaries (t.homeStates.checks[key]) so
/// this stays a pure-logic helper usable outside React render.
/// Every check must be something the owner can complete alone — a checkbox
/// nobody at the keyboard can tick ("a rep joins", "first call scored") is a
/// permanent reproach, not a task, so those live in the status strip instead.
export function setupChecks(r: SetupState): SetupCheck[] {
    return [
        { key: "playbook",   done: r.activePlaybooks >= 1, required: true,  href: "/playbook?tab=playbooks" as Route },
        { key: "objections", done: r.objections >= 3,      required: true,  href: "/playbook?tab=objections" as Route },
        // Required since D-628: onboarding treats knowledge as core ("help
        // your coach get to know you"), so the checklist can't call it a
        // nice-to-have. Done already if they dropped files in the wizard.
        { key: "knowledge",  done: r.knowledge >= 1,       required: true,  href: "/playbook?tab=knowledge" as Route },
        // A sent invite counts: the owner did their part, and the rest is the
        // invitee's move.
        { key: "invite",     done: r.members > 1 || r.pendingInvites > 0, required: true, href: "/team?tab=members" as Route },
    ]
}

export function setupRequiredMet(r: SetupState): boolean {
    return setupChecks(r).filter(c => c.required).every(c => c.done)
}

/// One card, one step at a time (Khu style, D-610 — replaces the four-rows-
/// at-once list that read as a wall of homework). The first undone check is
/// THE step: big display-type title, its hint, one prominent CTA. The other
/// checks sit below as a compact divided overview so progress stays visible.
/// Auto-retire and the X behave as before (X appears once the required bar is
/// met; localStorage per browser keyed by org — D-217's escape hatch kept).
/// The status strip keeps its job but moves under a clean divider instead of
/// a side-by-side column, and retires once real scorecards exist.
export function HomeSetupCard({ state, orgId, hasCards }: { state: SetupState; orgId: string; hasCards: boolean }) {
    const t = useT()
    const { locale } = useLocale()
    const storageKey = `tp-setup-checklist-dismissed-${orgId}`
    const [dismissed, setDismissed] = useState(() => {
        try { return localStorage.getItem(storageKey) === "1" } catch { return false }
    })
    const checks = setupChecks(state)
    const done = checks.filter(c => c.done).length
    const allDone = done === checks.length
    const requiredMet = setupRequiredMet(state)
    const showChecklist = !allDone && !dismissed
    const showStatus = !hasCards
    // D-636: how far a workspace's setup has come each time the owner lands.
    useEffect(() => {
        track("checklist_viewed", Object.fromEntries([
            ["done", done], ["total", checks.length], ["current", checks.find(c => !c.done)?.key ?? null],
            ...checks.map(c => [`${c.key}_done`, c.done]),
        ]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [done])

    if (!showChecklist && !showStatus) return null

    const current = checks.find(c => !c.done)


    const status: { ok: boolean; label: string; sub: string }[] = [
        { ok: true, label: t.homeStates.statusCoachingClear, sub: t.homeStates.statusCoachingClearSub },
        { ok: true, label: t.homeStates.statusNoBreaches,    sub: t.homeStates.statusNoBreachesSub },
        { ok: state.members > 1,
          label: t.homeStates.statusTeam(state.members, state.pendingInvites),
          sub: t.homeStates.statusTeamSub },
    ]

    return (
        <div className="tp-screen bg-[var(--color-surface)] rounded-2xl border border-[var(--color-border)] p-6 sm:p-8 shadow-sm max-w-2xl">
            {showChecklist && current && (
                <>
                    {/* The one step that matters right now */}
                    <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                            <div className="flex items-center gap-2.5">
                                <p className="text-[11px] uppercase tracking-wider text-[var(--color-accent-deep)] font-semibold">{t.homeStates.nextStep}</p>
                                <span className="text-[11px] text-[var(--color-muted)]">{t.homeStates.stepCount(done, checks.length)}</span>
                            </div>
                            <h2 className="font-display text-2xl sm:text-[28px] font-bold leading-tight text-[var(--color-text)] mt-2">
                                {t.homeStates.checks[current.key].label}
                            </h2>
                            <p className="text-sm text-[var(--color-text-secondary)] mt-2 max-w-md leading-relaxed">
                                {t.homeStates.checks[current.key].hint}
                            </p>
                        </div>
                        {requiredMet && (
                            <button
                                onClick={() => { try { localStorage.setItem(storageKey, "1") } catch {} ; setDismissed(true) }}
                                aria-label={t.homeStates.dismissChecklist}
                                title={t.homeStates.dismissChecklist}
                                className="w-7 h-7 shrink-0 rounded-md flex items-center justify-center text-[var(--color-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover)] transition-colors"
                            >
                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        )}
                    </div>

                    <div className="flex items-center gap-3 mt-5">
                        <Link href={current.href} onClick={() => track("checklist_step_clicked", { step: current.key, done, total: checks.length })}
                            className="px-5 py-2.5 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] text-[var(--btn-ink)] text-sm font-semibold rounded-xl transition-colors">
                            {t.homeStates.setUp}
                        </Link>
                        <span className={`text-[10px] uppercase tracking-wide font-semibold ${current.required ? "text-[var(--color-warn)]" : "text-[var(--color-muted)]"}`}>
                            {current.required ? t.homeStates.required : t.homeStates.recommended}
                        </span>
                    </div>

                    {/* D-843: the 2-minute setup video; leaves with the checklist. */}
                    <a href={`https://www.talkpilot.co/tutorial/command-center?lang=${locale}`} target="_blank" rel="noopener"
                        onClick={() => track("tutorial_opened", { platform: "command_center", source: "setup_card", page: "command-center", done, total: checks.length })}
                        className="inline-flex items-center gap-2 mt-4 text-sm font-semibold text-[var(--color-accent-deep)] hover:underline">
                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden><path d="M8 5v14l11-7z" /></svg>
                        {t.homeStates.watchSetupVideo}
                    </a>

                    {/* Thin progress bar, same language as the /start wizard */}
                    <div className="h-1 rounded-full bg-[var(--color-line-soft)] mt-7" aria-hidden>
                        <div className="h-1 rounded-full bg-[var(--color-accent)] transition-all duration-300"
                             style={{ width: `${Math.max(6, (done / checks.length) * 100)}%` }} />
                    </div>

                    {/* The whole list, one row per step, clearly separated */}
                    <div className="mt-4 divide-y divide-[var(--color-line-soft)]">
                        {checks.map(c => {
                            const isCurrent = c.key === current.key
                            const row = (
                                <div className="flex items-center gap-3 py-3.5">
                                    <span className={`flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                                        c.done ? "bg-[var(--color-good-solid)] text-white"
                                               : isCurrent ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)] ring-2 ring-[var(--color-accent)]"
                                                           : "bg-[var(--color-line-soft)] text-[var(--color-muted)] border border-[var(--color-border)]"
                                    }`}>{c.done ? "✓" : ""}</span>
                                    <span className={`text-sm min-w-0 flex-1 truncate ${
                                        c.done ? "text-[var(--color-muted)] line-through"
                                               : isCurrent ? "text-[var(--color-text)] font-semibold"
                                                           : "text-[var(--color-text-secondary)]"
                                    }`}>{t.homeStates.checks[c.key].label}</span>
                                    {!c.done && !isCurrent && (
                                        <span className="flex-shrink-0 text-xs font-semibold text-[var(--color-accent-deep)]">{t.homeStates.setUp}</span>
                                    )}
                                </div>
                            )
                            return c.done || isCurrent
                                ? <div key={c.key}>{row}</div>
                                : <Link key={c.key} href={c.href} className="block hover:bg-[var(--color-hover)] -mx-2 px-2 rounded-lg transition-colors">{row}</Link>
                        })}
                    </div>
                </>
            )}

            {!showChecklist && (
                <div>
                    <h2 className="font-display text-2xl sm:text-[28px] font-bold leading-tight text-[var(--color-text)]">{t.homeStates.readyTitle}</h2>
                    <p className="text-sm text-[var(--color-text-secondary)] mt-2 max-w-md leading-relaxed">{t.homeStates.readySub}</p>
                </div>
            )}

            {showStatus && (
                <div className={showChecklist ? "border-t border-[var(--color-line-soft)] mt-6 pt-6" : "mt-6"}>
                    <p className="text-[11px] uppercase tracking-wider text-[var(--color-muted)] font-semibold mb-3.5">{t.homeStates.statusToday}</p>
                    <div className="space-y-3.5">
                        {status.map((s, i) => (
                            <div key={i} className="flex items-start gap-3">
                                <span className={`mt-0.5 flex-shrink-0 w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold ${
                                    s.ok ? "bg-[var(--color-good-bg)] text-[var(--color-good)] border border-[var(--color-good-border)]"
                                         : "bg-[var(--color-line-soft)] text-[var(--color-muted)] border border-[var(--color-border)]"
                                }`}>{s.ok ? "✓" : "·"}</span>
                                <div>
                                    <p className="text-sm font-medium text-[var(--color-text)]">{s.label}</p>
                                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{s.sub}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                    <p className="text-xs text-[var(--color-muted)] mt-4">{t.homeStates.statusScorecardsSub}</p>
                    {!showChecklist && (
                        <div className="flex gap-3 mt-5">
                            <Link href={"/team?tab=members" as Route}
                                className="px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] text-[var(--btn-ink)] text-sm font-semibold rounded-lg transition-colors">
                                {t.homeStates.inviteMoreReps}
                            </Link>
                            <Link href={"/playbook" as Route}
                                className="px-4 py-2 bg-[var(--color-surface)] border border-[var(--color-border)] hover:border-[var(--color-muted)] text-sm font-medium text-[var(--color-text)] rounded-lg transition-colors">
                                {t.homeStates.reviewPlaybook}
                            </Link>
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

// ── "Your coach is reading" banner (D-634) ──────────────────────────────────
//
// Wizard uploads and the website read finish in seconds, but an owner who
// clicks straight through lands on Home while rows are still `processing` —
// and saw nothing, which read as "nothing happened". This polls the org's
// processing count and shows a live line until it reaches zero, then a short
// "studied" confirmation that retires itself. Renders nothing otherwise.
export function CoachReadingBanner({ orgId }: { orgId: string }) {
    const t = useT()
    const [processing, setProcessing] = useState<string[] | null>(null)
    const [justFinished, setJustFinished] = useState(0)

    useEffect(() => {
        let cancelled = false
        let seen = 0
        let ticks = 0
        async function poll() {
            const { data } = await supabase.from("org_knowledge")
                .select("title").eq("org_id", orgId).eq("status", "processing")
            if (cancelled) return
            const titles = (data ?? []).map(r => r.title as string)
            seen = Math.max(seen, titles.length)
            setProcessing(titles)
            if (titles.length === 0) {
                if (seen > 0) {
                    setJustFinished(seen)
                    setTimeout(() => { if (!cancelled) setJustFinished(0) }, 8000)
                }
                return
            }
            // ~3 minutes max — an ingest stuck longer is a failure the
            // Knowledge tab surfaces, not something to spin forever on Home.
            if (++ticks < 45) setTimeout(poll, 4000)
        }
        poll()
        return () => { cancelled = true }
    }, [orgId])

    if (processing && processing.length > 0) {
        return (
            <div className="tp-screen flex items-center gap-3 rounded-xl border border-[var(--color-accent-light)] bg-[var(--color-accent-subtle)] px-4 py-3">
                <span className="w-2 h-2 rounded-full bg-[var(--color-accent)] animate-pulse shrink-0" />
                <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--color-accent-deep)]">{t.homeStates.readingTitle(processing.length)}</p>
                    <p className="text-xs text-[var(--color-accent-deep)] opacity-80 truncate">{processing.join(" · ")}</p>
                </div>
            </div>
        )
    }
    if (justFinished > 0) {
        return (
            <div className="tp-screen flex items-center gap-3 rounded-xl border border-[var(--color-accent-light)] bg-[var(--color-accent-subtle)] px-4 py-3">
                <span className="w-5 h-5 rounded-full bg-[var(--color-good-solid)] text-white text-[11px] font-bold flex items-center justify-center shrink-0">✓</span>
                <p className="text-sm font-semibold text-[var(--color-accent-deep)]">{t.homeStates.readingDone(justFinished)}</p>
            </div>
        )
    }
    return null
}
