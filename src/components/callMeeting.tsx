"use client"

import { useT } from "@/i18n/LocaleProvider"

/// A6 / REQ-05 (D-1048, shown since D-1184): the calendar event a call
/// matched, as the apps saved it on `plus_conversations`.
export interface MeetingInfo {
    url: string | null
    platform: string | null
    attendees: { name: string; email: string }[]
}

const PLATFORM_NAMES: Record<string, string> = {
    zoom: "Zoom",
    google_meet: "Google Meet",
    teams: "Microsoft Teams",
    webex: "Webex",
}

/// Null when the row holds nothing worth showing. Only http(s) links are
/// kept: the URL comes from a calendar invite, not from us.
export function parseMeeting(row: {
    meeting_url?: string | null
    meeting_platform?: string | null
    attendee_names?: string[] | null
    attendee_emails?: string[] | null
}): MeetingInfo | null {
    const raw = (row.meeting_url ?? "").trim()
    const url = /^https?:\/\//i.test(raw) ? raw : null
    const emails = row.attendee_emails ?? []
    const names = row.attendee_names ?? []
    const attendees = emails
        .map((email, i) => ({ email: (email ?? "").trim(), name: (names[i] ?? "").trim() }))
        .filter(a => a.email || a.name)
    if (!url && attendees.length === 0) return null
    return { url, platform: row.meeting_platform ?? null, attendees }
}

export function MeetingLine({ meeting }: { meeting: MeetingInfo }) {
    const t = useT()
    const platform = (meeting.platform && PLATFORM_NAMES[meeting.platform]) || null
    return (
        <div className="mt-2 space-y-1 text-xs text-[var(--color-text-secondary)]">
            {meeting.url && (
                <p>
                    <span className="text-[var(--color-muted)]">{t.scorecard.meetingLabel}: </span>
                    <a href={meeting.url} target="_blank" rel="noopener noreferrer"
                        className="text-[var(--color-accent-deep)] hover:underline break-all">
                        {platform ? t.scorecard.meetingOpenOn(platform) : t.scorecard.meetingOpen}
                    </a>
                </p>
            )}
            {meeting.attendees.length > 0 && (
                <p>
                    <span className="text-[var(--color-muted)]">{t.scorecard.attendeesLabel(meeting.attendees.length)}: </span>
                    {meeting.attendees.map((a, i) => (
                        <span key={i}>
                            {i > 0 && ", "}
                            {a.name ? <span title={a.email || undefined}>{a.name}</span> : a.email}
                        </span>
                    ))}
                </p>
            )}
        </div>
    )
}
