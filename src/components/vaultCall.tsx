"use client"

/// The parts of a call page whose content comes from the HIPAA vault (D-1141).
/// Everything here renders data the browser fetched from the vault itself
/// (src/lib/vault.ts); none of it passes through Vercel.
///
/// Every block of vault content sits inside <PhiBox>, which tells Hotjar
/// (`data-hj-suppress`) and PostHog (`ph-no-capture`) never to record it. Both
/// are already off for a HIPAA workspace (enterPhiSafeMode); this is the
/// second lock.

import type { ReactNode } from "react"
import { useLocale } from "@/i18n/LocaleProvider"
import { hipaaCopy } from "@/lib/hipaaCopy"
import { vaultAnalysisText, type VaultConversation, type VaultResult, type VaultScorecard } from "@/lib/vault"

/// What a vault read is doing right now, as the page holds it.
export type VaultState<T> = "idle" | "loading" | "hidden" | VaultResult<T>

const CARD = "bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5"

export function PhiBox({ children, className = "" }: { children: ReactNode; className?: string }) {
    return <div data-hj-suppress="" className={`ph-no-capture ${className}`}>{children}</div>
}

/// Loading, or the reason a read failed, with a retry for the errors a retry
/// can fix. Returns null once the data is there.
export function VaultStatus<T>({ state, onRetry }: { state: VaultState<T>; onRetry?: () => void }) {
    const { locale } = useLocale()
    const c = hipaaCopy(locale)
    if (state === "idle") return null
    if (state === "loading") return <p className="text-sm text-[var(--color-text-secondary)]">{c.vaultLoading}</p>
    if (state === "hidden") return <p className="text-sm text-[var(--color-text-secondary)]">{c.vaultHidden}</p>
    if (state.ok) return null
    const text = state.error === "not_configured" ? c.vaultNotConfigured
        : state.error === "hidden" ? c.vaultHidden
        : state.error === "forbidden" || state.error === "signed_out" ? c.vaultForbidden
        : state.error === "not_found" ? c.vaultNotFound
        : c.vaultFailed
    const canRetry = state.error === "not_found" || state.error === "failed"
    return (
        <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-[var(--color-text-secondary)]">{text}</p>
            {canRetry && onRetry && (
                <button onClick={onRetry}
                    className="px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text)] border border-[var(--color-border)] rounded-lg transition-colors">
                    {c.retry}
                </button>
            )}
        </div>
    )
}

/// Overview for a vault call: summary and Deep Dive (when this viewer may read
/// them), then the scorer's coaching, stages and moments.
export function VaultOverview({ score, conv, onRetryScore, onRetryConv }: {
    score: VaultState<VaultScorecard | null>
    conv: VaultState<VaultConversation>
    onRetryScore: () => void
    onRetryConv: () => void
}) {
    const { t, locale } = useLocale()
    const c = hipaaCopy(locale)
    const sc = typeof score === "object" && score.ok ? score.data : null
    const cv = typeof conv === "object" && conv.ok ? conv.data : null
    const deepDive = cv ? vaultAnalysisText(cv.analysis) : null
    const takeaway = typeof cv?.takeaway === "string" && cv.takeaway.trim() ? cv.takeaway : null

    return (
        <div className="space-y-6">
            {/* Summary + Deep Dive: the same rule as the transcript. */}
            <div className={CARD + " space-y-3"}>
                <h2 className="text-sm font-semibold text-[var(--color-text)]">{c.summary}</h2>
                <VaultStatus state={conv} onRetry={onRetryConv} />
                {cv && (
                    <PhiBox className="space-y-4">
                        {takeaway
                            ? <p className="text-[15px] leading-relaxed text-[var(--color-text)] whitespace-pre-wrap">{takeaway}</p>
                            : <p className="text-sm text-[var(--color-text-secondary)]">{c.noSummary}</p>}
                        {deepDive && (
                            <div>
                                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-muted)] mb-2">{c.deepDive}</h3>
                                <div className="text-sm leading-relaxed text-[var(--color-text)] whitespace-pre-wrap">{deepDive}</div>
                            </div>
                        )}
                    </PhiBox>
                )}
            </div>

            <VaultStatus state={score} onRetry={onRetryScore} />
            {typeof score === "object" && score.ok && !sc && (
                <p className="text-sm text-[var(--color-text-secondary)]">{c.notScoredYet}</p>
            )}
            {sc && (
                <PhiBox className="space-y-6">
                    {(sc.growth_areas?.length ?? 0) > 0 && (
                        <div className={CARD}>
                            <h2 className="text-sm font-semibold text-[var(--color-text)] mb-3">{t.scorecard.growthAreas}</h2>
                            <ul className="space-y-2.5">
                                {sc.growth_areas!.map((g, i) => (
                                    <li key={i} className="text-[15px] leading-relaxed text-[var(--color-text)] flex items-start gap-2.5">
                                        <span className="text-[var(--color-accent)] mt-0.5">→</span><span>{g}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {(sc.stages?.length ?? 0) > 0 && (
                        <div>
                            <h2 className="text-sm font-medium text-[var(--color-text)] mb-3">{t.scorecard.stageAdherence}</h2>
                            <div className="space-y-2">
                                {sc.stages!.map((st, i) => (
                                    <div key={i} className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] p-4">
                                        <div className="flex items-start justify-between gap-3">
                                            <span className="text-sm font-medium text-[var(--color-text)]">{st.stage}</span>
                                            <span className={`text-xs px-2 py-0.5 rounded border whitespace-nowrap ${st.done ? "bg-[var(--color-good-bg)] text-[var(--color-good)] border-[var(--color-good-border)]" : "bg-red-50 text-red-700 border-red-200"}`}>
                                                {st.done ? c.stagesDone : c.stagesMissed}
                                            </span>
                                        </div>
                                        {st.note && <p className="text-xs text-[var(--color-text-secondary)] mt-1">{st.note}</p>}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                    {(sc.highlights?.length ?? 0) > 0 && (
                        <div>
                            <h2 className="text-sm font-medium text-[var(--color-text)] mb-3">{t.scorecard.moments}</h2>
                            <ul className="space-y-1.5">
                                {sc.highlights!.map((h, i) => (
                                    <li key={i} className="text-sm text-[var(--color-text-secondary)] flex items-start gap-2.5">
                                        <span className="text-[var(--color-accent)]">•</span><span>{h}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </PhiBox>
            )}
        </div>
    )
}

/// Claims for a vault call. The v1 vault scorer writes none, so this usually
/// shows the empty line; it reads them if a later scorer adds them.
export function VaultClaims({ score, onRetry }: { score: VaultState<VaultScorecard | null>; onRetry: () => void }) {
    const { t } = useLocale()
    const claims = typeof score === "object" && score.ok ? (score.data?.claims ?? []) : []
    return (
        <div className="space-y-2">
            <VaultStatus state={score} onRetry={onRetry} />
            {typeof score === "object" && score.ok && claims.length === 0 && (
                <p className="text-sm text-[var(--color-text-secondary)]">{t.scorecard.noClaims}</p>
            )}
            {claims.length > 0 && (
                <PhiBox className="space-y-2">
                    {claims.map((cl, i) => (
                        <div key={i} className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] p-4 space-y-1">
                            <p className="text-sm text-[var(--color-text)]">{cl.claim}</p>
                            {cl.note && <p className="text-xs text-[var(--color-text-secondary)]">{cl.note}</p>}
                        </div>
                    ))}
                </PhiBox>
            )}
        </div>
    )
}
