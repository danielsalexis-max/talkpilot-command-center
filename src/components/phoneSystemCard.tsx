"use client"

/// Settings › Integrations › Phone system (D-1141). An admin connects the
/// team's phone system (Mango Voice first) so a ringing call shows a Start
/// button on the right person's computer. It never starts recording by itself.
///
/// - The webhook URL carries a random token, shown once. Only its sha-256 hash
///   is stored (`org_phone_integrations.token_hash`), like SCIM tokens. A new
///   URL replaces the old one: the new row is written first, then the old
///   rows are deleted, so a failed write never leaves the team with none.
/// - A HIPAA workspace's URL points at the vault (`target = 'vault'`), because
///   the caller's number is PHI there. The database refuses a Supabase target
///   for a HIPAA org (RLS), so this can't be gotten wrong from the browser.
/// - Extensions map people to the PBX extensions in the events
///   (`phone_extension_map`). Extension numbers are not PHI.

import { useCallback, useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import { useLocale } from "@/i18n/LocaleProvider"
import { intlLocale } from "@/i18n"
import { hipaaCopy } from "@/lib/hipaaCopy"
import { VAULT_URL } from "@/lib/vault"

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")

/// Phone systems with a call-events adapter (supabase/functions/_shared/callEvents).
const PROVIDERS = ["mango"] as const
type Provider = typeof PROVIDERS[number]

/// Shown in the picker but not connected yet: choosing one says so and asks
/// the team to write to us. Product names, never translated.
const SOON = ["RingCentral", "Zoom Phone", "Dialpad", "Aircall", "8x8", "Nextiva", "Vonage"] as const
type Choice = "" | Provider | `soon:${typeof SOON[number]}` | "other"
const isProvider = (c: Choice): c is Provider => (PROVIDERS as readonly string[]).includes(c)

const CARD = "bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5 sm:p-6 shadow-sm"
const INPUT = "w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] transition-colors"
const BTN_PRIMARY = "px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] disabled:opacity-40 text-[var(--btn-ink)] text-sm font-semibold rounded-lg transition-colors"
const BTN_GHOST = "px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text)] border border-[var(--color-border)] hover:border-[var(--color-muted)] rounded-lg transition-colors disabled:opacity-40"
const BTN_DANGER = "px-3 py-1.5 text-xs text-red-600 hover:text-red-700 border border-red-200 hover:border-red-300 rounded-lg transition-colors disabled:opacity-40"

interface IntegrationRow { id: string; provider: string; target: "supabase" | "vault"; created_at: string; last_event_at: string | null }
interface ExtRow { extension: string; user_id: string }
interface Member { user_id: string; email: string | null; full_name: string | null }

/// 32 random bytes, base64url: 43 characters. The server wants 24 or more.
function newToken(): string {
    const b = new Uint8Array(32)
    crypto.getRandomValues(b)
    return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/// Same hash as the call-events function and the vault: sha-256 of the UTF-8
/// token, lowercase hex.
async function sha256Hex(s: string): Promise<string> {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))
    return Array.from(new Uint8Array(d)).map(x => x.toString(16).padStart(2, "0")).join("")
}

function webhookUrl(target: "supabase" | "vault", provider: Provider, token: string): string {
    return target === "vault"
        ? `${VAULT_URL}/call-events/${provider}/${token}`
        : `${SUPABASE_URL}/functions/v1/call-events/${provider}/${token}`
}

/// "104, 105" → ["104", "105"]. One person may have more than one extension.
function parseExts(v: string): string[] {
    return v.split(",").map(x => x.trim()).filter(Boolean)
}

