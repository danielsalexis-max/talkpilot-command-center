"use client"

import Link from "next/link"
import type { Route } from "next"
import { usePathname, useRouter } from "next/navigation"
import { supabase } from "@/lib/supabase"
import { useEffect, useRef, useState } from "react"
import { applySkin, getSkinPref, setSkinPref, watchSystemSkin } from "@/lib/skin"
import { useLocale, useT } from "@/i18n/LocaleProvider"
import { demoBookingUrl } from "@/lib/demoBooking"
import { LocaleSwitcher } from "@/components/LocaleSwitcher"
import { teamTemplatesDict } from "@/i18n/teamTemplates"
import { initTeamsAnalytics, identifyTeamsUser, groupOrg, resetTeamsAnalytics, hjStateChange, enterPhiSafeMode, allowRecordings } from "@/lib/teamsAnalytics"

/// Client-side chrome — the Boardroom sidebar. Split out of the root layout so
/// layout.tsx can stay a server component and export metadata.
///
/// IA (D-162): Home / Calls / Team / Coaching / Insights / Playbook / Settings.
/// The old flat top-nav + "Admin" gear is gone: the coaching library lives
/// under Playbook, org administration under Settings.

interface NavItem { href: Route; label: string; icon: React.ReactNode; match: (p: string) => boolean; attention?: boolean; group?: "setup" | "results" }

const ICONS = {
    home: <path strokeLinecap="round" strokeLinejoin="round" d="M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5" />,
    calls: <path strokeLinecap="round" strokeLinejoin="round" d="M4 5h16v12H9l-5 4V5z" />,
    team: (
        <>
            <circle cx="9" cy="8" r="3.2" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 20c0-3 2.5-5 5.5-5s5.5 2 5.5 5M16 5.5a3 3 0 0 1 0 5.5M17.5 15.2c1.9.6 3 2 3 4.8" />
        </>
    ),
    coaching: (
        <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v3M12 18v3M3 12h3M18 12h3" />
            <circle cx="12" cy="12" r="5" />
        </>
    ),
    insights: <path strokeLinecap="round" strokeLinejoin="round" d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
    practice: (
        <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v10.5" />
            <circle cx="12" cy="17.5" r="3" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.5.8 4 2 4.5 3.6" />
        </>
    ),
    playbook: <path strokeLinecap="round" strokeLinejoin="round" d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15zM4 18.5A2.5 2.5 0 0 1 6.5 16H20" />,
    // A double helix, simplified to two crossing strands and their rungs.
    dna: (
        <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M7 3c0 6 10 6 10 9s-10 3-10 9M17 3c0 6-10 6-10 9s10 3 10 9" />
            <path strokeLinecap="round" d="M8.2 6h7.6M8.2 18h7.6" />
        </>
    ),
    apps: (
        <>
            <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
            <path strokeLinecap="round" d="M10.8 5.6h2.4" />
        </>
    ),
    templates: (
        <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 3h9l4 4v14H6z" />
            <path strokeLinecap="round" d="M9 11h7M9 15h7M9 7h4" />
        </>
    ),
    settings: (
        <>
            <circle cx="12" cy="12" r="3" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z" />
        </>
    ),
}

