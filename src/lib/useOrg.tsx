"use client"

import { useCallback, useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import type { OrgInfo } from "@/components/orgTabs"
import { useLocale } from "@/i18n/LocaleProvider"
import { EmailLink } from "@/components/EmailLink"
import { hipaaCopy } from "@/lib/hipaaCopy"

/// Shared org loader for the config surfaces (/playbook, /settings).
/// Mirrors the old Admin page's bootstrap: get_org_context first, then a
/// direct-membership fallback so a suspended org's owner can still reach
/// Billing to reactivate (context returns nothing for suspended orgs —
/// that's the app-side kill switch).
export function useOrg() {
    const [org, setOrg]         = useState<OrgInfo | null>(null)
    const [orgId, setOrgId]     = useState<string | null>(null)
    const [loading, setLoading] = useState(true)
    /// HIPAA mode (D-1141), from get_org_context. A suspended org's context is
    /// null, so this reads false there; such an org has no dashboard anyway.
    const [hipaa, setHipaa]     = useState(false)

    const reload = useCallback(async () => {
        const { data: ctx } = await supabase.rpc("get_org_context")
        let id: string | null = ctx?.org_id ?? null
        setHipaa(ctx?.hipaa === true)
        if (!id) {
            const { data: membership } = await supabase.from("org_members")
                .select("org_id").eq("status", "active").limit(1).maybeSingle()
            id = membership?.org_id ?? null
        }
        if (!id) { setLoading(false); return }
        setOrgId(id)
        const { data } = await supabase.from("organizations")
            .select("id, name, slug, plan, visibility, seats_purchased, status, cancel_at, trial_ends_at, stripe_subscription_id, voice_profile, settings")
            .eq("id", id).single()
        setOrg(data as OrgInfo)
        setLoading(false)
    }, [])

    useEffect(() => { reload() }, [reload])

    return { org, orgId, loading, reload, hipaa }
}

/// Suspension / cancellation banners shared by the config surfaces.
export function OrgBanners({ org }: { org: OrgInfo }) {
    const { t, intl } = useLocale()
    return (
        <>
            {org.status === "suspended" && (
                <div className="bg-red-50 border border-red-200 rounded-xl p-4">
                    <p className="text-sm font-medium text-red-700">{t.orgBanners.suspendedTitle}</p>
                    <p className="text-xs text-red-600 mt-1">
                        {t.orgBanners.suspendedBody1}{" "}
                        <EmailLink email="alexis@talkpilot.co" subject="Reactivate workspace" className="underline">alexis@talkpilot.co</EmailLink>.
                    </p>
                </div>
            )}
            {org.status === "active" && org.cancel_at && (
                <div className="bg-[var(--color-warn-bg)] border border-[var(--color-warn-border)] rounded-xl p-4">
                    <p className="text-sm font-medium text-[var(--color-warn)]">
                        {t.orgBanners.endsTitle(new Date(org.cancel_at).toLocaleDateString(intl, { dateStyle: "long" }))}
                    </p>
                    <p className="text-xs text-[var(--color-warn)] mt-1">
                        {t.orgBanners.endsBody}
                    </p>
                </div>
            )}
        </>
    )
}

/// "HIPAA mode is on" (D-1141): what it means for this workspace, in one card.
/// `body` overrides the general text where a page needs to say what is off
/// on it.
export function HipaaNote({ body }: { body?: string }) {
    const { locale } = useLocale()
    const c = hipaaCopy(locale)
    return (
        <div role="note" className="bg-[var(--color-accent-subtle)] border border-[var(--color-accent-light)] rounded-xl p-4">
            <p className="text-sm font-semibold text-[var(--color-text)]">{c.noteTitle}</p>
            <p className="text-xs text-[var(--color-text-secondary)] mt-1 leading-relaxed">{body ?? c.noteBody}</p>
        </div>
    )
}

/// Just the HIPAA flag (D-1141), for components that don't need the whole org.
/// null until known, so callers can hold back a feature that is off in HIPAA
/// mode instead of flashing it.
export function useHipaa(): boolean | null {
    const [hipaa, setHipaa] = useState<boolean | null>(null)
    useEffect(() => {
        let live = true
        supabase.rpc("get_org_context").then(({ data, error }) => {
            if (!live) return
            // Can't tell: treat as HIPAA, so nothing that is off there shows.
            setHipaa(error ? true : data?.hipaa === true)
        })
        return () => { live = false }
    }, [])
    return hipaa
}
