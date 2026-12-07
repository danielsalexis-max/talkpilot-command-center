"use client"

import Link from "next/link"
import { useEffect, useState, useCallback, useRef } from "react"
import { embedObjections, reindexObjections, ingestKnowledgeInline, ingestKnowledgeInlineVerbose, reindexKnowledgeVerbose, replaceKnowledgeText, amendKnowledge, applyProposal, type AmendProposal, approvedResponsesFrom, guidanceOf, normalizeSeverity, amendBrain, type ObjectionAmendProposal, type StageAmendProposal } from "@/lib/orgBrain"
import { supabase, askClaude, type ChatTurn } from "@/lib/supabase"
import { track } from "@/lib/teamsAnalytics"
import { AskPanel } from "@/components/AskPanel"
import {
    DnaLab, DnaDropZone, DnaCallPicker, DnaPreRead, DnaReading, DnaProfileHead, DnaStatTile, DnaStrand,
    DnaSection, DnaObjectionRow, DnaPhraseCard, LAB, DnaAsk, DnaApplyDrawer, DnaCompareGrid, DnaCopyThisWeek, dnaStats,
    type ApplyOption, type PickerCall,
} from "@/components/dnaViews"
import { SearchBox } from "@/components/SearchBox"
import { STOCK_PRACTICE_SCENARIOS, SCENARIO_SCENE, localizedScenario, scenarioTitle } from "@/lib/stockPracticeScenarios"
import { SCENE_ART } from "@/lib/sceneArt"
import { rollUpGuardrails } from "@/lib/guardrails"
import { PlaybookAssignment, type AssignTarget } from "@/components/playbookAssignment"
import { ObjectionStageBadge, useEnabledStages } from "@/components/salesStageStrip"
import { StagePipeline, SetupAlert, HowItWorks, SharedCards, PlaybookTable, AddMenu, StageDetail, WebsiteCard, useBrainCounts, studioCopy, type PbLite, type PlaybookView } from "@/components/playbookStudio"
import { SALES_STAGES, isSalesStage, stageLabel, stageCopy, type SalesStage } from "@/lib/salesStages"
import { TeamsSection } from "@/components/teamsSection"
import { StarterKitPicker } from "@/components/starterKitPicker"
import { VERTICALS, starterKitsFor, addStarterObjections, type Vertical, type StarterObjection } from "@/lib/starterKit"
import { extractTextFromFile, isExtractError, MAX_FILE_BYTES, MAX_TEXT_CHARS, EXTRACT_ACCEPT } from "@/lib/extractText"
import { EmailLink } from "@/components/EmailLink"
import { AISetupCard } from "@/components/aiSetupCard"
import { useLocale, useT } from "@/i18n/LocaleProvider"
import { InfoTip } from "@/components/InfoTip"
import { explainCopy } from "@/lib/explainCopy"
import { clientLocale, type Dict } from "@/i18n"
import { userError } from "@/lib/userError"
import { writeAudit, setPlaybookStatus, playbookStatusAction, createLivePlaybook, restorePlaybook } from "@/lib/orgWrites"

// ─── Types ────────────────────────────────────────────────────────────────────

export interface OrgInfo {
    id: string; name: string; slug: string; plan: string
    visibility: string; seats_purchased: number
    status: string; cancel_at: string | null
    trial_ends_at?: string | null
    stripe_subscription_id?: string | null
    // `tone` and `values` were removed in D-416; `self_reference` has had no
    // editor since 2026-08-27 but is still read by the live prompt, so it is
    // carried, never written from here.
    voice_profile: { self_reference?: string; banned_phrases?: string[]; required_phrases?: string[] }
    settings?: { rep_visibility?: { playbook?: boolean; knowledge?: boolean; objections?: boolean } } & Record<string, unknown>
}
interface KbRow    { id: string; title: string; kind: string; status: string; summary: string | null; intake_receipt: string | null; created_at: string; team_id: string | null; user_id: string | null }
interface ObjRow   { id: string; objection: string; response_guidance: string | null; approved_responses: { text?: string }[] | null; severity: string; active: boolean; variants: string[] | null; source: string | null; team_id: string | null; user_id: string | null; sales_stages?: string[] | null }
interface PbStage  { key?: string; name: string; description: string; required?: string[]; required_items: string[]; guardrail_rules: Array<{type: string; keyword: string; action: string}> }
interface PbRow    { id: string; name: string; methodology: string | null; call_type: string | null; sales_stage: string | null; status: string; version: number; stages: PbStage[]; created_at: string; success_criteria?: string | null }
interface MemberRow { user_id: string; email: string | null; role: string; status: string; joined_at: string; playbook_policy?: string | null; uses_seat?: boolean }
interface InviteRow { id: string; email: string; role: string; accepted_at: string | null; expires_at: string; revoked_at: string | null; uses_seat?: boolean }
interface TeamRow  { id: string; name: string }
interface PracticeAssignmentRow {
    id: string; title: string; note: string | null; due_at: string | null; scenario_id: string | null
    assignee_user_id: string | null; assignee_team_id: string | null; created_at: string
}

interface StageForm {
    name: string; description: string; requiredItems: string
    guardrails: Array<{ keyword: string; action: string }>
}

interface ExtractedObjection {
    objection: string; response_guidance: string; severity: string; variants: string[]
}

export type AdminTab = "settings" | "knowledge" | "objections" | "playbooks" | "practice" | "members" | "billing" | "dna"
type DNAStep = "list" | "compare" | "collect" | "analyzing" | "review"
// "tone" left with D-416 — Team DNA can still read a rep's style, but there
// is nowhere for it to land and nothing that reads it.
type DNAReviewTab = "flow" | "objections" | "phrases"

/// Where in the analyzed transcripts a finding was drawn from (D-459). The
/// extractor numbers every line and cites 2–6 of them per entry; old stored
/// analyses have no citations, so everything downstream treats it as optional.
interface DNAEvidenceRef { transcript: number; lines: number[] }

interface TranscriptEntry {
    id: string
    text: string
    expertSpeaker: string
    // Optional "whose call was this" tag, stored with the transcript so the
    // review step can say where the analysis came from. Display-only — the
    // model is never told about it and no per-rep analysis is claimed.
    repLabel: string
    detectedSpeakers: string[]
    // The file it came from, or the platform call it was pulled from — what
    // the drop zone's chip says (D-461). Display-only.
    source?: string
}

interface DNAResult {
    summary: string
    tone: { descriptors: string[]; evidence: string }
    power_phrases: Array<{ phrase: string; context: string; appears_in: string; evidence?: DNAEvidenceRef[] }>
    phrases_to_avoid: Array<{ pattern: string; why: string; better_alternative: string }>
    objections: Array<{
        objection: string
        expert_response_summary: string
        example_quote: string
        severity: string
        response_guidance: string
        evidence?: DNAEvidenceRef[]
    }>
    conversation_flow: {
        methodology_guess: string
        stages: Array<{ name: string; description: string; required_items: string[]; transition_signal: string; evidence?: DNAEvidenceRef[] }>
    }
}

// ─── Shared UI atoms ──────────────────────────────────────────────────────────

const INPUT = "w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] transition-colors"
const TEXTAREA = INPUT + " resize-none"
const BTN_PRIMARY = "px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] disabled:opacity-40 text-[var(--btn-ink)] text-sm font-medium rounded-lg transition-colors"
const BTN_GHOST = "px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text)] border border-[var(--color-border)] hover:border-[var(--color-muted)] rounded-lg transition-colors disabled:opacity-40"
const BTN_DANGER = "px-3 py-1.5 text-xs text-red-600 hover:text-red-700 border border-red-200 hover:border-red-300 rounded-lg transition-colors disabled:opacity-40"
const CARD = "bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5 shadow-sm"
const ROW = "flex items-center justify-between bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] px-4 py-3 gap-4 shadow-sm"

function StatusBadge({ label, color }: { label: string; color: "green" | "yellow" | "red" | "slate" | "indigo" }) {
    const colors = {
        green:  "border-[var(--color-good-border)] text-[var(--color-good)] bg-[var(--color-good-bg)]",
        yellow: "border-[var(--color-warn-border)] text-[var(--color-warn)] bg-[var(--color-warn-bg)]",
        red:    "border-red-200 text-red-700 bg-red-50",
        slate:  "border-[var(--color-border)] text-[var(--color-text-secondary)] bg-[var(--color-bg)]",
        indigo: "border-[var(--color-good-border)] text-[var(--color-good)] bg-[var(--color-good-bg)]",
    }
    return <span className={`text-xs px-2 py-0.5 rounded border capitalize ${colors[color]}`}>{label}</span>
}

function Msg({ msg, error }: { msg: string | null; error?: boolean }) {
    if (!msg) return null
    return <p className={`text-xs ${error ? "text-red-600" : "text-[var(--color-good)]"}`}>{msg}</p>
}

function SectionHeader({ title, action }: { title: string; action?: React.ReactNode }) {
    return (
        <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-[var(--color-text)]">{title}</h2>
            {action}
        </div>
    )
}

/// Upload is the path we want people on; typing it in by hand is the escape
/// hatch (D-180). Showing both at full weight made every one of these tabs read
/// as "here are six boxes, good luck" — so the manual form collapses behind one
/// line of text and opens on demand.
///
/// `forceOpen` matters: the moment a file is parsed, its contents land in these
/// very fields, so the section must open by itself and retitle to "Review &
/// save". A collapsed section hiding a freshly-parsed document would look like
/// the upload silently failed.
function ManualSection({
    label, openLabel, forceOpen, children,
}: {
    label: string
    openLabel?: string
    forceOpen?: boolean
    children: React.ReactNode
}) {
    const [open, setOpen] = useState(false)
    const isOpen = open || !!forceOpen

    if (!isOpen) {
        return (
            <button
                type="button"
                onClick={() => setOpen(true)}
                className="w-full text-center py-2 text-xs font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-accent-deep)] transition-colors"
            >
                {label} ↓
            </button>
        )
    }
    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--color-text-secondary)]">{openLabel ?? label}</span>
                {!forceOpen && (
                    <button type="button" onClick={() => setOpen(false)}
                        className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">
                        ↑
                    </button>
                )}
            </div>
            {children}
        </div>
    )
}

function UploadZone({
    fileRef, onChange, loading, accept, title, subtitle,
}: {
    fileRef: React.RefObject<HTMLInputElement | null>
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void
    loading: boolean
    accept: string
    title: string
    subtitle: string
}) {
    const t = useT()
    return (
        <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={loading}
            className="w-full border-2 border-dashed border-[var(--color-accent)] rounded-xl p-8 flex flex-col items-center gap-3 bg-[var(--color-good-bg)] hover:bg-[var(--color-good-bg-strong)] transition-colors disabled:opacity-60 disabled:cursor-wait group"
        >
            <input ref={fileRef} type="file" accept={accept} className="hidden" onChange={onChange} />
            <div className="w-12 h-12 bg-[var(--color-accent)] rounded-xl flex items-center justify-center group-disabled:opacity-60">
                {loading ? (
                    <svg className="w-6 h-6 text-white animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4l3-3-3-3v4a8 8 0 100 16v-4l-3 3 3 3v-4a8 8 0 01-8-8z"/>
                    </svg>
                ) : (
                    <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                    </svg>
                )}
            </div>
            <div className="text-center">
                <p className="text-sm font-semibold text-[var(--color-accent)]">
                    {loading ? t.tabs.analyzing : title}
                </p>
                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{subtitle}</p>
            </div>
            {!loading && (
                <span className="text-xs text-[var(--color-accent)] border border-[var(--color-accent)] rounded-lg px-3 py-1.5 font-medium">
                    {t.tabs.chooseFile}
                </span>
            )}
        </button>
    )
}

/// Raw Postgres/PostgREST text ("violates check constraint …") reads as a
/// crash to an owner (D-175). Our own edge functions already return humane
/// messages — pass those through; translate anything that smells like the
/// database, and keep the raw text in the console for debugging.
function humanError(raw: string | null | undefined, doing: string, t: Dict): string {
    return userError(raw, t, t.tabs.cantDo(doing))
}

/// Provenance chip for an objection row. NULL source (manual adds, and every
/// row that predates the column) shows no chip — "unlabeled = yours" is the
/// right default; the chip exists so SEEDED content can't be mistaken for a
/// data leak.
function sourceBadge(source: string | null, t: Dict): string | null {
    if (!source || source === "manual") return null
    if (source === "starter_kit") return t.tabs.objections.sourceStarterKit
    if (source === "team_dna")    return t.tabs.objections.sourceTeamDna
    if (source.startsWith("document")) return t.tabs.objections.sourceDocument
    return null
}

function errStr(e: unknown): string {
    if (!e) return ""
    if (typeof e === "string") return e
    if (typeof e === "object" && "message" in (e as Record<string, unknown>)) return String((e as Record<string, unknown>).message)
    return JSON.stringify(e)
}

/// One audience per knowledge/objection row — the whole workspace, one team, or
/// one person — written straight onto team_id/user_id. Deliberately simpler
/// than playbooks' multi-row assignments: scope here is a retrieval filter the
/// matching RPCs already honor, not a rollout plan.
interface AudienceScope { team_id: string | null; user_id: string | null }

function audienceValue(s: AudienceScope): string {
    return s.user_id ? `user:${s.user_id}` : s.team_id ? `team:${s.team_id}` : "all"
}

function audienceFromValue(v: string): AudienceScope {
    if (v.startsWith("team:")) return { team_id: v.slice(5), user_id: null }
    if (v.startsWith("user:")) return { team_id: null, user_id: v.slice(5) }
    return { team_id: null, user_id: null }
}

function AudienceSelect({ scope, teams, people, onChange }: {
    scope: AudienceScope
    teams: AssignTarget[]
    people: AssignTarget[]
    onChange: (next: AudienceScope) => void
}) {
    const t = useT()
    const isEveryone = !scope.team_id && !scope.user_id
    return (
        <select
            aria-label={t.tabs.audience.label}
            title={t.tabs.audience.label}
            value={audienceValue(scope)}
            onChange={e => onChange(audienceFromValue(e.target.value))}
            className={`max-w-[9rem] text-xs px-2 py-1 rounded-lg border bg-[var(--color-bg)] transition-colors focus:outline-none focus:border-[var(--color-accent)] ${
                isEveryone ? "border-[var(--color-border)] text-[var(--color-muted)]"
                           : "border-[var(--color-good-border)] text-[var(--color-good)]"}`}
        >
            <option value="all">{t.tabs.audience.everyone}</option>
            {teams.length > 0 && (
                <optgroup label={t.tabs.audience.teamsGroup}>
                    {teams.map(x => <option key={x.id} value={`team:${x.id}`}>{x.label}</option>)}
                </optgroup>
            )}
            {people.length > 0 && (
                <optgroup label={t.tabs.audience.peopleGroup}>
                    {people.map(x => <option key={x.id} value={`user:${x.id}`}>{x.label}</option>)}
                </optgroup>
            )}
        </select>
    )
}

/// The knowledge kind options are the `org_knowledge_kind_check` CHECK
/// constraint, verbatim. They used to be a different vocabulary entirely
/// (product / competitive / methodology / objection_playbook / other) of which
/// only case_study was accepted, so every upload through the form died on a
/// constraint violation — D-190. One list, used by every form that writes kind.
function KindOptions({ t }: { t: Dict }) {
    return (<>
        <option value="doc">{t.tabs.knowledge.kindDoc}</option>
        <option value="pricing">{t.tabs.knowledge.kindPricing}</option>
        <option value="battlecard">{t.tabs.knowledge.kindBattlecard}</option>
        <option value="faq">{t.tabs.knowledge.kindFaq}</option>
        <option value="objection">{t.tabs.knowledge.kindObjection}</option>
        <option value="compliance">{t.tabs.knowledge.kindCompliance}</option>
        <option value="case_study">{t.tabs.knowledge.kindCaseStudy}</option>
    </>)
}

/// Rebuild a document's text from its indexed chunks — the only copy the
/// browser can reach (the storage bucket has no client-side read policy).
/// ingest-knowledge writes 500-token chunks with a 50-token overlap, and both
/// are word-based (1 token ≈ 0.75 words), so dropping each later chunk's
/// overlap prefix reconstructs the exact word sequence. What it can NOT
/// reconstruct is formatting: chunking split on /\s+/, so line breaks are
/// gone — the edit UI says so instead of pretending this is the original file.
const CHUNK_OVERLAP_WORDS = Math.ceil(50 / 0.75)

function reassembleChunks(chunks: { chunk_index: number; content: string }[]): string {
    return [...chunks]
        .sort((a, b) => a.chunk_index - b.chunk_index)
        .map((c, i) => i === 0 ? c.content : c.content.split(/\s+/).slice(CHUNK_OVERLAP_WORDS).join(" "))
        .join(" ")
}

// ─── Settings Tab ─────────────────────────────────────────────────────────────

// Product names, never translated. An unknown provider shows its raw key
// rather than hiding — honest beats pretty here.


export function SettingsTab({ org, onSaved, extra }: { org: OrgInfo; onSaved: () => void; extra?: React.ReactNode }) {
    const t = useT()
    const xc = explainCopy(useLocale().locale)
    const [name, setName]             = useState(org.name)
    const [visibility, setVisibility] = useState(org.visibility)
    // Rep visibility (D-172): reps seeing the playbook and knowledge titles in
    // their own app is the default — the fair-and-motivating setting. The
    // opt-out exists but is deliberately quiet: small text, no big toggle UI.
    const [repPlaybook, setRepPlaybook]   = useState(org.settings?.rep_visibility?.playbook !== false)
    const [repKnowledge, setRepKnowledge] = useState(org.settings?.rep_visibility?.knowledge !== false)
    // The library already reaches every rep's coach as cached context (D-301);
    // this decides whether the rep may also read it in their own app (D-307).
    const [repObjections, setRepObjections] = useState(org.settings?.rep_visibility?.objections !== false)
    // May a rep run a call with no playbook at all (D-307)? 'enforced' is the
    // default and is exactly today's behaviour — a workspace that bought
    // TalkPilot *for* process adherence must not have reps opting out of it
    // because we shipped a picker. Opting into 'rep_choice' is a deliberate act.
    const [playbookPolicy, setPlaybookPolicy] =
        useState((org.settings?.playbook_policy as string | undefined) ?? "enforced")
    // How this workspace tells the other side TalkPilot is listening (D-192).
    // Default OFF: TalkPilot has no bot in the call and does not record audio,
    // so there is nothing that announces itself — disclosure is a policy the
    // workspace chooses, and the honest default is not to claim one.
    const [recordingNotice, setRecordingNotice] =
        useState((org.settings?.recording_notice as string | undefined) ?? "off")
    const [saving, setSaving]         = useState(false)
    const [msg, setMsg]               = useState<string | null>(null)
    const [isErr, setIsErr]           = useState(false)

    async function save() {
        setSaving(true); setMsg(null)
        const settings = {
            ...(org.settings ?? {}),
            rep_visibility: { playbook: repPlaybook, knowledge: repKnowledge, objections: repObjections },
            playbook_policy: playbookPolicy,
            recording_notice: recordingNotice,
        }
        const { error } = await supabase.from("organizations").update({ name, visibility, settings }).eq("id", org.id)
        setSaving(false)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveSettings, t)); setIsErr(true) }
        else {
            // A7 (REQ-19): the settings a security or sales-ops review asks about.
            const prevPolicy = (org.settings?.playbook_policy as string | undefined) ?? "enforced"
            const prevNotice = (org.settings?.recording_notice as string | undefined) ?? "off"
            if (visibility !== org.visibility)
                await writeAudit(supabase, org.id, "settings.visibility_changed", null, { from: org.visibility, to: visibility })
            if (playbookPolicy !== prevPolicy)
                await writeAudit(supabase, org.id, "settings.playbook_policy_changed", null, { from: prevPolicy, to: playbookPolicy })
            if (recordingNotice !== prevNotice)
                await writeAudit(supabase, org.id, "settings.recording_notice_changed", null, { from: prevNotice, to: recordingNotice })
            setMsg(xc.org.saved); setIsErr(false); onSaved()
        }
    }

    // One card per concern (D-615): the old single card with border-t
    // dividers and uniformly tiny text read as "text everywhere, no
    // divisions". Each card now has a real header and one job; the save
    // button still writes everything at once.
    const Section = ({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) => (
        <div className={CARD + " space-y-3.5"}>
            <div>
                <h3 className="font-display text-[15px] font-bold text-[var(--color-text)]">{title}</h3>
                {sub && <p className="text-xs text-[var(--color-text-secondary)] mt-0.5 leading-relaxed">{sub}</p>}
            </div>
            {children}
        </div>
    )
    const s = t.tabs.settings.sections

    return (
        // Full width, cards two per row on wide screens (D-802 follow-up).
        <div className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-2 items-start">
            <Section title={s.workspace} sub={s.workspaceSub}>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.settings.name}</label>
                    <input className={INPUT} value={name} onChange={e => setName(e.target.value)} />
                </div>
                <div className="flex items-center gap-3 text-xs text-[var(--color-text-secondary)] bg-[var(--color-bg)] rounded-lg px-3 py-2">
                    <span>{t.tabs.settings.plan} <span className="text-[var(--color-text)] font-medium capitalize">{org.plan}</span></span>
                    <span>·</span>
                    <span>{t.tabs.settings.seats} <span className="text-[var(--color-text)] font-medium">{org.seats_purchased}</span></span>
                    <span>·</span>
                    <span>{t.tabs.settings.slug} <span className="text-[var(--color-text)] font-medium">{org.slug}</span></span>
                </div>
            </Section>

            <Section title={s.privacy} sub={s.privacySub}>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.settings.transcriptVisibility}</label>
                    <select className={INPUT} value={visibility} onChange={e => setVisibility(e.target.value)}>
                        <option value="scores_only">{t.tabs.settings.visScores}</option>
                        <option value="flagged_moments">{t.tabs.settings.visFlagged}</option>
                        <option value="full_transcripts">{t.tabs.settings.visFull}</option>
                    </select>
                    <p className="text-xs text-[var(--color-text)] pt-1">{xc.org.vis[visibility]}</p>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                        {t.tabs.settings.visEnforced}
                    </p>
                </div>
            </Section>

            <Section title={s.reps} sub={s.repsSub}>
                <p className="text-xs text-[var(--color-text-secondary)] -mt-1.5">{xc.org.repsTip}</p>
                <div className="space-y-2">
                    {([
                        [repPlaybook, setRepPlaybook, t.tabs.settings.playbookVisible],
                        [repKnowledge, setRepKnowledge, t.tabs.settings.knowledgeVisible],
                        [repObjections, setRepObjections, t.tabs.settings.objectionsVisible],
                    ] as [boolean, (v: boolean) => void, string][]).map(([val, set, label]) => (
                        <label key={label} className="flex items-center gap-2.5 text-[13px] text-[var(--color-text)] rounded-lg border border-[var(--color-line-soft)] px-3 py-2.5 cursor-pointer hover:border-[var(--color-muted)] transition-colors">
                            <input type="checkbox" checked={val} onChange={e => set(e.target.checked)}
                                className="accent-[var(--color-accent)] w-4 h-4" />
                            {label}
                        </label>
                    ))}
                </div>
            </Section>

            {/* Playbook policy (D-307). A rep can hold several playbooks and
                picks one per call; this says whether "None" is one of the
                choices. Enforced is the default and preserves today. */}
            <Section title={s.policy} sub={s.policySub}>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.settings.playbookPolicy}</label>
                    <select className={INPUT} value={playbookPolicy} onChange={e => setPlaybookPolicy(e.target.value)}>
                        <option value="enforced">{t.tabs.settings.policyEnforced}</option>
                        <option value="rep_choice">{t.tabs.settings.policyRepChoice}</option>
                    </select>
                    <p className="text-xs text-[var(--color-text)] pt-1">{xc.org.policy[playbookPolicy]}</p>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                        {t.tabs.settings.playbookPolicyHelp}
                    </p>
                </div>
            </Section>

            {/* Recording notice (D-192). TalkPilot puts no bot in the call and
                does not record audio, so nothing announces itself — which is
                exactly why this has to be a deliberate policy choice. */}
            <Section title={s.disclosure} sub={s.disclosureSub}>
                <div className="space-y-1.5">
                    <select className={INPUT} value={recordingNotice} onChange={e => setRecordingNotice(e.target.value)}>
                        <option value="off">{t.tabs.settings.recordingOff}</option>
                        <option value="calendar_note">{t.tabs.settings.recordingCalendar}</option>
                        <option value="email">{t.tabs.settings.recordingEmail}</option>
                    </select>
                    <p className="text-xs text-[var(--color-text-secondary)] pt-1">
                        {t.tabs.settings.recordingHelp}
                    </p>
                    <p className="text-xs text-[var(--color-muted)]">
                        {t.tabs.settings.recordingLegal}
                    </p>
                </div>
            </Section>

            {extra}
            </div>

            <div className="sticky bottom-4 flex items-center gap-3 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-xl px-4 py-3 shadow-md">
                <button className={BTN_PRIMARY} onClick={save} disabled={saving}>
                    {saving ? t.common.saving : t.tabs.settings.saveSettings}
                </button>
                <Msg msg={msg} error={isErr} />
            </div>
        </div>
    )
}

// ─── Voice Tab (company voice & culture — lives under Playbook) ───────────────

/// The company's phrases — what the coach must never say, and what it should
/// keep reinforcing (D-416).
///
/// This used to be the "Company voice" tab, alongside a tone-of-voice chip
/// picker and a free-text company-values box. Those two are gone: tone was
/// guesswork dressed as configuration and values never changed a single
/// suggestion, so both were asking an admin to tune something they could not
/// observe. The phrases stayed because they do something specific and
/// checkable, and they now live here — next to the objections they belong
/// with, since both are "the company's words, in the rep's ear".
///
/// **Deliberately not styled as alerts.** Red text on a red field reads as an
/// error the admin has to fix. These are a list the admin wrote on purpose, so
/// they read as rows of text with a colour bar marking which list they are in.
function PhrasesSection({ org, onSaved }: { org: OrgInfo; onSaved: () => void }) {
    const t = useT()
    const [banned, setBanned]               = useState<string[]>(org.voice_profile?.banned_phrases ?? [])
    const [required, setRequired]           = useState<string[]>(org.voice_profile?.required_phrases ?? [])
    const [bannedInput, setBannedInput]     = useState("")
    const [requiredInput, setRequiredInput] = useState("")
    const [saving, setSaving]               = useState(false)
    const [msg, setMsg]                     = useState<string | null>(null)
    const [isErr, setIsErr]                 = useState(false)

    function addPhrase(list: string[], setList: (v: string[]) => void, input: string, setInput: (v: string) => void) {
        const val = input.trim()
        if (!val || list.includes(val)) { setInput(""); return }
        setList([...list, val]); setInput("")
    }

    async function save() {
        setSaving(true); setMsg(null)
        // Merge, never replace. `self_reference` has had no editor since
        // 2026-08-27 but still rides the live prompt, and an org that set one
        // would lose it to a whole-object write from this form.
        const { data: current } = await supabase.from("organizations")
            .select("voice_profile").eq("id", org.id).maybeSingle()
        const existing = (current?.voice_profile ?? {}) as Record<string, unknown>
        const { error } = await supabase.from("organizations").update({
            voice_profile: { ...existing, banned_phrases: banned, required_phrases: required },
        }).eq("id", org.id)
        setSaving(false)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveSettings, t)); setIsErr(true) }
        else { setMsg(t.common.saved); setIsErr(false); onSaved() }
    }

    const list = (
        items: string[],
        setItems: (v: string[]) => void,
        input: string,
        setInput: (v: string) => void,
        accent: string,
        label: string,
        empty: string,
        placeholder: string,
    ) => (
        <div className="space-y-2">
            <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                {label}{items.length > 0 && <span className="text-[var(--color-muted)] font-normal"> · {items.length}</span>}
            </p>
            {items.length === 0 && <p className="text-xs text-[var(--color-muted)]">{empty}</p>}
            <div className="space-y-1">
                {items.map((phrase, i) => (
                    <div key={i}
                        className="group flex items-start gap-2.5 rounded-md bg-[var(--color-bg)] border border-[var(--color-border)] pl-0 pr-2 py-1.5 overflow-hidden">
                        <span className={`w-[3px] self-stretch rounded-full flex-shrink-0 ${accent}`} aria-hidden="true" />
                        <span className="text-[13px] text-[var(--color-text)] flex-1 min-w-0 break-words leading-snug">{phrase}</span>
                        <button type="button"
                            onClick={() => setItems(items.filter((_, j) => j !== i))}
                            aria-label={t.common.delete}
                            className="text-[var(--color-muted)] hover:text-[var(--color-text)] flex-shrink-0 leading-none text-sm px-1">×</button>
                    </div>
                ))}
            </div>
            <div className="flex gap-2">
                <input
                    className="flex-1 min-w-0 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-1.5 text-xs text-[var(--color-text)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] transition-colors"
                    placeholder={placeholder}
                    value={input}
                    onChange={e => setInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addPhrase(items, setItems, input, setInput) } }}
                />
                <button type="button" className={BTN_GHOST} onClick={() => addPhrase(items, setItems, input, setInput)}>{t.common.add}</button>
            </div>
        </div>
    )

    return (
        <div className={CARD + " space-y-5"}>
            <div>
                <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.objections.phrasesTitle}</h3>
                {/* Says what these actually do: they ride the live-coach prompt
                    on every client. They do NOT reach scoring — that is the
                    playbook guardrails' job — so the copy must not promise it. */}
                <p className="text-xs text-[var(--color-text-secondary)] mt-1">{t.tabs.objections.phrasesSub}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                {list(banned, setBanned, bannedInput, setBannedInput, "bg-red-400",
                    t.tabs.objections.phrasesNever, t.tabs.objections.phrasesNoneNever, t.tabs.objections.phrasesNeverPlaceholder)}
                {list(required, setRequired, requiredInput, setRequiredInput, "bg-[var(--color-good-solid)]",
                    t.tabs.objections.phrasesAlways, t.tabs.objections.phrasesNoneAlways, t.tabs.objections.phrasesAlwaysPlaceholder)}
            </div>

            <div className="flex items-center gap-3">
                <button className={BTN_PRIMARY} onClick={save} disabled={saving}>
                    {saving ? t.common.saving : t.tabs.objections.phrasesSave}
                </button>
                <Msg msg={msg} error={isErr} />
            </div>
        </div>
    )
}

// ─── Knowledge Tab ────────────────────────────────────────────────────────────

