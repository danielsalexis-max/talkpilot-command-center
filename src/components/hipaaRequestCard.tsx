"use client"

/// "Request HIPAA mode" (D-1141). HIPAA mode is a request, not a toggle, and a
/// paid Teams add-on: this card only asks. The hipaa-request edge function
/// emails Alexis and posts to the Teams feed; he sends the BAA and turns the
/// mode on by hand once it is signed. Shown in Settings › Organization while
/// the workspace is not in HIPAA mode. Only owners and admins can send it
/// (the function checks; the card shows why if someone else tries).

import { useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import { useLocale } from "@/i18n/LocaleProvider"
import { intlLocale } from "@/i18n"
import { hipaaCopy } from "@/lib/hipaaCopy"

export function HipaaRequestCard({ orgId }: { orgId: string }) {
    const { locale } = useLocale()
    const c = hipaaCopy(locale)
    const [requestedAt, setRequestedAt] = useState<string | null>(null)
    const [note, setNote] = useState("")
    const [sending, setSending] = useState(false)
    const [err, setErr] = useState<string | null>(null)

    // A request already on file (RLS lets owners and admins read their own
    // org's rows). Before the migration is live this errors and the card
    // simply shows the button.
    useEffect(() => {
        let cancelled = false
        supabase.from("hipaa_requests").select("created_at").eq("org_id", orgId)
            .order("created_at", { ascending: false }).limit(1).maybeSingle()
            .then(({ data }) => { if (!cancelled && data?.created_at) setRequestedAt(data.created_at) })
        return () => { cancelled = true }
    }, [orgId])

    async function send() {
        setSending(true); setErr(null)
        try {
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/hipaa-request`, {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${session?.access_token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ note: note.trim() }),
            })
            const body = await res.json().catch(() => ({})) as { requested_at?: string; error?: string; already_on?: boolean }
            if (res.ok && body.already_on) { window.location.reload(); return }
            if (res.ok && body.requested_at) { setRequestedAt(body.requested_at); return }
            setErr(body.error === "not_admin" ? c.reqNotAdmin : c.reqError)
        } catch {
            setErr(c.reqError)
        } finally {
            setSending(false)
        }
    }

    const date = requestedAt
        ? new Date(requestedAt).toLocaleDateString(intlLocale(locale), { dateStyle: "long" })
        : null

    return (
        <div className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5 shadow-sm space-y-3">
            <div>
                <h3 className="text-sm font-semibold text-[var(--color-text)]">{c.reqTitle}</h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{c.reqBody}</p>
                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{c.reqOff}</p>
            </div>

            {date ? (
                <p role="status" className="text-sm text-[var(--color-text)] bg-[var(--color-accent-subtle)] border border-[var(--color-accent-light)] rounded-lg px-3 py-2">
                    {c.reqSent(date)}
                </p>
            ) : (
                <>
                    <label className="block">
                        <span className="text-xs font-medium text-[var(--color-text)]">{c.reqNoteLabel}</span>
                        <textarea
                            className="mt-1 w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)]"
                            rows={2}
                            maxLength={1000}
                            placeholder={c.reqNotePlaceholder}
                            value={note}
                            onChange={e => setNote(e.target.value)}
                        />
                    </label>
                    <div className="flex items-center gap-3">
                        <button
                            onClick={send}
                            disabled={sending}
                            className="px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] disabled:opacity-40 text-[var(--btn-ink)] text-sm font-semibold rounded-lg transition-colors"
                        >{sending ? c.reqSending : c.reqButton}</button>
                        {err && <span role="alert" className="text-xs text-red-600">{err}</span>}
                    </div>
                </>
            )}
        </div>
    )
}
