"use client"

import { useEffect, useRef, useState } from "react"
import { useParams } from "next/navigation"
import Link from "next/link"
import {
    supabase, askAboutTranscript, type Scorecard, type ScorecardObjection,
    type ScorecardClaim, type AudioChannels
} from "@/lib/supabase"
import { ScoreRing, GradePill, VerdictPill } from "@/components/ScoreRing"
import { AskPanel } from "@/components/AskPanel"
import { useLocale, useT } from "@/i18n/LocaleProvider"
import { firstTurnRef } from "@/lib/weekPlan"
import {
    isVaultScorecard, fetchVaultConversation, fetchVaultScorecard, vaultTranscriptText,
    type VaultConversation, type VaultResult, type VaultScorecard,
} from "@/lib/vault"
import { PhiBox, VaultClaims, VaultOverview, VaultStatus, type VaultState } from "@/components/vaultCall"
import { hipaaCopy } from "@/lib/hipaaCopy"
import { loadFailedReasons, retryScoring, type FailedReason } from "@/lib/failedCalls"
import { explainCopy } from "@/lib/explainCopy"
import { InfoTip } from "@/components/InfoTip"
import { MeetingLine, parseMeeting, type MeetingInfo } from "@/components/callMeeting"
import { isSalesStage } from "@/lib/salesStages"

/// D-929: Home links here with `?at=68-74` (the turn refs the scorer writes)
/// or `?at=end`, to open the call at the moment it talks about.
type Focus = { from: number; to: number } | { end: true }
function parseFocus(at: string | null): Focus | null {
    if (!at) return null
    if (at === "end") return { end: true }
    const ref = firstTurnRef(at)
    if (!ref) return null
    const [a, b] = ref.split("-").map(Number)
    return { from: Math.min(a, b ?? a), to: Math.max(a, b ?? a) }
}