export function KnowledgeTab({ orgId, focus }: { orgId: string; focus?: "website" }) {
    const t = useT()
    const [docs, setDocs]           = useState<KbRow[]>([])
    const [chunkCounts, setChunkCounts] = useState<Record<string, number>>({})
    const [teams, setTeams]         = useState<AssignTarget[]>([])
    const [people, setPeople]       = useState<AssignTarget[]>([])
    const [query, setQuery]         = useState("")
    const [loading, setLoading]     = useState(true)
    const [title, setTitle]         = useState("")
    const [kind, setKind]           = useState("doc")
    const [content, setContent]     = useState("")
    const [uploading, setUploading] = useState(false)
    const [parsing, setParsing]     = useState(false)
    /// Set once a file has been parsed: the confirm card is showing and the
    /// user has not yet pressed Add. Manual entry leaves this null.
    const [stagedFile, setStagedFile] = useState<string | null>(null)
    /// The doc being edited, or null. Editing replaces the document's content
    /// under the same title — see `saveEdit`.
    const [editing, setEditing]     = useState<KbRow | null>(null)
    const [editBody, setEditBody]   = useState("")
    const [editBusy, setEditBusy]   = useState(false)
    const [reindexing, setReindexing] = useState<string | null>(null)
    const [msg, setMsg]             = useState<string | null>(null)
    const [isErr, setIsErr]         = useState(false)
    const fileRef = useRef<HTMLInputElement>(null)
    /// "Something changed? Just say it" (D-414): one sentence in, a reviewable
    /// set of edits out. `amendProposals` being non-null is what puts the
    /// review sheet on screen — an empty array means we looked and found
    /// nothing, which is a different answer from not having looked.
    const [amendText, setAmendText]   = useState("")
    const [amendBusy, setAmendBusy]   = useState(false)
    const [amendProposals, setAmendProposals] = useState<AmendProposal[] | null>(null)
    const [amendSkipped, setAmendSkipped]     = useState<{ title: string; find: string }[]>([])
    const [amendApplying, setAmendApplying]   = useState(false)

    const load = useCallback(async () => {
        const [{ data }, { data: chunkRows }, { data: teamRows }, { data: memberRows }] = await Promise.all([
            supabase.from("org_knowledge")
                .select("id, title, kind, status, summary, intake_receipt, created_at, team_id, user_id")
                .eq("org_id", orgId).order("created_at", { ascending: false }),
            // Chunk counts decide which docs actually need repair. A doc can
            // read "ready" with zero chunks (a half-failed ingest), and that
            // doc contributes a summary but can never be retrieved mid-call.
            supabase.from("org_knowledge_chunks").select("knowledge_id").eq("org_id", orgId),
            supabase.from("org_teams").select("id, name").eq("org_id", orgId).order("name"),
            supabase.rpc("get_org_members_with_email", { p_org: orgId }),
        ])
        setDocs((data ?? []) as KbRow[])
        const counts: Record<string, number> = {}
        for (const r of (chunkRows ?? []) as { knowledge_id: string }[]) {
            counts[r.knowledge_id] = (counts[r.knowledge_id] ?? 0) + 1
        }
        setChunkCounts(counts)
        setTeams(((teamRows ?? []) as { id: string; name: string }[]).map(x => ({ id: x.id, label: x.name })))
        setPeople(((memberRows ?? []) as MemberRow[])
            .filter(m => m.status === "active" || !m.status)
            .map(m => ({ id: m.user_id, label: m.email ?? m.user_id.slice(0, 8) })))
        setLoading(false)
    }, [orgId])

    useEffect(() => { load() }, [load])

    /// Parse → stage → confirm. The type selector used to live inside the
    /// collapsed "add manually" panel, which auto-expanded *after* the file
    /// was read; people never saw it and every document landed as "doc".
    /// Now a file always lands on a confirmation card that shows the title,
    /// the type and a preview before anything is ingested.
    async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        if (!file) return
        e.target.value = ""
        setParsing(true); setMsg(null); setIsErr(false)
        try {
            const text = await extractTextFromFile(file)
            setContent(text)
            setTitle(file.name.replace(/\.[^.]+$/, ""))
            setStagedFile(file.name)
        } catch (err) {
            setIsErr(true)
            setMsg(extractErrorMessage(err, t, t.tabs.knowledge.errorPrefix))
        } finally {
            setParsing(false)
        }
    }

    function clearStaged() {
        setStagedFile(null); setTitle(""); setContent(""); setKind("doc")
    }

    async function upload() {
        if (!title.trim() || !content.trim()) return
        setUploading(true); setMsg(null)
        try {
            const r = await ingestKnowledgeInlineVerbose(orgId, title.trim(), kind, content.trim())
            if (r.error) {
                setMsg(t.tabs.knowledge.errorPrefix(userError(r.error, t))); setIsErr(true)
            } else {
                // Say what the ingest actually did. "Document ready" told the
                // owner nothing about whether it can be retrieved in a call,
                // which is the only thing that matters.
                setMsg(r.chunkCount !== null ? t.tabs.knowledge.addedN(r.chunkCount) : t.tabs.knowledge.added)
                setIsErr(false)
                clearStaged()
            }
            await load()
        } finally {
            setUploading(false)
        }
    }

    /// Open the editor with the stored text. Chunks hold the document verbatim
    /// (ordered by chunk_index), so the original is reassembled rather than
    /// asking the owner to find the source file again.
    async function startEdit(d: KbRow) {
        setEditing(d); setEditBody(""); setEditBusy(true); setMsg(null)
        const { data } = await supabase.from("org_knowledge_chunks")
            .select("content, chunk_index").eq("knowledge_id", d.id).order("chunk_index")
        setEditBody(((data ?? []) as { content: string }[]).map(c => c.content).join("\n\n"))
        setEditBusy(false)
    }

    /// Title and type are a plain row update. Changed body text has to go back
    /// through ingest — chunks and embeddings are derived, not editable — so
    /// the old chunks are dropped and the row is re-ingested under its own id.
    async function saveEdit(newTitle: string, newKind: string, body: string) {
        if (!editing) return
        setEditBusy(true); setMsg(null)
        try {
            const { error } = await supabase.from("org_knowledge")
                .update({ title: newTitle.trim(), kind: newKind }).eq("id", editing.id)
            if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }

            const original = ((await supabase.from("org_knowledge_chunks")
                .select("content, chunk_index").eq("knowledge_id", editing.id).order("chunk_index")
            ).data ?? []) as { content: string }[]
            const unchanged = original.map(c => c.content).join("\n\n").trim() === body.trim()

            if (!unchanged && body.trim()) {
                // The edited text has to travel WITH the request (D-414). This
                // used to delete the chunks and ask for a plain re-index, which
                // rebuilt the document from the original file in storage — the
                // edit was discarded every time and the UI still said "saved".
                const r = await replaceKnowledgeText(orgId, editing.id, body.trim())
                if (r.error) { setMsg(t.tabs.knowledge.errorPrefix(userError(r.error, t))); setIsErr(true); return }
            }
            setMsg(t.tabs.knowledge.editSaved); setIsErr(false)
            setEditing(null)
            await load()
        } finally {
            setEditBusy(false)
        }
    }

    async function setAudience(d: KbRow, scope: AudienceScope) {
        const { error } = await supabase.from("org_knowledge")
            .update({ team_id: scope.team_id, user_id: scope.user_id }).eq("id", d.id)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        setDocs(prev => prev.map(x => x.id === d.id ? { ...x, ...scope } : x))
    }

    /// A silent delete used to be the single most confusing thing in here: the
    /// row vanished from the list, then came back on the next load. Two ways
    /// that happened, and both are checked now. A referenced row raised a
    /// foreign-key error that this function threw away, and a row the caller's
    /// role can't reach is filtered out by RLS, which PostgREST reports as a
    /// success with nothing deleted. `.select()` is what tells those apart:
    /// no returned row means nothing actually went.
    async function deleteDoc(id: string) {
        setMsg(null)
        const { data, error } = await supabase.from("org_knowledge").delete().eq("id", id).select("id")
        if (error) { setMsg(humanError(error.message, t.tabs.doingDelete, t)); setIsErr(true); return }
        if (!data?.length) { setMsg(t.tabs.deleteBlocked); setIsErr(true); return }
        setDocs(prev => prev.filter(d => d.id !== id))
    }

    // Repair path: a document can read "ready" while having no chunks at all
    // (seeded rows, or an ingest that failed halfway). Without chunks it
    // contributes a summary but can never be retrieved during a call. Only
    // offered on the docs that need it — it used to sit on every row, where
    // it read as an action everyone was supposed to understand and take.
    async function reindexDoc(id: string) {
        setReindexing(id); setMsg(null)
        try {
            const r = await reindexKnowledgeVerbose(orgId, id)
            // Report the chunk count when the function gives one — "repaired"
            // with no number is the same unverifiable claim as the old copy.
            setMsg(r.error ? t.tabs.knowledge.reindexFailed(userError(r.error, t))
                 : r.chunkCount !== null ? t.tabs.knowledge.reindexedN(r.chunkCount)
                 : t.tabs.knowledge.reindexed)
            setIsErr(!!r.error)
            await load()
        } finally { setReindexing(null) }
    }

    /// Ask which passages contradict what the admin just typed. Read-only:
    /// nothing is written until they press save on the review sheet.
    async function findAmendments() {
        const instruction = amendText.trim()
        if (instruction.length < 8) { setMsg(t.tabs.knowledge.amendTooShort); setIsErr(true); return }
        setAmendBusy(true); setMsg(null); setIsErr(false)
        try {
            const r = await amendKnowledge(orgId, instruction)
            if (r.error) { setMsg(t.tabs.knowledge.errorPrefix(userError(r.error, t))); setIsErr(true); return }
            setAmendSkipped(r.skipped.map(x => ({ title: x.title, find: x.find })))
            if (r.proposals.length === 0) {
                setMsg(r.note === "no_documents" ? t.tabs.knowledge.amendNoDocs : t.tabs.knowledge.amendNoMatch)
                setIsErr(false)
                setAmendProposals(null)
                return
            }
            setAmendProposals(r.proposals)
        } finally {
            setAmendBusy(false)
        }
    }

    /// Save the approved documents. Each one is a local substitution over the
    /// text the admin was shown, then a full re-ingest, so chunks, embeddings,
    /// summary and receipt are all rebuilt by the pipeline that owns them.
    ///
    /// A failure part-way stops rather than pressing on: the documents already
    /// written stay written and are named in the message, because "3 of 5
    /// saved" is recoverable and "something went wrong" is not.
    async function applyAmendments(picked: AmendProposal[]) {
        if (picked.length === 0) return
        setAmendApplying(true); setMsg(null)
        let done = 0
        try {
            for (const proposal of picked) {
                const r = await replaceKnowledgeText(orgId, proposal.knowledge_id, applyProposal(proposal))
                if (r.error) {
                    setMsg(t.tabs.knowledge.amendFailed(`${proposal.title} — ${userError(r.error, t)}`))
                    setIsErr(true)
                    break
                }
                done++
            }
            if (done > 0 && done === picked.length) {
                setMsg(t.tabs.knowledge.amendApplied(done)); setIsErr(false)
                setAmendText(""); setAmendSkipped([])
            }
            // Drop the ones that landed; anything left keeps its card so the
            // admin can retry it without re-running the search.
            const savedIds = picked.slice(0, done).map(x => x.knowledge_id)
            setAmendProposals(prev => {
                const rest = (prev ?? []).filter(x => !savedIds.includes(x.knowledge_id))
                return rest.length > 0 ? rest : null
            })
            await load()
        } finally {
            setAmendApplying(false)
        }
    }

    const kindColor = (k: string): "indigo"|"green"|"yellow"|"slate" => {
        const m: Record<string, "indigo"|"green"|"yellow"|"slate"> = {
            doc: "slate", pricing: "indigo", battlecard: "yellow", faq: "green",
            objection: "yellow", compliance: "indigo", case_study: "green",
        }
        return m[k] ?? "slate"
    }

    return (
        <div className="space-y-6">
            <div>
                <h3 className="font-display text-[15px] font-bold text-[var(--color-text)]">{t.tabs.knowledge.pageTitle}</h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5 leading-relaxed max-w-xl">{t.tabs.knowledge.pageSub}</p>
            </div>
            {!stagedFile && <WebsiteCard orgId={orgId} focus={focus === "website"} onAdded={load} />}
            {/* Upload zone — primary action */}
            {!stagedFile && (
                <div className="space-y-4">
                    <UploadZone
                        fileRef={fileRef}
                        onChange={handleFile}
                        loading={parsing}
                        accept={`${EXTRACT_ACCEPT},.json`}
                        title={t.tabs.knowledge.uploadTitle}
                        subtitle={t.tabs.knowledge.uploadSub}
                    />
                    {/* The refusal had nowhere to render. Both existing <Msg>
                        sites live inside blocks that only exist AFTER a
                        successful parse (the confirm card) or inside the
                        manual section, which is collapsed by default — so a
                        scanned PDF was correctly refused with reason "empty"
                        and the admin saw nothing at all. Same for the success
                        line, which upload() unmounted on its way out. */}
                    <Msg msg={msg} error={isErr} />
                </div>
            )}

            {/* Step 2: confirm what was read, name it, and say what it is. */}
            {stagedFile && (
                <div className={CARD + " space-y-4"}>
                    <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.confirmTitle}</p>
                        <button className={BTN_GHOST} onClick={clearStaged}>{t.common.cancel}</button>
                    </div>
                    <p className="text-xs text-[var(--color-muted)]">{t.tabs.knowledge.readFrom(stagedFile, content.length)}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="col-span-2 space-y-1">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.title}</label>
                            <input className={INPUT} placeholder={t.tabs.knowledge.titlePlaceholder} value={title} onChange={e => setTitle(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.type}</label>
                            <select className={INPUT} value={kind} onChange={e => setKind(e.target.value)}>
                                <KindOptions t={t} />
                            </select>
                        </div>
                    </div>
                    <div className="space-y-1">
                        <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.preview}</label>
                        <p className="text-xs text-[var(--color-text-secondary)] bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 max-h-24 overflow-y-auto whitespace-pre-wrap">
                            {content.slice(0, 300)}{content.length > 300 ? "…" : ""}
                        </p>
                    </div>
                    <div className="flex items-center gap-3">
                        <button className={BTN_PRIMARY} onClick={upload} disabled={uploading || !title.trim() || !content.trim()}>
                            {uploading ? t.tabs.knowledge.uploading : t.tabs.knowledge.addDocument}
                        </button>
                        <Msg msg={msg} error={isErr} />
                    </div>
                </div>
            )}

            {!stagedFile && (
            <ManualSection label={t.tabs.knowledge.orAddManually}>
            <div className={CARD + " space-y-4"}>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="col-span-2 space-y-1">
                        <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.title}</label>
                        <input className={INPUT} placeholder={t.tabs.knowledge.titlePlaceholder} value={title} onChange={e => setTitle(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                        <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.type}</label>
                        <select className={INPUT} value={kind} onChange={e => setKind(e.target.value)}>
                            <KindOptions t={t} />
                        </select>
                    </div>
                </div>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.content}</label>
                    <textarea className={TEXTAREA} rows={8} placeholder={t.tabs.knowledge.contentPlaceholder}
                        value={content} onChange={e => setContent(e.target.value)} />
                </div>
                <div className="flex items-center gap-3">
                    <button className={BTN_PRIMARY} onClick={upload} disabled={uploading || !title.trim() || !content.trim()}>
                        {uploading ? t.tabs.knowledge.uploading : t.tabs.knowledge.saveDocument}
                    </button>
                </div>
            </div>
            </ManualSection>
            )}

            {/* Correct the library by describing the change (D-414). Offered
                only once there is something to correct — on an empty library
                it would be an input that can only fail. */}
            {docs.length > 0 && !stagedFile && (
                <div className={CARD + " space-y-3"}>
                    <div className="space-y-1">
                        <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.amendTitle}</p>
                        <p className="text-xs text-[var(--color-text-secondary)]">{t.tabs.knowledge.amendSub}</p>
                    </div>
                    <textarea className={TEXTAREA} rows={3}
                        placeholder={t.tabs.knowledge.amendPlaceholder}
                        value={amendText} onChange={e => setAmendText(e.target.value)} />
                    <div className="flex items-center gap-3">
                        <button className={BTN_PRIMARY} onClick={findAmendments}
                            disabled={amendBusy || amendText.trim().length < 8}>
                            {amendBusy ? t.tabs.knowledge.amendSearching : t.tabs.knowledge.amendFind}
                        </button>
                        <Msg msg={msg} error={isErr} />
                    </div>
                </div>
            )}

            <div>
                <div className="flex items-center justify-between gap-4 mb-3">
                    <SectionHeader title={t.tabs.knowledge.libraryTitle(docs.length)} />
                    {docs.length > 4 && <SearchBox value={query} onChange={setQuery} placeholder={t.tabs.knowledge.searchDocs} className="w-56" />}
                </div>
                {loading && <p className="text-sm text-[var(--color-text-secondary)]">{t.common.loading}</p>}
                <div className="space-y-2">
                    {docs.filter(d => {
                        const s = query.trim().toLowerCase()
                        return !s || d.title.toLowerCase().includes(s) || (d.summary ?? "").toLowerCase().includes(s) || d.kind.toLowerCase().includes(s)
                    }).map(d => (
                        <div key={d.id} className={ROW}>
                            <div className="flex-1 min-w-0">
                                <p className="text-sm text-[var(--color-text)] font-medium">{d.title}</p>
                                {d.summary && <p className="text-xs text-[var(--color-text-secondary)] mt-0.5 truncate">{d.summary}</p>}
                                {/* The intake receipt (D-323): what we understood,
                                    written to the person who uploaded it. Not
                                    truncated — a receipt nobody can read is the
                                    silence it exists to replace. */}
                                {d.status === "ready" && d.intake_receipt && (
                                    <div className="mt-2 pl-2.5 border-l-2 border-[var(--color-accent)]/40">
                                        <p className="text-[11px] uppercase tracking-wide text-[var(--color-muted)] mb-0.5">
                                            {t.tabs.knowledge.intakeHeading}
                                        </p>
                                        <p className="text-xs text-[var(--color-text-secondary)] whitespace-pre-line">
                                            {d.intake_receipt}
                                        </p>
                                    </div>
                                )}
                                <p className="text-xs text-[var(--color-muted)] mt-0.5">
                                    {(chunkCounts[d.id] ?? 0) > 0
                                        ? t.tabs.knowledge.indexedN(chunkCounts[d.id])
                                        : t.tabs.knowledge.notIndexed}
                                </p>
                            </div>
                            <div className="flex items-center gap-2 flex-shrink-0">
                                <AudienceSelect
                                    scope={{ team_id: d.team_id, user_id: d.user_id }}
                                    teams={teams} people={people}
                                    onChange={s => setAudience(d, s)}
                                />
                                <StatusBadge label={t.data.kinds[d.kind] ?? d.kind.replace("_"," ")} color={kindColor(d.kind)} />
                                <StatusBadge label={t.data.statuses[d.status] ?? d.status} color={d.status === "ready" ? "green" : d.status === "error" || d.status === "failed" ? "red" : d.status === "archived" ? "slate" : "yellow"} />
                                <button className={BTN_GHOST} onClick={() => startEdit(d)}>{t.common.edit}</button>
                                {/* Repair, not refresh — so it shows only where
                                    there is something to repair. */}
                                {(chunkCounts[d.id] ?? 0) === 0 && (
                                    <button className={BTN_GHOST} disabled={reindexing === d.id} onClick={() => reindexDoc(d.id)}>
                                        {reindexing === d.id ? t.tabs.knowledge.repairing : t.tabs.knowledge.repairIndex}
                                    </button>
                                )}
                                <button className={BTN_DANGER} onClick={() => deleteDoc(d.id)}>{t.common.delete}</button>
                            </div>
                        </div>
                    ))}
                    {!loading && docs.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t.tabs.knowledge.noDocs}</p>}
                </div>
            </div>

            {editing && (
                <KnowledgeEditor
                    doc={editing}
                    body={editBody}
                    busy={editBusy}
                    onCancel={() => setEditing(null)}
                    onSave={saveEdit}
                />
            )}

            {amendProposals && (
                <AmendReview
                    proposals={amendProposals}
                    skipped={amendSkipped}
                    busy={amendApplying}
                    msg={msg}
                    isErr={isErr}
                    onCancel={() => { setAmendProposals(null); setAmendSkipped([]); setMsg(null) }}
                    onApply={applyAmendments}
                />
            )}
        </div>
    )
}

/// The review sheet for a described correction (D-414).
///
/// Every change is shown as the exact text that is there today next to the
/// exact text that will replace it — never a summary of the change, and never
/// a rewritten document. The admin is being asked to approve a specific edit to
/// the thing their reps get coached from; a paraphrase would make that
/// impossible to check, which is how a knowledge base quietly fills with things
/// nobody agreed to.
function AmendReview({ proposals, skipped, busy, msg, isErr, onCancel, onApply }: {
    proposals: AmendProposal[]
    skipped: { title: string; find: string }[]
    busy: boolean
    msg: string | null
    isErr: boolean
    onCancel: () => void
    onApply: (picked: AmendProposal[]) => void
}) {
    const t = useT()
    const editCount = proposals.reduce((n, p) => n + p.replacements.length + (p.append.trim() ? 1 : 0), 0)

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
            <div className={CARD + " w-full max-w-3xl space-y-4 my-auto"}>
                <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.amendReviewTitle}</h3>
                    <button className={BTN_GHOST} onClick={onCancel} disabled={busy}>{t.tabs.knowledge.amendDiscard}</button>
                </div>
                <p className="text-xs text-[var(--color-text-secondary)]">
                    {t.tabs.knowledge.amendFound(proposals.length, editCount)}
                </p>

                {/* Replacements the function refused because the quoted text
                    wasn't in the document. Shown, not swallowed — a correction
                    that vanished without a word is the failure mode here. */}
                {skipped.length > 0 && (
                    <p className="text-xs text-[var(--color-text-secondary)] bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2">
                        {t.tabs.knowledge.amendSkipped(skipped.length)}
                    </p>
                )}

                <div className="space-y-3 max-h-[55vh] overflow-y-auto">
                    {proposals.map(p => (
                        <div key={p.knowledge_id} className="border border-[var(--color-border)] rounded-lg p-3 space-y-3">
                            <div className="flex items-center justify-between gap-3">
                                <p className="text-sm font-medium text-[var(--color-text)]">{p.title}</p>
                                <button className={BTN_GHOST} disabled={busy} onClick={() => onApply([p])}>
                                    {busy ? t.tabs.knowledge.amendApplying : t.tabs.knowledge.amendApply}
                                </button>
                            </div>
                            {p.replacements.map((r, i) => (
                                <div key={i} className="space-y-1.5">
                                    {r.why && <p className="text-xs text-[var(--color-text-secondary)]">{r.why}</p>}
                                    <div className="space-y-1">
                                        <p className="text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{t.tabs.knowledge.amendNow}</p>
                                        <p className="text-xs whitespace-pre-wrap rounded-md px-2.5 py-1.5 bg-red-500/10 text-[var(--color-text)] line-through decoration-red-500/50">
                                            {r.find}
                                        </p>
                                        <p className="text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{t.tabs.knowledge.amendInstead}</p>
                                        <p className="text-xs whitespace-pre-wrap rounded-md px-2.5 py-1.5 bg-[var(--color-good-bg)] text-[var(--color-text)]">
                                            {r.replace.trim() ? r.replace : t.tabs.knowledge.amendDeleted}
                                        </p>
                                    </div>
                                    {/* The same stale sentence usually appears
                                        in a paragraph AND in an FAQ answer. Say
                                        how many places this one edit touches. */}
                                    {r.occurrences > 1 && (
                                        <p className="text-[11px] text-[var(--color-muted)]">{t.tabs.knowledge.amendTimes(r.occurrences)}</p>
                                    )}
                                </div>
                            ))}
                            {p.append.trim() && (
                                <div className="space-y-1">
                                    <p className="text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{t.tabs.knowledge.amendAppend}</p>
                                    <p className="text-xs whitespace-pre-wrap rounded-md px-2.5 py-1.5 bg-[var(--color-good-bg)] text-[var(--color-text)]">{p.append}</p>
                                </div>
                            )}
                        </div>
                    ))}
                </div>

                <div className="flex items-center gap-3">
                    <button className={BTN_PRIMARY} disabled={busy} onClick={() => onApply(proposals)}>
                        {busy ? t.tabs.knowledge.amendApplying : t.tabs.knowledge.amendApplyAll}
                    </button>
                    <Msg msg={msg} error={isErr} />
                </div>
            </div>
        </div>
    )
}

// ── "Something changed? Just say it" for objections and playbooks (D-624) ───
// Same card and review shape as the knowledge amend (D-414), but the fields
// are short enough to show whole: before on red, after on green, per item.

function BrainAmendCard({ sub, busy, msg, isErr, onFind, compact, placeholder }: {
    sub: string; busy: boolean; msg: string | null; isErr: boolean; onFind: (instruction: string) => void
    placeholder?: string
    /// D-801: one line at the top of the Playbook page instead of a big box
    /// under the table.
    compact?: boolean
}) {
    const t = useT()
    const [text, setText] = useState("")
    if (compact) return (
        <form className={CARD + " space-y-2"} onSubmit={e => { e.preventDefault(); if (text.trim().length >= 8) onFind(text.trim()) }}>
            <div>
                <label htmlFor="pb-amend" className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.amendTitle}</label>
                <p className="text-xs text-[var(--color-text-secondary)]">{sub}</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
                <input id="pb-amend" className={INPUT + " flex-1"} placeholder={placeholder ?? t.tabs.knowledge.amendPlaceholder}
                    value={text} onChange={e => setText(e.target.value)} />
                <button type="submit" className={BTN_PRIMARY + " shrink-0"} disabled={busy || text.trim().length < 8}>
                    {busy ? t.tabs.knowledge.amendSearching : t.tabs.knowledge.amendFind}
                </button>
            </div>
            <Msg msg={msg} error={isErr} />
        </form>
    )
    return (
        <div className={CARD + " space-y-3"}>
            <div className="space-y-1">
                <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.amendTitle}</p>
                <p className="text-xs text-[var(--color-text-secondary)]">{sub}</p>
            </div>
            <textarea className={TEXTAREA} rows={3}
                placeholder={t.tabs.knowledge.amendPlaceholder}
                value={text} onChange={e => setText(e.target.value)} />
            <div className="flex items-center gap-3">
                <button className={BTN_PRIMARY} onClick={() => onFind(text.trim())}
                    disabled={busy || text.trim().length < 8}>
                    {busy ? t.tabs.knowledge.amendSearching : t.tabs.knowledge.amendFind}
                </button>
                <Msg msg={msg} error={isErr} />
            </div>
        </div>
    )
}

/// One proposed edit, pre-rendered for the generic review sheet.
interface BrainEditView {
    key: string
    heading: string
    why: string
    fields: { label: string; before: string; after: string }[]
}

