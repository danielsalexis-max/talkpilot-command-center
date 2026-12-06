import { createBrowserClient } from "@supabase/ssr"
import { clientDict } from "@/i18n"

const supabaseUrl  = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

// Browser singleton — all dashboard reads go through RLS (user JWT, no service role)
export const supabase = createBrowserClient(supabaseUrl, supabaseAnon)

// ── Ask (Haiku via claude-proxy) ─────────────────────────────────────────────
// The context passed here is always data the manager can already see on the
// page (RLS-gated), so sending it to Haiku exposes nothing new.
export type ChatTurn = { role: "user" | "assistant"; content: string }

/** Low-level: the caller supplies the full system prompt (persona + context). */
export async function askClaude(
    system: string,
    question: string,
    history: ChatTurn[] = [],
): Promise<string> {
    // The persona/context prompts stay English (they're grounded in English
    // column names and coaching vocabulary); only the reply language follows
    // the manager's chosen locale.
    const t = clientDict()
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(`${supabaseUrl}/functions/v1/claude-proxy`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${session?.access_token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            model: "claude-haiku-4-5-20251001",
            max_tokens: 800,
            system: `${system}\n\n${t.askPanel.answerLanguage}`,
            messages: [...history, { role: "user", content: question }],
        }),
    })
    if (!res.ok) throw new Error(t.askPanel.assistantError(res.status))
    const data = await res.json()
    return data?.content?.[0]?.text?.trim() || t.askPanel.noAnswer
}

export function askAboutTranscript(transcriptText: string, question: string, history: ChatTurn[] = []) {
    const system =
        "You are a sharp sales-coaching analyst answering a manager's questions about ONE call transcript. " +
        "Answer only from the transcript below — if the answer isn't in it, say so plainly. Be concise and specific, " +
        "quote short snippets when helpful, and don't invent details.\n\nTRANSCRIPT:\n" + transcriptText
    return askClaude(system, question, history)
}

// ── Scorecard types ──────────────────────────────────────────────────────────

export interface Scorecard {
    id: string
    org_id: string
    user_id: string
    session_source: "plus_conversations" | "sessions"
    session_id: string
    playbook_id: string | null
    started_at: string | null
    duration_minutes: number | null
    talk_ratio: number | null
    overall_score: number | null
    adherence_score: number | null
    objection_score: number | null
    accuracy_score: number | null
    adherence: Record<string, StageResult>
    highlights: Highlight[]
    growth_areas: string[]
    guardrail_breaches: GuardrailBreach[]
    model_version: string | null
    status: "pending" | "scored" | "failed" | "too_short" | "not_scored"
    // D-917 triage: what kind of call this was, and the sales stage it heard.
    call_type: string | null
    detected_stage: string | null
    created_at: string
    scored_at: string | null
    // Out of every average, still visible (D-324). `too_short` is the sentinel
    // the automatic floor writes; anything else is a manager's own words.
    excluded_at: string | null
    excluded_by: string | null
    exclusion_reason: string | null
    session_title: string | null
    // D-1155: the success criteria the overall score was graded against, and
    // where they came from. Null on calls scored before grader v5.
    success_criteria?: string | null
    success_criteria_source?: "playbook" | "workspace" | "default" | null
    // joined
    user_email?: string
    user_name?: string
}

/// A4 audio health (D-1060..D-1062): `plus_conversations.audio_channels`, written
/// by the apps when the call is saved. `system` fields are null on phones. The
/// column may be missing or null; readers must treat both as "unknown".
export interface AudioChannels {
    v: number
    mic: boolean | null
    system: boolean | null
    mic_lost_seconds: number | null
    system_lost_seconds: number | null
    held_seconds: number | null
    live_seconds: number | null
}

export interface StageResult {
    completed: boolean
    evidence: string
    missed: string[]
    // D-917: this stage didn't belong in this conversation; not counted.
    not_applicable?: boolean
}

export interface Highlight {
    ts: string
    label: string
    kind: "best" | "worst" | "flag"
}

export interface GuardrailBreach {
    rule: string
    severity: "normal" | "critical"
    transcript_quote: string
    transcript_ts: string
}

export interface ScorecardObjection {
    id: string
    objection_text: string
    response_excerpt: string
    grade: "excellent" | "adequate" | "off_script" | "missed"
    grade_rationale: string
    transcript_ts: string
    matched_objection_id: string | null
}

export interface ScorecardClaim {
    id: string
    claim: string
    verdict: "verified" | "unverifiable" | "contradicts"
    kb_reference: string | null
    kb_excerpt: string | null
    transcript_ts: string | null
}

export interface OrgMember {
    user_id: string
    role: "owner" | "admin" | "manager" | "member"
    joined_at: string
    user_email?: string
    user_name?: string
    team_name?: string
}

export interface TeamStats {
    user_id: string
    user_name?: string
    user_email?: string
    team_name?: string
    session_count: number
    avg_overall: number | null
    avg_adherence: number | null
    avg_objection: number | null
    avg_accuracy: number | null
}