export default function ScorecardPage() {
    const { id } = useParams<{ id: string }>()
    const { t, intl, locale } = useLocale()
    const hc = hipaaCopy(locale)
    const xc = explainCopy(locale)
    const [card, setCard]             = useState<Scorecard | null>(null)
    const [objections, setObjections] = useState<ScorecardObjection[]>([])
    const [claims, setClaims]         = useState<ScorecardClaim[]>([])
    const [comment, setComment]       = useState("")
    const [submitting, setSubmitting] = useState(false)
    const [loading, setLoading]       = useState(true)
    const [activeTab, setActiveTab]   = useState<"overview" | "objections" | "claims" | "transcript" | "coach">("overview")
    const [transcript, setTranscript] = useState<string | null>(null)
    const [transcriptState, setTranscriptState] = useState<"idle" | "loading" | "loaded">("idle")
    const [role, setRole]             = useState<string | null>(null)
    const [excluding, setExcluding]   = useState(false)
    const [deleting, setDeleting]     = useState(false)
    const [deleteError, setDeleteError] = useState<string | null>(null)
    const [failedWhy, setFailedWhy]   = useState<FailedReason>("unknown")
    const [retryState, setRetryState] = useState<"idle" | "sending" | "sent" | "error">("idle")
    const [sentState, setSentState]   = useState<"ok" | "error" | null>(null)
    const [focus, setFocus]           = useState<Focus | null>(null)
    const [focusFallback, setFocusFallback] = useState(false)
    const [audio, setAudio]           = useState<AudioChannels | null>(null)
    const [meeting, setMeeting]       = useState<MeetingInfo | null>(null)
    // HIPAA vault (D-1141). For a vault call, Supabase has only the numbers;
    // the browser reads the rest from the vault with the viewer's own JWT.
    const [vaultMode, setVaultMode]   = useState(false)
    const [vaultScore, setVaultScore] = useState<VaultState<VaultScorecard | null>>("idle")
    const [vaultConv, setVaultConv]   = useState<VaultState<VaultConversation>>("idle")
    // Set in load(), read by the loaders below before React state catches up.
    const vaultRef = useRef<{
        sessionId: string | null
        contentAllowed: boolean
        conv: Promise<VaultResult<VaultConversation>> | null
    }>({ sessionId: null, contentAllowed: false, conv: null })

    // Matches `set_scorecard_excluded` exactly — a broader gate here would just
    // surface the server's raw not_authorized. A rep cannot exclude their own
    // calls: the worst call is the one somebody most wants gone, and the one
    // coaching exists for.
    const canExclude = role === "owner" || role === "admin" || role === "manager"

    async function toggleExcluded(excluded: boolean) {
        if (!card) return
        setExcluding(true)
        const { error } = await supabase.rpc("set_scorecard_excluded", {
            p_scorecard: card.id, p_excluded: excluded, p_reason: null,
        })
        setExcluding(false)
        if (!error) await load()
    }

    // D-1170: re-run grading on a `failed` call, through the same RPC as
    // "Count it again". The row goes back to pending, so say so here.
    async function retry() {
        if (!card) return
        setRetryState("sending")
        const ok = await retryScoring(card.id)
        setRetryState(ok ? "sent" : "error")
        if (ok) setCard({ ...card, status: "pending" })
    }

    // D-1067: deleting the company copy is an owner/admin decision (`delete_team_call`
    // checks the same). The rep keeps their own copy in their personal history.
    const canDelete = role === "owner" || role === "admin"

    async function deleteFromWorkspace() {
        if (!card || !window.confirm(t.calls.deleteConfirm)) return
        setDeleting(true)
        setDeleteError(null)
        const { error } = await supabase.rpc("delete_team_call", { p_scorecard: card.id })
        if (error) {
            setDeleting(false)
            setDeleteError(/call_being_scored/.test(error.message) ? t.calls.deleteBeingScored : t.calls.deleteFailed)
            return
        }
        window.location.replace("/calls")
    }

    useEffect(() => { if (id) load() }, [id])

    async function load() {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) { window.location.replace("/login"); return }
        try {
            const { data: sc } = await supabase
                .from("session_scorecards")
                .select("*")
                .eq("id", id)
                .single()
            setCard(sc as Scorecard)
            if (sc?.status === "failed") loadFailedReasons([sc as Scorecard]).then(r => setFailedWhy(r[sc.id] ?? "unknown"))
            if (sc?.session_source === "plus_conversations" && sc.session_id) { loadAudio(sc.session_id); loadMeeting(sc.session_id) }
            const { data: ctx } = await supabase.rpc("get_org_context")
            setRole((ctx?.member_role as string | null) ?? null)

            if (sc && sc.session_id && isVaultScorecard(sc as Scorecard)) {
                // Same rule as get_scorecard_transcript: the rep reads their
                // own call; anyone else only in a full-transcripts workspace.
                // The summary and Deep Dive follow the transcript.
                let contentAllowed = sc.user_id === user.id
                if (!contentAllowed) {
                    const { data: o } = await supabase.from("organizations")
                        .select("visibility").eq("id", sc.org_id).maybeSingle()
                    contentAllowed = o?.visibility === "full_transcripts"
                }
                vaultRef.current = { sessionId: sc.session_id, contentAllowed, conv: null }
                setVaultMode(true)
                loadVaultScore()
                if (contentAllowed) loadVaultConv()
                else setVaultConv("hidden")
            }

            const [objRes, claimRes] = await Promise.all([
                supabase.from("scorecard_objections").select("*").eq("scorecard_id", id).order("transcript_ts"),
                supabase.from("scorecard_claims").select("*").eq("scorecard_id", id).order("transcript_ts"),
            ])
            setObjections((objRes.data ?? []) as ScorecardObjection[])
            setClaims((claimRes.data ?? []) as ScorecardClaim[])
            const f = parseFocus(new URLSearchParams(window.location.search).get("at"))
            if (f) { setFocus(f); setActiveTab("transcript"); loadTranscript(f) }
        } finally {
            setLoading(false)
        }
    }

    /// A4 audio health. Best effort and never blocks the page: before the
    /// migration lands the column doesn't exist (PostgREST errors), and a
    /// manager below full tier can't read the row. Both just mean "unknown".
    async function loadAudio(sessionId: string) {
        try {
            const { data, error } = await supabase
                .from("plus_conversations")
                .select("audio_channels")
                .eq("id", sessionId)
                .maybeSingle()
            const ac = !error && data ? (data as { audio_channels?: unknown }).audio_channels : null
            setAudio(ac && typeof ac === "object" ? ac as AudioChannels : null)
        } catch {
            setAudio(null)
        }
    }

    /// A6 / REQ-05 (D-1184): the calendar event the call matched. The apps save
    /// it on plus_conversations; managers read that row only in a
    /// full-transcripts workspace (RLS), so below that tier this stays empty.
    async function loadMeeting(sessionId: string) {
        try {
            const { data, error } = await supabase
                .from("plus_conversations")
                .select("meeting_url, meeting_platform, attendee_names, attendee_emails")
                .eq("id", sessionId)
                .maybeSingle()
            setMeeting(!error && data ? parseMeeting(data) : null)
        } catch {
            setMeeting(null)
        }
    }

    async function loadVaultScore() {
        const sid = vaultRef.current.sessionId
        if (!sid) return
        setVaultScore("loading")
        setVaultScore(await fetchVaultScorecard(sid))
    }

    /// One vault read for the transcript, summary and Deep Dive together.
    function vaultConversation(): Promise<VaultResult<VaultConversation>> {
        const v = vaultRef.current
        if (!v.conv) {
            setVaultConv("loading")
            v.conv = fetchVaultConversation(v.sessionId!).then(r => { setVaultConv(r); return r })
        }
        return v.conv
    }

    function loadVaultConv() { void vaultConversation() }

    async function retryVaultConv() {
        vaultRef.current.conv = null
        setTranscriptState("loading")
        setTranscript(null)
        const text = await transcriptFromVault()
        setTranscript(text)
        setTranscriptState("loaded")
    }

    async function transcriptFromVault(): Promise<string | null> {
        if (!vaultRef.current.contentAllowed) return null
        const r = await vaultConversation()
        return r.ok ? vaultTranscriptText(r.data.transcript) : null
    }

    async function loadTranscript(f: Focus | null = null) {
        if (transcriptState !== "idle") return
        setTranscriptState("loading")
        const text = vaultRef.current.sessionId
            ? await transcriptFromVault()
            : await supabase.rpc("get_scorecard_transcript", { p_scorecard_id: id })
                .then(({ data }) => typeof data === "string" ? data : null)
        setTranscript(text)
        setTranscriptState("loaded")
        // No transcript for this manager (visibility tier): the summary is the
        // next best place to land, with the moment marked in "Moments".
        if (f && !text) { setActiveTab("overview"); setFocusFallback(true) }
    }

    function openTab(key: typeof activeTab) {
        setActiveTab(key)
        if (key === "transcript") loadTranscript()
    }

    async function postComment() {
        if (!comment.trim() || !card) return
        setSubmitting(true)
        setSentState(null)
        try {
            // D-919: through the edge function, which stores the note AND emails
            // it to the rep — a note only the database saw coached nobody.
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/coaching-note-notify`, {
                method:  "POST",
                headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ scorecard_id: card.id, body: comment.trim() }),
            })
            if (res.ok) { setComment(""); setSentState("ok") } else { setSentState("error") }
        } catch {
            setSentState("error")
        } finally {
            setSubmitting(false)
        }
    }

    if (loading) return <div className="text-[var(--color-text-secondary)] text-sm">{t.common.loading}</div>
    if (!card)   return <div className="text-red-600 text-sm">{t.scorecard.notFound}</div>

    const vaultClaimCount = typeof vaultScore === "object" && vaultScore.ok ? (vaultScore.data?.claims?.length ?? 0) : 0
    const tabs = [
        { key: "overview",   label: t.scorecard.tabOverview               },
        { key: "objections", label: t.scorecard.tabObjections(objections.length) },
        { key: "claims",     label: t.scorecard.tabClaims(vaultMode ? vaultClaimCount : claims.length) },
        { key: "transcript", label: t.scorecard.tabTranscript             },
        { key: "coach",      label: t.scorecard.tabCoach                  },
    ] as const

    const stageKeys = Object.keys(card.adherence ?? {})
    const breaches  = card.guardrail_breaches ?? []
    const highlights = card.highlights ?? []

    // A4: incomplete audio when the scorer said so, or the app's own record
    // shows a side lost for most of the call.
    const incompleteAudio = card.exclusion_reason === "no_rep_audio" || audio?.mic === false || audio?.system === false
    const lostMin = (s: number | null | undefined) =>
        typeof s === "number" && s > 0 ? Math.max(1, Math.round(s / 60)) : null
    const micLostMin = lostMin(audio?.mic_lost_seconds)
    const systemLostMin = lostMin(audio?.system_lost_seconds)
    const onHold = card.exclusion_reason === "on_hold"

    return (
        <div className="space-y-6">
            {/* Breadcrumb */}
            <div className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)]">
                <Link href="/"    className="hover:text-[var(--color-text)] transition-colors">{t.scorecard.crumbOverview}</Link>
                <span>/</span>
                <Link href="/team" className="hover:text-[var(--color-text)] transition-colors">{t.scorecard.crumbTeam}</Link>
                <span>/</span>
                <span className="text-[var(--color-text-secondary)]">{t.scorecard.crumbScorecard}</span>
            </div>

            {/* Header */}
            <div className="flex items-start justify-between">
                <div>
                    <h1 className="text-2xl font-semibold text-[var(--color-text)]">
                        {card.session_title
                            ?? (card.started_at
                                ? new Date(card.started_at).toLocaleString(intl, { dateStyle: "long", timeStyle: "short" })
                                : t.scorecard.sessionScorecard)}
                    </h1>
                    <p className="text-sm text-[var(--color-text-secondary)] mt-1">
                        {card.started_at ? new Date(card.started_at).toLocaleString(intl, { dateStyle: "long", timeStyle: "short" }) + " · " : ""}
                        {card.duration_minutes ? t.common.min(card.duration_minutes) : "—"}
                        {card.talk_ratio != null ? ` · ${t.scorecard.repSpoke(Math.round(card.talk_ratio * 100))}` : ""}
                        {card.call_type && t.data.callTypes[card.call_type] ? ` · ${t.data.callTypes[card.call_type]}` : ""}
                    </p>
                    {meeting && <MeetingLine meeting={meeting} />}
                    {incompleteAudio && (
                        <div className="mt-2">
                            <span className="text-xs px-2 py-0.5 rounded-full border border-[var(--color-warn-border)] text-[var(--color-warn)] bg-[var(--color-warn-bg)] whitespace-nowrap">
                                {t.calls.incompleteAudio}
                            </span>
                            {micLostMin != null && (
                                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{t.calls.micLostFor(micLostMin)}</p>
                            )}
                            {systemLostMin != null && (
                                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{t.calls.systemLostFor(systemLostMin)}</p>
                            )}
                        </div>
                    )}
                    {onHold && (
                        <div className="mt-2">
                            <span className="text-xs px-2 py-0.5 rounded-full border border-[var(--color-border)] text-[var(--color-text-secondary)] bg-[var(--color-hover)] whitespace-nowrap">
                                {t.calls.onHold}
                            </span>
                            {/* The "not counted" notice below already says why when excluded. */}
                            {!card.excluded_at && (
                                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{t.calls.notEvaluatedWhy.on_hold}</p>
                            )}
                        </div>
                    )}
                </div>
                {(canExclude || canDelete) && (
                    <div className="flex flex-col items-end gap-2 flex-shrink-0">
                        {canExclude && card.status !== "failed" && retryState !== "sent" && (
                            <button
                                onClick={() => toggleExcluded(!card.excluded_at)}
                                disabled={excluding || deleting}
                                className="px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text)] border border-[var(--color-border)] rounded-lg transition-colors disabled:opacity-40 whitespace-nowrap"
                            >{card.excluded_at ? t.calls.includeAgain : t.calls.excludeAction}</button>
                        )}
                        {canDelete && (
                            <button
                                onClick={deleteFromWorkspace}
                                disabled={deleting || excluding}
                                className="px-3 py-1.5 text-xs text-red-600 hover:text-red-700 border border-red-200 rounded-lg transition-colors disabled:opacity-40 whitespace-nowrap"
                            >{t.calls.deleteFromWorkspace}</button>
                        )}
                        {deleteError && <p className="text-xs text-red-600 max-w-[16rem] text-right">{deleteError}</p>}
                    </div>
                )}
            </div>

            {/* D-1170: grading gave up. Say why, and offer Retry unless the
                transcript is empty (grading it again cannot help). */}
            {(card.status === "failed" || retryState === "sent") && (
                <div className="bg-[var(--color-warn-bg)] border border-[var(--color-warn-border)] rounded-xl p-4 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <h3 className="text-sm font-medium text-[var(--color-warn)]">{t.scorecard.failedHeading}</h3>
                        <p className="text-xs text-[var(--color-warn)] mt-1">
                            {retryState === "sent" ? t.calls.retrySent
                                : retryState === "error" ? t.calls.retryFailed
                                : t.calls.failedWhy[failedWhy]}
                        </p>
                    </div>
                    {canExclude && card.status === "failed" && failedWhy !== "no_transcript" && (
                        <button
                            onClick={retry}
                            disabled={retryState === "sending"}
                            className="px-3 py-1.5 text-xs font-medium text-[var(--color-warn)] bg-white border border-[var(--color-warn-border)] rounded-lg hover:bg-[var(--color-warn-bg-strong)] transition-colors disabled:opacity-40 whitespace-nowrap"
                        >{retryState === "sending" ? t.calls.retrying : t.calls.retry}</button>
                    )}
                </div>
            )}

            {/* Out of the averages, and saying so before the tiles are read. */}
            {card.excluded_at && (
                <div className="bg-[var(--color-hover)] border border-[var(--color-border)] rounded-xl p-4">
                    <h3 className="text-sm font-medium text-[var(--color-text)]">{t.scorecard.excludedHeading}</h3>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-1">
                        {card.exclusion_reason === "too_short"
                            ? t.calls.excludedTooShortWhy
                            : (card.exclusion_reason && t.calls.notEvaluatedWhy[card.exclusion_reason])
                                ? t.calls.notEvaluatedWhy[card.exclusion_reason]
                                : t.scorecard.excludedByManager}
                    </p>
                </div>
            )}

            {/* D-1155: what the overall score was graded against, so the number
                still makes sense after someone edits the text. */}
            {card.status === "scored" && card.success_criteria_source && (
                <details className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-xl px-4 py-3 text-xs">
                    <summary className="cursor-pointer text-[var(--color-text-secondary)] font-medium">
                        {t.scorecard.gradedAgainst}: <span className="text-[var(--color-text)]">{t.scorecard.gradedSource[card.success_criteria_source] ?? card.success_criteria_source}</span>
                        {" "}<InfoTip label={xc.about(t.scorecard.gradedAgainst)}>{xc.scorecard.sourceTip}</InfoTip>
                    </summary>
                    {card.success_criteria?.trim() && (
                        <p className="mt-2 text-[var(--color-text-secondary)] whitespace-pre-line">{card.success_criteria.trim()}</p>
                    )}
                    {/* D-1171: built-in criteria means nobody wrote a goal for
                        this kind of call yet. Say where to write one. */}
                    {card.success_criteria_source === "default" && (
                        <p className="mt-2 text-[var(--color-text-secondary)]">
                            {xc.scorecard.defaultNudge}{" "}
                            <Link href={isSalesStage(card.detected_stage) ? `/playbook?stage=${card.detected_stage}` : "/playbook"}
                                className="font-medium text-[var(--color-accent)] hover:underline underline-offset-2">{xc.scorecard.defaultNudgeLink}</Link>
                        </p>
                    )}
                </details>
            )}

            {/* Score tiles */}
            {/* Accuracy is hidden until the fact-check verifies real claims (D-917). */}
            <div className="grid grid-cols-3 gap-3 sm:gap-4">
                {/* D-1171: each tile says what it measures, and an empty one says why. */}
                <ScoreCard label={t.common.overall}    score={card.overall_score}   tip={xc.score.overall}    tipLabel={xc.about(t.common.overall)} />
                <ScoreCard label={t.common.adherence}  score={card.adherence_score} tip={xc.score.adherence}  tipLabel={xc.about(t.common.adherence)}
                    empty={card.status === "scored" && !card.playbook_id ? xc.score.noAdherence : undefined} />
                <ScoreCard label={t.common.objections} score={card.objection_score} tip={xc.score.objections} tipLabel={xc.about(t.common.objections)}
                    empty={card.status === "scored" ? xc.score.noObjections : undefined} />
            </div>

            {/* Guardrail alert */}
            {breaches.length > 0 && (
                <div className="bg-red-50 border border-red-200 rounded-xl p-4 space-y-3">
                    <h3 className="text-sm font-medium text-red-700">{t.scorecard.guardrailBreaches(breaches.length)}</h3>
                    {breaches.map((b, i) => (
                        <div key={i} className="space-y-1">
                            <p className="text-sm text-[var(--color-text)]">{b.rule}</p>
                            <p className="text-xs text-[var(--color-text-secondary)] italic">&quot;{b.transcript_quote}&quot;</p>
                            <span className={`text-xs px-2 py-0.5 rounded border ${b.severity === "critical" ? "border-red-200 text-red-700 bg-red-50" : "border-[var(--color-warn-border)] text-[var(--color-warn)] bg-[var(--color-warn-bg)]"}`}>
                                {t.data.severities[b.severity] ?? b.severity}
                            </span>
                        </div>
                    ))}
                </div>
            )}

            {/* Tabs */}
            <div className="border-b border-[var(--color-border)] flex gap-1 overflow-x-auto">
                {tabs.map(tabDef => (
                    <button
                        key={tabDef.key}
                        onClick={() => openTab(tabDef.key)}
                        className={`px-4 py-2 text-sm border-b-2 transition-colors -mb-px whitespace-nowrap shrink-0 ${
                            activeTab === tabDef.key
                                ? "border-[var(--color-accent)] text-[var(--color-accent)] font-medium"
                                : "border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
                        }`}
                    >
                        {tabDef.label}
                    </button>
                ))}
            </div>

            {/* Tab content */}
            {activeTab === "overview" && vaultMode && (
                <VaultOverview score={vaultScore} conv={vaultConv}
                    onRetryScore={loadVaultScore} onRetryConv={retryVaultConv} />
            )}

            {activeTab === "overview" && !vaultMode && (
                <div className="space-y-6">
                    {focusFallback && (
                        <p className="text-xs text-[var(--color-text-secondary)] bg-[var(--color-hover)] border border-[var(--color-border)] rounded-lg px-3 py-2">{t.scorecard.momentNoTranscript}</p>
                    )}
                    {/* The coaching itself comes first (D-917): this prose is what a
                        manager and a rep can act on; the colored numbers are not. */}
                    {card.growth_areas?.length > 0 && (
                        <div className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5">
                            <h2 className="text-sm font-semibold text-[var(--color-text)] mb-3">{t.scorecard.growthAreas}</h2>
                            <ul className="space-y-2.5">
                                {card.growth_areas.map((g, i) => (
                                    <li key={i} className="text-[15px] leading-relaxed text-[var(--color-text)] flex items-start gap-2.5">
                                        <span className="text-[var(--color-accent)] mt-0.5">→</span><span>{g}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {/* Stage adherence */}
                    {stageKeys.length > 0 && (
                        <div>
                            <h2 className="text-sm font-medium text-[var(--color-text)] mb-3">{t.scorecard.stageAdherence}</h2>
                            <div className="space-y-2">
                                {stageKeys.map(key => {
                                    const stage = card.adherence[key]
                                    return (
                                        <div key={key} className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] p-4">
                                            <div className="flex items-start justify-between">
                                                <span className="text-sm font-medium text-[var(--color-text)] capitalize">{key.replace(/_/g, " ")}</span>
                                                <span className={`text-xs px-2 py-0.5 rounded border ${stage.not_applicable ? "bg-[var(--color-hover)] text-[var(--color-muted)] border-[var(--color-border)]" : stage.completed ? "bg-[var(--color-good-bg)] text-[var(--color-good)] border-[var(--color-good-border)]" : "bg-red-50 text-red-700 border-red-200"}`}>
                                                    {stage.not_applicable ? t.scorecard.notApplicable : stage.completed ? t.scorecard.complete : t.scorecard.incomplete}
                                                </span>
                                            </div>
                                            {stage.evidence && <p className="text-xs text-[var(--color-text-secondary)] mt-1 italic">&quot;{stage.evidence}&quot;</p>}
                                            {stage.missed?.length > 0 && (
                                                <div className="mt-2">
                                                    <p className="text-xs text-[var(--color-text-secondary)] mb-1">{t.scorecard.missing}</p>
                                                    <ul className="space-y-0.5">
                                                        {stage.missed.map((m, i) => (
                                                            <li key={i} className="text-xs text-[var(--color-warn)] flex items-start gap-1">
                                                                <span>·</span><span>{m}</span>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </div>
                                            )}
                                        </div>
                                    )
                                })}
                            </div>
                        </div>
                    )}

                    {/* Highlights */}
                    {highlights.length > 0 && (
                        <div>
                            <h2 className="text-sm font-medium text-[var(--color-text)] mb-3">{t.scorecard.moments}</h2>
                            <div className="space-y-1.5">
                                {highlights.map((h, i) => {
                                    const ref = firstTurnRef(h.ts)
                                    const hit = focus && "from" in focus && ref != null && Number(ref.split("-")[0]) === focus.from
                                    return (
                                    <div key={i} className={`flex items-start gap-3 text-sm ${hit ? "rounded-lg ring-2 ring-[var(--color-accent)] px-2 py-1 -mx-2" : ""}`}>
                                        <span className={`text-lg leading-none mt-0.5 ${h.kind === "best" ? "text-[var(--color-good)]" : h.kind === "worst" ? "text-red-600" : "text-[var(--color-warn)]"}`}>
                                            {h.kind === "best" ? "★" : h.kind === "worst" ? "✗" : "⚑"}
                                        </span>
                                        <span className="text-[var(--color-text-secondary)]">{h.label}</span>
                                    </div>
                                    )
                                })}
                            </div>
                        </div>
                    )}

                </div>
            )}

            {activeTab === "objections" && (
                <div className="space-y-3">
                    {objections.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t.scorecard.noObjections}</p>}
                    {objections.map(o => (
                        <div key={o.id} className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] p-4 space-y-2">
                            <div className="flex items-start justify-between">
                                <p className="text-sm font-medium text-[var(--color-text)]">&quot;{o.objection_text}&quot;</p>
                                <GradePill grade={o.grade} />
                            </div>
                            {o.response_excerpt && <p className="text-xs text-[var(--color-text-secondary)] italic">{t.scorecard.repQuote} &quot;{o.response_excerpt}&quot;</p>}
                            {o.grade_rationale && <p className="text-xs text-[var(--color-text-secondary)]">{o.grade_rationale}</p>}
                        </div>
                    ))}
                </div>
            )}

            {activeTab === "claims" && vaultMode && <VaultClaims score={vaultScore} onRetry={loadVaultScore} />}

            {activeTab === "claims" && !vaultMode && (
                <div className="space-y-2">
                    {claims.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t.scorecard.noClaims}</p>}
                    {claims.map(c => (
                        <div key={c.id} className="bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] p-4 space-y-2">
                            <div className="flex items-start justify-between gap-3">
                                <p className="text-sm text-[var(--color-text)]">{c.claim}</p>
                                <VerdictPill verdict={c.verdict} />
                            </div>
                            {c.kb_excerpt && <p className="text-xs text-[var(--color-text-secondary)] italic">{t.scorecard.kbQuote} &quot;{c.kb_excerpt}&quot;</p>}
                        </div>
                    ))}
                </div>
            )}

            {activeTab === "transcript" && vaultMode && (
                <div className="space-y-6">
                    {/* No Ask panel here: it goes through claude-proxy, which
                        has no BAA and refuses HIPAA orgs (D-1141). */}
                    {vaultConv === "hidden" || (typeof vaultConv === "object" && !vaultConv.ok)
                        ? <VaultStatus state={vaultConv} onRetry={retryVaultConv} />
                        : <PhiBox><TranscriptView state={transcriptState} transcript={transcript} focus={focus} /></PhiBox>}
                </div>
            )}

            {activeTab === "transcript" && !vaultMode && (
                <div className="space-y-6">
                    {transcriptState === "loaded" && transcript && (
                        <AskPanel
                            heading={t.scorecard.askHeading}
                            placeholder={t.scorecard.askPlaceholder}
                            suggestions={t.scorecard.suggestions}
                            onAsk={(q, h) => askAboutTranscript(transcriptToText(transcript), q, h)}
                        />
                    )}
                    <TranscriptView state={transcriptState} transcript={transcript} focus={focus} />
                </div>
            )}

            {/* A coaching note is free text about the call, saved in Supabase
                and emailed to the rep: off for vault calls (D-1141). */}
            {activeTab === "coach" && vaultMode && (
                <p className="text-sm text-[var(--color-text-secondary)]">{hc.coachOff}</p>
            )}

            {activeTab === "coach" && !vaultMode && (
                <div className="space-y-4">
                    <p className="text-sm text-[var(--color-text-secondary)]">{t.scorecard.coachNote}</p>
                    <textarea
                        value={comment}
                        onChange={e => setComment(e.target.value)}
                        placeholder={t.scorecard.coachPlaceholder}
                        rows={4}
                        className="w-full bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] resize-none"
                    />
                    <button
                        onClick={postComment}
                        disabled={submitting || !comment.trim()}
                        className="px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--btn-ink)] text-sm font-medium rounded-lg transition-colors"
                    >
                        {submitting ? t.scorecard.posting : t.scorecard.postComment}
                    </button>
                    {sentState === "ok"    && <p className="text-xs text-[var(--color-good)]">{t.scorecard.commentSent}</p>}
                    {sentState === "error" && <p className="text-xs text-red-600">{t.scorecard.commentFailed}</p>}
                </div>
            )}
        </div>
    )
}

// Normalize a stored transcript (iOS speaker-JSON or macOS text) into readable
// "Rep:/Other:" lines for the model.
function transcriptToText(transcript: string): string {
    try {
        const parsed = JSON.parse(transcript)
        if (Array.isArray(parsed)) {
            return parsed
                .map((t: { speaker?: string; text?: string }) =>
                    `${t.speaker === "self" ? "Rep" : "Other"}: ${t.text ?? ""}`)
                .join("\n")
        }
    } catch { /* plain text */ }
    return transcript
}

function TranscriptView({ state, transcript, focus }: { state: "idle" | "loading" | "loaded"; transcript: string | null; focus: Focus | null }) {
    const t = useT()
    const target = useRef<HTMLDivElement | null>(null)
    useEffect(() => {
        if (state === "loaded" && focus) target.current?.scrollIntoView({ behavior: "smooth", block: "center" })
    }, [state, focus])
    if (state === "loading") return <p className="text-sm text-[var(--color-text-secondary)]">{t.scorecard.loadingTranscript}</p>
    if (!transcript) {
        return (
            <p className="text-sm text-[var(--color-text-secondary)]">
                {t.scorecard.transcriptUnavailable}
            </p>
        )
    }

    // iOS sessions store a JSON array of {speaker,text}; macOS stores plain text.
    let turns: Array<{ speaker?: string; text?: string; timestamp?: number | string }> | null = null
    try {
        const parsed = JSON.parse(transcript)
        if (Array.isArray(parsed)) turns = parsed
    } catch { /* plain text */ }

    if (!turns) {
        return (
            <pre className="text-sm text-[var(--color-text)] whitespace-pre-wrap bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg p-4 font-sans">
                {transcript}
            </pre>
        )
    }

    // The scorer numbered turns from 0 in this same order, so a turn ref is an
    // index here. Clamp: a ref past the end lands on the last turn.
    const last = turns.length - 1
    const range = !focus ? null
        : "end" in focus ? { from: Math.max(0, last - 2), to: last }
        : { from: Math.min(focus.from, last), to: Math.min(focus.to, last) }
    // Seconds from the first turn, when the client recorded timestamps.
    const secs = (v: number | string | undefined) => {
        if (v == null) return null
        const n = typeof v === "number" ? v : Number(v)
        return Number.isFinite(n) ? n : (Number.isNaN(Date.parse(String(v))) ? null : Date.parse(String(v)) / 1000)
    }
    const t0 = secs(turns[0]?.timestamp)
    const clock = (v: number | string | undefined) => {
        const s = secs(v)
        if (s == null || t0 == null || s < t0) return null
        const d = Math.round(s - t0)
        return `${Math.floor(d / 60)}:${String(d % 60).padStart(2, "0")}`
    }

    return (
        <div className="space-y-3">
            {turns.map((turn, i) => {
                const isSelf = turn.speaker === "self"
                const inRange = range != null && i >= range.from && i <= range.to
                const first = range != null && i === range.from
                return (
                    <div key={i} ref={first ? target : undefined}
                        className={`flex ${isSelf ? "justify-end" : "justify-start"} ${first ? "relative pt-6 scroll-mt-24" : ""}`}>
                        {first && (
                            <span className={`absolute top-0 ${isSelf ? "right-0" : "left-0"} text-[10.5px] font-semibold px-1.5 py-0.5 rounded-md bg-[var(--color-accent)] text-white`}>
                                {t.scorecard.momentHere}{clock(turn.timestamp) ? ` · ${clock(turn.timestamp)}` : ""}
                            </span>
                        )}
                        <div className={`max-w-[75%] rounded-2xl px-4 py-2 ${
                            isSelf
                                ? "bg-[var(--btn-bg)] text-[var(--btn-ink)]"
                                : "bg-[var(--color-surface)] border border-[var(--color-border)] text-[var(--color-text)]"
                        } ${inRange ? "ring-2 ring-[var(--color-accent)] ring-offset-2 ring-offset-[var(--color-bg)]" : ""}`}>
                            <div className={`text-[11px] mb-0.5 ${isSelf ? "text-[var(--btn-ink)] opacity-70" : "text-[var(--color-muted)]"}`}>
                                {isSelf ? t.scorecard.speakerRep : t.scorecard.speakerOther}
                            </div>
                            <div className="text-sm">{turn.text}</div>
                        </div>
                    </div>
                )
            })}
        </div>
    )
}

function ScoreCard({ label, score, tip, tipLabel, empty }: {
    label: string; score: number | null; tip: string; tipLabel: string
    /// Why the score is empty, shown only when it is.
    empty?: string
}) {
    return (
        <div className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-4 flex flex-col items-center gap-1">
            <ScoreRing score={score} />
            <span className="inline-flex items-center gap-1 text-xs text-[var(--color-text-secondary)]">
                {label}<InfoTip label={tipLabel}>{tip}</InfoTip>
            </span>
            {score == null && empty && <span className="text-[11px] text-[var(--color-muted)] text-center leading-tight">{empty}</span>}
        </div>
    )
}