function BrainAmendReview({ edits, busy, onCancel, onApply }: {
    edits: BrainEditView[]; busy: boolean; onCancel: () => void; onApply: (keys: string[]) => void
}) {
    const t = useT()
    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
            <div className={CARD + " w-full max-w-3xl space-y-4 my-auto"}>
                <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.amendReviewTitle}</h3>
                    <button className={BTN_GHOST} onClick={onCancel} disabled={busy}>{t.tabs.knowledge.amendDiscard}</button>
                </div>
                <p className="text-xs text-[var(--color-text-secondary)]">{t.tabs.brainAmend.foundN(edits.length)}</p>
                <div className="space-y-3 max-h-[55vh] overflow-y-auto">
                    {edits.map(e => (
                        <div key={e.key} className="border border-[var(--color-border)] rounded-lg p-3 space-y-3">
                            <div className="flex items-center justify-between gap-3">
                                <p className="text-sm font-medium text-[var(--color-text)]">{e.heading}</p>
                                <button className={BTN_GHOST} disabled={busy} onClick={() => onApply([e.key])}>
                                    {busy ? t.tabs.knowledge.amendApplying : t.tabs.knowledge.amendApply}
                                </button>
                            </div>
                            {e.why && <p className="text-xs text-[var(--color-text-secondary)]">{e.why}</p>}
                            {e.fields.map((f, i) => (
                                <div key={i} className="space-y-1">
                                    <p className="text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{f.label} · {t.tabs.knowledge.amendNow}</p>
                                    <p className="text-xs whitespace-pre-wrap rounded-md px-2.5 py-1.5 bg-red-500/10 text-[var(--color-text)] line-through decoration-red-500/50">{f.before}</p>
                                    <p className="text-[11px] uppercase tracking-wide text-[var(--color-muted)]">{t.tabs.knowledge.amendInstead}</p>
                                    <p className="text-xs whitespace-pre-wrap rounded-md px-2.5 py-1.5 bg-[var(--color-good-bg)] text-[var(--color-text)]">{f.after}</p>
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
                <div className="flex items-center gap-3">
                    <button className={BTN_PRIMARY} disabled={busy} onClick={() => onApply(edits.map(e => e.key))}>
                        {busy ? t.tabs.knowledge.amendApplying : t.tabs.knowledge.amendApplyAll}
                    </button>
                </div>
            </div>
        </div>
    )
}

/// Edit a stored document. Body text round-trips through the chunk table, so
/// changing it re-ingests (chunks and embeddings are derived); leaving it
/// alone updates only the row, which is the common case (a typo in a title,
/// or a document filed under the wrong type).
function KnowledgeEditor({ doc, body, busy, onCancel, onSave }: {
    doc: KbRow
    body: string
    busy: boolean
    onCancel: () => void
    onSave: (title: string, kind: string, body: string) => void
}) {
    const t = useT()
    const [title, setTitle] = useState(doc.title)
    const [kind, setKind]   = useState(doc.kind)
    const [text, setText]   = useState(body)
    useEffect(() => { setText(body) }, [body])

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
            <div className={CARD + " w-full max-w-2xl space-y-4 my-auto"}>
                <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.knowledge.editTitle}</h3>
                    <button className={BTN_GHOST} onClick={onCancel}>{t.common.cancel}</button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="col-span-2 space-y-1">
                        <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.title}</label>
                        <input className={INPUT} value={title} onChange={e => setTitle(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                        <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.type}</label>
                        <select className={INPUT} value={kind} onChange={e => setKind(e.target.value)}>
                            <KindOptions t={t} />
                        </select>
                    </div>
                </div>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.knowledge.content}</label>
                    <textarea className={TEXTAREA} rows={12} value={text} onChange={e => setText(e.target.value)} />
                    <p className="text-xs text-[var(--color-muted)]">{t.tabs.knowledge.editBodyNote}</p>
                </div>
                <div className="flex items-center gap-3">
                    <button className={BTN_PRIMARY} onClick={() => onSave(title, kind, text)} disabled={busy || !title.trim()}>
                        {busy ? t.common.saving : t.common.save}
                    </button>
                </div>
            </div>
        </div>
    )
}

// ─── Objections Tab ───────────────────────────────────────────────────────────

export function ObjectionsTab({ orgId, org, onSaved }: { orgId: string; org: OrgInfo; onSaved: () => void }) {
    const { t, locale } = useLocale()
    const xc = explainCopy(locale)
    const [objs, setObjs]                     = useState<ObjRow[]>([])
    const [query, setQuery]                   = useState("")
    const [loading, setLoading]               = useState(true)
    const [objText, setObjText]               = useState("")
    const [guidance, setGuidance]             = useState("")
    const [severity, setSeverity]             = useState("normal")
    const [variants, setVariants]             = useState("")
    const [saving, setSaving]                 = useState(false)
    const [msg, setMsg]                       = useState<string | null>(null)
    const [isErr, setIsErr]                   = useState(false)
    const [suggestingVariants, setSuggestingVariants] = useState(false)
    // Extraction
    const [extracting, setExtracting]         = useState(false)
    const [extracted, setExtracted]           = useState<ExtractedObjection[]>([])
    const [selected, setSelected]             = useState<Set<number>>(new Set())
    // D-627: the starter kit's objections are SUGGESTIONS here, never
    // auto-seeded — a playbook is structure, but objection answers are the
    // org's voice. Open by default only while the library is empty.
    const [sugSel, setSugSel]   = useState<Set<number>>(new Set())
    const [sugBusy, setSugBusy] = useState(false)
    const [sugOpen, setSugOpen] = useState<boolean | null>(null)
    // D-624 describe-a-change state.
    const [objAmendBusy, setObjAmendBusy]         = useState(false)
    const [objAmendMsg, setObjAmendMsg]           = useState<string | null>(null)
    const [objAmendErr, setObjAmendErr]           = useState(false)
    const [objAmendProps, setObjAmendProps]       = useState<ObjectionAmendProposal[] | null>(null)
    const [objAmendApplying, setObjAmendApplying] = useState(false)
    const [unindexed, setUnindexed]           = useState(0)
    const [reindexing, setReindexing]         = useState(false)
    const [importing, setImporting]           = useState(false)
    const [extractMsg, setExtractMsg]         = useState<string | null>(null)
    // Tracked explicitly rather than sniffing the message text — the copy is
    // translated, so "starts with Error" is not a reliable signal.
    const [extractErr, setExtractErr]         = useState(false)
    /// Filename of the doc the current extraction came from — stored as the
    /// imported rows' provenance ("where did this objection come from?").
    const [sourceDoc, setSourceDoc]           = useState<string | null>(null)
    const [teams, setTeams]                   = useState<AssignTarget[]>([])
    const [people, setPeople]                 = useState<AssignTarget[]>([])
    const extractFileRef = useRef<HTMLInputElement>(null)

    const load = useCallback(async () => {
        const [{ data }, { count }, { data: teamRows }, { data: memberRows }] = await Promise.all([
            supabase.from("org_objections")
                .select("id, objection, response_guidance, approved_responses, severity, active, variants, source, team_id, user_id, sales_stages")
                .eq("org_id", orgId).order("severity"),
            // An objection with no embedding can never be matched mid-call, so
            // the library can look complete while doing nothing.
            supabase.from("org_objections")
                .select("id", { count: "exact", head: true })
                .eq("org_id", orgId).is("embedding", null),
            supabase.from("org_teams").select("id, name").eq("org_id", orgId).order("name"),
            supabase.rpc("get_org_members_with_email", { p_org: orgId }),
        ])
        setObjs((data ?? []) as ObjRow[])
        setUnindexed(count ?? 0)
        setTeams(((teamRows ?? []) as { id: string; name: string }[]).map(x => ({ id: x.id, label: x.name })))
        setPeople(((memberRows ?? []) as MemberRow[])
            .filter(m => m.status === "active" || !m.status)
            .map(m => ({ id: m.user_id, label: m.email ?? m.user_id.slice(0, 8) })))
        setLoading(false)
    }, [orgId])

    /// Objections are scoped exactly like knowledge docs: one audience per
    /// row, honored by `match_org_objections` at retrieval time. A mixed
    /// workspace should not coach a support rep with the sales library.
    async function setAudience(o: ObjRow, scope: AudienceScope) {
        const { error } = await supabase.from("org_objections")
            .update({ team_id: scope.team_id, user_id: scope.user_id }).eq("id", o.id)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        setObjs(prev => prev.map(x => x.id === o.id ? { ...x, ...scope } : x))
    }

    async function runReindex() {
        setReindexing(true); setMsg(null)
        try {
            const r = await reindexObjections(orgId)
            setMsg(r.failed > 0
                ? t.tabs.objections.indexPartial(r.embedded, r.pending, r.failed)
                : t.tabs.objections.indexDone(r.embedded))
            setIsErr(r.failed > 0)
            await load()
        } finally { setReindexing(false) }
    }

    useEffect(() => { load() }, [load])

    async function handleExtractFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        if (!file) return
        e.target.value = ""
        setExtracting(true); setExtractMsg(null); setExtractErr(false); setExtracted([]); setSelected(new Set())
        let text: string
        try {
            text = await extractTextFromFile(file)
        } catch (err) {
            setExtracting(false); setExtractErr(true)
            setExtractMsg(extractErrorMessage(err, t, t.tabs.objections.errorPrefix))
            return
        }
        setSourceDoc(file.name)
        try {
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/extract-content`, {
                method: "POST",
                headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ text, type: "objections" }),
            })
            const json = await res.json().catch(() => ({}))
            if (!res.ok) { setExtractMsg(t.tabs.objections.errorPrefix(errStr(json.error) || res.statusText)); setExtractErr(true); return }
            const items: ExtractedObjection[] = json.objections ?? []
            setExtracted(items)
            setSelected(new Set(items.map((_, i) => i)))
            setExtractMsg(items.length > 0 ? t.tabs.objections.extractFound(items.length) : t.tabs.objections.extractNone)
        } catch (e) {
            setExtractMsg(t.tabs.objections.errorPrefix(errStr(e))); setExtractErr(true)
        } finally {
            setExtracting(false)
        }
    }

    async function importSelected() {
        if (selected.size === 0) return
        setImporting(true)
        const toImport = extracted.filter((_, i) => selected.has(i))
        const rows = toImport.map(o => ({
            org_id: orgId,
            objection: o.objection,
            response_guidance: o.response_guidance || null,
            approved_responses: approvedResponsesFrom(o.response_guidance),
            severity: normalizeSeverity(o.severity),
            variants: o.variants ?? [],
            active: true,
            source: sourceDoc ? `document:${sourceDoc}` : "document",
        }))
        const { data: inserted, error } = await supabase.from("org_objections").insert(rows).select("id")
        if (error) { setImporting(false); setExtractMsg(t.tabs.objections.importErrorPrefix(userError(error, t))); setExtractErr(true); return }
        // Embed before reporting success — an unembedded objection can never match.
        const r = await embedObjections(orgId, (inserted ?? []).map(x => x.id as string))
        setImporting(false)
        setExtracted([]); setSelected(new Set())
        setExtractErr(false)
        setExtractMsg(r.failed > 0
            ? t.tabs.objections.importPartial(toImport.length, r.failed)
            : t.tabs.objections.importDone(toImport.length))
        await load()
    }

    async function suggestVariants() {
        if (!objText.trim()) return
        setSuggestingVariants(true)
        try {
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/extract-content`, {
                method: "POST",
                headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ type: "variants", objection: objText.trim(), text: "" }),
            })
            const json = await res.json().catch(() => ({}))
            if (res.ok && json.variants?.length) {
                setVariants((json.variants as string[]).join("\n"))
            }
        } finally {
            setSuggestingVariants(false)
        }
    }

    /// D-627: which kit's objections to offer. The wizard's recommendation if
    /// one is stored, else the first kit for the org's vertical.
    const kits = starterKitsFor(locale)
    const profileKit = (org.settings?.onboarding_profile as { recommended_kit?: string } | undefined)?.recommended_kit
    const sugKit = kits.find(k => k.key === profileKit)
        ?? kits.find(k => k.vertical === ((org.settings?.vertical as Vertical | undefined) ?? "sales"))
    const suggestions: StarterObjection[] = (sugKit?.objections ?? [])
        .filter(o => !objs.some(x => x.objection.toLowerCase() === o.objection.toLowerCase()))

    async function addSuggestions() {
        if (!sugKit || sugSel.size === 0) return
        setSugBusy(true); setMsg(null)
        const picked = suggestions.filter((_, i) => sugSel.has(i))
        const err = await addStarterObjections(orgId, picked)
        setSugBusy(false)
        if (err) { setMsg(humanError(err, t.tabs.doingSavePlaybook, t)); setIsErr(true); return }
        setSugSel(new Set()); setSugOpen(false)
        setMsg(t.tabs.objections.sugAdded(picked.length)); setIsErr(false)
        await load()
        onSaved()
    }

    /// D-624: one sentence of plain language → proposed corrections to the
    /// library, applied only after review, through the same update + re-embed
    /// path every manual edit uses.
    async function findObjAmend(instruction: string) {
        setObjAmendBusy(true); setObjAmendMsg(null); setObjAmendErr(false)
        const r = await amendBrain(orgId, "objections", instruction)
        setObjAmendBusy(false)
        if (r.error) { setObjAmendMsg(userError(r.error, t)); setObjAmendErr(true); return }
        const props = r.proposals as ObjectionAmendProposal[]
        if (props.length === 0) { setObjAmendMsg(t.tabs.brainAmend.none); setObjAmendErr(false); return }
        setObjAmendProps(props)
    }

    async function applyObjAmend(keys: string[]) {
        if (!objAmendProps) return
        setObjAmendApplying(true)
        const picked = objAmendProps.filter(p => keys.includes(p.objection_id))
        let ok = 0
        for (const p of picked) {
            const patch: Record<string, unknown> = {}
            if (p.set_objection) patch.objection = p.set_objection
            if (p.set_guidance) {
                patch.response_guidance = p.set_guidance
                patch.approved_responses = approvedResponsesFrom(p.set_guidance)
            }
            const { error } = await supabase.from("org_objections").update(patch).eq("id", p.objection_id)
            if (!error) ok++
        }
        // Text changed → the embedding is stale; re-embed what was touched.
        await embedObjections(orgId, picked.map(p => p.objection_id))
        const rest = objAmendProps.filter(p => !keys.includes(p.objection_id))
        setObjAmendProps(rest.length ? rest : null)
        setObjAmendApplying(false)
        setObjAmendMsg(t.tabs.brainAmend.applied(ok)); setObjAmendErr(false)
        await load()
    }

    async function addObjection() {
        if (!objText.trim()) return
        setSaving(true); setMsg(null)
        const { data: inserted, error } = await supabase.from("org_objections").insert({
            org_id: orgId,
            objection: objText.trim(),
            response_guidance: guidance.trim() || null,
            approved_responses: approvedResponsesFrom(guidance),
            severity: normalizeSeverity(severity),
            variants: variants.split("\n").map(s => s.trim()).filter(Boolean),
            active: true,
            source: "manual",
        }).select("id").single()
        if (error) { setSaving(false); setMsg(humanError(error.message, t.tabs.doingSavePlaybook, t)); setIsErr(true); return }
        const r = await embedObjections(orgId, inserted ? [inserted.id as string] : [])
        setSaving(false)
        {
            setMsg(r.failed > 0
                ? t.tabs.objections.savedNotIndexed
                : t.tabs.objections.addedIndexed)
            setIsErr(r.failed > 0)
            setObjText(""); setGuidance(""); setVariants(""); setSeverity("normal")
            await load()
        }
    }

    async function toggle(o: ObjRow) {
        await supabase.from("org_objections").update({ active: !o.active }).eq("id", o.id)
        setObjs(prev => prev.map(x => x.id === o.id ? { ...x, active: !x.active } : x))
    }

    /// A silent delete used to be the single most confusing thing in here: the
    /// row vanished from the list, then came back on the next load. Two ways
    /// that happened, and both are checked now. A referenced row raised a
    /// foreign-key error that this function threw away, and a row the caller's
    /// role can't reach is filtered out by RLS, which PostgREST reports as a
    /// success with nothing deleted. `.select()` is what tells those apart:
    /// no returned row means nothing actually went.
    async function deleteObj(id: string) {
        setMsg(null)
        const { data, error } = await supabase.from("org_objections").delete().eq("id", id).select("id")
        if (error) { setMsg(humanError(error.message, t.tabs.doingDelete, t)); setIsErr(true); return }
        if (!data?.length) { setMsg(t.tabs.deleteBlocked); setIsErr(true); return }
        setObjs(prev => prev.filter(o => o.id !== id))
    }

    const sevColor = (s: string): "green"|"yellow"|"red"|"slate" =>
        ({ normal: "slate", critical: "red" }[s] ?? "slate") as "green"|"yellow"|"red"|"slate"

    return (
        <div className="space-y-6">
            {/* What this tab IS (D-624): the first e2e found all three brain
                tabs unclear about what to expect — each now opens with one
                plain statement of what lives here and what it does on calls. */}
            <div>
                <h3 className="font-display text-[15px] font-bold text-[var(--color-text)]">{t.tabs.objections.pageTitle}</h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5 leading-relaxed max-w-xl">{t.tabs.objections.pageSub}</p>
                {/* D-1171: the same library grades the call afterwards. */}
                <p className="text-xs text-[var(--color-text-secondary)] mt-1 leading-relaxed max-w-xl inline-flex items-start gap-1">
                    <span>{xc.objections.graded}</span>
                    <InfoTip label={xc.about(t.common.objections)}>{xc.score.objections}</InfoTip>
                </p>
            </div>
            {unindexed > 0 && (
                <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] px-4 py-3">
                    <p className="text-xs text-[var(--color-warn)]">
                        <span className="font-semibold">{t.tabs.objections.unindexedWarn(unindexed)}</span>{" "}
                        {t.tabs.objections.unindexedBody}
                    </p>
                    <button className={BTN_GHOST} disabled={reindexing} onClick={runReindex}>
                        {reindexing ? t.tabs.objections.indexing : t.tabs.objections.reindexNow}
                    </button>
                </div>
            )}
            {/* AI document extraction */}
            <div className="space-y-4">
                <UploadZone
                    fileRef={extractFileRef}
                    onChange={handleExtractFile}
                    loading={extracting}
                    accept={EXTRACT_ACCEPT}
                    title={t.tabs.objections.importTitle}
                    subtitle={t.tabs.objections.importSub}
                />
                {extractMsg && (
                    <p className={`text-sm text-center ${extracted.length > 0 ? "text-[var(--color-good)]" : extractErr ? "text-red-600" : "text-[var(--color-text-secondary)]"}`}>{extractMsg}</p>
                )}
            </div>
            {extracted.length > 0 && (
                <div className={CARD + " space-y-3"}>
                    <div className="flex items-center justify-between">
                        <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.objections.reviewExtracted}</p>
                        <div className="flex gap-2">
                            <button className={BTN_GHOST} onClick={() => setSelected(new Set(extracted.map((_, i) => i)))}>{t.tabs.objections.selectAll}</button>
                            <button className={BTN_GHOST} onClick={() => setSelected(new Set())}>{t.tabs.objections.none}</button>
                            <button className={BTN_PRIMARY} onClick={importSelected} disabled={importing || selected.size === 0}>
                                {importing ? t.tabs.objections.importing : t.tabs.objections.importN(selected.size)}
                            </button>
                        </div>
                    </div>
                    <div className="space-y-2">
                        {extracted.map((o, i) => (
                            <label key={i} className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${selected.has(i) ? "border-[var(--color-accent)] bg-[var(--color-good-bg)]" : "border-[var(--color-border)] bg-[var(--color-bg)]"}`}>
                                <input type="checkbox" checked={selected.has(i)}
                                    onChange={() => setSelected(prev => { const n = new Set(prev); n.has(i) ? n.delete(i) : n.add(i); return n })}
                                    className="mt-0.5 accent-[var(--color-accent)]" />
                                <div className="min-w-0">
                                    {/* Labeled rows: "which line is the objection and which is
                                        what I say back?" is not answerable from font weight. */}
                                    <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold">{t.tabs.objections.labelObjection}</p>
                                    <p className="text-sm text-[var(--color-text)] font-medium">{o.objection}</p>
                                    {guidanceOf(o) && (<>
                                        <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold mt-1.5">{t.tabs.objections.labelGuidance}</p>
                                        <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{guidanceOf(o)}</p>
                                    </>)}
                                    <div className="flex items-center gap-2 mt-1.5">
                                        <StatusBadge label={t.data.severities[o.severity || "normal"] ?? o.severity} color={sevColor(o.severity || "normal")} />
                                        {sourceDoc && <span className="text-xs text-[var(--color-muted)]">{t.tabs.objections.fromDoc(sourceDoc)}</span>}
                                        {o.variants?.length > 0 && <span className="text-xs text-[var(--color-muted)]">{t.tabs.objections.nVariants(o.variants.length)}</span>}
                                    </div>
                                </div>
                            </label>
                        ))}
                    </div>
                </div>
            )}

            {/* Manual add */}
            {/* D-627: the starter kit's objections, offered — never assumed.
                Pick the ones that sound like your calls; provenance keeps the
                starter_kit badge; embedding happens on add. */}
            {suggestions.length > 0 && (
                <div className={CARD + " space-y-3"}>
                    <button type="button" className="w-full flex items-center justify-between gap-3 text-left"
                        onClick={() => setSugOpen(!(sugOpen ?? objs.length === 0))}>
                        <div>
                            <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.objections.sugTitle}</p>
                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{t.tabs.objections.sugSub(sugKit?.title ?? "")}</p>
                        </div>
                        <span className="text-xs text-[var(--color-accent-deep)] font-medium shrink-0">
                            {(sugOpen ?? objs.length === 0) ? t.tabs.objections.sugHide : t.tabs.objections.sugShow(suggestions.length)}
                        </span>
                    </button>
                    {(sugOpen ?? objs.length === 0) && (
                        <>
                            <div className="divide-y divide-[var(--color-line-soft)] rounded-lg border border-[var(--color-border)]">
                                {suggestions.map((o, i) => (
                                    <label key={o.objection} className="flex items-start gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-[var(--color-hover)]">
                                        <input type="checkbox" className="accent-[var(--color-accent)] w-4 h-4 mt-0.5"
                                            checked={sugSel.has(i)}
                                            onChange={() => setSugSel(prev => {
                                                const next = new Set(prev)
                                                if (next.has(i)) next.delete(i); else next.add(i)
                                                return next
                                            })} />
                                        <span className="min-w-0">
                                            <span className="block text-[13.5px] font-medium text-[var(--color-text)]">{o.objection}</span>
                                            <span className="block text-xs text-[var(--color-text-secondary)] mt-0.5 leading-relaxed">{o.response_guidance}</span>
                                        </span>
                                    </label>
                                ))}
                            </div>
                            <div className="flex items-center gap-3">
                                <button className={BTN_PRIMARY} disabled={sugBusy || sugSel.size === 0} onClick={addSuggestions}>
                                    {sugBusy ? t.common.saving : t.tabs.objections.sugAddN(sugSel.size)}
                                </button>
                                <button className={BTN_GHOST} onClick={() => setSugSel(new Set(suggestions.map((_, i) => i)))}>
                                    {t.tabs.objections.sugAll}
                                </button>
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* D-624: correct the library by describing the change — same card
                the Knowledge tab has, writing through the same row + re-embed
                path every objection edit uses. */}
            {objs.length > 0 && (
                <BrainAmendCard sub={t.tabs.brainAmend.subObjections}
                    busy={objAmendBusy} msg={objAmendMsg} isErr={objAmendErr}
                    onFind={findObjAmend} />
            )}

            <ManualSection label={t.tabs.objections.addManually}>
            <div className={CARD + " space-y-4"}>
                <div>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                        {t.tabs.objections.addManuallySub1}<span className="font-medium text-[var(--color-text-secondary)]">{t.tabs.objections.addManuallySubBold}</span>{t.tabs.objections.addManuallySub2}
                    </p>
                </div>
                {/* The objection and the ways it actually gets said are one
                    thought. "Suggest variants" reads objText and writes
                    variants, and it used to sit two rows down in the right-hand
                    column next to Severity, where nothing said what it was
                    suggesting or what it read from. */}
                <div className="space-y-1">
                    <div className="flex items-center justify-between gap-3">
                        <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.objections.theObjection}</label>
                        <button type="button" className={BTN_GHOST} onClick={suggestVariants}
                            disabled={suggestingVariants || !objText.trim()}>
                            {suggestingVariants ? t.tabs.objections.generatingVariants : t.tabs.objections.aiSuggest}
                        </button>
                    </div>
                    <input className={INPUT} placeholder={t.tabs.objections.objectionPlaceholder}
                        value={objText} onChange={e => setObjText(e.target.value)} />
                    <p className="text-xs text-[var(--color-muted)]">{t.tabs.objections.noQuotesNeeded}</p>
                </div>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.objections.variants} <span className="text-[var(--color-muted)] font-normal">{t.tabs.objections.optional}</span></label>
                    <textarea className={TEXTAREA} rows={3}
                        placeholder={t.tabs.objections.variantsPlaceholder}
                        value={variants} onChange={e => setVariants(e.target.value)} />
                    <p className="text-xs text-[var(--color-muted)]">{t.tabs.objections.variantsHint}</p>
                </div>
                <div className="space-y-1">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.objections.guidance}</label>
                    <textarea className={TEXTAREA} rows={3} placeholder={t.tabs.objections.guidancePlaceholder}
                        value={guidance} onChange={e => setGuidance(e.target.value)} />
                </div>
                <div className="space-y-1 sm:max-w-xs">
                    <label className="text-xs text-[var(--color-text-secondary)] font-medium inline-flex items-center gap-1">
                        {t.tabs.objections.severity}<InfoTip label={xc.about(t.tabs.objections.severity)}>{xc.objections.severityTip}</InfoTip>
                    </label>
                    <select className={INPUT} value={severity} onChange={e => setSeverity(e.target.value)}>
                        <option value="normal">{t.tabs.objections.sevNormal}</option>
                        <option value="critical">{t.tabs.objections.sevCritical}</option>
                    </select>
                </div>
                <div className="flex items-center gap-3">
                    <button className={BTN_PRIMARY} onClick={addObjection} disabled={saving || !objText.trim()}>
                        {saving ? t.tabs.objections.adding : t.tabs.objections.addObjection}
                    </button>
                    <Msg msg={msg} error={isErr} />
                </div>
            </div>
            </ManualSection>

            <div>
                <div className="flex items-center justify-between gap-4 mb-3">
                    <SectionHeader title={t.tabs.objections.libraryTitle(objs.length)} />
                    {objs.length > 4 && <SearchBox value={query} onChange={setQuery} placeholder={t.tabs.objections.searchObjections} className="w-56" />}
                </div>
                {objs.some(o => o.source === "starter_kit") && (
                    <p className="text-xs text-[var(--color-muted)] mb-3">{t.tabs.objections.starterKitNote}</p>
                )}
                {loading && <p className="text-sm text-[var(--color-text-secondary)]">{t.common.loading}</p>}
                <div className="space-y-2">
                    {objs.filter(o => {
                        const s = query.trim().toLowerCase()
                        return !s || o.objection.toLowerCase().includes(s) || (guidanceOf(o) ?? "").toLowerCase().includes(s) || (o.variants ?? []).some(v => v.toLowerCase().includes(s))
                    }).map(o => (
                        <div key={o.id} className={ROW + " items-start"}>
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                    <p className="text-sm text-[var(--color-text)] font-medium">{o.objection}</p>
                                    {sourceBadge(o.source, t) && <StatusBadge label={sourceBadge(o.source, t)!} color="slate" />}
                                    {!o.active && <StatusBadge label={t.data.statuses.disabled} color="slate" />}
                                    {/* D-740: which sales stages it applies to; set from the Playbook tab's stage strip. */}
                                    <ObjectionStageBadge stages={o.sales_stages} />
                                </div>
                                {guidanceOf(o) && (<>
                                    <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold mt-1">{t.tabs.objections.labelGuidance}</p>
                                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{guidanceOf(o)}</p>
                                </>)}
                                {o.variants && o.variants.length > 0 && (
                                    <p className="text-xs text-[var(--color-muted)] mt-0.5">{t.tabs.objections.nVariants(o.variants.length)}</p>
                                )}
                            </div>
                            <div className="flex items-center gap-2 flex-shrink-0 pt-0.5">
                                <AudienceSelect
                                    scope={{ team_id: o.team_id, user_id: o.user_id }}
                                    teams={teams} people={people}
                                    onChange={s => setAudience(o, s)}
                                />
                                <StatusBadge label={t.data.severities[o.severity] ?? o.severity} color={sevColor(o.severity)} />
                                <button className={BTN_GHOST} onClick={() => toggle(o)}>{o.active ? t.tabs.objections.disable : t.tabs.objections.enable}</button>
                                <button className={BTN_DANGER} onClick={() => deleteObj(o.id)}>{t.common.delete}</button>
                            </div>
                        </div>
                    ))}
                    {!loading && objs.length === 0 && <p className="text-sm text-[var(--color-text-secondary)]">{t.tabs.objections.noObjections}</p>}
                </div>
            </div>

            {/* The company's phrases moved here from the retired Company voice
                tab (D-416) — same layer of the live prompt as an objection's
                approved answer, so they belong on the same page. */}
            <div id="phrases" className="scroll-mt-6"><PhrasesSection org={org} onSaved={onSaved} /></div>

            {objAmendProps && (
                <BrainAmendReview busy={objAmendApplying}
                    edits={objAmendProps.map(p => ({
                        key: p.objection_id,
                        heading: p.objection,
                        why: p.why,
                        fields: [
                            ...(p.set_objection ? [{ label: t.tabs.brainAmend.fieldObjection, before: p.objection, after: p.set_objection }] : []),
                            ...(p.set_guidance ? [{ label: t.tabs.brainAmend.fieldGuidance, before: p.guidance ?? "—", after: p.set_guidance }] : []),
                        ],
                    }))}
                    onCancel={() => setObjAmendProps(null)}
                    onApply={applyObjAmend} />
            )}
        </div>
    )
}

// ─── Playbooks Tab ────────────────────────────────────────────────────────────

/// The Playbook page's main view (D-736). `stage` is the open stage, from the
/// URL; `onNavigate` moves between the overview, a stage, and the shared
/// Objections and Knowledge views, so the browser's back button works.
export function PlaybooksTab({ orgId, stage: openStage, onNavigate }: {
    orgId: string
    stage: SalesStage | null
    onNavigate: (v: PlaybookView) => void
}) {
    const { locale, t } = useLocale()
    const [playbooks, setPlaybooks]     = useState<PbRow[]>([])
    const [loading, setLoading]         = useState(true)
    const [creating, setCreating]       = useState(false)
    const [editingId, setEditingId]     = useState<string | null>(null)
    const [pbName, setPbName]           = useState("")
    const [methodology, setMethodology] = useState("custom")
    // The sales stage this playbook is the script for (D-740). Replaces the
    // free-text call type (D-307) as the organizing field; "" = no stage.
    const [salesStage, setSalesStage] = useState<SalesStage | "">("")
    // D-1155: what a good call on this playbook achieves. The grader judges
    // the overall score against it first, before the workspace default.
    const [successCriteria, setSuccessCriteria] = useState("")
    const { rows: stageRows, reload: reloadStages } = useEnabledStages(orgId)
    const sc = stageCopy(locale)
    const studio = studioCopy(locale)
    const xc = explainCopy(locale)
    const counts = useBrainCounts(orgId)
    const [showPresets, setShowPresets] = useState(false)
    const [stages, setStages]           = useState<StageForm[]>([{ name: "", description: "", requiredItems: "", guardrails: [] }])
    const [saving, setSaving]           = useState(false)
    const [msg, setMsg]                 = useState<string | null>(null)
    const [isErr, setIsErr]             = useState(false)
    const [extracting, setExtracting]   = useState(false)
    const [extractMsg, setExtractMsg]   = useState<string | null>(null)
    // Tracked explicitly — the copy is translated, so sniffing for "Error" fails.
    const [extractErr, setExtractErr]   = useState(false)
    const extractFileRef = useRef<HTMLInputElement>(null)
    // D-801: the same file picker reads either a playbook document or a call
    // transcript; this says which one was asked for.
    const importModeRef = useRef<"playbook" | "call">("playbook")
    const [aiText, setAiText]       = useState("")
    const [aiBusy, setAiBusy]       = useState(false)
    const [aiFocus, setAiFocus]     = useState(false)
    const [showAISetup, setShowAISetup] = useState(false)
    // Assignment targets (D-192): a playbook can now apply to the whole org,
    // to teams, or to named people.
    const [teams, setTeams]     = useState<AssignTarget[]>([])
    const [people, setPeople]   = useState<AssignTarget[]>([])
    // Which industry's presets to offer (D-192). Stored on the org, so the
    // choice survives a reload and other surfaces can read it later.
    const [vertical, setVertical] = useState<Vertical>("sales")
    // D-624 describe-a-change state.
    const [pbAmendBusy, setPbAmendBusy]         = useState(false)
    const [pbAmendMsg, setPbAmendMsg]           = useState<string | null>(null)
    const [pbAmendErr, setPbAmendErr]           = useState(false)
    const [pbAmendProps, setPbAmendProps]       = useState<StageAmendProposal[] | null>(null)
    const [pbAmendApplying, setPbAmendApplying] = useState(false)

    /// D-624: one sentence → proposed stage corrections, applied only after
    /// review by patching org_playbooks.stages — the same JSON the editor saves.
    async function findPbAmend(instruction: string) {
        setPbAmendBusy(true); setPbAmendMsg(null); setPbAmendErr(false)
        const r = await amendBrain(orgId, "playbooks", instruction)
        setPbAmendBusy(false)
        if (r.error) { setPbAmendMsg(userError(r.error, t)); setPbAmendErr(true); return }
        const props = r.proposals as StageAmendProposal[]
        if (props.length === 0) { setPbAmendMsg(t.tabs.brainAmend.none); setPbAmendErr(false); return }
        setPbAmendProps(props)
    }

    async function applyPbAmend(keys: string[]) {
        if (!pbAmendProps) return
        setPbAmendApplying(true)
        const picked = pbAmendProps.filter(p => keys.includes(`${p.playbook_id}:${p.stage_index}`))
        let ok = 0
        const byPb = new Map<string, StageAmendProposal[]>()
        for (const p of picked) byPb.set(p.playbook_id, [...(byPb.get(p.playbook_id) ?? []), p])
        for (const [pbId, edits] of byPb) {
            const pb = playbooks.find(x => x.id === pbId)
            if (!pb) continue
            const stages = (pb.stages ?? []).map((st, i) => {
                const e = edits.find(x => x.stage_index === i)
                if (!e) return st
                return { ...st, ...(e.set_name ? { name: e.set_name } : {}), ...(e.set_description ? { description: e.set_description } : {}) }
            })
            const { error } = await supabase.from("org_playbooks").update({ stages }).eq("id", pbId)
            if (!error) {
                ok += edits.length
                await writeAudit(supabase, orgId, "playbook.step_edited", pbId, { name: pb.name, steps: edits.map(e => e.stage_index + 1), source: "amend" })
            }
        }
        const rest = pbAmendProps.filter(p => !keys.includes(`${p.playbook_id}:${p.stage_index}`))
        setPbAmendProps(rest.length ? rest : null)
        setPbAmendApplying(false)
        setPbAmendMsg(t.tabs.brainAmend.applied(ok)); setPbAmendErr(false)
        await load()
    }

    const load = useCallback(async () => {
        const [{ data }, { data: teamRows }, { data: memberRows }, { data: orgRow }] = await Promise.all([
            supabase.from("org_playbooks")
                .select("id, name, methodology, call_type, sales_stage, status, version, stages, created_at, success_criteria")
                .eq("org_id", orgId).order("created_at", { ascending: false }),
            supabase.from("org_teams").select("id, name").eq("org_id", orgId).order("name"),
            supabase.rpc("get_org_members_with_email", { p_org: orgId }),
            supabase.from("organizations").select("settings").eq("id", orgId).single(),
        ])
        const storedVertical = (orgRow?.settings as { vertical?: string } | null)?.vertical
        if (storedVertical && (VERTICALS as string[]).includes(storedVertical)) {
            setVertical(storedVertical as Vertical)
        }
        setPlaybooks((data ?? []) as PbRow[])
        setTeams(((teamRows ?? []) as { id: string; name: string }[]).map(x => ({ id: x.id, label: x.name })))
        setPeople(((memberRows ?? []) as MemberRow[])
            .filter(m => m.status === "active" || !m.status)
            .map(m => ({ id: m.user_id, label: m.email ?? m.user_id.slice(0, 8) })))
        setLoading(false)
    }, [orgId])

    useEffect(() => { load() }, [load])

    async function handleExtractFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        if (!file) return
        e.target.value = ""
        setExtracting(true); setExtractMsg(null); setExtractErr(false)
        let text: string
        try {
            text = await extractTextFromFile(file)
        } catch (err) {
            setExtracting(false); setExtractErr(true)
            setExtractMsg(extractErrorMessage(err, t, t.tabs.playbooks.errorPrefix))
            return
        }
        if (importModeRef.current === "call") {
            setExtracting(false)
            const stageName = salesStage ? stageLabel(salesStage, locale) : null
            await draftSteps(`${studio.frameCall(stageName)}\n${text}`, "call")
            return
        }
        try {
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/extract-content`, {
                method: "POST",
                headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ text, type: "playbook" }),
            })
            const json = await res.json().catch(() => ({}))
            if (!res.ok) { setExtractMsg(t.tabs.playbooks.errorPrefix(errStr(json.error) || res.statusText)); setExtractErr(true); return }
            if (json.name) setPbName(json.name)
            if (json.methodology) setMethodology(json.methodology)
            if (json.stages?.length) {
                setStages(json.stages.map((s: PbStage) => ({
                    name: s.name ?? "",
                    description: s.description ?? "",
                    requiredItems: (s.required_items ?? []).join("\n"),
                    guardrails: s.guardrail_rules ?? [],
                })))
            }
            setCreating(true)
            setExtractMsg(t.tabs.playbooks.extractedStages(json.stages?.length ?? 0))
        } catch (e) {
            setExtractMsg(t.tabs.playbooks.errorPrefix(errStr(e))); setExtractErr(true)
        } finally {
            setExtracting(false)
        }
    }

    function updateStage(i: number, patch: Partial<StageForm>) {
        setStages(prev => prev.map((s, idx) => idx === i ? { ...s, ...patch } : s))
    }
    function addGuardrail(si: number) {
        setStages(prev => prev.map((s, i) => i === si ? { ...s, guardrails: [...s.guardrails, { keyword: "", action: "warn" }] } : s))
    }
    function updateGuardrail(si: number, gi: number, patch: { keyword?: string; action?: string }) {
        setStages(prev => prev.map((s, i) => i === si ? { ...s, guardrails: s.guardrails.map((g, j) => j === gi ? { ...g, ...patch } : g) } : s))
    }
    function removeGuardrail(si: number, gi: number) {
        setStages(prev => prev.map((s, i) => i === si ? { ...s, guardrails: s.guardrails.filter((_, j) => j !== gi) } : s))
    }
    function addStage() { setStages(prev => [...prev, { name: "", description: "", requiredItems: "", guardrails: [] }]) }
    function removeStage(i: number) { setStages(prev => prev.filter((_, idx) => idx !== i)) }

    /// Load an existing playbook into the editor. Stage shapes vary by origin —
    /// the editor writes required/required_items, seeded and imported playbooks
    /// may carry either — so read both (mirrors the client-side dual read, D-165).
    function startEdit(p: PbRow) {
        setEditingId(p.id)
        setPbName(p.name)
        setMethodology(p.methodology ?? "custom")
        setSalesStage(isSalesStage(p.sales_stage) ? p.sales_stage : "")
        setSuccessCriteria(p.success_criteria ?? "")
        setStages((p.stages ?? []).map(st => ({
            name: st.name ?? "",
            description: st.description ?? "",
            requiredItems: ((st.required ?? st.required_items) ?? []).join("\n"),
            guardrails: (st.guardrail_rules ?? []).map(g => ({ keyword: g.keyword ?? "", action: g.action ?? "warn" })),
        })))
        setCreating(true)
        setMsg(null)
        window.scrollTo({ top: 0, behavior: "smooth" })
    }

    async function savePlaybook() {
        if (!pbName.trim() || stages.some(s => !s.name.trim())) return
        setSaving(true); setMsg(null)
        const stagesJson: PbStage[] = stages.map(s => {
            const required = s.requiredItems.split("\n").map(x => x.trim()).filter(Boolean)
            return {
                key: s.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
                name: s.name.trim(),
                description: s.description.trim(),
                // `required` is the key the live coach reads; `required_items` is
                // kept so playbooks saved before this stay loadable in the editor.
                required,
                required_items: required,
                guardrail_rules: s.guardrails.filter(g => g.keyword.trim()).map(g => ({
                    type: "forbidden_phrase", keyword: g.keyword.trim(), action: g.action
                }))
            }
        })
        // Stage-level forbidden phrases are the authoring shape; the top-level
        // `guardrails` rollup is the runtime contract that reaches the model,
        // the breach detector, and the scorecard grader (D-181). One shared
        // helper generates it here and in the starter kits so the sentence
        // (and its language) can't drift between the two writers.
        const guardrailsJson = rollUpGuardrails(stagesJson, locale)
        // Editing updates in place and bumps the version; the status is kept, so
        // editing the live playbook stays live — reps see the change on their
        // next call, which is the point of editing it.
        // D-1156: a new playbook is live at once, for the whole workspace.
        const success = successCriteria.trim().slice(0, 2000) || null
        let error: string | null = null
        let newId: string | null = null
        if (editingId) {
            const r = await supabase.from("org_playbooks").update({
                name: pbName.trim(), methodology, sales_stage: salesStage || null,
                stages: stagesJson,
                guardrails: guardrailsJson,
                success_criteria: success,
                version: (playbooks.find(p => p.id === editingId)?.version ?? 0) + 1,
            }).eq("id", editingId)
            error = r.error?.message ?? null
        } else {
            const r = await createLivePlaybook(supabase, orgId, {
                name: pbName.trim(), methodology,
                sales_stage: salesStage || null, stages: stagesJson,
                guardrails: guardrailsJson, success_criteria: success,
            })
            error = r.id ? null : r.error
            newId = r.id
        }
        setSaving(false)
        if (error) { setMsg(humanError(error, t.tabs.doingSaveThat, t)); setIsErr(true) }
        else {
            if (editingId) {
                const before = playbooks.find(p => p.id === editingId)
                await writeAudit(supabase, orgId, "playbook.edited", editingId, {
                    name: pbName.trim(), version: (before?.version ?? 0) + 1, steps: stagesJson.length,
                    ...(before && (before.sales_stage ?? null) !== (salesStage || null) ? { sales_stage: salesStage || null } : {}),
                    ...(before && (before.success_criteria ?? null) !== success ? { success_criteria_changed: true } : {}),
                })
            } else {
                await writeAudit(supabase, orgId, "playbook.created", newId, { name: pbName.trim(), status: "active", applies_to: "workspace", steps: stagesJson.length })
            }
            setMsg(editingId ? t.tabs.playbooks.updated : t.tabs.playbooks.createdLive); setIsErr(false)
            setPbName(""); setMethodology("custom"); setSalesStage(""); setSuccessCriteria("")
            setStages([{ name: "", description: "", requiredItems: "", guardrails: [] }])
            setCreating(false); setEditingId(null); setExtractMsg(null); await load()
        }
    }

    async function setStatus(id: string, status: "draft" | "active" | "archived") {
        // Shared with the MCP's activate/deactivate_playbook (D-1049): activating
        // an unassigned playbook demotes the other unassigned ones, because the
        // workspace default must stay unique (D-192). Restoring an archived one
        // (D-1156) gives it the whole-workspace assignment first if it has none,
        // so it comes back live without demoting anything.
        const before = playbooks.find(p => p.id === id)
        const r = before?.status === "archived" && status === "active"
            ? await restorePlaybook(supabase, orgId, id)
            : await setPlaybookStatus(supabase, orgId, id, status)
        if (r.error) { setMsg(humanError(r.error, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        await writeAudit(supabase, orgId, playbookStatusAction(status), id, { name: before?.name ?? null, from: before?.status ?? null })
        for (const d of r.demoted) await writeAudit(supabase, orgId, "playbook.deactivated", d, { reason: "replaced_as_default", by_playbook: id })
        // Every action answers "what happens now?" (D-175).
        setIsErr(false)
        setMsg(status === "active" ? t.tabs.playbooks.statusLive
             : status === "draft"  ? t.tabs.playbooks.statusDraft
             : t.tabs.playbooks.statusArchived)
        await load()
    }

    /// A silent delete used to be the single most confusing thing in here: the
    /// row vanished from the list, then came back on the next load. Two ways
    /// that happened, and both are checked now. A referenced row raised a
    /// foreign-key error that this function threw away, and a row the caller's
    /// role can't reach is filtered out by RLS, which PostgREST reports as a
    /// success with nothing deleted. `.select()` is what tells those apart:
    /// no returned row means nothing actually went.
    async function deletePlaybook(id: string) {
        setMsg(null)
        const { data, error } = await supabase.from("org_playbooks").delete().eq("id", id).select("id")
        if (error) { setMsg(humanError(error.message, t.tabs.doingDelete, t)); setIsErr(true); return }
        if (!data?.length) { setMsg(t.tabs.deleteBlocked); setIsErr(true); return }
        await writeAudit(supabase, orgId, "playbook.deleted", id, { name: playbooks.find(p => p.id === id)?.name ?? null })
        setPlaybooks(prev => prev.filter(p => p.id !== id))
    }

    function resetEditor() {
        setCreating(false); setEditingId(null)
        setPbName(""); setMethodology("custom"); setSalesStage(""); setSuccessCriteria("")
        setStages([{ name: "", description: "", requiredItems: "", guardrails: [] }])
        setExtractMsg(null); setAiText(""); setAiFocus(false)
    }
    function openNew(st?: SalesStage) {
        resetEditor()
        setSalesStage(st ?? ""); setCreating(true); setMsg(null)
        window.scrollTo({ top: 0, behavior: "smooth" })
    }
    function openImport(st?: SalesStage) {
        if (!creating) setSalesStage(st ?? "")
        extractFileRef.current?.click()
    }
    function openImportDoc(st?: SalesStage) {
        importModeRef.current = "playbook"
        openImport(st)
    }
    /// The one write here that skips the editor: moving a playbook into a
    /// stage, from the setup alert or a stage's "add one you have".
    async function assignStage(id: string, st: SalesStage) {
        const { error } = await supabase.from("org_playbooks").update({ sales_stage: st }).eq("id", id)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        await writeAudit(supabase, orgId, "playbook.sales_stage_set", id, { name: playbooks.find(p => p.id === id)?.name ?? null, sales_stage: st })
        await load()
    }

    function openImportCall(st?: SalesStage) {
        importModeRef.current = "call"
        openImport(st)
    }
    function openWriteAI(st?: SalesStage) {
        openNew(st)
        setAiFocus(true)
    }

    /// D-801: AI drafts the steps, from a description ("Write it with AI") or a
    /// transcript of a good call. Both go through `extract-content`'s
    /// `process_draft` reading (D-761), which may propose steps, with a framing
    /// line that says it is a sales playbook for this stage. The steps land in
    /// the editor; nothing is saved until the admin saves.
    async function draftSteps(text: string, source: "ai" | "call") {
        if (stages.some(s => s.name.trim()) && !window.confirm(studio.aiReplace)) return
        setAiBusy(true); setExtracting(source === "call"); setExtractMsg(null); setExtractErr(false)
        try {
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/extract-content`, {
                method: "POST",
                headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ text, type: "process_draft" }),
            })
            const json = await res.json().catch(() => ({}))
            if (!res.ok) { setExtractMsg(studio.aiError); setExtractErr(true); return }
            const drafted = (json.stages ?? []) as PbStage[]
            if (drafted.length === 0) { setExtractMsg(studio.aiEmpty); setExtractErr(true); return }
            if (!pbName.trim() && typeof json.name === "string") setPbName(json.name)
            setStages(drafted.map(s => ({
                name: s.name ?? "",
                description: s.description ?? "",
                requiredItems: (s.required_items ?? []).join("\n"),
                guardrails: [],
            })))
            setCreating(true)
            setExtractMsg(studio.aiDone(drafted.length))
            track("playbook_steps_drafted", { source, steps: drafted.length })
        } catch {
            setExtractMsg(studio.aiError); setExtractErr(true)
        } finally {
            setAiBusy(false); setExtracting(false)
        }
    }

    /// D-801: turn a stage on or off from its card. Only `enabled` is sent, so
    /// the stage's tone is kept.
    async function toggleStage(st: SalesStage, enabled: boolean) {
        const { error } = await supabase.from("org_sales_stages").upsert({
            org_id: orgId, stage: st, enabled, updated_at: new Date().toISOString(),
        }, { onConflict: "org_id,stage" })
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        await reloadStages()
    }

    const fileInput = <input ref={extractFileRef} type="file" accept={EXTRACT_ACCEPT} className="hidden" onChange={handleExtractFile} />
    const extractNote = (extracting || extractMsg) && (
        <p className={`text-sm ${extractErr ? "text-red-600" : extracting ? "text-[var(--color-text-secondary)]" : "text-[var(--color-good)]"}`}>
            {extracting ? t.tabs.playbooks.extracting : extractMsg}
        </p>
    )
    const lite = playbooks as PbLite[]
    // Same "ready" bar as Home's checklist (D-175).
    const workspaceReady = lite.some(p => p.status === "active") && (counts?.objections ?? 0) >= 3 && (counts?.knowledge ?? 0) >= 1

    if (creating) return (
        <div className="space-y-4 max-w-4xl">
            {fileInput}
            <button type="button" onClick={resetEditor} className="min-h-11 text-sm font-medium text-[var(--color-accent)] hover:underline underline-offset-2">
                ← {t.common.cancel}
            </button>
            <div className={CARD + " sm:p-7"}>
                <h1 className="text-[22px] font-bold tracking-tight text-[var(--color-text)] mb-5">{editingId ? studio.editorEdit : studio.editorNew}</h1>
                {extractNote && <div className="mb-4">{extractNote}</div>}
                <div className="space-y-5">
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <div className="col-span-2 space-y-1">
                                <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.playbooks.name}</label>
                                <input className={INPUT} placeholder={t.tabs.playbooks.namePlaceholder} value={pbName} onChange={e => setPbName(e.target.value)} />
                            </div>
                            <div className="space-y-1">
                                <label className="text-xs text-[var(--color-text-secondary)] font-medium inline-flex items-center gap-1">{sc.stageField}<InfoTip label={xc.about(sc.stageField)}>{xc.editor.stage}</InfoTip></label>
                                <select className={INPUT} value={salesStage} onChange={e => setSalesStage(e.target.value as SalesStage | "")}>
                                    <option value="">{sc.noStage}</option>
                                    {SALES_STAGES.map(st => {
                                        const label = stageLabel(st, locale) ?? st
                                        const on = stageRows.some(r => r.stage === st && r.enabled)
                                        return <option key={st} value={st}>{on ? label : sc.offStageOption(label)}</option>
                                    })}
                                </select>
                            </div>
                            <div className="space-y-1">
                                <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.playbooks.methodology}</label>
                                <select className={INPUT} value={methodology} onChange={e => setMethodology(e.target.value)}>
                                    <option value="custom">{t.tabs.playbooks.methodologyCustom}</option>
                                    <option value="SPIN">SPIN Selling</option>
                                    <option value="Challenger">Challenger Sale</option>
                                    <option value="MEDDIC">MEDDIC</option>
                                    <option value="Sandler">Sandler</option>
                                    <option value="BANT">BANT</option>
                                </select>
                            </div>
                        </div>

                        {/* D-801: describe the call, AI writes the steps. */}
                        <div className="rounded-lg border border-[var(--color-accent)]/40 bg-[var(--color-accent-subtle)] p-4 space-y-2.5">
                            <div>
                                <p className="text-sm font-semibold text-[var(--color-text)]">{studio.aiTitle}</p>
                                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{studio.aiSub}</p>
                            </div>
                            <textarea className={TEXTAREA} rows={3} autoFocus={aiFocus}
                                placeholder={studio.aiPlaceholder}
                                value={aiText} onChange={e => setAiText(e.target.value)} />
                            <div className="flex flex-wrap items-center gap-3">
                                <button className={BTN_PRIMARY} disabled={aiBusy || aiText.trim().length < 15}
                                    onClick={() => {
                                        const stageName = salesStage ? stageLabel(salesStage, locale) : null
                                        draftSteps(`${studio.frameDescribe(stageName)}\n\n${aiText.trim()}`, "ai")
                                    }}>
                                    {aiBusy ? studio.aiWriting : studio.aiButton}
                                </button>
                                <button type="button" className={BTN_GHOST} disabled={aiBusy} onClick={() => openImportCall(salesStage || undefined)}>
                                    {studio.uploadCall}
                                </button>
                            </div>
                        </div>

                        <div className="space-y-3">
                            <div className="flex items-end justify-between gap-3">
                                <div>
                                    <p className="text-sm font-semibold text-[var(--color-text)] inline-flex items-center gap-1">{studio.stepsTitle} · {stages.length}<InfoTip label={xc.about(studio.stepsTitle)}>{xc.editor.steps}</InfoTip></p>
                                    <p className="text-xs text-[var(--color-text-secondary)]">{studio.stepsSub}</p>
                                </div>
                                <button className={BTN_GHOST} onClick={addStage}>{t.tabs.playbooks.addStage}</button>
                            </div>

                            {stages.map((stage, si) => (
                                <div key={si} className="bg-[var(--color-bg)] rounded-lg border border-[var(--color-border)] p-4 space-y-3">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-semibold text-[var(--color-accent)]">{t.tabs.playbooks.stageN(si + 1)}</span>
                                        {stages.length > 1 && <button className={BTN_DANGER} onClick={() => removeStage(si)}>{t.common.remove}</button>}
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.playbooks.stageName}</label>
                                            <input className={INPUT} placeholder={t.tabs.playbooks.stageNamePlaceholder} value={stage.name} onChange={e => updateStage(si, { name: e.target.value })} />
                                        </div>
                                        <div className="space-y-1">
                                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.playbooks.description}</label>
                                            <input className={INPUT} placeholder={t.tabs.playbooks.descriptionPlaceholder} value={stage.description} onChange={e => updateStage(si, { description: e.target.value })} />
                                        </div>
                                    </div>
                                    <details className="group" open={!!stage.requiredItems.trim() || stage.guardrails.length > 0 || undefined}>
                                    <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden text-xs font-semibold text-[var(--color-accent)] min-h-8 flex items-center gap-1">
                                        <span className="transition-transform group-open:rotate-90" aria-hidden="true">›</span> {studio.moreDetail}
                                    </summary>
                                    <div className="space-y-3 pt-2">
                                    <div className="space-y-1">
                                        <label className="text-xs text-[var(--color-text-secondary)] font-medium inline-flex items-center gap-1">{t.tabs.playbooks.requiredItems}<InfoTip label={xc.about(t.tabs.playbooks.requiredItems)}>{xc.editor.required}</InfoTip></label>
                                        <textarea className={TEXTAREA} rows={3} placeholder={t.tabs.playbooks.requiredItemsPlaceholder}
                                            value={stage.requiredItems} onChange={e => updateStage(si, { requiredItems: e.target.value })} />
                                    </div>
                                    <div className="space-y-2">
                                        <div className="flex items-center justify-between">
                                            <label className="text-xs text-[var(--color-text-secondary)] font-medium inline-flex items-center gap-1">{t.tabs.playbooks.guardrails}<InfoTip label={xc.about(t.tabs.playbooks.guardrails)}>{xc.editor.guardrails}</InfoTip></label>
                                            <button className={BTN_GHOST} onClick={() => addGuardrail(si)}>{t.tabs.playbooks.addRule}</button>
                                        </div>
                                        {stage.guardrails.map((g, gi) => (
                                            <div key={gi} className="flex gap-2 items-center">
                                                <input className={INPUT} placeholder={t.tabs.playbooks.guardrailPlaceholder} value={g.keyword} onChange={e => updateGuardrail(si, gi, { keyword: e.target.value })} />
                                                <select className="w-32 flex-shrink-0 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)] transition-colors"
                                                    value={g.action} onChange={e => updateGuardrail(si, gi, { action: e.target.value })}>
                                                    <option value="warn">{t.tabs.playbooks.actionWarn}</option>
                                                    <option value="flag">{t.tabs.playbooks.actionFlag}</option>
                                                    <option value="escalate">{t.tabs.playbooks.actionEscalate}</option>
                                                </select>
                                                <button className="text-[var(--color-muted)] hover:text-red-600 flex-shrink-0 transition-colors" onClick={() => removeGuardrail(si, gi)}>×</button>
                                            </div>
                                        ))}
                                    </div>
                                    </div>
                                    </details>
                                </div>
                            ))}
                        </div>

                        {/* D-1155: graded against this first, then the workspace default. */}
                        <div className="space-y-1">
                            <label htmlFor="pb-success" className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.playbooks.successLabel}</label>
                            <p className="text-xs text-[var(--color-text-secondary)]">{t.tabs.playbooks.successHint}</p>
                            <textarea id="pb-success" className={TEXTAREA} rows={3} maxLength={2000}
                                placeholder={t.tabs.playbooks.successPlaceholder}
                                value={successCriteria} onChange={e => setSuccessCriteria(e.target.value)} />
                        </div>

                        <div className="flex items-center gap-3">
                            <button className={BTN_PRIMARY} onClick={savePlaybook} disabled={saving || !pbName.trim()}>
                                {saving ? t.common.saving : editingId ? t.tabs.playbooks.saveChanges : t.tabs.playbooks.createPlaybook}
                            </button>
                            <Msg msg={msg} error={isErr} />
                        </div>
                    </div>
            </div>
        </div>
    )

    if (openStage) return (
        <div className="space-y-4">
            {fileInput}
            {extractNote}
            <Msg msg={msg} error={isErr} />
            <StageDetail orgId={orgId} stage={openStage}
                row={stageRows.find(r => r.stage === openStage) ?? null}
                playbooks={lite} reloadStages={reloadStages}
                onBack={() => onNavigate(null)}
                onEditPlaybook={p => { const full = playbooks.find(x => x.id === p.id); if (full) startEdit(full) }}
                onUpload={() => openImportDoc(openStage)}
                onUploadCall={() => openImportCall(openStage)}
                onNew={() => openNew(openStage)}
                onWriteAI={() => openWriteAI(openStage)}
                onAssignExisting={id => assignStage(id, openStage)}
                renderAssignment={id => <PlaybookAssignment orgId={orgId} playbookId={id} teams={teams} members={people} />} />
        </div>
    )

    return (
        <div className="space-y-9">
            {fileInput}
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-2xl">
                    <h1 className="text-[28px] font-bold tracking-tight text-[var(--color-text)]">{t.playbookPage.title}</h1>
                    <p className="text-[15px] text-[var(--color-text-secondary)] mt-1">{t.playbookPage.sub}</p>
                </div>
                <AddMenu busy={extracting}
                    onNew={() => openNew()}
                    onImport={() => openImportDoc()}
                    onImportCall={() => openImportCall()}
                    onPreset={() => setShowPresets(true)}
                    onAI={() => { setShowAISetup(true); track("ai_setup_opened", { surface: "playbook" }) }}
                    onObjections={() => onNavigate({ tab: "objections" })}
                    onKnowledge={() => onNavigate({ tab: "knowledge" })}
                    onWebsite={() => onNavigate({ tab: "knowledge", focus: "website" })} />
            </header>

            {(extractNote || msg) && (
                <div className="space-y-1 -mt-4">
                    {extractNote}
                    <Msg msg={msg} error={isErr} />
                </div>
            )}

            {showPresets && (
                <StarterKitPicker orgId={orgId} vertical={vertical} onVerticalChange={setVertical} onApplied={load} defaultOpen />
            )}

            {/* D-801: the Claude / ChatGPT setup lives here too, opened from Add,
                and on its own while the workspace isn't ready. */}
            {(showAISetup || (!loading && counts !== null && !workspaceReady)) && (
                <div className="relative">
                    {showAISetup && (
                        <button type="button" onClick={() => setShowAISetup(false)} aria-label={t.common.cancel}
                            className="absolute top-3 right-3 z-[1] w-9 h-9 grid place-items-center rounded-lg text-[var(--color-muted)] hover:bg-[var(--color-hover)]">×</button>
                    )}
                    <AISetupCard surface="playbook" />
                </div>
            )}

            {loading ? (
                <p className="text-sm text-[var(--color-text-secondary)]">{t.common.loading}</p>
            ) : (
                <>
                    {/* D-801 order: what needs fixing, the quick correction box,
                        what applies to every stage, the stages, then the list. */}
                    <SetupAlert playbooks={lite} stageRows={stageRows}
                        onAssign={assignStage} onOpenStage={st => onNavigate({ stage: st })} />
                    {/* D-1171: what each part below changes, in one place. */}
                    <HowItWorks defaultOpen={!workspaceReady} />
                    {playbooks.length > 0 && (
                        <BrainAmendCard compact sub={studio.amendShortHint} placeholder={studio.amendShortPlaceholder}
                            busy={pbAmendBusy} msg={pbAmendMsg} isErr={pbAmendErr}
                            onFind={findPbAmend} />
                    )}
                    {pbAmendProps && (
                        <BrainAmendReview busy={pbAmendApplying}
                            edits={pbAmendProps.map(p => ({
                                key: `${p.playbook_id}:${p.stage_index}`,
                                heading: t.tabs.brainAmend.stageOf(p.playbook_name, p.stage_name),
                                why: p.why,
                                fields: [
                                    ...(p.set_name ? [{ label: t.tabs.brainAmend.fieldStageName, before: p.stage_name, after: p.set_name }] : []),
                                    ...(p.set_description ? [{ label: t.tabs.brainAmend.fieldStageDesc, before: p.current_description || "—", after: p.set_description }] : []),
                                ],
                            }))}
                            onCancel={() => setPbAmendProps(null)}
                            onApply={applyPbAmend} />
                    )}
                    <SharedCards counts={counts}
                        onOpen={w => onNavigate(w === "phrases" ? { tab: "objections", focus: "phrases" } : { tab: w })} />
                    <StagePipeline stageRows={stageRows} playbooks={lite}
                        onOpen={st => onNavigate({ stage: st })} onToggle={toggleStage} />
                    <PlaybookTable playbooks={lite}
                        statusLabel={st => t.tabs.playbooks.statusChip[st] ?? st}
                        onEdit={p => { const full = playbooks.find(x => x.id === p.id); if (full) startEdit(full) }}
                        onStatus={setStatus} onDelete={deletePlaybook}
                        onOpenStage={st => onNavigate({ stage: st })}
                        labels={{
                            edit: t.common.edit, turnOn: t.tabs.playbooks.turnOn, restore: t.tabs.playbooks.restore,
                            archive: t.tabs.playbooks.archive, delete: t.common.delete, empty: t.tabs.playbooks.noPlaybooks,
                        }} />
                </>
            )}
        </div>
    )
}

// ─── Members Tab ──────────────────────────────────────────────────────────────

interface Readiness { activePlaybooks: number; objections: number; knowledge: number }

export function PracticeTab({ orgId }: { orgId: string }) {
    const { t, intl, locale } = useLocale()
    const [category, setCategory]       = useState<string | null>(null)
    const [assignments, setAssignments] = useState<PracticeAssignmentRow[]>([])
    const [members, setMembers]         = useState<MemberRow[]>([])
    const [teams, setTeams]              = useState<TeamRow[]>([])
    const [loading, setLoading]         = useState(true)

    const [scenarioId, setScenarioId]   = useState(STOCK_PRACTICE_SCENARIOS[0].id)
    const [assigneeKind, setAssigneeKind] = useState<"member" | "team">("member")
    const [assigneeId, setAssigneeId]   = useState("")
    const [note, setNote]               = useState("")
    const [dueDate, setDueDate]         = useState("")
    const [assigning, setAssigning]     = useState(false)
    const [msg, setMsg]                 = useState<string | null>(null)
    const [isErr, setIsErr]             = useState(false)
    const [prefilled, setPrefilled]     = useState(false)
    const assignPanel                   = useRef<HTMLElement | null>(null)

    // D-929: Home's "Assign practice" opens this page with the rep and a note
    // from the call already filled in. Read once from the URL (no
    // useSearchParams, which would need a Suspense boundary on the page).
    useEffect(() => {
        const q = new URLSearchParams(window.location.search)
        const assignee = q.get("assignee"), pre = q.get("note"), scen = q.get("scenario")
        if (!assignee && !pre) return
        if (assignee) { setAssigneeKind("member"); setAssigneeId(assignee) }
        if (pre) setNote(pre.slice(0, 300))
        if (scen && STOCK_PRACTICE_SCENARIOS.some(s => s.id === scen)) setScenarioId(scen)
        else {
            // The one sales scene is the closest fit for a sales call.
            const sales = STOCK_PRACTICE_SCENARIOS.find(s => s.id === "skeptical-prospect")
            if (sales) setScenarioId(sales.id)
        }
        setPrefilled(true)
    }, [])

    useEffect(() => {
        if (prefilled && !loading) assignPanel.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    }, [prefilled, loading])

    const load = useCallback(async () => {
        const [assignRes, memberRes, teamRes] = await Promise.all([
            supabase.from("org_practice_assignments")
                .select("id, title, note, due_at, scenario_id, assignee_user_id, assignee_team_id, created_at")
                .eq("org_id", orgId).eq("active", true)
                .order("created_at", { ascending: false }).limit(30),
            supabase.rpc("get_org_members_with_email", { p_org: orgId }).then(r => {
                if (r.error) {
                    return supabase.from("org_members")
                        .select("user_id, role, status, joined_at")
                        .eq("org_id", orgId).eq("status", "active")
                        .then(r2 => ({ data: (r2.data ?? []).map(m => ({ ...m, email: null })) }))
                }
                return r
            }),
            supabase.from("org_teams").select("id, name").eq("org_id", orgId).order("name"),
        ])
        setAssignments((assignRes.data ?? []) as PracticeAssignmentRow[])
        setMembers((memberRes.data ?? []) as MemberRow[])
        setTeams((teamRes.data ?? []) as TeamRow[])
        setLoading(false)
    }, [orgId])

    useEffect(() => { load() }, [load])

    async function assign() {
        if (!assigneeId) { setMsg(t.tabs.practice.pickAssignee); setIsErr(true); return }
        const scenario = STOCK_PRACTICE_SCENARIOS.find(s => s.id === scenarioId)
        if (!scenario) return

        setAssigning(true); setMsg(null)
        const { data: { user } } = await supabase.auth.getUser()
        const { error } = await supabase.from("org_practice_assignments").insert({
            org_id: orgId,
            scenario_source: "stock",
            scenario_id: scenario.id,
            title: scenario.title,
            note: note.trim() || null,
            due_at: dueDate ? new Date(dueDate).toISOString() : null,
            assignee_user_id: assigneeKind === "member" ? assigneeId : null,
            assignee_team_id: assigneeKind === "team" ? assigneeId : null,
            assigned_by: user?.id,
        })
        setAssigning(false)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true) }
        else {
            setMsg(t.tabs.practice.assigned(scenario.title)); setIsErr(false)
            setNote(""); setDueDate(""); setAssigneeId(""); setPrefilled(false)
            await load()
        }
    }

    async function unassign(id: string) {
        await supabase.from("org_practice_assignments").update({ active: false }).eq("id", id)
        setAssignments(prev => prev.filter(a => a.id !== id))
    }

    function assigneeLabel(a: PracticeAssignmentRow): string {
        if (a.assignee_user_id) {
            const m = members.find(m => m.user_id === a.assignee_user_id)
            return m?.email ?? t.tabs.practice.aRep
        }
        if (a.assignee_team_id) {
            const team = teams.find(x => x.id === a.assignee_team_id)
            return team ? t.tabs.practice.teamPrefix(team.name) : t.tabs.practice.aTeamFallback
        }
        return "—"
    }

    if (loading) return <div className="text-[var(--color-text-secondary)] text-sm">{t.common.loading}</div>

    const P = t.tabs.practice
    const categories = Array.from(new Set(STOCK_PRACTICE_SCENARIOS.map(s => localizedScenario(s, locale).category)))
    const shown = STOCK_PRACTICE_SCENARIOS.filter(s => !category || localizedScenario(s, locale).category === category)
    const chosen = STOCK_PRACTICE_SCENARIOS.find(s => s.id === scenarioId)
    const chosenL = chosen ? localizedScenario(chosen, locale) : null
    const Art = ({ sid, className }: { sid: string | null; className: string }) => (
        <span className={`block overflow-hidden ${className}`}
            dangerouslySetInnerHTML={{ __html: SCENE_ART[SCENARIO_SCENE[sid ?? ""] ?? "spotlight"] }} />
    )
    const chip = (on: boolean) => `inline-flex items-center h-8 px-3 rounded-[9px] text-[13px] font-semibold transition-colors ${
        on ? "bg-[var(--color-text)] text-[var(--color-bg)]"
           : "bg-[var(--color-surface)] text-[var(--color-text)] border border-[var(--color-border-strong)] hover:border-[var(--color-accent)]"}`

    return (
        <div className="space-y-8">
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-5 items-start">
                {/* ── Scenes, as the apps show them (D-586) ── */}
                <div className="min-w-0">
                    <div className="flex flex-wrap gap-1.5 mb-3.5">
                        <button className={chip(category === null)} onClick={() => setCategory(null)}>{P.all}</button>
                        {categories.map(c => (
                            <button key={c} className={chip(category === c)} onClick={() => setCategory(c)}>{c}</button>
                        ))}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                        {shown.map(s => {
                            const l = localizedScenario(s, locale)
                            const on = s.id === scenarioId
                            return (
                                <button key={s.id} onClick={() => setScenarioId(s.id)} aria-pressed={on}
                                    className={`group text-left rounded-[14px] overflow-hidden bg-[var(--color-surface)] border transition-all hover:-translate-y-0.5 ${
                                        on ? "border-[var(--color-accent)] ring-2 ring-[var(--color-accent)]/60" : "border-[var(--color-border)]"}`}
                                    style={{ boxShadow: "var(--shadow-card)" }}>
                                    <span className="relative block h-[118px]">
                                        <Art sid={s.id} className="absolute inset-0" />
                                        <span className="absolute left-2.5 top-2.5 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-black/25 text-white backdrop-blur-sm">
                                            {P.difficulty[s.difficulty] ?? s.difficulty} · {P.minutes(s.durationMinutes)}
                                        </span>
                                        {on && (
                                            <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-white text-[#0E182B]">
                                                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="m5 12 5 5 9-10" /></svg>
                                                {P.selected}
                                            </span>
                                        )}
                                    </span>
                                    <span className="block p-3.5">
                                        <span className="block font-display text-[15px] font-bold leading-snug text-[var(--color-text)]">{l.title}</span>
                                        <span className="block text-[12px] font-medium text-[var(--color-accent-deep)] mt-0.5">{l.category} · {P.withCharacter(s.character)}</span>
                                        <span className="block text-[12.5px] text-[var(--color-text-secondary)] mt-1.5 line-clamp-2">{l.objective}</span>
                                        <span className="flex flex-wrap gap-1 mt-2.5">
                                            {l.skills.slice(0, 3).map(k => (
                                                <span key={k} className="text-[11px] font-medium px-1.5 py-0.5 rounded-md bg-[var(--color-accent-subtle)] text-[var(--color-text-secondary)]">{k}</span>
                                            ))}
                                        </span>
                                    </span>
                                </button>
                            )
                        })}
                    </div>
                </div>

                {/* ── Assign panel ── */}
                <aside ref={assignPanel} className={CARD + " lg:sticky lg:top-6 scroll-mt-6"}>
                    <h3 className="font-display text-[15px] font-bold text-[var(--color-text)]">{P.assignTitle}</h3>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{P.assignSub}</p>
                    {prefilled && (
                        <p className="text-xs font-medium text-[var(--color-accent-deep)] bg-[var(--color-accent-subtle)] rounded-lg px-2.5 py-2 mt-3">{P.prefilled}</p>
                    )}

                    {chosen && chosenL && (
                        <div className="flex items-center gap-3 mt-4 p-2 rounded-xl bg-[var(--color-accent-subtle)]">
                            <Art sid={chosen.id} className="w-11 h-11 shrink-0 rounded-[10px]" />
                            <div className="min-w-0">
                                <p className="text-[13.5px] font-semibold text-[var(--color-text)] leading-snug">{chosenL.title}</p>
                                <p className="text-[11.5px] text-[var(--color-text-secondary)]">{P.withCharacter(chosen.character)} · {P.minutes(chosen.durationMinutes)}</p>
                            </div>
                        </div>
                    )}

                    <div className="mt-4 space-y-3.5">
                        <div className="space-y-1.5">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{P.assignTo}</label>
                            <div className="grid grid-cols-2 gap-1 p-1 rounded-[11px] bg-[var(--color-bg)] border border-[var(--color-border)]">
                                {(["member", "team"] as const).map(k => (
                                    <button key={k} onClick={() => { setAssigneeKind(k); setAssigneeId("") }}
                                        className={`h-8 rounded-[8px] text-[13px] font-semibold transition-colors ${
                                            assigneeKind === k ? "bg-[var(--color-surface)] text-[var(--color-text)] shadow-sm" : "text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"}`}>
                                        {k === "member" ? P.aPerson : P.aTeam}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">
                                {assigneeKind === "member" ? t.common.rep : P.team}
                            </label>
                            <select className={INPUT} value={assigneeId} onChange={e => setAssigneeId(e.target.value)}>
                                <option value="">{P.select}</option>
                                {assigneeKind === "member"
                                    ? members.map(m => <option key={m.user_id} value={m.user_id}>{m.email ?? m.user_id}</option>)
                                    : teams.map(tm => <option key={tm.id} value={tm.id}>{tm.name}</option>)
                                }
                            </select>
                            {assigneeKind === "team" && teams.length === 0 && (
                                <p className="text-xs text-[var(--color-muted)] mt-1">{P.noTeamsYet}</p>
                            )}
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{P.coachNote}</label>
                            <input className={INPUT} placeholder={P.coachNotePlaceholder} value={note} onChange={e => setNote(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{P.dueDate}</label>
                            <input type="date" className={INPUT} value={dueDate} onChange={e => setDueDate(e.target.value)} />
                        </div>

                        {msg && <p className={`text-xs ${isErr ? "text-red-600" : "text-[var(--color-good)]"}`}>{msg}</p>}

                        <button className={BTN_PRIMARY + " w-full h-10"} onClick={assign} disabled={assigning || !assigneeId}>
                            {assigning ? P.assigning : P.assign}
                        </button>
                    </div>
                </aside>
            </div>

            {/* ── What's assigned now ── */}
            <div>
                <div className="flex items-baseline gap-2.5 mb-3">
                    <h2 className="font-display text-[18px] font-bold text-[var(--color-text)]">{P.recent}</h2>
                    {assignments.length > 0 && <span className="text-[13px] text-[var(--color-text-secondary)]">{P.assignedCount(assignments.length)}</span>}
                </div>
                {assignments.length === 0 ? (
                    <div className={CARD}><p className="text-sm text-[var(--color-text-secondary)]">{P.noAssignments}</p></div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {assignments.map(a => (
                            <div key={a.id} className="flex items-center gap-3 p-2.5 pr-3 rounded-[14px] bg-[var(--color-surface)] border border-[var(--color-border)]"
                                style={{ boxShadow: "var(--shadow-card)" }}>
                                <Art sid={a.scenario_id} className="w-12 h-12 shrink-0 rounded-[10px]" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-[13.5px] font-semibold text-[var(--color-text)] truncate">{scenarioTitle(a.scenario_id, locale) || a.title}</p>
                                    <p className="text-xs text-[var(--color-text-secondary)] truncate">
                                        {assigneeLabel(a)}
                                        {a.note && ` · "${a.note}"`}
                                    </p>
                                </div>
                                {a.due_at && (
                                    <span className="shrink-0 text-[11.5px] font-semibold px-2 py-0.5 rounded-md bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)]">
                                        {P.due(new Date(a.due_at).toLocaleDateString(intl, { month: "short", day: "numeric" }))}
                                    </span>
                                )}
                                <button className={BTN_GHOST + " flex-shrink-0"} onClick={() => unassign(a.id)}>{t.common.remove}</button>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    )
}

interface PlatformTag {
    user_id: string
    platform: string
    installed: boolean
    used: boolean
    last_used_at: string | null
}

const PLATFORM_LABELS: Record<string, string> = {
    ios: "iOS", macos: "Mac", windows: "Windows", android: "Android",
}

/**
 * Where a member installed and used TalkPilot (D-325).
 *
 * `installed` without `used` is the most useful of the three states, not the
 * least: it is the rep who set it up in the kickoff call and never came back.
 * So it renders differently rather than being folded in or hidden — outlined
 * and dimmed against a solid tag for a platform with real calls on it.
 *
 * Never says "downloaded". There is no per-user download record and the tags
 * do not pretend otherwise.
 */
function PlatformTags({ tags }: { tags: PlatformTag[] }) {
    const { t } = useLocale()
    if (tags.length === 0) {
        return <p className="text-xs text-[var(--color-muted)] italic">{t.tabs.members.platformsNone}</p>
    }
    return (
        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            {tags.map(tag => {
                const label = PLATFORM_LABELS[tag.platform] ?? tag.platform
                return (
                    <span
                        key={tag.platform}
                        title={tag.used ? t.tabs.members.platformUsed(label) : t.tabs.members.platformInstalledOnly(label)}
                        className={`text-[11px] px-1.5 py-0.5 rounded border ${
                            tag.used
                                ? "bg-[var(--color-accent)]/10 border-[var(--color-accent)]/30 text-[var(--color-accent-deep)]"
                                : "border-[var(--color-border)] text-[var(--color-muted)]"
                        }`}
                    >{label}</span>
                )
            })}
        </div>
    )
}

export function MembersTab({ orgId, org }: { orgId: string; org: OrgInfo }) {
    const { t, intl } = useLocale()
    const [members, setMembers]         = useState<MemberRow[]>([])
    const [query, setQuery]             = useState("")
    const [invites, setInvites]         = useState<InviteRow[]>([])
    const [readiness, setReadiness]     = useState<Readiness | null>(null)
    const [platforms, setPlatforms]     = useState<Map<string, PlatformTag[]>>(new Map())
    const [loading, setLoading]         = useState(true)
    const [inviteEmail, setInviteEmail] = useState("")
    const [inviteRole, setInviteRole]   = useState("member")
    // D-912: reps take a seat by default; managers and admins invited for the
    // Command Center don't. The admin can flip it either way before sending.
    const [inviteSeat, setInviteSeat]   = useState(true)
    // A team pick on the invite itself, because an invite without one lands as
    // team_id NULL and manages_user() answers false for that member forever —
    // the manager's dashboard just shows nobody (D-423). Optional on purpose:
    // a two-person org has no teams and must not be forced to invent one.
    const [inviteTeam, setInviteTeam]   = useState("")
    const [teams, setTeams]             = useState<{ id: string; name: string }[]>([])
    const [inviting, setInviting]       = useState(false)
    const [msg, setMsg]                 = useState<string | null>(null)
    const [isErr, setIsErr]             = useState(false)
    // A1 (D-1048): the playbook a member starts on when they hold several.
    const [roster, setRoster]           = useState<Map<string, { team_id: string | null; default_playbook_id: string | null }>>(new Map())
    const [livePbs, setLivePbs]         = useState<{ id: string; name: string }[]>([])
    const [allPbNames, setAllPbNames]   = useState<Map<string, string>>(new Map())
    const [pbAssign, setPbAssign]       = useState<{ playbook_id: string; team_id: string | null; user_id: string | null }[]>([])

    /// The active playbooks that reach this member, in get_org_context's
    /// terms: assigned to them, to their team, to everyone, or active with no
    /// assignment at all (the workspace default).
    function heldPlaybooks(userId: string) {
        const team = roster.get(userId)?.team_id ?? null
        return livePbs.filter(p => {
            const rows = pbAssign.filter(a => a.playbook_id === p.id)
            return rows.length === 0 || rows.some(a =>
                (!a.team_id && !a.user_id) || a.user_id === userId || (team != null && a.team_id === team))
        })
    }

    async function changeDefaultPlaybook(userId: string, playbookId: string | null) {
        const before = roster.get(userId)?.default_playbook_id ?? null
        setRoster(prev => new Map(prev).set(userId, { team_id: prev.get(userId)?.team_id ?? null, default_playbook_id: playbookId }))
        const { error } = await supabase.from("org_members")
            .update({ default_playbook_id: playbookId }).eq("org_id", orgId).eq("user_id", userId)
        if (error) {
            setMsg(humanError(error.message, t.tabs.doingSaveSettings, t)); setIsErr(true)
            await load()
            return
        }
        await writeAudit(supabase, orgId, "member.default_playbook_set", userId, {
            user_id: userId, from: before, to: playbookId,
            name: playbookId ? allPbNames.get(playbookId) ?? null : null,
        })
        setMsg(t.common.saved); setIsErr(false)
    }

    // What "inherit" actually means for this workspace, so the option can say it
    // instead of making the admin go read the Settings tab.
    const orgPolicyLabel = (org.settings?.playbook_policy as string | undefined) === "rep_choice"
        ? t.tabs.members.policyRepChoice
        : t.tabs.members.policyEnforced

    async function changePlaybookPolicy(userId: string, policy: string | null) {
        // Optimistic: the select has already moved, and a failed write puts the
        // truth back via load() rather than leaving the row lying.
        const before = members.find(m => m.user_id === userId)?.playbook_policy
        setMembers(prev => prev.map(m => m.user_id === userId ? { ...m, playbook_policy: policy } : m))
        const { error } = await supabase.rpc("set_member_playbook_policy", {
            p_org: orgId, p_user: userId, p_policy: policy,
        })
        if (error) {
            setMsg(humanError(error.message, t.tabs.doingSaveSettings, t)); setIsErr(true)
            await load()
        } else {
            await writeAudit(supabase, orgId, "member.playbook_policy_changed", userId, { user_id: userId, from: before ?? null, to: policy })
            setMsg(t.common.saved); setIsErr(false)
        }
    }

    const load = useCallback(async () => {
        const [memberRes, inviteRes, pbRes, objRes, kbRes, platformRes, teamRes] = await Promise.all([
            supabase.rpc("get_org_members_with_email", { p_org: orgId }).then(r => {
                if (r.error) {
                    return supabase.from("org_members")
                        .select("user_id, role, status, joined_at")
                        .eq("org_id", orgId).eq("status", "active")
                        .then(r2 => ({ data: (r2.data ?? []).map(m => ({ ...m, email: null })) }))
                }
                return r
            }),
            supabase.from("org_invites")
                .select("id, email, role, accepted_at, expires_at, revoked_at, uses_seat")
                .eq("org_id", orgId).order("created_at", { ascending: false }).limit(30),
            supabase.from("org_playbooks").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("status", "active"),
            supabase.from("org_objections").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("active", true),
            supabase.from("org_knowledge").select("id", { count: "exact", head: true }).eq("org_id", orgId).neq("status", "archived"),
            // Where each member installed and used TalkPilot (D-325). Not
            // download data — we have none per user; `installed` is a push
            // token, `used` is a real conversation.
            supabase.rpc("org_member_platforms", { p_org: orgId }),
            supabase.from("org_teams").select("id, name").eq("org_id", orgId).order("name"),
        ])
        // Separate from the batch above so a database without the A1 column
        // (migration not applied yet) only hides the default-playbook control.
        const [rosterRes, pbsRes, assignRes] = await Promise.all([
            supabase.from("org_members").select("user_id, team_id, default_playbook_id").eq("org_id", orgId),
            supabase.from("org_playbooks").select("id, name, status").eq("org_id", orgId),
            supabase.from("org_playbook_assignments").select("playbook_id, team_id, user_id").eq("org_id", orgId),
        ])
        setRoster(new Map(((rosterRes.data ?? []) as { user_id: string; team_id: string | null; default_playbook_id: string | null }[])
            .map(r => [r.user_id, { team_id: r.team_id, default_playbook_id: r.default_playbook_id }])))
        const pbs = (pbsRes.data ?? []) as { id: string; name: string; status: string }[]
        setLivePbs(rosterRes.error ? [] : pbs.filter(p => p.status === "active").map(p => ({ id: p.id, name: p.name })))
        setAllPbNames(new Map(pbs.map(p => [p.id, p.name])))
        setPbAssign((assignRes.data ?? []) as { playbook_id: string; team_id: string | null; user_id: string | null }[])
        setMembers((memberRes.data ?? []) as MemberRow[])
        const byUser = new Map<string, PlatformTag[]>()
        for (const row of (platformRes.data ?? []) as PlatformTag[]) {
            byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row])
        }
        setPlatforms(byUser)
        setInvites((inviteRes.data ?? []) as InviteRow[])
        setTeams((teamRes.data ?? []) as { id: string; name: string }[])
        setReadiness({
            activePlaybooks: pbRes.count ?? 0,
            objections:      objRes.count ?? 0,
            knowledge:       kbRes.count ?? 0,
        })
        setLoading(false)
    }, [orgId])

    // ── Onboarding gate: an org must have its coaching foundation in place before
    //    reps can be invited, otherwise they'd sign in to an unconfigured product.
    // The full setup checklist lives on Home now (D-175); this tab keeps only
    // a slim nudge so inviting early is informed, not blocked.
    const requiredMet = (readiness?.activePlaybooks ?? 0) >= 1 && (readiness?.objections ?? 0) >= 3

    useEffect(() => { load() }, [load])

    async function sendInvite() {
        if (!inviteEmail.trim()) return
        setInviting(true); setMsg(null)
        const { data: { session } } = await supabase.auth.getSession()
        const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/invite-member`, {
            method: "POST",
            headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
            // invite-member has had Spanish copy all along but defaults to
            // English when `language` is absent — and nobody was sending it, so
            // every invite went out in English (D-181). The recipient has no
            // account yet, so the admin's locale is the best signal we have.
            body: JSON.stringify({
                org_id: orgId, email: inviteEmail.trim(), role: inviteRole,
                // NULL here is what made every manager dashboard empty: the
                // member arrived team-less and nothing after the invite ever
                // assigned one (D-423).
                team_id: inviteTeam || null,
                uses_seat: inviteSeat,
                language: clientLocale(),
            }),
        })
        setInviting(false)
        if (res.ok) {
            const payload = await res.json().catch(() => ({}))
            // Queued = the row exists and holds the seat, but the email waits
            // for billing (D-198). Saying "sent" here would be a lie the admin
            // discovers when the invitee never receives anything.
            setMsg(payload.queued ? t.tabs.members.inviteQueued : t.tabs.members.inviteSent)
            setIsErr(false); setInviteEmail(""); await load()
        } else {
            const e = await res.json().catch(() => ({}))
            setMsg(t.tabs.members.inviteError(errStr(e.error))); setIsErr(true)
        }
    }

    // Role changes and removals were invisible in the audit trail (D-176) —
    // the two events a security review asks about most.
    async function auditWrite(action: string, meta: Record<string, unknown>) {
        const { data: { user } } = await supabase.auth.getUser()
        await supabase.from("org_audit_log").insert({ org_id: orgId, actor_id: user?.id ?? null, action, meta })
    }

    async function changeRole(userId: string, role: string) {
        const target = members.find(m => m.user_id === userId)
        const before = target?.role
        if (before === role) return
        // The workspace creator's role is not editable — see the note on the
        // select. Belt and braces: the control is disabled, this refuses too.
        if (before === "owner") { setMsg(t.tabs.members.creatorLocked); setIsErr(true); return }
        // Never leave a workspace with nobody who can administer it. Only
        // owner/admin can invite, bill, or configure the coaching brain, so
        // demoting the last one locks everyone out of their own workspace with
        // no in-product way back.
        const adminsLeft = members.filter(m => (m.role === "owner" || m.role === "admin") && m.user_id !== userId).length
        if ((before === "admin") && role !== "admin" && adminsLeft === 0) {
            setMsg(t.tabs.members.lastAdmin); setIsErr(true); return
        }
        const { error } = await supabase.from("org_members")
            .update({ role }).eq("org_id", orgId).eq("user_id", userId)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        setMembers(prev => prev.map(m => m.user_id === userId ? { ...m, role } : m))
        await auditWrite("member.role_changed", { user_id: userId, from: before, to: role })
        setIsErr(false)
        setMsg(t.tabs.members.roleUpdated(t.data.roles[role] ?? role))
    }

    // D-911: only people who use the app take a paid seat. Turning it off
    // frees the seat and ends their Pro through the workspace; turning it on
    // must fit in the seats paid for (a database trigger enforces it).
    async function changeUsesSeat(userId: string, usesSeat: boolean) {
        const { error } = await supabase.from("org_members")
            .update({ uses_seat: usesSeat }).eq("org_id", orgId).eq("user_id", userId)
        if (error) {
            setMsg(error.message.includes("seat_limit") ? t.tabs.members.seatFull : humanError(error.message, t.tabs.doingSaveThat, t))
            setIsErr(true); return
        }
        setMembers(prev => prev.map(m => m.user_id === userId ? { ...m, uses_seat: usesSeat } : m))
        await auditWrite("member.seat_changed", { user_id: userId, uses_seat: usesSeat })
        setIsErr(false); setMsg(usesSeat ? t.tabs.members.seatOn : t.tabs.members.seatOff)
    }

    // Revoking keeps the row (the accept page needs to say "withdrawn", which
    // a deleted row can't) and frees the seat — pending counts exclude it.
    async function revokeInvite(inv: InviteRow) {
        const { error } = await supabase.from("org_invites")
            .update({ revoked_at: new Date().toISOString() }).eq("id", inv.id)
        if (error) { setMsg(humanError(error.message, t.tabs.doingSaveThat, t)); setIsErr(true); return }
        await auditWrite("invite.revoked", { invite_id: inv.id, email: inv.email })
        setIsErr(false); setMsg(t.tabs.members.revokedMsg(inv.email))
        await load()
    }

    async function removeMember(userId: string) {
        const target = members.find(m => m.user_id === userId)
        if (target?.role === "owner") { setMsg(t.tabs.members.creatorLocked); setIsErr(true); return }
        const { data, error } = await supabase.from("org_members")
            .delete().eq("org_id", orgId).eq("user_id", userId).select("user_id")
        if (error) { setMsg(humanError(error.message, t.tabs.doingDelete, t)); setIsErr(true); return }
        // An RLS-filtered delete is reported as a success with nothing removed,
        // so the error check alone would let the row vanish and return.
        if (!data?.length) { setMsg(t.tabs.deleteBlocked); setIsErr(true); return }
        setMembers(prev => prev.filter(m => m.user_id !== userId))
        await auditWrite("member.removed", { user_id: userId, email: target?.email })
        setIsErr(false); setMsg(t.tabs.members.removedMsg)
    }

    const roleColor = (r: string): "indigo"|"yellow"|"slate" =>
        ({ owner: "indigo", admin: "indigo", manager: "yellow" }[r] ?? "slate") as "indigo"|"yellow"|"slate"

    return (
        <div className="space-y-6">
            <div className={CARD + " space-y-3"}>
                <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.members.inviteTitle}</h3>
                    {!requiredMet && (
                        <span className="text-xs text-[var(--color-warn)]">
                            {t.tabs.members.setupUnfinished} <Link href="/" className="font-semibold underline">{t.tabs.members.finishOnHome}</Link>
                        </span>
                    )}
                </div>
                <div className="flex gap-2">
                    <input
                        type="email"
                        placeholder={t.tabs.members.invitePlaceholder}
                        value={inviteEmail}
                        onChange={e => setInviteEmail(e.target.value)}
                        className="flex-1 min-w-0 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    />
                    <select
                        value={inviteRole}
                        onChange={e => { setInviteRole(e.target.value); setInviteSeat(e.target.value === "member") }}
                        className="w-32 flex-shrink-0 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <option value="member">{t.data.roles.member}</option>
                        <option value="manager">{t.data.roles.manager}</option>
                        <option value="admin">{t.data.roles.admin}</option>
                    </select>
                    {teams.length > 0 && (
                        <select
                            value={inviteTeam}
                            onChange={e => setInviteTeam(e.target.value)}
                            className="w-36 flex-shrink-0 bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <option value="">{t.tabs.members.inviteNoTeam}</option>
                            {teams.map(tm => <option key={tm.id} value={tm.id}>{tm.name}</option>)}
                        </select>
                    )}
                    <button className={BTN_PRIMARY + " flex-shrink-0"} onClick={sendInvite} disabled={inviting || !inviteEmail.trim()}>
                        {inviting ? t.tabs.members.sendingInvite : t.tabs.members.sendInvite}
                    </button>
                </div>
                <label className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]" title={t.tabs.members.usesSeatHelp}>
                    <input type="checkbox" checked={inviteSeat} onChange={e => setInviteSeat(e.target.checked)} className="accent-[var(--color-accent)]" />
                    {t.tabs.members.inviteUsesSeat}
                </label>
                <Msg msg={msg} error={isErr} />
            </div>

            {/* Teams live here because "who is on which team" is a roster
                question. Nothing created teams before (D-192), so the practice
                picker and playbook scoping both read an always-empty table. */}
            <div className={CARD}>
                <TeamsSection orgId={orgId} onChanged={load} />
            </div>

            <div>
                <div className="flex items-center justify-between gap-4 mb-3">
                    <SectionHeader title={t.tabs.members.activeMembers(members.length)} />
                    {members.length > 5 && <SearchBox value={query} onChange={setQuery} placeholder={t.tabs.members.searchMembers} className="w-56" />}
                </div>
                {loading && <p className="text-sm text-[var(--color-text-secondary)]">{t.common.loading}</p>}
                {(() => {
                    const s = query.trim().toLowerCase()
                    const shown = s ? members.filter(m => (m.email ?? "").toLowerCase().includes(s) || m.role.toLowerCase().includes(s) || m.user_id.toLowerCase().includes(s)) : members
                    return (
                <div className="bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] overflow-hidden shadow-sm">
                    {shown.length === 0 && !loading && (
                        <div className="px-4 py-6 text-sm text-[var(--color-text-secondary)]">{s ? t.tabs.members.noMembersMatch(query) : t.tabs.members.noMembers}</div>
                    )}
                    {shown.map((m, i) => (
                        <div key={m.user_id} className={`flex items-center justify-between px-4 py-3 gap-4 ${i < shown.length - 1 ? "border-b border-[var(--color-border)]" : ""}`}>
                            <div>
                                <p className="text-sm text-[var(--color-text)] font-medium">{m.email ?? m.user_id.slice(0, 8) + "…"}</p>
                                <p className="text-xs text-[var(--color-muted)]">{t.tabs.members.joined(new Date(m.joined_at).toLocaleDateString(intl))}</p>
                                <PlatformTags tags={platforms.get(m.user_id) ?? []} />
                                {(() => {
                                    const held = heldPlaybooks(m.user_id)
                                    if (held.length < 2) return null
                                    const current = roster.get(m.user_id)?.default_playbook_id ?? ""
                                    const stale = current && !held.some(p => p.id === current)
                                    return (
                                        <label className="flex items-center gap-1.5 mt-1.5 text-xs text-[var(--color-text-secondary)]" title={t.tabs.members.defaultPlaybookHelp}>
                                            {t.tabs.members.defaultPlaybook}
                                            <select
                                                value={current}
                                                onChange={e => changeDefaultPlaybook(m.user_id, e.target.value || null)}
                                                className="max-w-56 text-xs bg-[var(--color-bg)] border border-[var(--color-border)] rounded px-2 py-1 text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-accent)]"
                                            >
                                                <option value="">{t.tabs.members.defaultPlaybookAuto}</option>
                                                {held.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                                {stale && <option value={current}>{t.tabs.members.defaultPlaybookInactive(allPbNames.get(current) ?? "…")}</option>}
                                            </select>
                                        </label>
                                    )
                                })()}
                            </div>
                            <div className="flex items-center gap-2">
                                <label className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)] whitespace-nowrap" title={t.tabs.members.usesSeatHelp}>
                                    <input
                                        type="checkbox"
                                        checked={m.uses_seat !== false}
                                        onChange={e => changeUsesSeat(m.user_id, e.target.checked)}
                                        className="accent-[var(--color-accent)]"
                                    />
                                    {t.tabs.members.usesSeat}
                                </label>
                                <StatusBadge label={t.data.roles[m.role] ?? m.role} color={roleColor(m.role)} />
                                {/* `owner` is deliberately absent as a choice (D-227): it is a
                                    database role, not a rank the UI sells. The workspace creator
                                    renders as Admin like any other, but their row is locked —
                                    demoting them would silently break org-lifecycle's trial and
                                    suspension emails, which select on role = 'owner', and change
                                    what delete-account is willing to do. */}
                                <select
                                    value={m.role === "owner" ? "admin" : m.role}
                                    disabled={m.role === "owner"}
                                    title={m.role === "owner" ? t.tabs.members.creatorLocked : undefined}
                                    onChange={e => changeRole(m.user_id, e.target.value)}
                                    className="w-24 text-xs bg-[var(--color-bg)] border border-[var(--color-border)] rounded px-2 py-1 text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-accent)] disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    <option value="member">{t.data.roles.member}</option>
                                    <option value="manager">{t.data.roles.manager}</option>
                                    <option value="admin">{t.data.roles.admin}</option>
                                </select>
                                {/* Whether THIS person may run a call without a
                                    playbook (D-310). A BDR team exists to run the
                                    process; a senior AE or a founder in the same
                                    workspace is having a different conversation.
                                    One workspace-wide switch forced the owner to
                                    choose which of those two to get wrong. */}
                                <select
                                    value={m.playbook_policy ?? ""}
                                    title={t.tabs.members.playbookPolicyHelp}
                                    onChange={e => changePlaybookPolicy(m.user_id, e.target.value || null)}
                                    className="w-40 text-xs bg-[var(--color-bg)] border border-[var(--color-border)] rounded px-2 py-1 text-[var(--color-text-secondary)] focus:outline-none focus:border-[var(--color-accent)]"
                                >
                                    <option value="">{t.tabs.members.policyInherit(orgPolicyLabel)}</option>
                                    <option value="enforced">{t.tabs.members.policyEnforced}</option>
                                    <option value="rep_choice">{t.tabs.members.policyRepChoice}</option>
                                </select>
                                {m.role === "owner" ? (
                                    <span className="text-xs text-[var(--color-muted)] px-2" title={t.tabs.members.creatorLocked}>
                                        {t.tabs.members.creator}
                                    </span>
                                ) : (
                                    <button className={BTN_DANGER} onClick={() => removeMember(m.user_id)}>{t.common.remove}</button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
                    )
                })()}
            </div>

            {invites.length > 0 && (
                <div>
                    <SectionHeader title={t.tabs.members.invites} />
                    <div className="space-y-1.5">
                        {invites.map(inv => (
                            <div key={inv.id} className="flex items-center justify-between text-sm px-4 py-2.5 bg-[var(--color-surface)] rounded-lg border border-[var(--color-border)] shadow-sm">
                                <span className="text-[var(--color-text-secondary)]">{inv.email}</span>
                                <div className="flex items-center gap-3 text-xs">
                                    <span className="text-[var(--color-text-secondary)] capitalize">{t.data.roles[inv.role] ?? inv.role}</span>
                                    {inv.uses_seat === false && <span className="text-[var(--color-muted)]">{t.tabs.members.noSeat}</span>}
                                    {inv.revoked_at ? (
                                        <StatusBadge label={t.tabs.members.revoked} color="slate" />
                                    ) : inv.accepted_at ? (
                                        <StatusBadge label={t.tabs.members.accepted} color="green" />
                                    ) : new Date(inv.expires_at) < new Date() ? (
                                        <StatusBadge label={t.tabs.members.expired} color="red" />
                                    ) : (
                                        <>
                                            <StatusBadge label={t.tabs.members.pending} color="yellow" />
                                            <button className={BTN_DANGER} onClick={() => revokeInvite(inv)}>{t.tabs.members.revoke}</button>
                                        </>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    )
}

// ─── TeamDNATab ───────────────────────────────────────────────────────────────

/// Speaker-attributed line: `Name: text`.
///
/// Unicode-aware on purpose. The original `[A-Za-z]` class silently failed on
/// every accented name — Tomás, José, Martín, Muñoz — so in a Spanish
/// transcript that speaker's lines were invisible: they never appeared in the
/// "who is the expert" picker, and they did not count as dialogue. For a
/// product whose second market is LATAM (D-177) that is not an edge case.
const SPEAKER_LINE = /^(\p{L}[\p{L}\p{M}0-9 _.'-]{0,30}):\s/u

function detectSpeakers(text: string): string[] {
    const matches = new Set<string>()
    for (const line of text.split("\n")) {
        const m = line.match(SPEAKER_LINE)
        if (m) matches.add(m[1].trim())
    }
    return Array.from(matches).slice(0, 10)
}

/// Does this text actually look like a call transcript?
///
/// It used to be enough to be longer than 100 characters, so any document at
/// all was accepted and the model dutifully produced a "playbook" out of it —
/// a resume, an invoice, a real-estate listing. The output looked plausible
/// and became the org's ACTIVE playbook, which is worse than a visible error.
///
/// The checks are deliberately structural rather than semantic: a transcript is
/// a dialogue, so it has speaker-attributed lines, more than one speaker, and
/// enough back-and-forth to have a shape. That is cheap, runs as you type, and
/// cannot be fooled by subject matter — which is the point, because we do not
/// want to reject a legitimate call for being about an unusual topic.
export type TranscriptIssue = "empty" | "tooShort" | "noSpeakers" | "oneSpeaker" | "tooFewTurns"

export function transcriptIssue(text: string): TranscriptIssue | null {
    const trimmed = text.trim()
    if (!trimmed) return "empty"

    const lines = trimmed.split("\n").map(l => l.trim()).filter(Boolean)
    const speakerLines = lines.filter(l => SPEAKER_LINE.test(l))
    const words = trimmed.split(/\s+/).filter(Boolean).length

    // No attributed lines at all means this is prose, not a dialogue — the
    // single strongest signal, and the one the PDF-of-anything case trips.
    if (speakerLines.length === 0) return "noSpeakers"
    // A transcript is mostly dialogue. A document with one stray "Note:" line
    // would otherwise pass on the check above.
    if (speakerLines.length < Math.max(6, lines.length * 0.5)) return "tooFewTurns"
    if (detectSpeakers(trimmed).length < 2) return "oneSpeaker"
    // Short enough that there is nothing to learn from, even if well-formed.
    if (words < 150) return "tooShort"
    return null
}

export function countWords(text: string): number {
    return text.trim().split(/\s+/).filter(Boolean).length
}

/// What the analysis needs is MATERIAL, not headcount. The old gate demanded
/// three transcripts, which punished the person who brings one great hour-long
/// call and waved through three thin ones — the opposite of the intent. So the
/// bar is words across every valid transcript, and one long call clears it
/// alone. Roughly a 10-15 minute conversation.
///
/// It also gives the shortfall two honest fixes instead of one: a longer
/// transcript and another transcript both add words, so we can offer both
/// rather than insisting on a second file the user may not have.
export const MIN_DNA_WORDS = 1500

/// Extensions we can read as text in the browser. `.doc`/`.docx`/`.pdf` are
/// containers, not text — `file.text()` on them yields binary noise that would
/// then fail validation with a confusing message, so they are refused by name
/// with instructions instead.
// PDFs and .docx now parse for real (extractTextFromFile); only the formats
// with no browser-side parser stay refused, by name, with the fix in the copy.
/// Why an upload was refused, in words the admin can act on (D-308).
///
/// Four paths in this file accept files, and each used to render its own
/// two-branch ternary that collapsed "200 MB", "Keynote", "screen recording"
/// and "scanned contract" into one generic failure. `extractTextFromFile`
/// now throws a reason; this is the single place that turns it into copy.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractErrorMessage(err: unknown, t: any, fallback: (s: string) => string): string {
    if (!isExtractError(err)) return fallback(errStr(err))
    const e = err as any  // eslint-disable-line @typescript-eslint/no-explicit-any
    const mb = (n: number) => n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`
    switch (e.reason) {
        case "media":  return t.tabs.mediaFile(e.ext)
        case "format": return t.tabs.unsupportedFile(e.ext)
        case "empty":  return t.tabs.emptyDocument
        case "size":
            // The same error carries both limits: bytes for a too-big file,
            // characters for a file that parsed into too much text.
            return e.limit === MAX_TEXT_CHARS
                ? t.tabs.textTooLong(MAX_TEXT_CHARS.toLocaleString())
                : t.tabs.fileTooLarge(mb(e.bytes), mb(MAX_FILE_BYTES))
        case "unreadable": return t.tabs.unreadableFile(e.ext)
        default: return fallback(errStr(err))
    }
}

/// What can be read off a transcript before any model sees it (D-459):
/// counted, not guessed. Minutes assume ~150 spoken words a minute.
function preReadStats(text: string, expert: string) {
    let expertWords = 0, allWords = 0, questions = 0
    for (const raw of text.split("\n")) {
        const m = raw.trim().match(SPEAKER_LINE)
        if (!m) continue
        const body = raw.trim().slice(m[0].length)
        const w = body.split(/\s+/).filter(Boolean).length
        allWords += w
        if (m[1].trim() === expert) {
            expertWords += w
            questions += (body.match(/\?/g) ?? []).length
        }
    }
    return {
        voices: detectSpeakers(text).length,
        talkPct: allWords > 0 ? Math.round((expertWords / allWords) * 100) : 0,
        questions,
        minutes: Math.max(1, Math.round(countWords(text) / 150)),
    }
}

const TRANSCRIPT_TEXT_EXTENSIONS = ["txt", "md", "markdown", "srt", "vtt", "csv", "tsv", "text", "log", "json", "pdf", "docx", "pptx"]

/// A finished transcript, reduced to a line you can scan. The point is not to
/// save space — it is that a filled-in card next to an empty one reads as two
/// equal asks, and people answer the wrong one. Collapsing what is done leaves
/// exactly one thing to do on screen.
function TranscriptChip({ index, entry, onOpen, onRemove }: {
    index: number
    entry: TranscriptEntry
    onOpen: () => void
    onRemove?: () => void
}) {
    const { t, intl } = useLocale()
    const done = !transcriptIssue(entry.text) && !!entry.expertSpeaker

    return (
        <span className={`inline-flex items-center gap-2 rounded-full border pl-3 pr-2 py-1.5 text-xs transition-colors ${
            done
                ? "border-[var(--color-accent)] bg-[var(--color-accent-subtle)]"
                : "border-dashed border-[var(--color-border)] bg-[var(--color-surface)]"
        }`}>
            <button onClick={onOpen} className="inline-flex items-center gap-2 min-w-0" title={t.common.edit}>
                {done && (
                    <svg aria-hidden className="w-3.5 h-3.5 text-[var(--color-accent-deep)] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                    </svg>
                )}
                <span className="font-semibold text-[var(--color-text)] whitespace-nowrap">{t.tabs.dna.transcriptN(index + 1)}</span>
                {entry.expertSpeaker && (
                    <span className="text-[var(--color-text-secondary)] truncate max-w-[10rem]">{entry.expertSpeaker}</span>
                )}
                <span className="text-[var(--color-muted)] whitespace-nowrap">
                    {t.tabs.dna.nWords(countWords(entry.text).toLocaleString(intl))}
                </span>
            </button>
            {onRemove && (
                <button onClick={onRemove} aria-label={t.common.remove}
                    className="text-[var(--color-muted)] hover:text-red-500 transition-colors leading-none px-1">×</button>
            )}
        </span>
    )
}

function TranscriptCard({ index, entry, onChange, onRemove, onCollapse }: {
    index: number
    entry: TranscriptEntry
    onChange: (field: "text" | "expertSpeaker" | "repLabel", val: string) => void
    onRemove?: () => void
    onCollapse?: () => void
}) {
    const { t, intl } = useLocale()
    const fileRef = useRef<HTMLInputElement>(null)
    const [loadingFile, setLoadingFile] = useState(false)
    const [fileError, setFileError]     = useState("")

    async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0]
        if (!file) return
        setFileError("")
        setLoadingFile(true)
        try {
            const text = await extractTextFromFile(file)
            onChange("text", text)
        } catch (err) {
            setFileError(extractErrorMessage(err, t, () => t.tabs.dna.fileError))
        } finally {
            setLoadingFile(false)
            e.target.value = ""
        }
    }

    const hasText = entry.text.trim().length > 50
    const wordCount = entry.text.split(/\s+/).filter(Boolean).length
    const issue = hasText ? transcriptIssue(entry.text) : null
    const issueMessage = issue ? t.tabs.dna.issues[issue] : null

    return (
        <div className={CARD + " space-y-3"}>
            <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.transcriptN(index + 1)}</p>
                <div className="flex items-center gap-3">
                    {/* Only present when this card was reopened from a chip —
                        the way back to the collapsed view. */}
                    {onCollapse && (
                        <button onClick={onCollapse} className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] transition-colors">{t.common.done}</button>
                    )}
                    {onRemove && (
                        <button onClick={onRemove} className="text-xs text-[var(--color-muted)] hover:text-red-500 transition-colors">{t.common.remove}</button>
                    )}
                </div>
            </div>

            {/* Upload zone — shown when empty */}
            {!hasText && (
                <div className="space-y-3">
                    <button type="button" onClick={() => fileRef.current?.click()} disabled={loadingFile}
                        className="w-full border-2 border-dashed border-[var(--color-accent)] rounded-xl p-5 flex flex-col items-center gap-2 bg-[var(--color-good-bg)] hover:bg-[var(--color-good-bg-strong)] transition-colors disabled:opacity-60">
                        <input ref={fileRef} type="file" accept={TRANSCRIPT_TEXT_EXTENSIONS.map(x => "." + x).join(",")} className="hidden" onChange={handleFile} />
                        <div className="w-10 h-10 bg-[var(--color-accent)] rounded-xl flex items-center justify-center">
                            {loadingFile
                                ? <svg className="w-5 h-5 text-white animate-spin" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/></svg>
                                : <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
                            }
                        </div>
                        <p className="text-sm font-semibold text-[var(--color-accent)]">{loadingFile ? t.tabs.dna.reading : t.tabs.dna.uploadFile}</p>
                        <p className="text-xs text-[var(--color-text-secondary)]">{t.tabs.dna.uploadFormats}</p>
                    </button>
                    <div className="relative flex items-center gap-3">
                        <div className="flex-1 border-t border-[var(--color-border)]" />
                        <span className="text-xs text-[var(--color-muted)]">{t.tabs.dna.orPaste}</span>
                        <div className="flex-1 border-t border-[var(--color-border)]" />
                    </div>
                    <textarea rows={5}
                        placeholder={t.tabs.dna.pastePlaceholder}
                        value={entry.text}
                        onChange={e => onChange("text", e.target.value)}
                        className={INPUT + " resize-y"} />
                    {fileError && <p className="text-xs text-[var(--color-warn)]">{fileError}</p>}
                </div>
            )}

            {/* Does this read like a call? Said before the speaker question,
                because if it isn't a transcript the speaker question is moot. */}
            {issueMessage && (
                <div className="rounded-lg border border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] px-3 py-2">
                    <p className="text-xs text-[var(--color-warn)]">{issueMessage}</p>
                </div>
            )}

            {/* Compact text view — shown after text is entered */}
            {hasText && (
                <div className="space-y-1">
                    <div className="flex items-center justify-between">
                        <p className="text-xs text-[var(--color-muted)]">{t.tabs.dna.nWords(wordCount.toLocaleString(intl))}</p>
                        <button onClick={() => { onChange("text", ""); onChange("expertSpeaker", "") }}
                            className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]">{t.tabs.dna.clearReplace}</button>
                    </div>
                    <textarea rows={3} value={entry.text}
                        onChange={e => onChange("text", e.target.value)}
                        className={INPUT + " resize-y text-xs text-[var(--color-text-secondary)]"} />
                </div>
            )}

            {/* Speaker selection — only once the text reads like a call */}
            {hasText && !issue && (
                <div className="border-t border-[var(--color-border)] pt-3 space-y-2">
                    <label className="text-xs font-semibold text-[var(--color-text-secondary)] block">
                        {t.tabs.dna.whoIsExpert}
                    </label>
                    {entry.detectedSpeakers.length > 0 ? (
                        <>
                            <div className="flex flex-wrap gap-2">
                                {entry.detectedSpeakers.map(speaker => (
                                    <button key={speaker}
                                        onClick={() => onChange("expertSpeaker", entry.expertSpeaker === speaker ? "" : speaker)}
                                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                                            entry.expertSpeaker === speaker
                                                ? "bg-[var(--btn-bg)] text-[var(--btn-ink)] border-[var(--btn-bg)]"
                                                : "bg-[var(--color-bg)] text-[var(--color-text-secondary)] border-[var(--color-border)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
                                        }`}>
                                        {speaker}
                                    </button>
                                ))}
                            </div>
                            {entry.expertSpeaker
                                ? <p className="text-xs text-[var(--color-good)]">✓ {t.tabs.dna.learningFrom} <span className="font-medium">{entry.expertSpeaker}</span></p>
                                : <p className="text-xs text-[var(--color-warn)]">{t.tabs.dna.tapAName}</p>
                            }
                            {entry.expertSpeaker && (() => {
                                const st = preReadStats(entry.text, entry.expertSpeaker)
                                return (
                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                        {[
                                            t.tabs.dna.statVoices(st.voices),
                                            t.tabs.dna.statTalk(st.talkPct),
                                            t.tabs.dna.statQuestions(st.questions),
                                            t.tabs.dna.statMinutes(st.minutes),
                                        ].map(x => (
                                            <span key={x} className="px-2 py-0.5 rounded-md bg-[var(--color-bg)] border border-[var(--color-border)] text-[11px] font-mono text-[var(--color-text-secondary)]">{x}</span>
                                        ))}
                                    </div>
                                )
                            })()}
                        </>
                    ) : (
                        <p className="text-xs text-[var(--color-warn)]">
                            {t.tabs.dna.noSpeakers}
                        </p>
                    )}
                    <div className="pt-1 space-y-1">
                        <label className="text-xs font-semibold text-[var(--color-text-secondary)] block">
                            {t.tabs.dna.repLabel}
                        </label>
                        <input type="text" value={entry.repLabel}
                            placeholder={t.tabs.dna.repLabelPlaceholder}
                            onChange={e => onChange("repLabel", e.target.value)}
                            className={INPUT} />
                    </div>
                </div>
            )}
        </div>
    )
}

/// Shape of the `transcripts` jsonb column on org_team_dna. Snake_case on the
/// wire like every other row shape; the camelCase TranscriptEntry is UI state.
interface StoredTranscript { text: string; expert_speaker: string; rep_label: string | null; title?: string | null }

function freshEntry(): TranscriptEntry {
    return { id: crypto.randomUUID(), text: "", expertSpeaker: "", repLabel: "", detectedSpeakers: [] }
}

function allIndices(n: number): Set<number> {
    return new Set(Array.from({ length: n }, (_, i) => i))
}

function toggleIndex(setSel: React.Dispatch<React.SetStateAction<Set<number>>>, i: number) {
    setSel(prev => {
        const n = new Set(prev)
        if (n.has(i)) n.delete(i); else n.add(i)
        return n
    })
}

/// Same Select all / None pair the objection-extraction review uses — per-item
/// apply keeps "everything" one click away in both directions.
function SelectAllNone({ t, count, setSel }: { t: Dict; count: number; setSel: (s: Set<number>) => void }) {
    return (
        <div className="flex gap-2 flex-shrink-0">
            <button className={BTN_GHOST} onClick={() => setSel(allIndices(count))}>{t.tabs.dna.selectAll}</button>
            <button className={BTN_GHOST} onClick={() => setSel(new Set())}>{t.tabs.dna.none}</button>
        </div>
    )
}

/// One row of org_team_dna — one profile per expert since D-459.
interface DNAProfileRow {
    expert_name: string
    result: DNAResult
    transcripts: StoredTranscript[]
    applied_sections: string[]
    analyzed_at: string | null
}

/// A scored call a rep already made on the platform — pickable as DNA source.
interface PlatformCall { id: string; session_title: string | null; user_id: string; started_at: string; duration_minutes: number | null }

/// Same normalization the scorecard page applies: iOS stores a JSON array of
/// {speaker,text}, macOS stores plain text. DNA needs "Name: line" dialogue.
function dnaTranscriptToText(transcript: string): string {
    try {
        const parsed = JSON.parse(transcript)
        if (Array.isArray(parsed)) {
            return parsed.map((t: { speaker?: string; text?: string }) =>
                `${t.speaker === "self" ? "Rep" : "Other"}: ${t.text ?? ""}`).join("\n")
        }
    } catch { /* plain text */ }
    return transcript
}

function dnaInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) return "?"
    return parts.slice(0, 2).map(p => p[0]!.toUpperCase()).join("")
}

/// "See it in the transcript" (D-459): expands the exact cited lines from the
/// stored transcripts. Old analyses carry no citations, so absence renders
/// nothing. Lives inside selectable <label> rows, so the toggle must
/// preventDefault — otherwise every open/close also flips the row's checkbox.
function EvidenceBlock({ evidence, sources }: { evidence?: DNAEvidenceRef[]; sources: StoredTranscript[] }) {
    const { t } = useLocale()
    const [open, setOpen] = useState(false)
    const refs = (evidence ?? []).filter(e =>
        e && e.transcript >= 1 && sources[e.transcript - 1] && Array.isArray(e.lines) && e.lines.length > 0)
    if (refs.length === 0) return null
    return (
        <div>
            <button type="button"
                onClick={e => { e.preventDefault(); e.stopPropagation(); setOpen(o => !o) }}
                className="text-xs font-medium text-[var(--color-accent)] hover:underline">
                {open ? t.tabs.dna.hideEvidence : t.tabs.dna.viewEvidence}
            </button>
            {open && (
                <div className="mt-1.5 space-y-1.5">
                    {refs.map((r, i) => {
                        const lines = sources[r.transcript - 1].text.split("\n")
                        const cited = r.lines.filter(n => n >= 1 && n <= lines.length).slice(0, 8)
                        if (cited.length === 0) return null
                        return (
                            <div key={i} className="rounded-lg bg-[var(--color-bg)] border border-[var(--color-border)] px-3 py-2 space-y-0.5">
                                {cited.map(n => (
                                    <p key={n} className="text-xs text-[var(--color-text-secondary)]">
                                        <span className="font-mono text-[10px] text-[var(--color-muted)] mr-1.5">T{r.transcript}·L{n}</span>
                                        {lines[n - 1].trim()}
                                    </p>
                                ))}
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

/// Word counter that eases toward the total while the model reads — the wait
/// is 30–60 s, and a number that moves reads as work, not as a hang.
/// Everything a question about a profile can be answered from: the extracted
/// profile plus the transcripts it came from, every line numbered the same way
/// the extractor numbered them, so an answer can cite "T1·L12" and the manager
/// can find it. `prefix` keeps two profiles apart in a comparison ("A-T1·L12").
/// Transcripts are trimmed to a character budget; when that happens the
/// context says so, so the model doesn't claim the missing part doesn't exist.
function dnaAskContext(label: string, result: DNAResult, sources: StoredTranscript[], prefix: string, budget: number): string {
    const out: string[] = [`=== PROFILE ${prefix ? prefix + " " : ""}— ${label} ===`, `Summary: ${result.summary ?? ""}`]
    if (result.tone?.descriptors?.length) out.push(`Tone: ${result.tone.descriptors.join(", ")}`)
    const stages = result.conversation_flow?.stages ?? []
    if (stages.length) {
        out.push(`Call flow (${result.conversation_flow.methodology_guess ?? "custom"}):`)
        stages.forEach((st, i) => out.push(`  ${i + 1}. ${st.name}: ${st.description}${st.required_items?.length ? ` [covers: ${st.required_items.join("; ")}]` : ""}`))
    }
    for (const o of result.objections ?? []) out.push(`Objection: ${o.objection} → ${o.expert_response_summary}${o.example_quote ? ` (said: "${o.example_quote}")` : ""}`)
    for (const ph of result.power_phrases ?? []) out.push(`Power phrase: "${ph.phrase}" (${ph.context})`)
    for (const av of result.phrases_to_avoid ?? []) out.push(`Avoids: ${av.pattern} → instead: ${av.better_alternative}`)
    const per = Math.floor(budget / Math.max(1, sources.length))
    sources.forEach((src, i) => {
        const tag = `${prefix ? prefix + "-" : ""}T${i + 1}`
        let body = src.text.split("\n").map((l, n) => `${tag}·L${n + 1}: ${l}`).join("\n")
        let note = ""
        if (body.length > per) { body = body.slice(0, per); note = "\n[transcript cut here for length — the rest was not provided]" }
        out.push(`--- ${tag}${src.rep_label ? ` (${src.rep_label})` : ""}, expert speaker "${src.expert_speaker}" ---\n${body}${note}`)
    })
    return out.join("\n")
}

const DNA_ASK_RULES =
    "Answer only from the material below. When you point to something said in a call, cite it like (T1·L12) — " +
    "use the exact tags in the material. If the material doesn't show it, say so plainly; never invent. " +
    "Be short and concrete, in plain words a busy sales manager reads in 20 seconds."

function askDNA(label: string, result: DNAResult, sources: StoredTranscript[], question: string, history: ChatTurn[]) {
    const system =
        `You are a sharp sales-coaching analyst. A manager is asking about the Team DNA profile of ${label}: ` +
        `what this person does on real calls, extracted from their transcripts. ${DNA_ASK_RULES}\n\n` +
        dnaAskContext(label, result, sources, "", 360_000)
    return askClaude(system, question, history)
}

function askDNACompare(a: DNAProfileRow, aLabel: string, b: DNAProfileRow, bLabel: string, question: string, history: ChatTurn[]) {
    const system =
        `You are a sharp sales-coaching analyst. A manager is comparing two Team DNA profiles: A = ${aLabel} and B = ${bLabel}. ` +
        `Name the people, not the letters, in your answer. Say which differences are clear in the material and which are thin. ${DNA_ASK_RULES}\n\n` +
        dnaAskContext(aLabel, a.result, a.transcripts ?? [], "A", 180_000) + "\n\n" +
        dnaAskContext(bLabel, b.result, b.transcripts ?? [], "B", 180_000)
    return askClaude(system, question, history)
}


/// One labelled row of the side-by-side comparison.
function CompareRow({ label, a, b }: { label: string; a: React.ReactNode; b: React.ReactNode }) {
    return (
        <div className="space-y-2">
            <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold">{label}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] p-3 min-w-0">{a}</div>
                <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] p-3 min-w-0">{b}</div>
            </div>
        </div>
    )
}

/// Same objection, different capitalization or punctuation, is the same
/// objection: that's what "already on the team" means for the apply drawer.
function normObjection(text: string): string {
    return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim()
}

function AnalyzingWords({ total }: { total: number }) {
    const { t, intl } = useLocale()
    const [n, setN] = useState(0)
    useEffect(() => {
        const id = setInterval(() => {
            setN(prev => prev >= total ? total : Math.min(total, prev + Math.max(37, Math.round((total - prev) * 0.03))))
        }, 120)
        return () => clearInterval(id)
    }, [total])
    return <p className="text-xs text-[var(--color-muted)] font-mono">{t.tabs.dna.readingWords(n.toLocaleString(intl))}</p>
}

export function TeamDNATab({ orgId, org, onApplied }: { orgId: string; org: OrgInfo; onApplied: () => void }) {
    const { t, intl } = useLocale()
    const [step, setStep]               = useState<DNAStep>("collect")
    const [expertName, setExpertName]   = useState("")
    const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([freshEntry()])
    // Which entry is expanded. Normally nothing: the open card is DERIVED as the
    // first unfinished entry, so finishing one hands the card to the next without
    // anyone setting state. This only holds an id when you click a finished chip
    // to go back and edit it — an override, not the primary mechanism.
    const [openId, setOpenId]           = useState<string | null>(null)
    const [dnaResult, setDnaResult]     = useState<DNAResult | null>(null)
    const [error, setError]             = useState("")
    const [reviewTab, setReviewTab]     = useState<DNAReviewTab>("flow")
    const [applyingPhrases, setApplyingPhrases]     = useState(false)
    const [applyingObjections, setApplyingObjections] = useState(false)
    const [applyingFlow, setApplyingFlow]           = useState(false)
    const [appliedSections, setAppliedSections]     = useState<Set<string>>(new Set())
    // The exact transcripts the model saw (valid ones only) — what the Sources
    // card shows. Kept separate from the collect-step entries, which may
    // include the auto-opened empty slot.
    const [analyzedTranscripts, setAnalyzedTranscripts] = useState<StoredTranscript[]>([])
    const [analyzedAt, setAnalyzedAt]   = useState<string | null>(null)
    // Restoring a stored analysis has to gate the first paint: rendering the
    // collect step and then jumping to review reads as a glitch.
    const [loadingStored, setLoadingStored] = useState(true)
    // Per-item selection, one set per section, everything pre-checked —
    // "apply all" stays the default and unticking is the exception.
    const [selPower, setSelPower]           = useState<Set<number>>(new Set())
    const [selAvoid, setSelAvoid]           = useState<Set<number>>(new Set())
    const [selObjections, setSelObjections] = useState<Set<number>>(new Set())
    const [selFlow, setSelFlow]             = useState<Set<number>>(new Set())
    // Where the flow playbook landed ("draft" vs "active") — the manager has
    // to be told, because a draft is invisible until activated.
    const [flowLanded, setFlowLanded]       = useState<"draft" | "active" | null>(null)
    // Per-person profiles (D-459): one org_team_dna row per expert. The list
    // step shows them; opening one restores it exactly as stored.
    const [profiles, setProfiles]           = useState<DNAProfileRow[]>([])
    // Which row the open review belongs to — persistApplied and a re-analysis
    // must land on that row, not on whatever the name field currently says.
    const [currentExpertKey, setCurrentExpertKey] = useState("")
    // The two profiles being compared (D-460), by expert_name.
    const [compareA, setCompareA] = useState<string | null>(null)
    const [compareB, setCompareB] = useState<string | null>(null)
    // Staggered reveal after analysis: the real counts, never invented ones.
    const [revealLines, setRevealLines]     = useState<string[]>([])
    const [analyzingWords, setAnalyzingWords] = useState(0)
    // Calls reps already made on the platform, offered as DNA sources.
    const [platformCalls, setPlatformCalls] = useState<PlatformCall[] | null>(null)
    const [memberName, setMemberName]       = useState<Map<string, string>>(new Map())
    const [showCalls, setShowCalls]         = useState(false)
    const [loadingCallId, setLoadingCallId] = useState<string | null>(null)
    const [callError, setCallError]         = useState("")
    const [usedCallIds, setUsedCallIds]     = useState<Set<string>>(new Set())
    // D-461 — the mockup's lab, reading screen, profile and apply drawer.
    const [callEntry, setCallEntry]         = useState<Map<string, string>>(new Map())
    const [dropBusy, setDropBusy]           = useState(false)
    const [dropError, setDropError]         = useState("")
    const [readingSources, setReadingSources] = useState<StoredTranscript[]>([])
    const [readingResult, setReadingResult] = useState<DNAResult | null>(null)
    const [teamTalk, setTeamTalk]           = useState<number | null>(null)
    const [showApply, setShowApply]         = useState(false)
    const [applyBusy, setApplyBusy]         = useState(false)
    const [applyDone, setApplyDone]         = useState("")
    const [showDetail, setShowDetail]       = useState(false)
    const [existingObj, setExistingObj]     = useState<Set<string> | null>(null)
    const [hasActivePlaybook, setHasActivePlaybook] = useState<boolean | null>(null)

    function enterReview(result: DNAResult, applied: Set<string>) {
        setDnaResult(result)
        setAppliedSections(applied)
        setSelPower(allIndices(result.power_phrases.length))
        setSelAvoid(allIndices(result.phrases_to_avoid.length))
        setSelObjections(allIndices(result.objections.length))
        setSelFlow(allIndices(result.conversation_flow.stages.length))
        setFlowLanded(null)
        setStep("review")
    }

    // An analysis is minutes of work by the model and the manager; the tab
    // unmounts on every navigation, so it lives in org_team_dna, not in state.
    // Since D-459 there is one row per expert: load them all, land on the list.
    useEffect(() => {
        let cancelled = false
        ;(async () => {
            try {
                const { data } = await supabase.from("org_team_dna")
                    .select("result, transcripts, expert_name, applied_sections, analyzed_at")
                    .eq("org_id", orgId)
                    .order("analyzed_at", { ascending: false })
                if (cancelled) return
                const rows = ((data ?? []) as DNAProfileRow[]).filter(r => r.result)
                setProfiles(rows)
                if (rows.length > 0) setStep("list")
            } finally {
                if (!cancelled) setLoadingStored(false)
            }
        })()
        return () => { cancelled = true }
    }, [orgId])

    // The team's talk share, for the profile's "Equipo: X%" line: the average
    // rep share across the org's scored calls of the last 90 days. Only
    // shown when there are calls to average.
    useEffect(() => {
        let cancelled = false
        ;(async () => {
            const { data } = await supabase.from("session_scorecards").select("talk_ratio")
                .eq("org_id", orgId).eq("status", "scored").is("excluded_at", null)
                .not("talk_ratio", "is", null)
                .gte("started_at", new Date(Date.now() - 90 * 86400e3).toISOString()).limit(500)
            if (cancelled) return
            const xs = ((data ?? []) as Array<{ talk_ratio: number }>).map(r => Number(r.talk_ratio)).filter(x => x > 0 && x <= 1)
            setTeamTalk(xs.length >= 3 ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) : null)
        })()
        return () => { cancelled = true }
    }, [orgId])

    /// What the apply drawer has to say before anything is applied: whether a
    /// playbook is already active and which
    /// objections already exist (those are skipped, not duplicated).
    async function openApply() {
        setShowApply(v => !v); setApplyDone("")
        const [{ data: act }, { data: objs }] = await Promise.all([
            supabase.from("org_playbooks").select("id").eq("org_id", orgId).eq("status", "active").limit(1),
            supabase.from("org_objections").select("objection").eq("org_id", orgId).eq("active", true).limit(1000),
        ])
        setHasActivePlaybook((act?.length ?? 0) > 0)
        setExistingObj(new Set(((objs ?? []) as Array<{ objection: string }>).map(o => normObjection(o.objection))))
    }

    async function runApply(keys: string[]) {
        setApplyBusy(true)
        try {
            if (keys.includes("flow")) await applyFlow()
            if (keys.includes("objections")) await applyObjections()
            if (keys.includes("phrases")) await applyPhrases()
            setApplyDone(t.tabs.dna.appliedDone)
        } finally { setApplyBusy(false) }
    }

    /// Restore a stored profile exactly as it was analyzed.
    function openProfile(row: DNAProfileRow) {
        const stored = (row.transcripts ?? []) as StoredTranscript[]
        setAnalyzedTranscripts(stored)
        setTranscripts(stored.length > 0
            ? stored.map(s => ({
                id: crypto.randomUUID(), text: s.text, expertSpeaker: s.expert_speaker,
                repLabel: s.rep_label ?? "", detectedSpeakers: detectSpeakers(s.text),
                source: s.title ?? undefined,
            }))
            : [freshEntry()])
        setExpertName(row.expert_name ?? "")
        setCurrentExpertKey(row.expert_name ?? "")
        setAnalyzedAt(row.analyzed_at)
        setShowApply(false); setShowDetail(false); setApplyDone("")
        enterReview(row.result, new Set(row.applied_sections ?? []))
    }

    function startNewProfile() {
        setExpertName(""); setCurrentExpertKey("")
        setTranscripts([freshEntry()])
        setAnalyzedTranscripts([]); setAnalyzedAt(null)
        setDnaResult(null); setError(""); setCallError(""); setUsedCallIds(new Set()); setCallEntry(new Map()); setOpenId(null); setDropError("")
        setStep("collect")
    }

    // The platform-call picker loads lazily, once, when the collect step is
    // first shown — the list step and a restored review never pay for it.
    useEffect(() => {
        if (step !== "collect" || platformCalls !== null) return
        let cancelled = false
        ;(async () => {
            // get_scorecard_transcript opens a rep's call only when the
            // workspace shares full transcripts; your own calls always open.
            // Listing calls that can only fail would be a list of dead buttons.
            const { data: { user } } = await supabase.auth.getUser()
            let q = supabase.from("session_scorecards")
                .select("id, session_title, user_id, started_at, duration_minutes")
                .eq("org_id", orgId).eq("status", "scored")
                .eq("session_source", "plus_conversations")
            if (org.visibility !== "full_transcripts") q = q.eq("user_id", user?.id ?? "")
            const [{ data: calls }, { data: mems }] = await Promise.all([
                q.order("started_at", { ascending: false }).limit(50),
                supabase.rpc("get_org_members_with_email", { p_org: orgId }),
            ])
            if (cancelled) return
            setPlatformCalls((calls ?? []) as PlatformCall[])
            const map = new Map<string, string>()
            for (const m of (mems ?? []) as Array<{ user_id: string; email: string | null; full_name: string | null }>) {
                map.set(m.user_id, m.full_name || m.email || "")
            }
            setMemberName(map)
        })()
        return () => { cancelled = true }
    }, [step, platformCalls, orgId, org.visibility])

    /// Pull a rep's real call in as a transcript entry. The transcript comes
    /// through get_scorecard_transcript, which enforces manager access and the
    /// org's visibility setting server-side — a null here is an honest "you
    /// can't see this one", said as such, never silently swallowed.
    async function addPlatformCall(call: PlatformCall) {
        setLoadingCallId(call.id); setCallError("")
        try {
            const { data } = await supabase.rpc("get_scorecard_transcript", { p_scorecard_id: call.id })
            if (typeof data !== "string" || !data.trim()) { setCallError(t.tabs.dna.callUnavailable); return }
            const text = dnaTranscriptToText(data)
            const speakers = detectSpeakers(text)
            const entry: TranscriptEntry = {
                id: crypto.randomUUID(), text,
                // iOS-style transcripts normalize to Rep/Other, so the expert
                // is known; a macOS plain-text one keeps its own labels and
                // the manager taps the name as usual.
                expertSpeaker: speakers.includes("Rep") ? "Rep" : "",
                repLabel: memberName.get(call.user_id) ?? "",
                detectedSpeakers: speakers,
                source: `${memberName.get(call.user_id) || t.common.rep} · ${call.session_title || t.tabs.dna.untitledCall}`,
            }
            setTranscripts(prev => {
                const emptyIdx = prev.findIndex(t => !t.text.trim())
                const next = emptyIdx >= 0 ? prev.map((t, i) => i === emptyIdx ? entry : t) : [...prev, entry]
                // Same self-teaching behavior as typing: every slot complete
                // and still short of the minimum opens the next one.
                return withNextSlot(next)
            })
            setUsedCallIds(prev => new Set(prev).add(call.id))
            setCallEntry(prev => new Map(prev).set(call.id, entry.id))
            if (!expertName.trim() && entry.repLabel) setExpertName(entry.repLabel)
        } finally {
            setLoadingCallId(null)
        }
    }

    /// Files dropped on (or chosen in) the lab: each becomes a transcript
    /// entry, filling an empty slot first. Reasons a file can't be read are
    /// the same words the old upload card used.
    async function addFiles(files: File[]) {
        setDropBusy(true); setDropError("")
        try {
            for (const file of files) {
                try {
                    const text = await extractTextFromFile(file)
                    const entry: TranscriptEntry = {
                        id: crypto.randomUUID(), text, expertSpeaker: "", repLabel: "",
                        detectedSpeakers: detectSpeakers(text), source: file.name,
                    }
                    setTranscripts(prev => {
                        const emptyIdx = prev.findIndex(x => !x.text.trim())
                        const next = emptyIdx >= 0 ? prev.map((x, i) => i === emptyIdx ? entry : x) : [...prev, entry]
                        return withNextSlot(next)
                    })
                } catch (err) {
                    setDropError(extractErrorMessage(err, t, () => t.tabs.dna.fileError))
                }
            }
        } finally { setDropBusy(false) }
    }

    function toggleCall(id: string) {
        const call = (platformCalls ?? []).find(c => c.id === id)
        if (!call) return
        const entryId = callEntry.get(id)
        if (usedCallIds.has(id) && entryId) {
            removeTranscript(entryId)
            setUsedCallIds(prev => { const x = new Set(prev); x.delete(id); return x })
            setCallEntry(prev => { const x = new Map(prev); x.delete(id); return x })
            return
        }
        addPlatformCall(call)
    }

    function openPaste() {
        const empty = transcripts.find(x => !x.text.trim())
        if (empty) { setOpenId(empty.id); return }
        const fresh = freshEntry()
        setTranscripts(prev => [...prev, fresh])
        setOpenId(fresh.id)
    }

    function addTranscript() {
        setTranscripts(prev => [...prev, freshEntry()])
        // No setOpenId: a fresh entry is unfinished, so the derived rule opens it
        // on its own unless an older unfinished one is still waiting — and that
        // one deserves the card first.
    }
    function removeTranscript(id: string) {
        setTranscripts(prev => prev.filter(t => t.id !== id))
        setOpenId(prev => prev === id ? null : prev)
    }
    function updateTranscript(id: string, field: "text" | "expertSpeaker" | "repLabel", value: string) {
        setTranscripts(prev => withNextSlot(prev.map(t => {
            if (t.id !== id) return t
            if (field === "text") return { ...t, text: value, detectedSpeakers: detectSpeakers(value) }
            return { ...t, [field]: value }
        })))
    }
    function withNextSlot(next: TranscriptEntry[]): TranscriptEntry[] {
        // Open the next slot as soon as this one is genuinely done, so the
        // requirement teaches itself: you finish one, the next appears, and
        // the meter moves. Previously the only way to reach the bar was to
        // notice a muted dashed button below the fold and press it twice —
        // people got to "1 of 3" and stopped, with no idea what was wrong.
        //
        // A slot only opens while we are still SHORT on material. Bring one
        // long call and nothing appears: you are already done, and an empty
        // card would imply otherwise.
        const complete = next.filter(t => !transcriptIssue(t.text) && t.expertSpeaker)
        const words = complete.reduce((n, t) => n + countWords(t.text), 0)
        if (complete.length === next.length && words < MIN_DNA_WORDS) {
            return [...next, freshEntry()]
        }
        return next
    }

    /// Green "applied" markers must survive navigation like the analysis
    /// itself does, so every Apply writes the section list back to the row —
    /// this person's row, keyed by the name the analysis was saved under.
    async function persistApplied(section: string) {
        const next = new Set(appliedSections); next.add(section)
        setAppliedSections(next)
        setProfiles(prev => prev.map(p => p.expert_name === currentExpertKey
            ? { ...p, applied_sections: Array.from(next) } : p))
        await supabase.from("org_team_dna")
            .update({ applied_sections: Array.from(next) })
            .eq("org_id", orgId).eq("expert_name", currentExpertKey)
    }

    async function analyze() {
        setError("")
        const valid = transcripts.filter(t => !transcriptIssue(t.text) && t.expertSpeaker)
        const words = valid.reduce((n, t) => n + countWords(t.text), 0)
        if (valid.length === 0 || words < MIN_DNA_WORDS) {
            setError(t.tabs.dna.needMoreMaterial)
            return
        }
        const key = expertName.trim()
        setAnalyzingWords(words)
        setRevealLines([])
        setReadingResult(null)
        setReadingSources(valid.map(x => ({ text: x.text, expert_speaker: x.expertSpeaker, rep_label: x.repLabel.trim() || null, title: x.source || null })))
        setStep("analyzing")
        try {
            const { data: { session } } = await supabase.auth.getSession()
            const res = await fetch(
                `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/learn-from-transcripts`,
                {
                    method: "POST",
                    headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
                    body: JSON.stringify({
                        transcripts: valid.map(t => ({ text: t.text, expert_speaker: t.expertSpeaker })),
                        expert_name: key || "Expert",
                    }),
                }
            )
            const json = await res.json().catch(() => ({}))
            if (!res.ok) { setError(errStr((json as Record<string, unknown>).error) || t.tabs.dna.analysisFailed); setStep("collect"); return }
            const result = json as DNAResult
            const stored: StoredTranscript[] = valid.map(t =>
                ({ text: t.text, expert_speaker: t.expertSpeaker, rep_label: t.repLabel.trim() || null, title: t.source || null }))
            const now = new Date().toISOString()

            // One row per person: analyzing the same name again replaces
            // that person's profile, a new name adds one. Persist failure is
            // non-fatal — the review is about to be on screen either way.
            const { data: { user } } = await supabase.auth.getUser()
            await supabase.from("org_team_dna").upsert({
                org_id: orgId,
                expert_name: key,
                result,
                transcripts: stored,
                applied_sections: [],
                analyzed_at: now,
                analyzed_by: user?.id ?? null,
            }, { onConflict: "org_id,expert_name" })
            const row: DNAProfileRow = { expert_name: key, result, transcripts: stored, applied_sections: [], analyzed_at: now }
            setProfiles(prev => [row, ...prev.filter(p => p.expert_name !== key)])

            // The reading screen now has the real result; it paces the
            // findings and the manager opens the profile from there.
            setAnalyzedTranscripts(stored)
            setAnalyzedAt(now)
            setCurrentExpertKey(key)
            setReadingResult(result)
        } catch (e) {
            setError(errStr(e))
            setStep("collect")
        }
    }

    async function applyPhrases() {
        if (!dnaResult || selPower.size + selAvoid.size === 0) return
        setApplyingPhrases(true)
        try {
            const required = [...(org.voice_profile?.required_phrases ?? []), ...dnaResult.power_phrases.filter((_, i) => selPower.has(i)).map(p => p.phrase)]
            const banned   = [...(org.voice_profile?.banned_phrases   ?? []), ...dnaResult.phrases_to_avoid.filter((_, i) => selAvoid.has(i)).map(p => p.pattern)]
            await supabase.from("organizations").update({ voice_profile: { ...org.voice_profile, required_phrases: required, banned_phrases: banned } }).eq("id", orgId)
            await persistApplied("phrases")
            onApplied()
        } finally { setApplyingPhrases(false) }
    }

    async function applyObjections() {
        if (!dnaResult || selObjections.size === 0) return
        setApplyingObjections(true)
        try {
            // Objections the team already has are skipped, not duplicated
            // (the apply drawer says how many before you press it).
            const known = existingObj ?? new Set<string>()
            const fresh = dnaResult.objections.filter((o, i) => selObjections.has(i) && !known.has(normObjection(o.objection)))
            if (fresh.length === 0) { await persistApplied("objections"); return }
            const { data: inserted } = await supabase.from("org_objections").insert(
                fresh.map(o => ({
                    org_id: orgId, objection: o.objection, response_guidance: o.response_guidance,
                    // The expert's verbatim line is the strongest approved
                    // response there is — it used to be shown on the review
                    // card and then dropped on save.
                    approved_responses: [
                        ...approvedResponsesFrom(o.response_guidance),
                        ...(o.example_quote?.trim() ? [{ text: o.example_quote.trim() }] : []),
                    ],
                    severity: normalizeSeverity(o.severity), variants: null, active: true,
                    source: "team_dna",
                }))
            ).select("id")
            await embedObjections(orgId, (inserted ?? []).map(x => x.id as string))
            await persistApplied("objections")
        } finally { setApplyingObjections(false) }
    }

    async function applyFlow() {
        if (!dnaResult || selFlow.size === 0) return
        setApplyingFlow(true)
        try {
            // D-1156: playbooks are live when created. It gets the whole
            // workspace as its assignment, so it never takes the "workspace
            // default" slot and never demotes a playbook already in use.
            const flowName = `${currentExpertKey || "Expert"} Playbook (Team DNA)`
            const { id: flowId, error } = await createLivePlaybook(supabase, orgId, {
                name: flowName,
                methodology: dnaResult.conversation_flow.methodology_guess,
                // Same stage shape the coach reads (required / talking_points /
                // exit_criteria). The old `required_items` key was silently
                // dropped on the way into the prompt.
                stages: dnaResult.conversation_flow.stages.filter((_, i) => selFlow.has(i)).map(s => ({
                    key: s.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
                    name: s.name,
                    description: s.description,
                    required: s.required_items ?? [],
                    talking_points: [],
                    exit_criteria: "",
                })),
            })
            if (flowId) await writeAudit(supabase, orgId, "playbook.created", flowId, { name: flowName, status: "active", applies_to: "workspace", source: "team_dna" })
            if (!error) setFlowLanded("active")
            await persistApplied("flow")
        } finally { setApplyingFlow(false) }
    }

    // "Complete" means it passes the same check the analyze button enforces —
    // a card can't fill the meter and then be rejected on submit.
    const completed     = transcripts.filter(t => !transcriptIssue(t.text) && t.expertSpeaker)
    const completedCount = completed.length
    const completedWords = completed.reduce((n, t) => n + countWords(t.text), 0)
    const readyToAnalyze = completedCount > 0 && completedWords >= MIN_DNA_WORDS

    // The open card is the first unfinished entry — unless a chip was clicked,
    // which parks it on that entry until you collapse it again. Everything that
    // is not the open card renders as a chip above.
    const openEntry = (openId && transcripts.find(t => t.id === openId))
        || transcripts.find(t => transcriptIssue(t.text) || !t.expertSpeaker)
        || null
    const chips = transcripts.filter(t => t.id !== openEntry?.id)

    if (loadingStored) {
        return <div className="text-[var(--color-text-secondary)] text-sm">{t.tabs.dna.loadingStored}</div>
    }

    if (step === "analyzing") {
        return (
            <DnaReading
                name={expertName.trim() || t.tabs.dna.unnamedExpert}
                sources={readingSources}
                result={readingResult}
                totalWords={analyzingWords}
                onOpenProfile={() => { if (readingResult) { setShowApply(false); setShowDetail(false); setApplyDone(""); enterReview(readingResult, new Set()) } }}
            />
        )
    }

    // A profile can vanish under a comparison (re-analyzed under another
    // name); then the list renders instead, rather than a half-empty grid.
    const comparePa = profiles.find(p => p.expert_name === compareA)
    const comparePb = profiles.find(p => p.expert_name === compareB)
    if (step === "compare" && comparePa && comparePb) {
        const pa = comparePa, pb = comparePb
        const la = pa.expert_name || t.tabs.dna.unnamedExpert
        const lb = pb.expert_name || t.tabs.dna.unnamedExpert
        const side = (p: DNAProfileRow, name: string) => ({
            name, calls: (p.transcripts ?? []).length, result: p.result,
            stats: dnaStats(p.transcripts ?? []),
        })
        return (
            <div className="space-y-4">
                <div className={CARD + " space-y-4"}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <p className="font-mono text-[11px] uppercase tracking-[.12em] text-[var(--color-accent-deep)] mb-1">{t.tabs.dna.compareTitle}</p>
                            <h3 className="font-display text-xl font-extrabold text-[var(--color-text)]">{t.tabs.dna.compareVs(la, lb)}</h3>
                            <p className="text-xs text-[var(--color-muted)] mt-1">{t.tabs.dna.compareCountedNote}</p>
                        </div>
                        <button onClick={() => setStep("list")}
                            className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] whitespace-nowrap">{t.tabs.dna.allProfiles}</button>
                    </div>
                    <DnaCompareGrid a={side(pa, la)} b={side(pb, lb)} />
                    <DnaCopyThisWeek key={`${pa.expert_name}|${pb.expert_name}`} from={la} to={lb}
                        onGenerate={() => askDNACompare(pa, la, pb, lb, t.tabs.dna.copyPrompt(la, lb), [])} />
                    <DnaAsk key={`ask|${pa.expert_name}|${pb.expert_name}`}
                        placeholder={t.tabs.dna.askPlaceholder}
                        suggestions={t.tabs.dna.compareSuggestions(la, lb)}
                        onAsk={(q, h) => askDNACompare(pa, la, pb, lb, q, h)} />
                </div>
            </div>
        )
    }

    if (step === "list" || step === "compare") {
        return (
            <div className="space-y-4">
                <div className={CARD + " flex items-start justify-between gap-4"}>
                    <div>
                        <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.profilesTitle}</p>
                        <p className="text-xs text-[var(--color-text-secondary)] mt-1">{t.tabs.dna.profilesSub}</p>
                    </div>
                    <button onClick={startNewProfile} className={BTN_PRIMARY + " flex-shrink-0"}>{t.tabs.dna.newProfile}</button>
                </div>
                {profiles.length >= 2 && (() => {
                    const a = compareA ?? profiles[0].expert_name
                    const b = compareB ?? profiles[1].expert_name
                    const nameOf = (k: string) => k || t.tabs.dna.unnamedExpert
                    return (
                        <div className={CARD + " space-y-3"}>
                            <div>
                                <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.compareTitle}</p>
                                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{t.tabs.dna.compareSub}</p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <select className={INPUT + " sm:w-auto sm:flex-1"} value={a} onChange={e => setCompareA(e.target.value)}>
                                    {profiles.map(p => <option key={p.expert_name} value={p.expert_name}>{nameOf(p.expert_name)}</option>)}
                                </select>
                                <span className="text-xs text-[var(--color-muted)]">{t.tabs.dna.compareWith}</span>
                                <select className={INPUT + " sm:w-auto sm:flex-1"} value={b} onChange={e => setCompareB(e.target.value)}>
                                    {profiles.map(p => <option key={p.expert_name} value={p.expert_name}>{nameOf(p.expert_name)}</option>)}
                                </select>
                                <button className={BTN_PRIMARY} disabled={a === b}
                                    onClick={() => { setCompareA(a); setCompareB(b); setStep("compare") }}>
                                    {t.tabs.dna.compareGo}
                                </button>
                            </div>
                            {a === b && <p className="text-xs text-[var(--color-warn)]">{t.tabs.dna.compareSame}</p>}
                        </div>
                    )
                })()}
                <div className="space-y-2">
                    {profiles.map(p => {
                        const words = (p.transcripts ?? []).reduce((n, s) => n + countWords(s.text), 0)
                        const name = p.expert_name || t.tabs.dna.unnamedExpert
                        return (
                            <button key={p.expert_name} onClick={() => openProfile(p)}
                                className={CARD + " w-full text-left flex items-center gap-4 hover:border-[var(--color-accent)] transition-colors"}>
                                <div className="w-11 h-11 rounded-full bg-[var(--color-good-bg)] border border-[var(--color-good-border)] flex items-center justify-center text-sm font-semibold text-[var(--color-accent)] flex-shrink-0">
                                    {dnaInitials(name)}
                                </div>
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-semibold text-[var(--color-text)] truncate">{name}</p>
                                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                                        {t.tabs.dna.profileMeta((p.transcripts ?? []).length, words.toLocaleString(intl))}
                                        {p.analyzed_at && <> · {new Date(p.analyzed_at).toLocaleDateString(intl, { dateStyle: "medium" })}</>}
                                    </p>
                                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                                        {(p.result.tone?.descriptors ?? []).slice(0, 4).map(d => (
                                            <span key={d} className="px-2 py-0.5 rounded-full bg-[var(--color-good-bg)] text-[var(--color-accent)] text-[11px] border border-[var(--color-good-border)]">{d}</span>
                                        ))}
                                    </div>
                                </div>
                                <span className="text-xs text-[var(--color-muted)] whitespace-nowrap flex-shrink-0">
                                    {t.tabs.dna.appliedCount((p.applied_sections ?? []).length)}
                                </span>
                            </button>
                        )
                    })}
                </div>
            </div>
        )
    }

    if (step === "review" && dnaResult) {
        // Tone → Flow → Objections → Phrases: the framework before the
        // vocabulary. Leading with phrases right after tone front-loaded the
        // two shallowest sections and buried the playbook.
        const reviewTabs: { key: DNAReviewTab; label: string }[] = [
            { key: "flow",       label: t.tabs.dna.reviewTabs.flow       },
            { key: "objections", label: t.tabs.dna.reviewTabs.objections },
            { key: "phrases",    label: t.tabs.dna.reviewTabs.phrases    },
        ]
        const profileName = currentExpertKey || t.tabs.dna.unnamedExpert
        const sourceWords = analyzedTranscripts.reduce((n, s) => n + countWords(s.text), 0)
        const stages = dnaResult.conversation_flow?.stages ?? []
        const st = dnaStats(analyzedTranscripts)
        const lastDate = analyzedAt ? new Date(analyzedAt).toLocaleDateString(intl, { day: "numeric", month: "short" }) : ""
        const dupes = existingObj ? dnaResult.objections.filter((o, i) => selObjections.has(i) && existingObj.has(normObjection(o.objection))).length : 0
        const others = profiles.filter(p => p.expert_name !== currentExpertKey)
        const applyOptions: ApplyOption[] = [
            { key: "flow", label: t.tabs.dna.applyPlaybookOpt(profileName, selFlow.size), applied: appliedSections.has("flow"), disabled: selFlow.size === 0,
              note: t.tabs.dna.applyPlaybookLive },
            { key: "objections", label: t.tabs.dna.applyObjectionsOpt(selObjections.size), applied: appliedSections.has("objections"), disabled: selObjections.size === 0,
              note: dupes > 0 ? t.tabs.dna.applyObjDupes(dupes) : undefined },
            { key: "phrases", label: t.tabs.dna.applyPhrasesOpt(selPower.size, selAvoid.size), applied: appliedSections.has("phrases"), disabled: selPower.size + selAvoid.size === 0 },
        ]
        return (
            <div className="space-y-4">
                {/* The profile, as the mockup drew it: who, how they sound,
                    the numbers counted from the calls, how a call runs, what
                    they handle and say — then ask, then apply. */}
                <div className={CARD + " space-y-5"}>
                    <DnaProfileHead
                        name={profileName}
                        meta={t.tabs.dna.profileHeadMeta(analyzedTranscripts.length, lastDate, sourceWords.toLocaleString(intl))}
                        tones={dnaResult.tone?.descriptors ?? []}
                        actions={<>
                            {others.length > 0 && (
                                <button className={BTN_GHOST + " !text-sm !px-3.5 !py-2"} onClick={() => { setCompareA(currentExpertKey); setCompareB(others[0].expert_name); setStep("compare") }}>
                                    {t.tabs.dna.compareWithBtn}
                                </button>
                            )}
                            <button className={BTN_PRIMARY} onClick={openApply}>{t.tabs.dna.applyToTeam}</button>
                        </>}
                    />
                    <div className="flex flex-wrap gap-x-4 gap-y-1 -mt-2">
                        {profiles.length > 0 && (
                            <button onClick={() => setStep("list")} className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]">{t.tabs.dna.allProfiles}</button>
                        )}
                        {/* Back to collect with the analyzed transcripts pre-filled.
                            The stored row stays — only a new analysis under the
                            same name replaces it, so backing out costs nothing. */}
                        <button onClick={() => { setUsedCallIds(new Set()); setStep("collect") }} className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]">{t.tabs.dna.newAnalysis}</button>
                    </div>
                    {showApply && (
                        <DnaApplyDrawer key={String(hasActivePlaybook) + String(existingObj?.size)}
                            options={applyOptions} busy={applyBusy} doneMsg={applyDone || (flowLanded ? (flowLanded === "draft" ? t.tabs.dna.flowSavedDraft : t.tabs.dna.flowSavedActive) : "")}
                            onApply={runApply} onPickItems={() => setShowDetail(true)} />
                    )}
                    <p className="text-[var(--color-text)] text-[15px] leading-relaxed max-w-3xl">{dnaResult.summary}</p>
                    <div className="rounded-xl border border-[var(--color-accent)]/40 bg-[var(--color-accent-subtle)]/40 p-3.5 space-y-2">
                        <p className="font-display text-sm font-bold text-[var(--color-text)]">{t.tabs.dna.askHeading}</p>
                        <DnaAsk key={currentExpertKey + (analyzedAt ?? "")}
                            placeholder={t.tabs.dna.askPlaceholderName(profileName)}
                            suggestions={t.tabs.dna.askSuggestions}
                            onAsk={(q, h) => askDNA(profileName, dnaResult, analyzedTranscripts, q, h)} />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <DnaStatTile label={t.tabs.dna.statTalksLabel} value={st.talkPct} small="%"
                            note={teamTalk !== null ? t.tabs.dna.teamTalkNote(teamTalk, st.talkPct) : undefined} />
                        <DnaStatTile label={t.tabs.dna.statQuestionsLabel} value={st.per10.toLocaleString(intl)} small={t.tabs.dna.perTenShort}
                            note={t.tabs.dna.questionsTotal(st.questions, st.minutes)} />
                        <DnaStatTile label={t.tabs.dna.statObjectionsLabel} value={dnaResult.objections.length}
                            note={t.tabs.dna.objInCalls(analyzedTranscripts.length)} />
                    </div>
                    {stages.length > 0 && (
                        <DnaSection title={t.tabs.dna.howCallRuns} count={t.tabs.dna.nStages(stages.length)} sub={dnaResult.conversation_flow?.methodology_guess || undefined}>
                            <DnaStrand stages={stages} sources={analyzedTranscripts} />
                        </DnaSection>
                    )}
                    <DnaSection title={t.tabs.dna.objectionsHandled} count={t.tabs.dna.objInCalls(analyzedTranscripts.length)}>
                        {dnaResult.objections.length === 0 && <p className="text-sm text-[var(--color-muted)]">{t.tabs.dna.compareNone}</p>}
                        <div className="grid gap-2.5">
                            {dnaResult.objections.map((o, i) => (
                                <DnaObjectionRow key={i} said={o.objection} answer={o.expert_response_summary} evidence={o.evidence} sources={analyzedTranscripts} />
                            ))}
                        </div>
                    </DnaSection>
                    <DnaSection title={t.tabs.dna.phrasesRepeated} count={String(dnaResult.power_phrases.length)}>
                        {dnaResult.power_phrases.length === 0 && <p className="text-sm text-[var(--color-muted)]">{t.tabs.dna.compareNone}</p>}
                        <div className="grid md:grid-cols-2 gap-2.5">
                            {dnaResult.power_phrases.map((ph, i) => (
                                <DnaPhraseCard key={i} phrase={ph.phrase} why={ph.context} evidence={ph.evidence} sources={analyzedTranscripts} />
                            ))}
                        </div>
                    </DnaSection>
                </div>

                {!showDetail && (
                    <button onClick={() => setShowDetail(true)} className="text-xs font-semibold text-[var(--color-accent-deep)] hover:underline">
                        {t.tabs.dna.pickOneByOne} ↓
                    </button>
                )}
                {showDetail && (<>
                <div className="border-b border-[var(--color-border)] flex gap-1">
                    {reviewTabs.map(rt => (
                        <button key={rt.key} onClick={() => setReviewTab(rt.key)}
                            className={`px-4 py-2 text-sm border-b-2 transition-colors -mb-px flex items-center gap-1.5 ${
                                reviewTab === rt.key
                                    ? "border-[var(--color-accent)] text-[var(--color-accent)] font-medium"
                                    : "border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
                            }`}>
                            {rt.label}
                            {appliedSections.has(rt.key) && <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-good-solid)] inline-block" />}
                        </button>
                    ))}
                </div>

                {reviewTab === "phrases" && (
                    <div className="space-y-4">
                        <div className={CARD + " space-y-3"}>
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.powerPhrases(dnaResult.power_phrases.length)}</p>
                                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{t.tabs.dna.powerPhrasesSub}</p>
                                </div>
                                <SelectAllNone t={t} count={dnaResult.power_phrases.length} setSel={setSelPower} />
                            </div>
                            <div className="space-y-2">
                                {dnaResult.power_phrases.map((p, i) => (
                                    <label key={i} className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${selPower.has(i) ? "border-[var(--color-accent)] bg-[var(--color-good-bg)]" : "border-[var(--color-border)] bg-[var(--color-bg)]"}`}>
                                        <input type="checkbox" checked={selPower.has(i)}
                                            onChange={() => toggleIndex(setSelPower, i)}
                                            className="mt-0.5 accent-[var(--color-accent)]" />
                                        <div className="min-w-0">
                                            <p className="text-sm text-[var(--color-text)] font-medium">"{p.phrase}"</p>
                                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{p.context} · {p.appears_in}</p>
                                            <div className="mt-1"><EvidenceBlock evidence={p.evidence} sources={analyzedTranscripts} /></div>
                                        </div>
                                    </label>
                                ))}
                            </div>
                        </div>
                        <div className={CARD + " space-y-3"}>
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.avoidPhrases(dnaResult.phrases_to_avoid.length)}</p>
                                    <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{t.tabs.dna.avoidPhrasesSub}</p>
                                </div>
                                <SelectAllNone t={t} count={dnaResult.phrases_to_avoid.length} setSel={setSelAvoid} />
                            </div>
                            <div className="space-y-2">
                                {dnaResult.phrases_to_avoid.map((p, i) => (
                                    <label key={i} className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${selAvoid.has(i) ? "border-[var(--color-accent)] bg-[var(--color-good-bg)]" : "border-[var(--color-border)] bg-[var(--color-bg)]"}`}>
                                        <input type="checkbox" checked={selAvoid.has(i)}
                                            onChange={() => toggleIndex(setSelAvoid, i)}
                                            className="mt-0.5 accent-[var(--color-accent)]" />
                                        <div className="min-w-0">
                                            <p className="text-sm text-[var(--color-text)] font-medium">{p.pattern}</p>
                                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{p.why}</p>
                                            <p className="text-xs text-[var(--color-good)] mt-0.5">{t.tabs.dna.instead} {p.better_alternative}</p>
                                        </div>
                                    </label>
                                ))}
                            </div>
                        </div>
                        {(org.voice_profile?.required_phrases?.length || org.voice_profile?.banned_phrases?.length) && (
                            <div className="bg-[var(--color-warn-bg)] border border-[var(--color-warn-border)] rounded-lg p-3">
                                <p className="text-xs font-medium text-[var(--color-warn)] mb-1">{t.tabs.dna.existingPhrases}</p>
                                <p className="text-xs text-[var(--color-warn)]">
                                    {t.tabs.dna.existingPhrasesBody(org.voice_profile.required_phrases?.length ?? 0, org.voice_profile.banned_phrases?.length ?? 0)}
                                </p>
                            </div>
                        )}
                        <button onClick={applyPhrases} disabled={applyingPhrases || appliedSections.has("phrases") || selPower.size + selAvoid.size === 0}
                            className={BTN_PRIMARY + (appliedSections.has("phrases") ? " opacity-60" : "")}>
                            {appliedSections.has("phrases") ? t.tabs.dna.applied : applyingPhrases ? t.tabs.dna.applying : t.tabs.dna.applyPhrasesN(selPower.size + selAvoid.size)}
                        </button>
                    </div>
                )}

                {reviewTab === "objections" && (
                    <div className={CARD + " space-y-4"}>
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.objectionHandlers(dnaResult.objections.length)}</p>
                                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{t.tabs.dna.objectionHandlersSub}</p>
                            </div>
                            <SelectAllNone t={t} count={dnaResult.objections.length} setSel={setSelObjections} />
                        </div>
                        <div className="space-y-3">
                            {dnaResult.objections.map((o, i) => (
                                <label key={i} className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition-colors ${selObjections.has(i) ? "border-[var(--color-accent)] bg-[var(--color-good-bg)]" : "border-[var(--color-border)] bg-[var(--color-bg)]"}`}>
                                    <input type="checkbox" checked={selObjections.has(i)}
                                        onChange={() => toggleIndex(setSelObjections, i)}
                                        className="mt-0.5 accent-[var(--color-accent)]" />
                                    <div className="min-w-0 flex-1 space-y-2">
                                        {/* Labeled rows, same rule as the doc-extraction review
                                            list: which line is the objection, which is the
                                            technique, and which is what you say back is not
                                            answerable from font weight alone. */}
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold">{t.tabs.objections.labelObjection}</p>
                                                <p className="text-sm font-medium text-[var(--color-text)]">{o.objection}</p>
                                            </div>
                                            <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ${
                                                o.severity === "critical" ? "bg-red-100 text-red-700" :
                                                                            "bg-[var(--color-line-soft)] text-[var(--color-text-secondary)]"
                                            }`}>{t.data.severities[o.severity] ?? o.severity}</span>
                                        </div>
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold">{t.tabs.dna.labelTechnique}</p>
                                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{o.expert_response_summary}</p>
                                        </div>
                                        {o.example_quote && (
                                            <div>
                                                <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold">{t.tabs.dna.labelQuote}</p>
                                                <p className="text-xs text-[var(--color-good)] bg-[var(--color-good-bg)] rounded-lg px-3 py-2 italic mt-0.5">"{o.example_quote}"</p>
                                            </div>
                                        )}
                                        <div className="border-t border-[var(--color-border)] pt-2">
                                            <p className="text-[10px] uppercase tracking-wide text-[var(--color-muted)] font-semibold">{t.tabs.objections.labelGuidance}</p>
                                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{o.response_guidance}</p>
                                        </div>
                                        <EvidenceBlock evidence={o.evidence} sources={analyzedTranscripts} />
                                    </div>
                                </label>
                            ))}
                        </div>
                        <button onClick={applyObjections} disabled={applyingObjections || appliedSections.has("objections") || selObjections.size === 0}
                            className={BTN_PRIMARY + (appliedSections.has("objections") ? " opacity-60" : "")}>
                            {appliedSections.has("objections") ? t.tabs.dna.applied : applyingObjections ? t.tabs.dna.addingObjections : t.tabs.dna.addObjections(selObjections.size)}
                        </button>
                    </div>
                )}

                {reviewTab === "flow" && (
                    <div className={CARD + " space-y-4"}>
                        <div className="flex items-center justify-between gap-3">
                            <div>
                                <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.convFramework}</p>
                                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                                    {t.tabs.dna.detectedMethodology} <span className="font-medium text-[var(--color-text-secondary)]">{dnaResult.conversation_flow.methodology_guess}</span> {t.tabs.dna.savedAsPlaybook}
                                </p>
                            </div>
                            <SelectAllNone t={t} count={dnaResult.conversation_flow.stages.length} setSel={setSelFlow} />
                        </div>
                        <div className="space-y-3">
                            {dnaResult.conversation_flow.stages.map((s, i) => (
                                <label key={i} className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition-colors ${selFlow.has(i) ? "border-[var(--color-accent)] bg-[var(--color-good-bg)]" : "border-[var(--color-border)] bg-[var(--color-bg)]"}`}>
                                    <input type="checkbox" checked={selFlow.has(i)}
                                        onChange={() => toggleIndex(setSelFlow, i)}
                                        className="mt-1 accent-[var(--color-accent)]" />
                                    <div className="min-w-0 flex-1 space-y-2">
                                        <div className="flex items-center gap-2">
                                            <span className="w-6 h-6 rounded-full bg-[var(--color-good-bg-strong)] text-[var(--color-accent)] text-xs font-semibold flex items-center justify-center flex-shrink-0">{i + 1}</span>
                                            <p className="text-sm font-semibold text-[var(--color-text)]">{s.name}</p>
                                        </div>
                                        <p className="text-xs text-[var(--color-text-secondary)] pl-8">{s.description}</p>
                                        {s.required_items.length > 0 && (
                                            <ul className="pl-8 space-y-0.5">
                                                {s.required_items.map((item, j) => (
                                                    <li key={j} className="text-xs text-[var(--color-text-secondary)] flex items-start gap-1.5">
                                                        <span className="text-[var(--color-accent)] flex-shrink-0">·</span>{item}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                        {s.transition_signal && (
                                            <p className="text-xs text-[var(--color-good)] bg-[var(--color-good-bg)] rounded-lg px-3 py-1.5 pl-8">
                                                <span className="font-medium">{t.tabs.dna.moveOnWhen}</span> {s.transition_signal}
                                            </p>
                                        )}
                                        <div className="pl-8"><EvidenceBlock evidence={s.evidence} sources={analyzedTranscripts} /></div>
                                    </div>
                                </label>
                            ))}
                        </div>
                        <button onClick={applyFlow} disabled={applyingFlow || appliedSections.has("flow") || selFlow.size === 0}
                            className={BTN_PRIMARY + (appliedSections.has("flow") ? " opacity-60" : "")}>
                            {appliedSections.has("flow") ? t.tabs.dna.applied : applyingFlow ? t.tabs.dna.savingFlow : t.tabs.dna.addAsPlaybook}
                        </button>
                        {flowLanded && (
                            <Msg msg={flowLanded === "draft" ? t.tabs.dna.flowSavedDraft : t.tabs.dna.flowSavedActive} />
                        )}
                    </div>
                )}

                </>)}

                {/* Sources — the transcripts this analysis is built from. Honest
                    display only: label, size, expert speaker. The model returns
                    one blended result, so no per-rep breakdown is invented. */}
                {analyzedTranscripts.length > 0 && (
                    <div className={CARD + " space-y-3"}>
                        <div>
                            <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.sources}</p>
                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">{t.tabs.dna.sourcesSub}</p>
                        </div>
                        <div className="divide-y divide-[var(--color-border)]">
                            {analyzedTranscripts.map((s, i) => {
                                const words = s.text.split(/\s+/).filter(Boolean).length
                                return (
                                    <div key={i} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                                        <p className="text-sm text-[var(--color-text)] font-medium truncate">{s.rep_label || t.tabs.dna.transcriptN(i + 1)}</p>
                                        <p className="text-xs text-[var(--color-text-secondary)] whitespace-nowrap flex-shrink-0">
                                            {t.tabs.dna.nWords(words.toLocaleString(intl))} · {t.tabs.dna.sourceExpert(s.expert_speaker)}
                                        </p>
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                )}
            </div>
        )
    }

    // Step 1: Collect — the lab (D-461). Drop a file or pick a real call;
    // what can be counted shows at once; then one button reads the DNA.
    const chipsForDrop = transcripts.filter(x => x.text.trim()).map((x, i) => ({
        id: x.id,
        label: x.source || x.repLabel || t.tabs.dna.transcriptN(i + 1),
        words: countWords(x.text),
        ok: !transcriptIssue(x.text) && !!x.expertSpeaker,
    }))
    const pendingChip = chipsForDrop.find(c => !c.ok) ?? null
    const pickerCalls: PickerCall[] | null = platformCalls === null ? null : platformCalls.map(c => ({
        id: c.id,
        title: `${memberName.get(c.user_id) || t.common.rep} · ${c.session_title || t.tabs.dna.untitledCall}`,
        meta: [new Date(c.started_at).toLocaleDateString(intl, { day: "numeric", month: "short" }),
               c.duration_minutes ? `${Math.round(c.duration_minutes)} min` : null].filter(Boolean).join(" · "),
        used: usedCallIds.has(c.id),
        loading: loadingCallId === c.id,
    }))
    // Only a transcript that needs something from the manager (a speaker to
    // pick, a problem to fix) or one they opened on purpose gets the card.
    const needsCard = openId ? transcripts.find(x => x.id === openId) ?? null
        : transcripts.find(x => x.text.trim() && (transcriptIssue(x.text) || !x.expertSpeaker)) ?? null
    const expertLabel = expertName.trim() || completed.find(x => x.expertSpeaker)?.expertSpeaker || ""
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <p className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.dna.title}</p>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-1 max-w-2xl">{t.tabs.dna.sub}</p>
                </div>
                {profiles.length > 0 && (
                    <button onClick={() => setStep("list")}
                        className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] whitespace-nowrap flex-shrink-0">
                        {t.tabs.dna.allProfiles}
                    </button>
                )}
            </div>

            <DnaLab>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
                    <DnaDropZone
                        chips={chipsForDrop}
                        accept={TRANSCRIPT_TEXT_EXTENSIONS.map(x => "." + x).join(",")}
                        busy={dropBusy} error={dropError}
                        onFiles={addFiles}
                        onPaste={openPaste}
                        onOpenChip={id => setOpenId(id)}
                        onRemoveChip={id => {
                            removeTranscript(id)
                            const callId = Array.from(callEntry.entries()).find(([, e]) => e === id)?.[0]
                            if (callId) {
                                setUsedCallIds(prev => { const x = new Set(prev); x.delete(callId); return x })
                                setCallEntry(prev => { const x = new Map(prev); x.delete(callId); return x })
                            }
                        }}
                    />
                    <DnaCallPicker calls={pickerCalls} busy={loadingCallId !== null}
                        note={org.visibility !== "full_transcripts" ? t.tabs.dna.ownCallsOnly : undefined}
                        error={callError} onToggle={toggleCall} />
                </div>
                {completed.length > 0 && (
                    <DnaPreRead stats={dnaStats(completed.map(x => ({ text: x.text, expert_speaker: x.expertSpeaker })))} expert={expertLabel || t.tabs.dna.theExpert} />
                )}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t" style={{ borderColor: LAB.line }}>
                    <span className="text-[13px]" style={{ color: pendingChip ? LAB.gold : LAB.muted }}>
                        {pendingChip
                            ? t.tabs.dna.needsSpeakerHint(pendingChip.label)
                            : readyToAnalyze
                                ? t.tabs.dna.instantNote
                                : t.tabs.dna.progressWords(completedWords.toLocaleString(intl), MIN_DNA_WORDS.toLocaleString(intl))}
                    </span>
                    <div className="flex flex-wrap items-center gap-3 ml-auto">
                        <label className="text-[13px] font-semibold flex items-center gap-2" style={{ color: LAB.muted }}>
                            {t.tabs.dna.sellerLabel}
                            <input value={expertName} onChange={e => setExpertName(e.target.value)}
                                placeholder={t.tabs.dna.playbookNamePlaceholder}
                                className="bg-transparent border rounded-lg px-2.5 py-2 text-sm w-52 focus:outline-none"
                                style={{ borderColor: LAB.line, color: LAB.text }} />
                        </label>
                        <button onClick={analyze} disabled={!readyToAnalyze}
                            className="px-5 py-2.5 rounded-lg text-sm font-bold disabled:opacity-40"
                            style={{ background: LAB.cta, color: LAB.ctaInk }}>
                            {expertName.trim() ? t.tabs.dna.readDna(expertName.trim()) : t.tabs.dna.readDnaNoName}
                        </button>
                    </div>
                </div>
            </DnaLab>

            {profiles.some(p => p.expert_name === expertName.trim()) && (
                <p className="text-xs text-[var(--color-muted)]">{t.tabs.dna.replacesProfile}</p>
            )}

            {needsCard && (
                <TranscriptCard key={needsCard.id} index={transcripts.indexOf(needsCard)} entry={needsCard}
                    onChange={(field, val) => updateTranscript(needsCard.id, field, val)}
                    onRemove={() => removeTranscript(needsCard.id)}
                    onCollapse={openId === needsCard.id ? () => setOpenId(null) : undefined}
                />
            )}

            {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
    )
}

// ─── Billing Tab ──────────────────────────────────────────────────────────────

interface BillingInfo {
    org_name: string
    plan: string
    seats_purchased: number
    seats_members: number
    seats_pending: number
    has_stripe: boolean
    stripe: {
        status: string
        quantity: number
        unit_amount: number | null
        currency: string
        interval: string
        current_period_end: number
        cancel_at_period_end: boolean
    } | null
    /** D-827: set while a card pilot runs. Live-call hours used vs. allowed. */
    pilot?: { ends_at: string; capped: boolean; minutes_used: number; minutes_cap: number } | null
}

export function BillingTab({ orgId, trialEndsAt }: { orgId: string; trialEndsAt?: string | null }) {
    const { t, intl } = useLocale()
    const [info, setInfo]         = useState<BillingInfo | null>(null)
    const [loading, setLoading]   = useState(true)
    const [seatDraft, setSeatDraft] = useState<number>(0)
    const [saving, setSaving]     = useState(false)
    const [portalBusy, setPortalBusy] = useState(false)
    const [checkoutBusy, setCheckoutBusy] = useState(false)
    const [interval_, setInterval_]   = useState<"month" | "year">("year")
    const [msg, setMsg]           = useState<string | null>(null)
    const [isErr, setIsErr]       = useState(false)


    const call = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
        const { data: { session } } = await supabase.auth.getSession()
        const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/org-billing`, {
            method: "POST",
            headers: { "Authorization": `Bearer ${session?.access_token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ action, org_id: orgId, ...extra }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) {
            // Carry the server's error code so callers can branch on it (the
            // D-609 pilot_seat_cap confirm flow needs more than the message).
            const e = new Error(errStr(json.error) || res.statusText) as Error & { code?: string }
            e.code = typeof json.error?.code === "string" ? json.error.code : undefined
            throw e
        }
        return json
    }, [orgId])

    const load = useCallback(async () => {
        try {
            const data = await call("info") as BillingInfo
            setInfo(data)
            setSeatDraft(data.seats_purchased)
        } catch (e) {
            setMsg(errStr(e)); setIsErr(true)
        } finally {
            setLoading(false)
        }
    }, [call])

    useEffect(() => { load() }, [load])

    // Back from Stripe Checkout.
    //
    // This used to only print "payment received" and stop — so the page kept
    // rendering the pre-payment state (still asking for billing, gate still
    // up) under a green success line, and the only way out was a manual
    // reload. Reported as "I paid and nothing changed".
    //
    // The subscription is attached asynchronously by stripe-webhook, so poll
    // for it instead of asserting it. On success reload the whole page rather
    // than just this tab: the shell resolves entitlement independently, and
    // the activation gate has to come down too. If the webhook has not landed
    // within the window, say exactly that instead of leaving a success message
    // over a workspace that is still unpaid.
    const [confirming, setConfirming] = useState(false)
    const checkoutTrackedRef = useRef(false)
    useEffect(() => {
        const q = new URLSearchParams(window.location.search)
        if (q.get("checkout") === "canceled") { setMsg(t.tabs.billing.checkoutCanceled); setIsErr(false); return }
        if (q.get("checkout") !== "success") return
        // Once per return from Stripe, however often this effect re-runs.
        if (!checkoutTrackedRef.current) { checkoutTrackedRef.current = true; track("checkout_completed", { from: "billing" }) }

        let cancelled = false
        setConfirming(true); setMsg(t.tabs.billing.checkoutSuccess); setIsErr(false)
        ;(async () => {
            for (let attempt = 0; attempt < 8 && !cancelled; attempt++) {
                await new Promise(r => setTimeout(r, attempt === 0 ? 1500 : 2500))
                if (cancelled) return
                try {
                    const data = await call("info") as BillingInfo
                    if (data.has_stripe) {
                        window.location.replace("/settings?tab=billing")
                        return
                    }
                } catch { /* keep polling — a transient failure is not an answer */ }
            }
            if (!cancelled) {
                setConfirming(false)
                setMsg(t.tabs.billing.checkoutPending); setIsErr(true)
            }
        })()
        return () => { cancelled = true }
    }, [t, call])

    // D-609: the free pilot covers at most 5 seats (kept in sync with
    // org-billing's MAX_PILOT_SEATS). Raising a trialing workspace past it is
    // an explicit opt-in: the server answers pilot_seat_cap until the request
    // carries confirm_start_billing, and this holds the pending seat count
    // while the owner decides.
    const MAX_PILOT_SEATS = 5
    const [pilotConfirmSeats, setPilotConfirmSeats] = useState<number | null>(null)

    async function updateSeats(confirmStartBilling = false) {
        if (!info || seatDraft === info.seats_purchased) return
        setSaving(true); setMsg(null); setPilotConfirmSeats(null)
        try {
            await call("set_seats", { seats: seatDraft, ...(confirmStartBilling ? { confirm_start_billing: true } : {}) })
            setMsg(confirmStartBilling ? t.tabs.billing.pilotEnded(seatDraft)
                : seatDraft > info.seats_purchased
                    ? t.tabs.billing.seatsUpdatedUp(seatDraft)
                    : t.tabs.billing.seatsUpdatedDown(seatDraft))
            setIsErr(false)
            await load()
        } catch (e) {
            if ((e as { code?: string })?.code === "pilot_seat_cap") {
                setPilotConfirmSeats(seatDraft)
            } else {
                setMsg(errStr(e)); setIsErr(true)
            }
        } finally {
            setSaving(false)
        }
    }

    // D-827: end the pilot and start the plan today. The way out of the
    // pilot's usage cap; the webhook gives the team Pro back once it's paying.
    const [startBusy, setStartBusy] = useState(false)
    async function startPlanNow() {
        setStartBusy(true); setMsg(null)
        try {
            await call("start_now")
            setMsg(t.tabs.billing.pilotStarted); setIsErr(false)
            await load()
        } catch (e) {
            setMsg(errStr(e)); setIsErr(true)
        } finally {
            setStartBusy(false)
        }
    }

    async function openPortal() {
        setPortalBusy(true); setMsg(null)
        try {
            const { url } = await call("portal") as { url: string }
            window.open(url, "_blank", "noopener")
        } catch (e) {
            setMsg(errStr(e)); setIsErr(true)
        } finally {
            setPortalBusy(false)
        }
    }

    async function startCheckout() {
        setCheckoutBusy(true); setMsg(null)
        track("checkout_started", { from: "billing", interval: interval_ })
        try {
            const { url } = await call("checkout", { interval: interval_ }) as { url: string }
            window.location.href = url
        } catch (e) {
            setMsg(errStr(e)); setIsErr(true)
            setCheckoutBusy(false)
        }
    }

    if (loading) return <div className="text-[var(--color-text-secondary)] text-sm">{t.tabs.billing.loadingBilling}</div>
    if (!info)   return <div className="text-red-600 text-sm">{msg ?? t.tabs.billing.couldntLoad}</div>

    const used   = info.seats_members + info.seats_pending
    const total  = Math.max(info.seats_purchased, used, 1)
    const memberPct  = Math.min(100, (info.seats_members / total) * 100)
    const pendingPct = Math.min(100 - memberPct, (info.seats_pending / total) * 100)
    const perSeat = info.stripe?.unit_amount != null
        ? `${(info.stripe.unit_amount / 100).toLocaleString(intl, { style: "currency", currency: info.stripe.currency.toUpperCase() })}/seat/${info.stripe.interval}`
        : null
    const renewal = info.stripe?.current_period_end
        ? new Date(info.stripe.current_period_end * 1000).toLocaleDateString(intl, { dateStyle: "long" })
        : null

    return (
        <div className="space-y-6">
            {/* Seats */}
            <div className={CARD}>
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.billing.seats}</h3>
                        <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                            {t.tabs.billing.seatUsage(info.seats_members, info.seats_pending, info.seats_purchased)}
                        </p>
                    </div>
                    <StatusBadge label={t.tabs.billing.planBadge(info.plan)} color="indigo" />
                </div>

                <div className="mt-4 h-2.5 rounded-full bg-[var(--color-line-soft)] overflow-hidden flex">
                    <div className="bg-[var(--color-accent)] h-full" style={{ width: `${memberPct}%` }} />
                    <div className="bg-[var(--color-warn-solid)] h-full" style={{ width: `${pendingPct}%` }} />
                </div>
                {/* Three colours with no key is a puzzle, not a chart: the bar
                    was shipping green/amber/grey and expecting the sentence
                    above it to be decoded backwards into them. */}
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]">
                        <span className="w-2.5 h-2.5 rounded-sm bg-[var(--color-accent)]" aria-hidden="true" />
                        {t.tabs.billing.legendMembers(info.seats_members)}
                    </span>
                    {info.seats_pending > 0 && (
                        <span className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]">
                            <span className="w-2.5 h-2.5 rounded-sm bg-[var(--color-warn-solid)]" aria-hidden="true" />
                            {t.tabs.billing.legendPending(info.seats_pending)}
                        </span>
                    )}
                    {info.seats_purchased > used && (
                        <span className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]">
                            <span className="w-2.5 h-2.5 rounded-sm bg-[var(--color-line-soft)] border border-[var(--color-border)]" aria-hidden="true" />
                            {t.tabs.billing.legendFree(info.seats_purchased - used)}
                        </span>
                    )}
                </div>
                {used >= info.seats_purchased && (
                    <p className="text-xs text-[var(--color-warn)] mt-2">
                        {t.tabs.billing.allSeatsUsed}
                    </p>
                )}

                {info.has_stripe ? (() => {
                    // No plan has a seat maximum (D-603 removed D-192's
                    // 20-seat Teams cap). 500 is a fat-finger ceiling only,
                    // mirrored in org-billing and create-org.
                    const seatCap = 500
                    return (
                    <div className="mt-5 pt-4 border-t border-[var(--color-border)]">
                    <div className="flex flex-wrap items-end gap-3">
                        <div className="space-y-1">
                            <label className="text-xs text-[var(--color-text-secondary)] font-medium">{t.tabs.billing.seats}</label>
                            <div className="flex items-center gap-1">
                                <button className={BTN_GHOST} onClick={() => setSeatDraft(s => Math.max(info.seats_members, s - 1))} disabled={saving || seatDraft <= info.seats_members}>−</button>
                                <input
                                    type="number"
                                    value={seatDraft}
                                    min={info.seats_members}
                                    max={seatCap}
                                    onChange={e => setSeatDraft(Math.max(1, Math.min(seatCap, Number(e.target.value) || 1)))}
                                    className="w-20 text-center bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-2 py-2 text-sm text-[var(--color-text)] focus:outline-none focus:border-[var(--color-accent)]"
                                />
                                <button className={BTN_GHOST} onClick={() => setSeatDraft(s => Math.min(seatCap, s + 1))} disabled={saving || seatDraft >= seatCap}>+</button>
                            </div>
                        </div>
                        <button className={BTN_PRIMARY} onClick={() => updateSeats()} disabled={saving || seatDraft === info.seats_purchased}>
                            {saving ? t.tabs.billing.updating : seatDraft > info.seats_purchased ? t.tabs.billing.addSeats(seatDraft - info.seats_purchased) : seatDraft < info.seats_purchased ? t.tabs.billing.reduceTo(seatDraft) : t.tabs.billing.updateSeats}
                        </button>
                        {perSeat && <span className="text-xs text-[var(--color-text-secondary)] pb-2.5">{t.tabs.billing.perSeatNote(perSeat)}</span>}
                    </div>
                    {pilotConfirmSeats != null && (
                        <div className="mt-3 rounded-xl border border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] p-4">
                            <p className="text-sm text-[var(--color-warn)] font-medium">
                                {t.tabs.billing.pilotSeatCap(MAX_PILOT_SEATS, pilotConfirmSeats)}
                            </p>
                            <div className="flex flex-wrap gap-2 mt-3">
                                <button className={BTN_PRIMARY} onClick={() => updateSeats(true)} disabled={saving}>
                                    {saving ? t.tabs.billing.updating : t.tabs.billing.pilotSeatCapConfirm}
                                </button>
                                <button className={BTN_GHOST}
                                    onClick={() => { setPilotConfirmSeats(null); setSeatDraft(info.seats_purchased) }}
                                    disabled={saving}>
                                    {t.tabs.billing.pilotSeatCapCancel}
                                </button>
                            </div>
                        </div>
                    )}
                    {info.plan === "team" && (
                        <p className="text-xs text-[var(--color-text-secondary)] mt-2">
                            {t.tabs.billing.enterpriseNote}{" "}
                            <EmailLink email="hello@talkpilot.co" subject="TalkPilot Enterprise" className="font-semibold text-[var(--color-accent-deep)] hover:underline">
                                {t.tabs.billing.enterpriseCta}
                            </EmailLink>
                        </p>
                    )}
                    </div>
                    )
                })() : info.plan === "team" ? (
                    <div className="mt-5 pt-4 border-t border-[var(--color-border)]">
                        {/* Keyed on plan, not on the trial: a demo-first org
                            (D-192 #8) has neither trial nor subscription, and
                            keying on trialEndsAt sent its owner into the
                            "billed by invoice, email us" branch — a workspace
                            with literally no way to pay for itself. */}
                        {trialEndsAt ? (() => {
                            const days = Math.ceil((new Date(trialEndsAt).getTime() - Date.now()) / 86400e3)
                            return (
                                <p className="text-sm text-[var(--color-text-secondary)]">
                                    {days > 0
                                        ? <>{t.tabs.billing.trialActive1} <strong className="text-[var(--color-text)]">{t.tabs.billing.trialDaysLeft(days)}</strong>{t.tabs.billing.trialActive2}</>
                                        : <>{t.tabs.billing.trialEnded1} <strong className="text-[var(--color-text)]">{t.tabs.billing.trialEnded2}</strong> {t.tabs.billing.trialEnded3}</>}
                                </p>
                            )
                        })() : (
                            <p className="text-sm text-[var(--color-text-secondary)]">
                                {t.tabs.billing.notActiveYet}
                            </p>
                        )}
                        <div className="flex flex-wrap items-center gap-3 mt-4">
                            <div className="flex rounded-lg border border-[var(--color-border)] overflow-hidden text-xs font-medium">
                                <button onClick={() => setInterval_("month")}
                                    className={`px-3.5 py-2 transition-colors ${interval_ === "month" ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)] font-semibold" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)]"}`}>
                                    {t.tabs.billing.monthly}
                                </button>
                                <button onClick={() => setInterval_("year")}
                                    className={`px-3.5 py-2 transition-colors border-l border-[var(--color-border)] ${interval_ === "year" ? "bg-[var(--color-accent-subtle)] text-[var(--color-accent-deep)] font-semibold" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)]"}`}>
                                    {t.tabs.billing.annual}
                                </button>
                            </div>
                            <button className={BTN_PRIMARY} onClick={startCheckout} disabled={checkoutBusy || confirming}>
                                {confirming ? t.tabs.billing.confirmingPayment
                                 : checkoutBusy ? t.tabs.billing.openingCheckout
                                 : t.tabs.billing.startSubscription}
                            </button>
                            <span className="text-xs text-[var(--color-muted)]">
                                {t.tabs.billing.secureCheckout(info.seats_purchased)}
                            </span>
                        </div>
                    </div>
                ) : (
                    <div className="mt-5 pt-4 border-t border-[var(--color-border)]">
                        <p className="text-sm text-[var(--color-text-secondary)]">
                            {t.tabs.billing.invoiceBilled1}{" "}
                            <EmailLink email="alexis@talkpilot.co" subject="Seat change request" className="text-[var(--color-accent)] hover:underline">alexis@talkpilot.co</EmailLink>
                            {" "}{t.tabs.billing.invoiceBilled2}
                        </p>
                    </div>
                )}
            </div>

            {/* Subscription */}
            {info.has_stripe && info.stripe && (
                <div className={CARD}>
                    <div className="flex items-start justify-between gap-4">
                        <div>
                            <h3 className="text-sm font-semibold text-[var(--color-text)]">{t.tabs.billing.subscription}</h3>
                            <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                                {t.tabs.billing.status} <span className="capitalize">{t.data.statuses[info.stripe.status] ?? info.stripe.status}</span>
                                {renewal && <> {info.stripe.status === "trialing" ? t.tabs.billing.trialEnds(renewal) : t.tabs.billing.renews(renewal)}</>}
                                {info.stripe.cancel_at_period_end && <> · <span className="text-red-600">{t.tabs.billing.cancelsAtEnd}</span></>}
                            </p>
                        </div>
                        <button className={BTN_GHOST} onClick={openPortal} disabled={portalBusy}>
                            {portalBusy ? t.tabs.billing.opening : t.tabs.billing.manageBilling}
                        </button>
                    </div>
                    {info.pilot && info.stripe.status === "trialing" && (
                        info.pilot.capped ? (
                            <div className="mt-3 rounded-lg border border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] px-3 py-2.5 space-y-2">
                                <p className="text-xs text-[var(--color-warn)]">
                                    {t.tabs.billing.pilotCapped(Math.round(info.pilot.minutes_cap / 60))}
                                </p>
                                <button className={BTN_PRIMARY} onClick={startPlanNow} disabled={startBusy}>
                                    {startBusy ? t.tabs.billing.opening : t.tabs.billing.pilotStartNow}
                                </button>
                            </div>
                        ) : (
                            <p className="text-xs text-[var(--color-text-secondary)] mt-3">
                                {t.tabs.billing.pilotHours(
                                    Math.round(info.pilot.minutes_used / 6) / 10,
                                    Math.round(info.pilot.minutes_cap / 60),
                                )}
                            </p>
                        )
                    )}
                    <p className="text-xs text-[var(--color-muted)] mt-3">
                        {t.tabs.billing.portalNote}
                    </p>
                </div>
            )}

            {msg && <p className={`text-sm ${isErr ? "text-red-600" : "text-[var(--color-good)]"}`}>{msg}</p>}
        </div>
    )
}

// ─── Main page ────────────────────────────────────────────────────────────────