export function PhoneSystemCard({ orgId, hipaa }: { orgId: string; hipaa: boolean }) {
    const { locale } = useLocale()
    const c = hipaaCopy(locale)
    const fmt = (iso: string) => new Date(iso).toLocaleString(intlLocale(locale), { dateStyle: "medium", timeStyle: "short" })

    // Nothing is picked until the admin chooses, or a saved connection picks it.
    const [choice, setChoice] = useState<Choice>("")
    const provider: Provider | null = isProvider(choice) ? choice : null
    const [ready, setReady] = useState<boolean | null>(null)
    const [rows, setRows] = useState<IntegrationRow[]>([])
    const [members, setMembers] = useState<Member[]>([])
    const [exts, setExts] = useState<ExtRow[]>([])
    const [draft, setDraft] = useState<Record<string, string>>({})
    const [busy, setBusy] = useState<"url" | "disconnect" | "ext" | null>(null)
    const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null)
    const [extMsg, setExtMsg] = useState<{ text: string; err: boolean } | null>(null)
    const [shownUrl, setShownUrl] = useState<string | null>(null)
    const [copied, setCopied] = useState(false)

    const target: "supabase" | "vault" = hipaa ? "vault" : "supabase"

    // A team that already connected a phone system opens on it.
    useEffect(() => {
        let gone = false
        supabase.from("org_phone_integrations").select("provider")
            .eq("org_id", orgId).order("created_at", { ascending: false }).limit(1)
            .then(({ data, error }) => {
                if (gone) return
                if (error) { setReady(false); return }
                const p = (data?.[0]?.provider ?? "") as string
                if ((PROVIDERS as readonly string[]).includes(p)) setChoice(c => c || p as Provider)
                else setReady(true)
            })
        return () => { gone = true }
    }, [orgId])

    const load = useCallback(async () => {
        if (!provider) return
        const [integ, map, mems] = await Promise.all([
            supabase.from("org_phone_integrations")
                .select("id, provider, target, created_at, last_event_at")
                .eq("org_id", orgId).eq("provider", provider)
                .order("created_at", { ascending: false }),
            supabase.from("phone_extension_map")
                .select("extension, user_id")
                .eq("org_id", orgId).eq("provider", provider),
            supabase.rpc("get_org_members_with_email", { p_org: orgId }),
        ])
        // Before the migration is live the tables don't exist: say "not yet"
        // rather than showing a broken form.
        if (integ.error || map.error) { setReady(false); return }
        setReady(true)
        setRows((integ.data ?? []) as IntegrationRow[])
        const m = (map.data ?? []) as ExtRow[]
        setExts(m)
        const people = ((mems.data ?? []) as Member[])
        setMembers(people)
        const d: Record<string, string> = {}
        for (const p of people) d[p.user_id] = m.filter(r => r.user_id === p.user_id).map(r => r.extension).join(", ")
        setDraft(d)
    }, [orgId, provider])

    useEffect(() => { load() }, [load])

    const current = rows[0] ?? null

    async function createUrl() {
        if (!provider) return
        if (current && !window.confirm(c.regenerateConfirm)) return
        if (target === "vault" && !VAULT_URL) { setMsg({ text: c.vaultMissing, err: true }); return }
        setBusy("url"); setMsg(null)
        try {
            const { data: { user } } = await supabase.auth.getUser()
            const token = newToken()
            const { data: created, error } = await supabase.from("org_phone_integrations")
                .insert({ org_id: orgId, provider, target, token_hash: await sha256Hex(token), created_by: user?.id ?? null })
                .select("id").single()
            if (error || !created) { setMsg({ text: c.saveError, err: true }); return }
            // Retire every older URL for this provider. If this fails the old
            // URL still works next to the new one; deleting is retried by the
            // next "Create a new URL".
            const old = rows.map(r => r.id).filter(x => x !== created.id)
            if (old.length) await supabase.from("org_phone_integrations").delete().in("id", old)
            setShownUrl(webhookUrl(target, provider, token))
            setCopied(false)
            await load()
        } finally {
            setBusy(null)
        }
    }

    async function disconnect() {
        if (!provider) return
        if (!window.confirm(c.disconnectConfirm)) return
        setBusy("disconnect"); setMsg(null)
        const { error } = await supabase.from("org_phone_integrations").delete().eq("org_id", orgId).eq("provider", provider)
        setBusy(null)
        if (error) { setMsg({ text: c.saveError, err: true }); return }
        setShownUrl(null)
        await load()
    }

    async function saveExtensions() {
        if (!provider) return
        setExtMsg(null)
        // extension → user, from the form. Validate before touching anything.
        const want = new Map<string, string>()
        for (const m of members) {
            for (const e of parseExts(draft[m.user_id] ?? "")) {
                if (e.length > 32) { setExtMsg({ text: c.extBad, err: true }); return }
                const owner = want.get(e)
                if (owner && owner !== m.user_id) { setExtMsg({ text: c.extTaken(e), err: true }); return }
                want.set(e, m.user_id)
            }
        }
        setBusy("ext")
        try {
            // Rows whose extension was removed or moved to someone else go
            // first, so the upsert below never collides with a stale owner.
            const drop = exts.filter(r => want.get(r.extension) !== r.user_id).map(r => r.extension)
            if (drop.length) {
                const { error } = await supabase.from("phone_extension_map").delete()
                    .eq("org_id", orgId).eq("provider", provider).in("extension", drop)
                if (error) { setExtMsg({ text: c.saveError, err: true }); return }
            }
            const have = new Set(exts.filter(r => want.get(r.extension) === r.user_id).map(r => r.extension))
            const add = [...want.entries()].filter(([e]) => !have.has(e))
                .map(([extension, user_id]) => ({ org_id: orgId, provider, extension, user_id, updated_at: new Date().toISOString() }))
            if (add.length) {
                const { error } = await supabase.from("phone_extension_map")
                    .upsert(add, { onConflict: "org_id,provider,extension" })
                if (error) { setExtMsg({ text: c.saveError, err: true }); return }
            }
            setExtMsg({ text: c.saved, err: false })
            await load()
        } finally {
            setBusy(null)
        }
    }

    const dirty = members.some(m => {
        const now = parseExts(draft[m.user_id] ?? "").sort().join(",")
        const was = exts.filter(r => r.user_id === m.user_id).map(r => r.extension).sort().join(",")
        return now !== was
    })

    return (
        <section aria-labelledby="phone-system" className={CARD + " space-y-4"}>
            <div>
                <h3 id="phone-system" className="font-display text-[15px] font-bold text-[var(--color-text)]">{c.phoneTitle}</h3>
                <p className="text-[13px] text-[var(--color-text-secondary)] mt-0.5 leading-relaxed max-w-3xl">{c.phoneSub}</p>
            </div>

            {ready === null && <p className="text-sm text-[var(--color-muted)]">…</p>}
            {ready === false && <p className="text-sm text-[var(--color-text-secondary)]">{c.notReady}</p>}

            {ready && <>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,16rem)_1fr] items-start">
                    <div className="space-y-1">
                        <label htmlFor="phone-provider" className="text-xs text-[var(--color-text-secondary)] font-medium">{c.provider}</label>
                        <select id="phone-provider" className={INPUT} value={choice}
                            onChange={e => { setChoice(e.target.value as Choice); setShownUrl(null); setMsg(null); setExtMsg(null) }}>
                            <option value="" disabled>{c.providerPick}</option>
                            <option value="mango">{c.providerMango}</option>
                            {SOON.map(n => <option key={n} value={`soon:${n}`}>{n}</option>)}
                            <option value="other">{c.providerOther}</option>
                        </select>
                    </div>
                    <div className="space-y-1 text-xs text-[var(--color-text-secondary)] sm:pt-6">
                        {choice === "" ? <p>{c.phonePickFirst}</p>
                        : choice === "other" ? <p>{c.providerOtherSoon}</p>
                        : !provider ? <p>{c.providerSoon(choice.slice(5))}</p>
                        : current ? <>
                            <p className="text-sm text-[var(--color-good)] font-semibold">{c.connectedSince(fmt(current.created_at))}</p>
                            <p>{current.last_event_at ? c.lastEvent(fmt(current.last_event_at)) : c.noEventsYet}</p>
                            {current.target === "vault" && <p>{c.targetVault}</p>}
                        </> : <p>{c.notConnected}</p>}
                    </div>
                </div>

                {provider && <>
                {shownUrl ? (
                    <div className="rounded-xl border border-[var(--color-accent-light)] bg-[var(--color-accent-subtle)] p-4 space-y-2">
                        <p className="text-sm font-semibold text-[var(--color-text)]">{c.urlTitle}</p>
                        <p className="text-xs text-[var(--color-text-secondary)]">{c.urlBody}</p>
                        <div className="flex gap-2 items-center">
                            <code className="flex-1 min-w-0 break-all text-xs font-mono bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2">{shownUrl}</code>
                            <button className={BTN_GHOST} onClick={() => { navigator.clipboard?.writeText(shownUrl).then(() => setCopied(true)).catch(() => {}) }}>
                                {copied ? c.copied : c.copy}
                            </button>
                        </div>
                        <button className={BTN_PRIMARY} onClick={() => setShownUrl(null)}>{c.done}</button>
                    </div>
                ) : (
                    <div className="flex flex-wrap items-center gap-3">
                        <button className={BTN_PRIMARY} onClick={createUrl} disabled={busy !== null}>
                            {busy === "url" ? c.generating : current ? c.regenerate : c.generate}
                        </button>
                        {current && (
                            <button className={BTN_DANGER} onClick={disconnect} disabled={busy !== null}>{c.disconnect}</button>
                        )}
                    </div>
                )}
                {msg && <p className={`text-xs ${msg.err ? "text-red-600" : "text-[var(--color-good)]"}`}>{msg.text}</p>}

                <div className="border-t border-[var(--color-line-soft,var(--color-border))] pt-4 space-y-3">
                    <div>
                        <h4 className="text-sm font-semibold text-[var(--color-text)]">{c.extTitle}</h4>
                        <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{c.extSub}</p>
                    </div>
                    {members.length === 0 ? (
                        <p className="text-xs text-[var(--color-muted)]">{c.noMembers}</p>
                    ) : (
                        <table className="w-full text-sm max-w-2xl">
                            <thead>
                                <tr className="text-left text-[10.5px] uppercase tracking-wide text-[var(--color-muted)] border-b border-[var(--color-border)]">
                                    <th className="py-2 pr-3 font-semibold">{c.member}</th>
                                    <th className="py-2 font-semibold w-40">{c.extension}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--color-line-soft)]">
                                {members.map(m => (
                                    <tr key={m.user_id}>
                                        <td className="py-2 pr-3">
                                            <span className="block text-[var(--color-text)] truncate">{m.full_name || m.email || m.user_id.slice(0, 8)}</span>
                                            {m.full_name && m.email && <span className="block text-xs text-[var(--color-muted)] truncate">{m.email}</span>}
                                        </td>
                                        <td className="py-2">
                                            <input className={INPUT} value={draft[m.user_id] ?? ""}
                                                aria-label={`${c.extension}: ${m.full_name || m.email || ""}`}
                                                placeholder={c.extPlaceholder}
                                                onChange={e => setDraft({ ...draft, [m.user_id]: e.target.value })} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    <div className="flex items-center gap-3">
                        <button className={BTN_PRIMARY} onClick={saveExtensions} disabled={busy !== null || !dirty}>
                            {busy === "ext" ? c.saving : c.save}
                        </button>
                        {extMsg && <span className={`text-xs ${extMsg.err ? "text-red-600" : "text-[var(--color-good)]"}`}>{extMsg.text}</span>}
                    </div>
                </div>
                </>}
            </>}
        </section>
    )
}
