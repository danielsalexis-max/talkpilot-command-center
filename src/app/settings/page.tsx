"use client"

import Link from "next/link"
import { Suspense, useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { supabase } from "@/lib/supabase"
import { useOrg, OrgBanners, HipaaNote } from "@/lib/useOrg"
import { SettingsTab, BillingTab } from "@/components/orgTabs"
import { SecurityTab, AuditTab } from "@/components/securityTabs"
import { IntegrationsTab } from "@/components/integrationsTab"
import { ApiWebhooksTab } from "@/components/apiWebhooksTab"
import { apiWebhooksCopy } from "@/lib/apiWebhooksCopy"
import { aiSetupCopy } from "@/lib/aiSetup"
import { hipaaCopy } from "@/lib/hipaaCopy"
import { HipaaRequestCard } from "@/components/hipaaRequestCard"
import { ScoringCard } from "@/components/scoringCard"
import { WeeklyEmailCard } from "@/components/weeklyEmailCard"
import { PageSkeleton } from "@/components/homeStates"
import { getSkinPref, setSkinPref, type SkinPref } from "@/lib/skin"
import { useLocale, useT } from "@/i18n/LocaleProvider"
import { useState } from "react"

type Tab = "org" | "integrations" | "api" | "security" | "audit" | "billing"

function AppearanceCard() {
    const t = useT()
    const [pref, setPref] = useState<SkinPref>("light")
    useEffect(() => { setPref(getSkinPref()) }, [])
    return (
        <div className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5 shadow-sm space-y-3">
            <div>
                <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.settingsPage.appearance}</h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-1">
                    {t.settingsPage.appearanceSub}
                </p>
            </div>
            <select
                className="w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)]"
                value={pref}
                onChange={e => { const v = e.target.value as SkinPref; setPref(v); setSkinPref(v) }}
            >
                <option value="light">{t.settingsPage.light}</option>
                <option value="dark">{t.settingsPage.dark}</option>
                <option value="system">{t.settingsPage.matchSystem}</option>
            </select>
        </div>
    )
}

function SettingsPageInner() {
    const router = useRouter()
    const params = useSearchParams()
    const t = useT()
    const { org, orgId, loading, reload, hipaa } = useOrg()
    const { locale } = useLocale()
    const TABS: { key: Tab; label: string }[] = [
        { key: "org",      label: t.settingsPage.tabOrg      },
        // D-802: CRM, tools and the Claude & ChatGPT connector get their own tab.
        { key: "integrations", label: aiSetupCopy(locale).tabTitle },
        // D-1063: Enterprise API keys and webhooks.
        { key: "api",      label: apiWebhooksCopy(locale).tab },
        { key: "security", label: t.settingsPage.tabSecurity },
        { key: "audit",    label: t.settingsPage.tabAudit    },
        { key: "billing",  label: t.settingsPage.tabBilling  },
    ]

    // An unpaid workspace gets exactly ONE settings surface: Billing. The
    // AppShell gate exempts /settings wholesale (it is the road to Billing),
    // which used to leave Org settings, Security & access and the Audit log
    // fully usable before any payment — enforce billing-only here, where the
    // tab param actually lives.
    const entitled = !!org && (
        !!org.stripe_subscription_id
        || (!!org.trial_ends_at && new Date(org.trial_ends_at) > new Date())
        || ["business", "enterprise"].includes(org.plan ?? "")
    )
    const visibleTabs = entitled ? TABS : TABS.filter(tb => tb.key === "billing")
    const raw = params.get("tab")
    const tab: Tab = !entitled ? "billing"
        : raw === "billing" || raw === "security" || raw === "audit" || raw === "integrations" || raw === "api"
        ? (raw as Tab) : "org"
    const setTab = (t: Tab) => router.replace(`/settings?tab=${t}`, { scroll: false })

    useEffect(() => {
        supabase.auth.getUser().then(({ data }) => { if (!data.user) router.replace("/login") })
    }, [router])

    // People moved to Team → Members (D-175); old bookmarks keep working.
    useEffect(() => {
        if (raw === "members") router.replace("/team?tab=members")
    }, [raw, router])

    if (loading) return <PageSkeleton rows={2} />
    if (!orgId || !org) return (
        <div className="text-red-600 text-sm">
            {t.common.adminAccessRequired}
        </div>
    )

    return (
        <div className="space-y-6">
            <div>
                <h1 className="text-2xl font-bold text-[var(--color-text)]">{t.settingsPage.title}</h1>
                <p className="text-sm text-[var(--color-text-secondary)] mt-1">
                    {org.name} · <span className="capitalize">{t.settingsPage.subPlan(org.plan)}</span> {t.settingsPage.subTeamMoved}{" "}
                    <Link href="/team?tab=members" className="text-[var(--color-accent-deep)] font-medium hover:underline">{t.settingsPage.subTeamMovedLink}</Link>
                    {t.settingsPage.subNow ? ` ${t.settingsPage.subNow}` : ""}
                </p>
            </div>

            <OrgBanners org={org} />

            {!entitled && (
                <p className="text-xs text-[var(--color-text-secondary)] bg-[var(--color-accent-subtle)] border border-[var(--color-accent-light)] rounded-lg px-4 py-3">
                    {t.settingsPage.billingLockedNote}
                </p>
            )}

            <div className="border-b border-[var(--color-border)] flex gap-1 overflow-x-auto">
                {visibleTabs.map(t => (
                    <button key={t.key} onClick={() => setTab(t.key)}
                        className={`px-4 py-2 text-sm border-b-2 transition-colors -mb-px whitespace-nowrap ${
                            tab === t.key
                                ? "border-[var(--color-accent)] text-[var(--color-accent-deep)] font-semibold"
                                : "border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
                        }`}
                    >{t.label}</button>
                ))}
            </div>

            {tab === "org" && hipaa && <HipaaNote />}
            {tab === "org" && (
                <SettingsTab org={org} onSaved={reload} extra={<AppearanceCard />} />
            )}
            {/* D-1155: which calls get a score, and what a good call looks like. */}
            {tab === "org" && <ScoringCard orgId={orgId} settings={org.settings} onSaved={reload} />}
            {/* D-1180: the owner's weekly team email; renders nothing for anyone else. */}
            {tab === "org" && <WeeklyEmailCard orgId={orgId} />}
            {/* HIPAA mode is a request, not a toggle (D-1141). */}
            {tab === "org" && !hipaa && <HipaaRequestCard orgId={orgId} />}
            {tab === "integrations" && <IntegrationsTab org={org} onSaved={reload} hipaa={hipaa} />}
            {/* The API is off for HIPAA orgs (api_enabled() says no, D-1141). */}
            {tab === "api" && hipaa && <HipaaNote body={hipaaCopy(locale).apiOff} />}
            {tab === "api" && !hipaa && <ApiWebhooksTab orgId={orgId} org={org} />}
            {tab === "security" && <SecurityTab orgId={orgId} org={org} />}
            {tab === "audit"    && <AuditTab orgId={orgId} />}
            {tab === "billing"  && <BillingTab orgId={orgId} trialEndsAt={org.trial_ends_at ?? null} />}
        </div>
    )
}

export default function SettingsPage() {
    return (
        <Suspense fallback={<PageSkeleton rows={2} />}>
            <SettingsPageInner />
        </Suspense>
    )
}
