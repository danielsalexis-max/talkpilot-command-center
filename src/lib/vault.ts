"use client"

/// HIPAA vault reads (D-1141). For a HIPAA org, call content (transcript,
/// summary, Deep Dive, scorecard detail) lives in the AWS vault, never in
/// Supabase. The Supabase rows are stubs: `plus_conversations.stored_in_vault`
/// is true and `session_scorecards` keeps only the numbers.
///
/// **Browser only.** These calls go straight from the manager's browser to the
/// vault with the manager's own Supabase session JWT. No server route, server
/// component or server action may import this file or fetch the vault: Vercel
/// has no BAA and must never see this content. The guard below throws if this
/// module ever runs on the server.
///
/// Before any content arrives, `enterPhiSafeMode()` turns off PostHog and
/// keeps Hotjar from loading, so no recording captures what is on screen.

import { supabase, type Scorecard } from "@/lib/supabase"
import { enterPhiSafeMode } from "@/lib/teamsAnalytics"

/// Public by design: the vault's Function URL. Set NEXT_PUBLIC_VAULT_URL in
/// Vercel to the `VaultUrl` output of `cdk deploy`.
export const VAULT_URL = (process.env.NEXT_PUBLIC_VAULT_URL ?? "").replace(/\/+$/, "")

/// The scorer in the vault stamps this on the numeric scorecard it writes back
/// to Supabase (vault/src/handlers/scorer.ts MODEL_VERSION).
const VAULT_MODEL_PREFIX = "vault"

/// Whether a scorecard's content lives in the vault. The model stamp is enough
/// on its own, and needs no read of `plus_conversations` (which a manager below
/// full-transcript visibility can't read). `storedInVault` is the stub flag
/// when the caller already has it.
export function isVaultScorecard(card: Pick<Scorecard, "model_version" | "session_source">, storedInVault?: boolean | null): boolean {
    if (card.session_source !== "plus_conversations") return false
    if (storedInVault === true) return true
    return (card.model_version ?? "").startsWith(VAULT_MODEL_PREFIX)
}

/// What the vault keeps per conversation. Mirrors the client field names
/// (vault/src/store.ts CONTENT_FIELDS). Every field is optional: the apps save
/// in pieces.
export interface VaultConversation {
    id: string
    ownerId: string
    title?: string | null
    takeaway?: string | null
    /// Deep Dive. A string (markdown) or a JSON object, depending on the app.
    analysis?: unknown
    transcript?: unknown
    start_time?: string | null
    end_time?: string | null
}

/// The vault scorer's output (vault/src/handlers/scorer.ts `record_score`).
export interface VaultScorecard {
    overall_score?: number | null
    adherence_score?: number | null
    objection_score?: number | null
    highlights?: string[]
    growth_areas?: string[]
    stages?: { stage: string; done: boolean; note: string }[]
    /// Not written by the v1 scorer; read if a later version adds them.
    claims?: { claim: string; verdict?: string; note?: string }[]
    model_version?: string
}

export type VaultResult<T> =
    | { ok: true; data: T }
    | { ok: false; error: "not_configured" | "signed_out" | "forbidden" | "hidden" | "not_found" | "failed" }

async function vaultGet<T>(path: string): Promise<VaultResult<T>> {
    if (typeof window === "undefined") {
        // Never on Vercel's servers. This is a bug, not a user error.
        throw new Error("vault reads are browser-only (D-1141)")
    }
    if (!VAULT_URL) return { ok: false, error: "not_configured" }
    enterPhiSafeMode()
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return { ok: false, error: "signed_out" }
    try {
        const res = await fetch(`${VAULT_URL}${path}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${session.access_token}` },
            cache: "no-store",
            credentials: "omit",
            referrerPolicy: "no-referrer",
        })
        if (res.status === 401 || res.status === 403) {
            // The vault's own visibility check (transcript_hidden) says the
            // same as the page's: this workspace hides transcripts.
            const body = await res.json().catch(() => null) as { error?: string } | null
            return { ok: false, error: body?.error === "transcript_hidden" ? "hidden" : "forbidden" }
        }
        if (res.status === 404) return { ok: false, error: "not_found" }
        if (!res.ok) return { ok: false, error: "failed" }
        return { ok: true, data: await res.json() as T }
    } catch {
        return { ok: false, error: "failed" }
    }
}

/// `GET /conversations/:id`: owner, or an owner/admin/manager of the org.
export async function fetchVaultConversation(conversationId: string): Promise<VaultResult<VaultConversation>> {
    const r = await vaultGet<{ conversation?: VaultConversation }>(`/conversations/${encodeURIComponent(conversationId)}`)
    if (!r.ok) return r
    if (!r.data.conversation) return { ok: false, error: "not_found" }
    return { ok: true, data: r.data.conversation }
}

/// `GET /scorecards/:id`. The id is the CONVERSATION id
/// (`session_scorecards.session_id`), not the scorecard row id. `null` data
/// means the call has not been scored in the vault yet.
export async function fetchVaultScorecard(conversationId: string): Promise<VaultResult<VaultScorecard | null>> {
    const r = await vaultGet<{ scorecard?: VaultScorecard | null }>(`/scorecards/${encodeURIComponent(conversationId)}`)
    if (!r.ok) return r
    return { ok: true, data: r.data.scorecard ?? null }
}

/// The vault keeps the transcript the way the app sent it: an array of turns,
/// `{ entries: [...] }`, a JSON string of either, or plain text. Turns use
/// `speaker` or `role`, and `text` or `content` (the same shapes the vault
/// scorer's `toTurns` accepts). The scorecard page's TranscriptView reads a
/// JSON array of `{ speaker: "self" | other, text, timestamp }` or plain text,
/// so normalize to that.
export function vaultTranscriptText(transcript: unknown): string | null {
    if (transcript == null) return null
    let raw: unknown = transcript
    if (typeof raw === "string") {
        const trimmed = raw.trim()
        if (!trimmed) return null
        if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return raw as string
        try { raw = JSON.parse(trimmed) } catch { return raw as string }
    }
    const arr = Array.isArray(raw) ? raw : (raw as { entries?: unknown })?.entries
    if (!Array.isArray(arr)) return null
    const turns: { speaker: string; text: string; timestamp?: unknown }[] = []
    for (const e of arr as Record<string, unknown>[]) {
        const text = String(e?.text ?? e?.content ?? "").trim()
        if (!text) continue
        const who = String(e?.speaker ?? e?.role ?? "").toLowerCase()
        const self = who === "self" || who === "me" || who === "user" || who === "rep"
        turns.push({ speaker: self ? "self" : "other", text, timestamp: e?.timestamp ?? e?.ts ?? undefined })
    }
    return turns.length ? JSON.stringify(turns) : null
}

/// Deep Dive as display text. Apps store it as markdown, or as JSON with the
/// prose under a few known keys; anything else is shown as formatted JSON
/// rather than dropped.
export function vaultAnalysisText(analysis: unknown): string | null {
    if (analysis == null) return null
    if (typeof analysis === "string") return analysis.trim() || null
    if (typeof analysis === "object") {
        const o = analysis as Record<string, unknown>
        for (const k of ["markdown", "text", "summary", "content"]) {
            if (typeof o[k] === "string" && (o[k] as string).trim()) return o[k] as string
        }
        try { return JSON.stringify(analysis, null, 2) } catch { return null }
    }
    return String(analysis)
}
