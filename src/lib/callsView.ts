/// D-1184: the calls list's shareable filters, weekly trend and CSV export.
/// Pure helpers, no React, so the page stays about layout.

import type { Scorecard } from "@/lib/supabase"

export type Filter = "all" | "review" | "breach" | "low" | "top" | "failed"
export const FILTER_KEYS: Filter[] = ["all", "review", "breach", "low", "top", "failed"]

/// "counted": scored and in the averages. "left_out": not counted, for any
/// reason (too short, not a sales call, a manager's choice). "failed": grading
/// gave up (D-1170).
export type StatusFilter = "any" | "counted" | "left_out" | "failed"
export const STATUS_KEYS: StatusFilter[] = ["any", "counted", "left_out", "failed"]

/// Everything a filtered view needs, as it sits in the URL.
/// `pb` is a playbook id, or "none" for calls run without one.
export interface CallsQuery {
    filter: Filter
    q: string
    from: string   // YYYY-MM-DD, local day; "" = 90 days back
    to: string     // YYYY-MM-DD, local day; "" = today
    rep: string    // user_id; "" = everyone
    pb: string
    status: StatusFilter
}

export const DEFAULT_DAYS = 90
export const LOAD_LIMIT = 1000

const DAY = /^\d{4}-\d{2}-\d{2}$/

export function readQuery(search: string): CallsQuery {
    const p = new URLSearchParams(search)
    const f = p.get("filter") ?? ""
    const st = p.get("status") ?? ""
    const day = (k: string) => { const v = p.get(k) ?? ""; return DAY.test(v) ? v : "" }
    return {
        filter: (FILTER_KEYS as string[]).includes(f) ? f as Filter : "all",
        q: p.get("q") ?? "",
        from: day("from"),
        to: day("to"),
        rep: p.get("rep") ?? "",
        pb: p.get("pb") ?? "",
        status: (STATUS_KEYS as string[]).includes(st) ? st as StatusFilter : "any",
    }
}

/// Only the parts that differ from the default go in the URL.
export function writeQuery(q: CallsQuery): string {
    const p = new URLSearchParams()
    if (q.filter !== "all") p.set("filter", q.filter)
    if (q.q.trim()) p.set("q", q.q.trim())
    if (q.from) p.set("from", q.from)
    if (q.to) p.set("to", q.to)
    if (q.rep) p.set("rep", q.rep)
    if (q.pb) p.set("pb", q.pb)
    if (q.status !== "any") p.set("status", q.status)
    const s = p.toString()
    return s ? `?${s}` : ""
}

export function hasExtraFilters(q: CallsQuery): boolean {
    return !!(q.from || q.to || q.rep || q.pb || q.status !== "any" || q.q.trim())
}

/// The started_at bounds the database query uses, as ISO instants. Days are
/// the viewer's local days.
export function rangeBounds(q: CallsQuery): { gte: string; lt: string | null } {
    const gte = q.from
        ? new Date(`${q.from}T00:00:00`).toISOString()
        : new Date(Date.now() - DEFAULT_DAYS * 86400e3).toISOString()
    let lt: string | null = null
    if (q.to) {
        const end = new Date(`${q.to}T00:00:00`)
        end.setDate(end.getDate() + 1)
        lt = end.toISOString()
    }
    return { gte, lt }
}

export function matchesStatus(c: Scorecard, s: StatusFilter): boolean {
    if (s === "counted") return c.status === "scored" && !c.excluded_at
    if (s === "left_out") return c.status !== "failed" && c.status !== "pending" && (!!c.excluded_at || c.status !== "scored")
    if (s === "failed") return c.status === "failed"
    return true
}

// ── Weekly trend ────────────────────────────────────────────────────────────

/// Monday of the local week `d` falls in, at local midnight.
export function weekStart(d: Date): Date {
    const w = new Date(d.getFullYear(), d.getMonth(), d.getDate())
    const dow = (w.getDay() + 6) % 7   // Monday = 0
    w.setDate(w.getDate() - dow)
    return w
}

export interface WeekPoint { week: Date; avg: number | null; n: number }
export interface RepTrendRow { userId: string; points: WeekPoint[]; calls: number }

export const TREND_MAX_WEEKS = 12

/// Average overall score per rep per week, from calls that count (scored,
/// not excluded). Weeks run from the first to the last week with such a call,
/// capped at the latest TREND_MAX_WEEKS. A week a rep had no scored call is a
/// gap (avg null), never a zero.
export function weeklyTrend(cards: Scorecard[]): { weeks: Date[]; rows: RepTrendRow[] } {
    const counted = cards.filter(c =>
        c.status === "scored" && !c.excluded_at && c.overall_score != null && c.started_at)
    if (counted.length === 0) return { weeks: [], rows: [] }

    const times = counted.map(c => weekStart(new Date(c.started_at!)).getTime())
    const last = Math.max(...times)
    let first = Math.min(...times)
    const weeks: Date[] = []
    // Walk by calendar weeks (setDate) so a DST change can't skip one.
    for (let w = new Date(last); weeks.length < TREND_MAX_WEEKS && w.getTime() >= first; w.setDate(w.getDate() - 7)) {
        weeks.unshift(new Date(w))
    }
    first = weeks[0].getTime()

    const byRep = new Map<string, Map<number, number[]>>()
    counted.forEach((c, i) => {
        if (times[i] < first) return
        const m = byRep.get(c.user_id) ?? new Map<number, number[]>()
        const arr = m.get(times[i]) ?? []
        arr.push(c.overall_score!)
        m.set(times[i], arr)
        byRep.set(c.user_id, m)
    })

    const rows: RepTrendRow[] = [...byRep.entries()].map(([userId, m]) => {
        let calls = 0
        const points = weeks.map(w => {
            const arr = m.get(w.getTime()) ?? []
            calls += arr.length
            return { week: w, n: arr.length, avg: arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null }
        })
        return { userId, points, calls }
    })
    return { weeks, rows }
}

// ── CSV ─────────────────────────────────────────────────────────────────────

export function csvCell(v: string | number | null | undefined): string {
    if (v == null) return ""
    if (typeof v === "number") return String(v)
    const s = String(v)
    // A leading = + - @ makes Excel run the cell as a formula. Titles come from
    // calendar invites, so neutralize them.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function localStamp(iso: string | null): string {
    if (!iso) return ""
    const d = new Date(iso)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/// Builds the file and starts the download. The BOM keeps accents right when
/// the file is opened in Excel.
export function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]) {
    const text = [header, ...rows].map(r => r.map(csvCell).join(",")).join("\r\n")
    const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }))
    const a = document.createElement("a")
    a.href = url; a.download = filename
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url)
}
