"use client"

/// Settings › Weekly team email (D-1180). The workspace owner's switch for the
/// Monday email (edge function weekly-manager-email). Owner only (D-1175,
/// D-1176): the card renders nothing for anyone else, the table's RLS lets only
/// the owner read the row, and set_weekly_email() refuses anyone but the owner.
/// If the table isn't there yet (migration not applied) the card stays hidden.
/// No row = on, America/Chicago (what the sender uses).

import { useEffect, useMemo, useState } from "react"
import { supabase } from "@/lib/supabase"
import { useLocale } from "@/i18n/LocaleProvider"
import { weeklyEmailCopy } from "@/lib/weeklyEmailCopy"

const CARD = "bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5 shadow-sm space-y-3"
const BTN_PRIMARY = "px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] disabled:opacity-40 text-[var(--btn-ink)] text-sm font-medium rounded-lg transition-colors"
const DEFAULT_TZ = "America/Chicago"

function allZones(current: string): string[] {
    let zones: string[] = []
    try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        zones = (Intl as any).supportedValuesOf?.("timeZone") ?? []
    } catch { /* old browser */ }
    if (!zones.length) zones = ["America/Mexico_City", "America/Monterrey", "America/Bogota", "America/Lima", "America/Santiago", "America/Argentina/Buenos_Aires", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/Madrid"]
    return zones.includes(current) ? zones : [current, ...zones]
}

export function WeeklyEmailCard({ orgId }: { orgId: string }) {
    const { locale } = useLocale()
    const c = weeklyEmailCopy(locale)
    const [isOwner, setIsOwner] = useState(false)
    const [ready, setReady] = useState(false)
    const [enabled, setEnabled] = useState(true)
    const [tz, setTz] = useState(DEFAULT_TZ)
    const [saved, setSaved] = useState<{ enabled: boolean; tz: string }>({ enabled: true, tz: DEFAULT_TZ })
    const [saving, setSaving] = useState(false)
    const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null)
    const browserTz = useMemo(() => {
        try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return null }
    }, [])

    useEffect(() => {
        let cancelled = false
        ;(async () => {
            const { data: { user } } = await supabase.auth.getUser()
            if (!user) return
            const { data: m } = await supabase.from("org_members").select("role")
                .eq("org_id", orgId).eq("user_id", user.id).eq("status", "active").maybeSingle()
            if (cancelled || m?.role !== "owner") return
            const { data, error } = await supabase.from("org_weekly_email")
                .select("enabled, timezone").eq("org_id", orgId).maybeSingle()
            if (cancelled || error) return
            const e = data?.enabled ?? true
            const z = data?.timezone ?? DEFAULT_TZ
            setEnabled(e); setTz(z); setSaved({ enabled: e, tz: z })
            setIsOwner(true); setReady(true)
        })()
        return () => { cancelled = true }
    }, [orgId])

    if (!isOwner || !ready) return null

    const dirty = enabled !== saved.enabled || tz !== saved.tz

    async function save() {
        setSaving(true); setMsg(null)
        const { error } = await supabase.rpc("set_weekly_email", { p_org_id: orgId, p_enabled: enabled, p_timezone: tz })
        setSaving(false)
        if (error) { setMsg({ text: c.error, err: true }); return }
        setSaved({ enabled, tz })
        setMsg({ text: c.saved, err: false })
    }

    return (
        <div className={CARD}>
            <div>
                <h3 className="text-sm font-semibold text-[var(--color-text)]">{c.title}</h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-1 leading-relaxed">{c.body}</p>
                <p className="text-xs text-[var(--color-text-secondary)] mt-2 leading-relaxed">{c.fair}</p>
                <p className="text-xs text-[var(--color-text-secondary)] mt-2 leading-relaxed">{c.onlyYou}</p>
            </div>
            <label className="flex items-center gap-2.5 text-[13px] text-[var(--color-text)] cursor-pointer">
                <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
                {c.toggle}
            </label>
            <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--color-text-secondary)]" htmlFor="weekly-email-tz">{c.timeZone}</label>
                <select
                    id="weekly-email-tz"
                    disabled={!enabled}
                    className="w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)] disabled:opacity-50"
                    value={tz}
                    onChange={e => setTz(e.target.value)}
                >
                    {allZones(tz).map(z => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
                </select>
                {enabled && browserTz && browserTz !== tz && (
                    <button type="button" onClick={() => setTz(browserTz)}
                        className="text-xs text-[var(--color-accent-deep)] font-medium hover:underline">
                        {c.useMine(browserTz.replace(/_/g, " "))}
                    </button>
                )}
            </div>
            <div className="flex items-center gap-3">
                <button onClick={save} disabled={!dirty || saving} className={BTN_PRIMARY}>{saving ? c.saving : c.save}</button>
                {msg && <span className={`text-xs ${msg.err ? "text-red-600" : "text-[var(--color-text-secondary)]"}`}>{msg.text}</span>}
            </div>
        </div>
    )
}
