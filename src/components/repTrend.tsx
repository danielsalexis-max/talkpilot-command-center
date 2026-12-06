"use client"

import Link from "next/link"
import { useLocale } from "@/i18n/LocaleProvider"
import type { RepTrendRow } from "@/lib/callsView"

/// D-1184: average overall score per week for each rep. Reps are listed by
/// name, never ranked by score, and the line is one neutral color: this is for
/// seeing who is moving and where to help, not a leaderboard (D-1174).
export function RepTrend({ weeks, rows, label }: {
    weeks: Date[]
    rows: RepTrendRow[]
    label: (userId: string) => string
}) {
    const { t, intl } = useLocale()
    if (rows.length === 0) return null
    const sorted = [...rows].sort((a, b) => label(a.userId).localeCompare(label(b.userId), intl))
    const weekName = (d: Date) => d.toLocaleDateString(intl, { month: "short", day: "numeric" })

    return (
        <details open className="group bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] shadow-sm">
            <summary className="cursor-pointer list-none px-4 py-3 flex items-baseline justify-between gap-3">
                <span>
                    <span className="text-sm font-semibold text-[var(--color-text)]">{t.calls.trend.title}</span>
                    <span className="block text-xs text-[var(--color-text-secondary)] mt-0.5">{t.calls.trend.sub}</span>
                </span>
                <span className="text-[11px] text-[var(--color-muted)] whitespace-nowrap">
                    {weeks.length > 0 && t.calls.trend.range(weekName(weeks[0]), weekName(weeks[weeks.length - 1]))}
                    <span className="ml-2 inline-block transition-transform group-open:rotate-180">▾</span>
                </span>
            </summary>
            <div className="border-t border-[var(--color-border)] divide-y divide-[var(--color-line-soft)]">
                {sorted.map(r => {
                    const scored = r.points.filter(p => p.avg != null)
                    const latest = scored[scored.length - 1]
                    const firstPt = scored[0]
                    const change = scored.length >= 2 ? latest.avg! - firstPt.avg! : null
                    return (
                        <div key={r.userId} className="px-4 py-2.5 flex items-center gap-4">
                            <Link href={`/team/${r.userId}`}
                                className="w-40 truncate text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-accent-deep)]">
                                {label(r.userId)}
                            </Link>
                            <Sparkline points={r.points} weekName={weekName}
                                tip={(w, avg, n) => t.calls.trend.pointTip(w, avg, n)} />
                            <span className="text-xs text-[var(--color-text-secondary)] whitespace-nowrap">
                                {latest ? t.calls.trend.latest(latest.avg!, weekName(latest.week)) : ""}
                            </span>
                            <span className="text-xs font-mono text-[var(--color-muted)] whitespace-nowrap hidden md:inline">
                                {change != null ? t.calls.trend.change(change) : t.calls.trend.oneWeek}
                            </span>
                            <span className="ml-auto text-xs text-[var(--color-muted)] whitespace-nowrap hidden sm:inline">
                                {t.calls.trend.calls(r.calls)}
                            </span>
                        </div>
                    )
                })}
            </div>
        </details>
    )
}

/// 0..100 on a fixed scale so reps compare honestly. Gaps (weeks with no
/// scored call) break the line instead of dropping to zero.
function Sparkline({ points, weekName, tip }: {
    points: { week: Date; avg: number | null; n: number }[]
    weekName: (d: Date) => string
    tip: (week: string, avg: number, n: number) => string
}) {
    const W = 140, H = 30, PAD = 3
    const step = points.length > 1 ? (W - PAD * 2) / (points.length - 1) : 0
    const x = (i: number) => points.length > 1 ? PAD + i * step : W / 2
    const y = (v: number) => H - PAD - (v / 100) * (H - PAD * 2)

    const segments: string[] = []
    let cur: string[] = []
    points.forEach((p, i) => {
        if (p.avg == null) { if (cur.length) segments.push(cur.join(" ")); cur = []; return }
        cur.push(`${x(i).toFixed(1)},${y(p.avg).toFixed(1)}`)
    })
    if (cur.length) segments.push(cur.join(" "))

    return (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="flex-shrink-0">
            <line x1={PAD} x2={W - PAD} y1={y(50)} y2={y(50)} stroke="var(--color-line-soft)" strokeDasharray="2 3" />
            {segments.map((s, i) => (
                <polyline key={i} points={s} fill="none" stroke="var(--color-accent-deep)" strokeWidth={1.5}
                    strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {points.map((p, i) => p.avg != null && (
                <circle key={i} cx={x(i)} cy={y(p.avg)} r={2.2} fill="var(--color-accent-deep)">
                    <title>{tip(weekName(p.week), p.avg, p.n)}</title>
                </circle>
            ))}
        </svg>
    )
}
