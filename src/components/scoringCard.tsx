"use client"

/// Settings › Scoring (D-1155). Which calls get a score, and what a good call
/// looks like. Stored in `organizations.settings.scoring` and read by
/// score-session when a call ends:
///   scope: "sales" (absent = this, today's behaviour) | "all" | "custom"
///   call_types: used when scope = "custom"
///   playbook_ids: custom: also score calls run on these playbooks
///   skip_without_playbook: in every scope, calls with no playbook are skipped
///   success_criteria: the workspace default the overall score is graded against
/// Each playbook can carry its own success criteria (org_playbooks.success_criteria),
/// which wins over this text for calls on that playbook.
///
/// Owners and admins edit; everyone else reads. The organizations RLS only
/// lets owners and admins write, so the disabled state matches the server.
/// The save re-reads `settings` first and merges, so it never drops keys
/// other cards wrote (vertical, onboarding_profile, integrations...).

import { useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import { useT } from "@/i18n/LocaleProvider"
import { writeAudit } from "@/lib/orgWrites"
import { userError } from "@/lib/userError"

type Scope = "sales" | "all" | "custom"
const CALL_TYPES = ["sales", "service", "internal", "practice", "other"] as const
const MAX_TEXT = 2000

export interface ScoringSettings {
    scope?: Scope
    call_types?: string[]
    playbook_ids?: string[]
    skip_without_playbook?: boolean
    success_criteria?: string
}

const CARD = "bg-[var(--color-surface)] rounded-xl border border-[var(--color-border)] p-5 shadow-sm"
const INPUT = "w-full bg-[var(--color-bg)] border border-[var(--color-border)] rounded-lg px-3 py-2 text-sm text-[var(--color-text)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-accent)] transition-colors resize-none disabled:opacity-60"
const BTN_PRIMARY = "px-4 py-2 bg-[var(--btn-bg)] hover:bg-[var(--btn-hover)] disabled:opacity-40 text-[var(--btn-ink)] text-sm font-medium rounded-lg transition-colors"
const OPTION = "flex items-center gap-2.5 text-[13px] text-[var(--color-text)] rounded-lg border border-[var(--color-line-soft)] px-3 py-2.5 cursor-pointer hover:border-[var(--color-muted)] transition-colors"

export function ScoringCard({ orgId, settings, onSaved }: {
    orgId: string
    settings: Record<string, unknown> | undefined
    onSaved: () => void
}) {
    const t = useT()
    const c = t.tabs.settings.scoring
    const saved = (settings?.scoring ?? {}) as ScoringSettings

    const [scope, setScope] = useState<Scope>(saved.scope === "all" || saved.scope === "custom" ? saved.scope : "sales")
    const [callTypes, setCallTypes] = useState<Set<string>>(new Set(saved.call_types ?? ["sales"]))
    const [playbookIds, setPlaybookIds] = useState<Set<string>>(new Set(saved.playbook_ids ?? []))
    const [skipNoPlaybook, setSkipNoPlaybook] = useState(saved.skip_without_playbook === true)
    const [success, setSuccess] = useState(saved.success_criteria ?? "")
    const [playbooks, setPlaybooks] = useState<{ id: string; name: string }[]>([])
    const [canEdit, setCanEdit] = useState(false)
    const [saving, setSaving] = useState(false)
    const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null)

    useEffect(() => {
        let cancelled = false
        ;(async () => {
            const [{ data: pbs }, { data: { user } }] = await Promise.all([
                supabase.from("org_playbooks").select("id, name").eq("org_id", orgId).eq("status", "active").order("name"),
                supabase.auth.getUser(),
            ])
            if (cancelled) return
            setPlaybooks((pbs ?? []) as { id: string; name: string }[])
            if (!user) return
            const { data: m } = await supabase.from("org_members").select("role")
                .eq("org_id", orgId).eq("user_id", user.id).eq("status", "active").maybeSingle()
            if (!cancelled) setCanEdit(["owner", "admin"].includes((m?.role as string | undefined) ?? ""))
        })()
        return () => { cancelled = true }
    }, [orgId])

    function toggle(set: Set<string>, setter: (s: Set<string>) => void, key: string) {
        const next = new Set(set)
        if (next.has(key)) next.delete(key); else next.add(key)
        setter(next)
    }

    async function save() {
        if (scope === "custom" && callTypes.size === 0 && playbookIds.size === 0) {
            setMsg({ text: c.customEmpty, err: true }); return
        }
        setSaving(true); setMsg(null)
        const scoring: ScoringSettings = {
            scope,
            call_types: CALL_TYPES.filter(k => callTypes.has(k)),
            // Only playbooks that still exist and are live; an archived one
            // left in the list would score nothing and confuse the next read.
            playbook_ids: [...playbookIds].filter(id => playbooks.some(p => p.id === id)),
            skip_without_playbook: skipNoPlaybook,
            success_criteria: success.trim().slice(0, MAX_TEXT),
        }
        // Merge into the freshest copy so another card's keys are never lost.
        const { data: row, error: readErr } = await supabase.from("organizations").select("settings").eq("id", orgId).single()
        if (readErr) { setSaving(false); setMsg({ text: userError(readErr.message, t), err: true }); return }
        const current = (row?.settings ?? {}) as Record<string, unknown>
        const { error } = await supabase.from("organizations")
            .update({ settings: { ...current, scoring } }).eq("id", orgId)
        setSaving(false)
        if (error) { setMsg({ text: userError(error.message, t), err: true }); return }
        await writeAudit(supabase, orgId, "settings.scoring_updated", null, {
            from: (current.scoring as ScoringSettings | undefined)?.scope ?? "sales",
            to: scope,
            call_types: scope === "custom" ? scoring.call_types : [],
            playbooks: scope === "custom" ? (scoring.playbook_ids ?? []).length : 0,
            skip_without_playbook: skipNoPlaybook,
            success_criteria_set: !!scoring.success_criteria,
        })
        setMsg({ text: c.saved(t.calls.includeAgain), err: false })
        onSaved()
    }

    const disabled = !canEdit || saving

    return (
        <div className={CARD + " space-y-4"}>
            <div>
                <h3 className="font-display text-[15px] font-bold text-[var(--color-text)]">{c.title}</h3>
                <p className="text-xs text-[var(--color-text-secondary)] mt-0.5 leading-relaxed">{c.sub}</p>
            </div>

            {!canEdit && (
                <p className="text-xs text-[var(--color-text-secondary)] bg-[var(--color-accent-subtle)] border border-[var(--color-accent-light)] rounded-lg px-3 py-2">
                    {c.readOnly}
                </p>
            )}

            <fieldset className="space-y-2" disabled={disabled}>
                <legend className="text-xs text-[var(--color-text-secondary)] font-medium mb-1.5">{c.whichCalls}</legend>
                {([["sales", c.scopeSales], ["all", c.scopeAll], ["custom", c.scopeCustom]] as [Scope, string][]).map(([key, label]) => (
                    <label key={key} className={OPTION}>
                        <input type="radio" name="scoring-scope" value={key} checked={scope === key}
                            onChange={() => setScope(key)} className="accent-[var(--color-accent)] w-4 h-4" />
                        {label}
                    </label>
                ))}
            </fieldset>

            {scope === "custom" && (
                <div className="space-y-4 pl-3 border-l-2 border-[var(--color-accent-light)]">
                    <fieldset className="space-y-2" disabled={disabled}>
                        <legend className="text-xs text-[var(--color-text-secondary)] font-medium mb-1.5">{c.callTypesLabel}</legend>
                        <div className="grid gap-2 sm:grid-cols-2">
                            {CALL_TYPES.map(k => (
                                <label key={k} className={OPTION}>
                                    <input type="checkbox" checked={callTypes.has(k)}
                                        onChange={() => toggle(callTypes, setCallTypes, k)}
                                        className="accent-[var(--color-accent)] w-4 h-4" />
                                    {c.callTypes[k]}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <fieldset className="space-y-2" disabled={disabled}>
                        <legend className="text-xs text-[var(--color-text-secondary)] font-medium mb-1.5">{c.playbooksLabel}</legend>
                        {playbooks.length === 0 ? (
                            <p className="text-xs text-[var(--color-muted)]">{c.noLivePlaybooks}</p>
                        ) : (
                            <div className="grid gap-2 sm:grid-cols-2">
                                {playbooks.map(p => (
                                    <label key={p.id} className={OPTION}>
                                        <input type="checkbox" checked={playbookIds.has(p.id)}
                                            onChange={() => toggle(playbookIds, setPlaybookIds, p.id)}
                                            className="accent-[var(--color-accent)] w-4 h-4" />
                                        <span className="truncate">{p.name}</span>
                                    </label>
                                ))}
                            </div>
                        )}
                    </fieldset>
                </div>
            )}

            <div className="space-y-1">
                <label className={OPTION + (disabled ? " opacity-60 cursor-default" : "")}>
                    <input type="checkbox" checked={skipNoPlaybook} disabled={disabled}
                        onChange={e => setSkipNoPlaybook(e.target.checked)}
                        className="accent-[var(--color-accent)] w-4 h-4" />
                    {c.skipNoPlaybook}
                </label>
                <p className="text-xs text-[var(--color-text-secondary)] px-1">{c.skipNoPlaybookHint}</p>
            </div>

            <div className="space-y-1">
                <label htmlFor="scoring-success" className="text-xs text-[var(--color-text-secondary)] font-medium">{c.successLabel}</label>
                <textarea id="scoring-success" className={INPUT} rows={3} maxLength={MAX_TEXT} disabled={disabled}
                    placeholder={c.successPlaceholder} value={success} onChange={e => setSuccess(e.target.value)} />
                <p className="text-xs text-[var(--color-text-secondary)]">{c.successHint}</p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
                <button className={BTN_PRIMARY} onClick={save} disabled={disabled}>
                    {saving ? t.common.saving : c.save}
                </button>
                {msg && <span className={`text-xs ${msg.err ? "text-red-600" : "text-emerald-600"}`}>{msg.text}</span>}
            </div>
        </div>
    )
}