export default function AppShell({ children }: { children: React.ReactNode }) {
    const pathname = usePathname()
    const router = useRouter()
    const t = useT()
    const { locale } = useLocale()
    const [email, setEmail]           = useState<string | null>(null)
    const [orgName, setOrgName]       = useState<string | null>(null)
    const [visibility, setVisibility] = useState<string | null>(null)
    const [menuOpen, setMenuOpen]     = useState(false)
    const [dark, setDark]             = useState(false)
    const [trialEndsAt, setTrialEndsAt] = useState<string | null>(null)
    const [role, setRole]             = useState<string | null>(null)
    /// null = not resolved yet, false = signed in with no workspace at all.
    const [hasWorkspace, setHasWorkspace] = useState<boolean | null>(null)
    const [signedIn, setSignedIn] = useState<boolean | null>(null)
    /// Whether the workspace is allowed to be USED: a live subscription, an
    /// unexpired trial, or an invoice-billed plan. null while resolving.
    /// Under demo-first (D-192 #8) an unpaid org exists but is not usable —
    /// without this gate its dashboard was fully reachable forever, so nobody
    /// ever had a reason to finish checkout (found when the owner backed out
    /// of the wizard's billing step and landed on a working dashboard).
    const [entitled, setEntitled] = useState<boolean | null>(null)
    /// Nav attention dots — off until proven needed, so a slow or failed count
    /// never invents an alarm.
    const [needsSetup, setNeedsSetup] = useState(false)
    const [needsTeam, setNeedsTeam]   = useState(false)
    /// HIPAA mode (D-1141): Team DNA and Templates leave the nav, and the page
    /// runs with no PostHog or Hotjar.
    const [hipaa, setHipaa] = useState(false)
    const isPublic = pathname === "/login" || pathname.startsWith("/accept-invite")
        || pathname.startsWith("/start") || pathname.startsWith("/reset-password")
        || pathname.startsWith("/connected")
        || pathname.startsWith("/appsumo")
        || pathname.startsWith("/oauth")
        || pathname.startsWith("/developers")   // D-1063: public API reference

    // A brand-new account has nowhere to be yet: it used to land on the full
    // dashboard — nav, Calls, Settings, all empty — with a small "no workspace"
    // card in the middle, so the first thing a new customer saw was a product
    // that looked broken. Send them to the wizard instead, which is the only
    // thing they can actually do.
    //
    // Keyed on MEMBERSHIP, deliberately, not on `get_org_context()`: that RPC
    // also returns null for a SUSPENDED org, and bouncing a suspended owner to
    // /start would trap them away from the Billing page they need to reach to
    // fix it.
    useEffect(() => {
        if (isPublic || hasWorkspace !== false) return
        router.replace("/start")
    }, [isPublic, hasWorkspace, router])

    // B2B analytics (D-636): PostHog + Hotjar on every page of the app.
    useEffect(() => { initTeamsAnalytics() }, [])

    // Hotjar: each client-side route change is its own page. The first
    // render is skipped, Hotjar already records the landing URL itself.
    const firstPath = useRef(true)
    useEffect(() => {
        if (firstPath.current) { firstPath.current = false; return }
        hjStateChange(window.location.pathname + window.location.search)
    }, [pathname])

    useEffect(() => {
        applySkin()
        setDark(document.documentElement.dataset.skin === "dark")
        return watchSystemSkin()
    }, [])

    useEffect(() => {
        supabase.auth.getUser().then(({ data }) => {
            setEmail(data.user?.email ?? null)
            if (data.user) identifyTeamsUser(data.user.id, data.user.email)
            setSignedIn(!!data.user)
            if (!data.user) {
                // Nobody signed in, so no workspace and no call content:
                // recordings are fine (the /start wizard depends on them).
                allowRecordings()
                // Signed out. The page itself routes to /login; unblock the
                // render so it can, instead of holding a spinner forever.
                setHasWorkspace(true)
                return
            }
            // The Command Center is the manager surface. A plain member landing
            // here (e.g. via the accept-invite footer link) saw a half-empty
            // dashboard instead of being pointed at the app (D-171) — RLS kept
            // the data safe, but the UX read as broken. Resolve the role and
            // gate below.
            supabase.from("org_members").select("role")
                .eq("user_id", data.user.id).eq("status", "active").maybeSingle()
                .then(({ data: m }) => {
                    setRole(m?.role ?? null)
                    setHasWorkspace(!!m)
                })
        })
        supabase.rpc("get_org_context").then(({ data, error }) => {
            if (error) {
                // A transient RPC failure must not lock a paying customer out
                // behind the billing gate — fail open; RLS still protects data.
                // Recordings stay OFF though (D-1141): without the answer we
                // can't rule out HIPAA mode.
                setEntitled(true)
                return
            }
            if (data?.hipaa === true) {
                enterPhiSafeMode()
                setHipaa(true)
            } else {
                allowRecordings()
            }
            if (!data?.org_id) {
                // No context: either no workspace (handled via hasWorkspace) or
                // a SUSPENDED org — the RPC returns null for those. Either way
                // there is no entitled dashboard to show.
                setEntitled(false)
                return
            }
            supabase.from("organizations").select("name, visibility, plan, trial_ends_at, stripe_subscription_id").eq("id", data.org_id).single()
                .then(({ data: o }) => {
                    if (!o) { setEntitled(false); return }
                    setOrgName(o.name); setVisibility(o.visibility)
                    groupOrg(data.org_id, { name: o.name, plan: o.plan, on_trial: !!o.trial_ends_at, subscribed: !!o.stripe_subscription_id })
                    if (o.trial_ends_at && !o.stripe_subscription_id) setTrialEndsAt(o.trial_ends_at)
                    setEntitled(
                        !!o.stripe_subscription_id
                        || (!!o.trial_ends_at && new Date(o.trial_ends_at) > new Date())
                        || ["business", "enterprise"].includes(o.plan ?? "")
                    )
                })

            // Attention dots. Four head-only counts, deliberately fired after
            // the shell has already rendered — a nav badge is never worth
            // delaying the page for, and any failure just leaves the dots off.
            Promise.all([
                supabase.from("org_playbooks").select("id", { count: "exact", head: true })
                    .eq("org_id", data.org_id).eq("status", "active"),
                supabase.from("org_objections").select("id", { count: "exact", head: true })
                    .eq("org_id", data.org_id).eq("active", true),
                supabase.from("org_members").select("user_id", { count: "exact", head: true })
                    .eq("org_id", data.org_id).eq("status", "active"),
                supabase.from("org_invites").select("id", { count: "exact", head: true })
                    .eq("org_id", data.org_id).is("accepted_at", null).is("revoked_at", null)
                    .gt("expires_at", new Date().toISOString()),
            ]).then(([pb, obj, mem, inv]) => {
                // Same required bar the Home checklist uses (D-175): an active
                // playbook and enough objections to actually coach a call.
                setNeedsSetup((pb.count ?? 0) < 1 || (obj.count ?? 0) < 3)
                // Nobody but the owner, and nobody invited — the workspace has
                // no team yet, which is the one thing Teams is for.
                setNeedsTeam((mem.count ?? 0) <= 1 && (inv.count ?? 0) === 0)
            }).catch(() => {})
        })
    }, [])

    // Close the mobile drawer on route change.
    useEffect(() => { setMenuOpen(false) }, [pathname])

    function toggleSkin() {
        const nowDark = document.documentElement.dataset.skin !== "dark"
        setSkinPref(nowDark ? "dark" : "light")
        setDark(nowDark)
    }

    // Playbook sits second (2026-08-27): everything an owner configures lives
    // behind it, and in a workspace's first weeks it is the most-visited page —
    // it used to be second-to-last, under pages that show data a new org does
    // not have yet. Calls/Review/Team follow, which is roughly the order they
    // become useful.
    // Two groups (D-736, 2026-10-28): what you set up so the coach knows how
    // your team sells, then what came back from real calls. Team DNA stays
    // first among the setup pages (D-630): it writes a playbook from your best
    // rep, the highest-leverage setup action. Templates moved up next to
    // Playbook because both decide what reps get; it used to sit after Practice.
    const nav: NavItem[] = [
        { href: "/",          label: t.nav.home,     icon: ICONS.home,     match: p => p === "/" },
        // HIPAA v1 is core only (D-1141): Team DNA reads call transcripts,
        // which a HIPAA workspace keeps in the vault, so it is off.
        ...(hipaa ? [] : [
            { href: "/dna" as Route, label: t.nav.teamDna, icon: ICONS.dna, match: (p: string) => p.startsWith("/dna"), group: "setup" as const },
        ]),
        { href: "/playbook",  label: t.nav.playbook, icon: ICONS.playbook, match: p => p.startsWith("/playbook"),
          attention: needsSetup, group: "setup" },
        // Team wording templates (D-770): how the team's CRM note, task and
        // follow-up email look. Managers set these too, so it is not inside
        // Settings, which they don't see.
        // Off in HIPAA mode: the CRM note, follow-up email and Slack recap
        // they shape are all off there (D-1141).
        ...(hipaa ? [] : [
            { href: "/templates" as Route, label: teamTemplatesDict[locale].nav, icon: ICONS.templates, match: (p: string) => p.startsWith("/templates"), group: "setup" as const },
        ]),
        // Practice is its own page (D-192): Review is about calls that already
        // happened, practice is about the next one.
        { href: "/practice",  label: t.nav.practice, icon: ICONS.practice, match: p => p.startsWith("/practice"), group: "setup" },
        // Review merged into Calls as its "Needs review" filter (D-615) — the
        // queue was a strict subset of this table, and a second nav item for a
        // subset read as a second product. /coaching redirects.
        { href: "/calls",     label: t.nav.calls,    icon: ICONS.calls,    match: p => p.startsWith("/calls") || p.startsWith("/scorecard") || p.startsWith("/coaching"), group: "results" },
        { href: "/team",      label: t.nav.team,     icon: ICONS.team,     match: p => p.startsWith("/team"),
          attention: needsTeam, group: "results" },
        // Managers can't edit org settings or billing (RLS would silently
        // refuse) — don't show them doors they can't open.
        ...(role === "manager" ? [] : [
            { href: "/settings" as Route, label: t.nav.settings, icon: ICONS.settings, match: (p: string) => p.startsWith("/settings") || p.startsWith("/admin") },
        ]),
        // Every role, including the owner (D-230). The download screen used to
        // exist only inside accept-invite, so the person paying had no way to
        // install the thing they were paying for.
        { href: "/apps" as Route, label: t.nav.getApp, icon: ICONS.apps, match: (p: string) => p.startsWith("/apps") },
    ]

    const NavLink = ({ n }: { n: NavItem }) => {
        const active = n.match(pathname)
        return (
            <Link
                href={n.href}
                className={`flex items-center gap-2.5 h-9 px-2.5 rounded-[9px] text-[14.5px] transition-colors ${
                    active
                        ? "bg-[var(--color-accent-subtle)] text-[var(--color-text)] font-semibold"
                        : "text-[var(--color-text-secondary)] font-medium hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
                }`}
            >
                <svg className={`w-[18px] h-[18px] shrink-0 ${active ? "text-[var(--color-accent)]" : "text-[var(--color-text-secondary)]"}`}
                    fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    {n.icon}
                </svg>
                {n.label}
                {/* A section that needs the owner's attention says so where
                    they already look, instead of waiting to be discovered. */}
                {n.attention && (
                    <span
                        className="ml-auto h-1.5 w-1.5 rounded-full bg-[var(--color-warn-solid)] shrink-0"
                        aria-label={t.nav.needsAttention}
                        title={t.nav.needsAttention}
                    />
                )}
            </Link>
        )
    }

    /// The apps' round light/dark button (D-586), next to who's signed in.
    const SkinButton = () => (
        <button
            onClick={toggleSkin}
            aria-label={dark ? t.nav.lightMode : t.nav.darkMode}
            title={dark ? t.nav.lightMode : t.nav.darkMode}
            className="w-9 h-9 shrink-0 rounded-full grid place-items-center border border-[var(--color-border-strong)] text-[var(--color-text-secondary)] hover:text-[var(--color-text)] hover:bg-[var(--color-hover)] transition-colors"
        >
            <svg className="w-[17px] h-[17px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                {dark
                    ? <><circle cx="12" cy="12" r="4" /><path strokeLinecap="round" d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>
                    : <path strokeLinecap="round" strokeLinejoin="round" d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />}
            </svg>
        </button>
    )

    const initials = (email ?? "").split("@")[0].split(/[._+-]+/).filter(Boolean).map(w => w[0]).join("").slice(0, 2).toUpperCase() || "·"

    /// Who's signed in, as the apps show it: a small card at the foot of the
    /// sidebar with initials, the account, sign out and the theme button.
    const MeCard = () => (
        <div className="flex items-center gap-2.5 p-2 pl-2.5 rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)]">
            <span className="w-8 h-8 shrink-0 rounded-full grid place-items-center bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)] text-[11px] font-semibold">
                {initials}
            </span>
            <span className="min-w-0 flex-1">
                {email && <span className="block text-[12.5px] font-semibold text-[var(--color-text)] truncate">{email}</span>}
                <SignOut />
            </span>
            <SkinButton />
        </div>
    )

    const SignOut = ({ className = "" }: { className?: string }) => (
        <button
            onClick={() => supabase.auth.signOut({ scope: "local" }).then(resetTeamsAnalytics).then(() => { window.location.href = "/login" })}
            className={`text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors ${className}`}
        >
            {t.common.signOut}
        </button>
    )

    const Brand = () => (
        <Link href="/" className="block min-w-0" aria-label="TalkPilot Teams">
            <span className="flex items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={dark ? "/wordmark-dark.png" : "/wordmark-light.png"} alt="TalkPilot" className="h-[26px] w-auto shrink-0" />
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] px-1.5 py-0.5 rounded-md bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)]">Teams</span>
            </span>
            {orgName && <span className="block mt-1.5 text-[12px] text-[var(--color-text-secondary)] truncate">{orgName}</span>}
        </Link>
    )

    /// The apps' background (D-586): glows, a faint grid and a few sparkles.
    const Sky = () => (
        <div className="tp-sky" aria-hidden>
            <div className="glow g1" /><div className="glow g2" /><div className="glow g3" />
            <div className="grid" />
            {[
                // Edges only, so a sparkle never sits behind page text.
                { l: "97%", t: "16%", s: 12, d: "0s" },
                { l: "94%", t: "52%", s: 9,  d: "2.6s" },
                { l: "98%", t: "84%", s: 11, d: "4.4s" },
                { l: "62%", t: "96%", s: 9,  d: "1.4s" },
            ].map((p, i) => (
                <svg key={i} className="spark" style={{ left: p.l, top: p.t, width: p.s, height: p.s, animationDelay: p.d }} viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 0c.7 6.3 5.7 11.3 12 12-6.3.7-11.3 5.7-12 12-.7-6.3-5.7-11.3-12-12C6.3 11.3 11.3 6.3 12 0z" />
                </svg>
            ))}
        </div>
    )

    if (isPublic) return (
        <main className="relative">
            <Sky />
            <div className="relative z-[1]">{children}</div>
            <LocaleSwitcher variant="floating" />
        </main>
    )

    // Nothing is painted until we know whether this account has a workspace.
    // Rendering first and redirecting after is what made a brand-new account
    // see the whole empty dashboard flash by on its way to the wizard — the
    // membership query is a round-trip, and the dashboard paints long before
    // it answers.
    if (hasWorkspace === null) return (
        <main className="min-h-screen bg-[var(--color-bg)] flex items-center justify-center">
            <span className="text-sm text-[var(--color-muted)]">{t.common.loading}</span>
        </main>
    )
    // Resolved to "no workspace": the redirect in the effect above is already
    // in flight. Holding the placeholder keeps the dashboard from appearing in
    // the gap before the route changes.
    if (hasWorkspace === false) return (
        <main className="min-h-screen bg-[var(--color-bg)] flex items-center justify-center">
            <span className="text-sm text-[var(--color-muted)]">{t.common.loading}</span>
        </main>
    )

    // A workspace exists — hold the paint until we also know whether it is
    // ENTITLED, or the unpaid dashboard flashes by exactly the way the empty
    // one used to. Signed-out visitors skip this: their page routes to /login.
    if (signedIn && entitled === null) return (
        <main className="min-h-screen bg-[var(--color-bg)] flex items-center justify-center">
            <span className="text-sm text-[var(--color-muted)]">{t.common.loading}</span>
        </main>
    )

    // Workspace exists but billing was never activated (or the org is
    // suspended). Everything except Settings — where Billing lives — is
    // replaced by the activation gate. Settings stays reachable on purpose:
    // it is the only page that can fix the situation.
    if (signedIn && entitled === false && !pathname.startsWith("/settings")) {
        const canPay = role === "owner" || role === "admin"
        return (
            <main className="min-h-screen bg-[var(--color-bg)] flex items-center justify-center px-4">
                <div className="w-full max-w-sm text-center space-y-5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/brand-mark.png" alt="" className="w-12 h-12 object-contain mx-auto" />
                    <div>
                        <h1 className="text-xl font-semibold text-[var(--color-text)]">{t.billingGate.title}</h1>
                        <p className="text-sm text-[var(--color-text-secondary)] mt-2">
                            {canPay ? t.billingGate.bodyOwner : t.billingGate.bodyMember}
                        </p>
                    </div>
                    {canPay && (
                        <div className="space-y-2">
                            <Link href={"/settings?tab=billing" as Route}
                                className="block w-full py-2.5 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] text-[var(--btn-ink)] text-sm font-medium rounded-lg transition-colors">
                                {t.billingGate.addBilling}
                            </Link>
                            <a href={demoBookingUrl(locale, "billing gate")} target="_blank" rel="noopener noreferrer"
                                className="block w-full py-2.5 bg-[var(--color-surface)] border border-[var(--color-border)] hover:border-[var(--color-muted)] text-sm font-medium text-[var(--color-text)] rounded-lg transition-colors">
                                {t.billingGate.bookDemo}
                            </a>
                        </div>
                    )}
                    <button onClick={() => supabase.auth.signOut({ scope: "local" }).then(resetTeamsAnalytics).then(() => location.assign("/login"))}
                        className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">
                        {t.common.signOut}
                    </button>
                </div>
            </main>
        )
    }

    // Members get coached in the app, not administered here. Managers, admins
    // and owners pass through; everyone else gets pointed at the right door.
    if (role === "member") return (
        <main className="min-h-screen bg-[var(--color-bg)] flex items-center justify-center px-4">
            <div className="w-full max-w-sm text-center space-y-5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/brand-mark.png" alt="" className="w-12 h-12 object-contain mx-auto" />
                <div>
                    <h1 className="text-xl font-semibold text-[var(--color-text)]">
                        {t.memberGate.title}
                    </h1>
                    <p className="text-sm text-[var(--color-text-secondary)] mt-2">
                        {t.memberGate.body1} <span className="font-medium text-[var(--color-text)]">{orgName ?? t.memberGate.yourWorkspace}</span>{" "}
                        {t.memberGate.body2}
                    </p>
                </div>
                <div className="space-y-2">
                    <a href="https://apps.apple.com/app/id6763953639" target="_blank" rel="noreferrer"
                        className="block w-full py-2.5 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] text-[var(--btn-ink)] text-sm font-medium rounded-lg transition-colors">
                        {t.memberGate.getIphone}
                    </a>
                    <a href="https://play.google.com/store/apps/details?id=co.talkpilot.android" target="_blank" rel="noreferrer"
                        className="block w-full py-2.5 bg-[var(--color-surface)] border border-[var(--color-border)] hover:border-[var(--color-muted)] text-sm font-medium text-[var(--color-text)] rounded-lg transition-colors">
                        {t.memberGate.getAndroid}
                    </a>
                    <a href="https://github.com/danielsalexis-max/talkpilot-releases/releases/latest" target="_blank" rel="noreferrer"
                        className="block w-full py-2.5 bg-[var(--color-surface)] border border-[var(--color-border)] hover:border-[var(--color-muted)] text-sm font-medium text-[var(--color-text)] rounded-lg transition-colors">
                        {t.memberGate.getMac}
                    </a>
                </div>
                <p className="text-xs text-[var(--color-muted)]">
                    {t.memberGate.askAdmin}
                </p>
                <button onClick={() => supabase.auth.signOut({ scope: "local" }).then(resetTeamsAnalytics).then(() => { window.location.href = "/login" })}
                    className="text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text)] underline">
                    {t.common.signOut}
                </button>
            </div>
            <LocaleSwitcher variant="floating" />
        </main>
    )

    // Settings and the app download sit under a divider, like Get Pro and
    // Settings do in the apps' sidebar.
    const footerHrefs = new Set<string>(["/settings", "/apps"])
    const GroupedNav = ({ items }: { items: NavItem[] }) => {
        const groupLabel = { setup: t.nav.groupSetup, results: t.nav.groupResults }
        return (
            <>
                {items.map((n, i) => {
                    const startsGroup = n.group && n.group !== items[i - 1]?.group
                    return (
                        <div key={n.href}>
                            {startsGroup && (
                                <span className="block px-2.5 pt-4 pb-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-[var(--color-text-secondary)]">
                                    {groupLabel[n.group!]}
                                </span>
                            )}
                            <NavLink n={n} />
                        </div>
                    )
                })}
            </>
        )
    }

    const mainNav = nav.filter(n => !footerHrefs.has(n.href))
    const footNav = nav.filter(n => footerHrefs.has(n.href))

    const TrialChip = () => {
        if (!trialEndsAt) return null
        const days = Math.max(0, Math.ceil((new Date(trialEndsAt).getTime() - Date.now()) / 86400e3))
        return (
            <Link href="/settings?tab=billing"
                className={`flex items-center justify-between rounded-xl px-2.5 py-2 text-[11.5px] font-medium transition-colors ${
                    days <= 3 ? "bg-[var(--color-warn-bg)] text-[var(--color-warn)] hover:bg-[var(--color-warn-bg-strong)]"
                              : "bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)] hover:bg-[var(--color-hover)]"}`}>
                <span>{t.nav.trialChip(days)}</span>
                <span className="font-semibold">{t.nav.addBilling}</span>
            </Link>
        )
    }

    const VisibilityCard = () => visibility ? (
        <div className="flex items-start gap-2 rounded-xl px-2.5 py-2 bg-[var(--color-surface)] border border-[var(--color-border)]">
            <svg className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--color-accent)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6l8-3z" />
            </svg>
            <p className="text-[11px] leading-snug text-[var(--color-text-secondary)]">
                <strong className="text-[var(--color-text)]">{t.nav.visibilityCardTitle(t.data.visibility[visibility] ?? visibility)}</strong><br />
                {t.nav.visibilityCardSub}
            </p>
        </div>
    ) : null

    return (
        <div className="relative flex min-h-screen">
            <Sky />
            {/* ── Sidebar (md+) ── */}
            <aside className="tp-side relative z-[1] hidden md:flex flex-col w-[232px] shrink-0 sticky top-0 h-screen border-r border-[var(--color-border)] px-3 pt-[18px] pb-3.5">
                <div className="px-2 pb-5"><Brand /></div>
                <nav className="flex flex-col gap-0.5">
                    <GroupedNav items={mainNav} />
                    {footNav.length > 0 && <span className="block h-px bg-[var(--color-border)] mx-2 my-2.5" />}
                    {footNav.map(n => <NavLink key={n.href} n={n} />)}
                </nav>
                <div className="mt-auto flex flex-col gap-2.5">
                    <TrialChip />
                    <VisibilityCard />
                    <div className="px-1"><LocaleSwitcher /></div>
                    <MeCard />
                </div>
            </aside>

            {/* ── Mobile top bar + drawer ── */}
            <div className="relative z-[1] flex-1 min-w-0 flex flex-col">
                <header className="tp-side md:hidden sticky top-0 z-50 border-b border-[var(--color-border)]">
                    <div className="px-4 h-14 flex items-center justify-between">
                        <Brand />
                        <button
                            onClick={() => setMenuOpen(o => !o)}
                            aria-label={t.nav.toggleMenu}
                            aria-expanded={menuOpen}
                            className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)] transition-colors"
                        >
                            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                {menuOpen
                                    ? <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                    : <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />}
                            </svg>
                        </button>
                    </div>
                    {menuOpen && (
                        <nav className="border-t border-[var(--color-border)] px-3 py-3 space-y-0.5">
                            <GroupedNav items={mainNav} />
                            {footNav.length > 0 && <span className="block h-px bg-[var(--color-border)] mx-2 my-2.5" />}
                            {footNav.map(n => <NavLink key={n.href} n={n} />)}
                            <div className="px-1 py-2"><LocaleSwitcher /></div>
                            <MeCard />
                        </nav>
                    )}
                </header>
                <main className="flex-1 w-full max-w-[1180px] mx-auto px-4 sm:px-8 py-6 sm:py-7">
                    {children}
                </main>
            </div>
        </div>
    )
}
