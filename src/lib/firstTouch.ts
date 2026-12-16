/// Where a new Teams account came from (D-1302). talkpilot.co keeps the first
/// visit (ad tags, click ids, referrer) in the `tp_ft` cookie for
/// .talkpilot.co, so this site can read it. It is saved on the account once;
/// the database keeps the first value (trigger keep_first_attribution).

import { supabase } from "@/lib/supabase"

const KEYS = [
    "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id",
    "gclid", "gbraid", "wbraid", "fbclid", "rdt_cid", "msclkid", "ttclid", "li_fat_id",
    "referrer", "landing_page", "first_seen_at",
] as const

/// Pure, so it can be tested: cookies and the page's own URL in, the source out.
export function firstTouch(cookies: string, search = "", path = "/start"): Record<string, string> {
    const raw = (name: string) => {
        const m = cookies.match(new RegExp(`(?:^|; )${name}=([^;]*)`))
        try { return m ? decodeURIComponent(m[1]) : undefined } catch { return undefined }
    }
    let first: Record<string, unknown> = {}
    try { first = JSON.parse(raw("tp_ft") ?? "{}") ?? {} } catch { /* bad cookie */ }
    const url = new URLSearchParams(search)
    // An ad can link straight here, with no visit to talkpilot.co first.
    if (!Object.keys(first).length) first = { ...Object.fromEntries(url), landing_page: path }
    const out: Record<string, string> = {}
    for (const k of KEYS) {
        const v = first[k]
        if (typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, 300)
    }
    for (const [k, name] of [["fbp", "_fbp"], ["fbc", "_fbc"]]) {
        const v = raw(name)
        if (v) out[k] = v.slice(0, 300)
    }
    return out
}

/// `first_*` for the PostHog person, the names the server uses too.
export function firstTouchProps(t: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(t).filter(([k]) => !["fbp", "fbc", "first_seen_at"].includes(k)).map(([k, v]) => [`first_${k}`, v]))
}

/// Never throws: the source must not break sign-up.
export async function saveFirstTouch(userId: string) {
    try {
        const touch = firstTouch(document.cookie, window.location.search, window.location.pathname)
        window.posthog?.setPersonProperties?.(undefined, firstTouchProps(touch))
        await supabase.from("user_profiles")
            .update({ attribution: { source: "teams_web", ...touch } })
            .eq("id", userId).is("attribution", null)
    } catch { /* never break onboarding */ }
}
