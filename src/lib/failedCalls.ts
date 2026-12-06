import { supabase, type Scorecard } from "@/lib/supabase"

/// D-1169: why a call ended `failed` (grading gave up). The grader writes the
/// error to `org_audit_log` (action `scorecard.failed`), which only owners and
/// admins can read. Managers get no row back, so their reason stays "unknown"
/// and they see the generic copy.
///
/// - `no_transcript`: the app saved the call with no words in it. Re-grading
///   cannot help, so the Command Center offers no Retry for it.
/// - `error`: anything else. Retry re-runs grading.
/// - `unknown`: the viewer cannot read the audit log.
export type FailedReason = "no_transcript" | "error" | "unknown"

export async function loadFailedReasons(cards: Pick<Scorecard, "id" | "status">[]): Promise<Record<string, FailedReason>> {
    const ids = cards.filter(c => c.status === "failed").map(c => c.id)
    if (ids.length === 0) return {}
    const { data } = await supabase.from("org_audit_log")
        .select("target, meta, created_at")
        .eq("action", "scorecard.failed").in("target", ids)
        .order("created_at", { ascending: false })
    const out: Record<string, FailedReason> = {}
    for (const id of ids) out[id] = "unknown"
    const seen = new Set<string>()
    for (const row of (data ?? []) as { target: string; meta: { error?: string } | null }[]) {
        if (seen.has(row.target)) continue  // newest first: keep the latest attempt
        seen.add(row.target)
        out[row.target] = /empty or missing transcript/i.test(row.meta?.error ?? "") ? "no_transcript" : "error"
    }
    return out
}

/// Retry goes through the same RPC as "Count it again": `set_scorecard_excluded`
/// with p_excluded = false re-sends a `failed` row to score-session
/// (D-1053/D-1055), with the attempt count reset and an audit row.
export async function retryScoring(scorecardId: string): Promise<boolean> {
    const { error } = await supabase.rpc("set_scorecard_excluded", {
        p_scorecard: scorecardId, p_excluded: false, p_reason: null,
    })
    return !error
}
