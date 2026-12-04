import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import type { AuthInfo } from "@modelcontextprotocol/server"

/// TalkPilot MCP (D-538) — auth for the remote connector.
///
/// Claude / ChatGPT get their token from the Supabase OAuth 2.1 server (the
/// consent screen is /oauth/consent on this app). That token IS the user's
/// Supabase JWT, so every query below runs as the user under RLS — the
/// connector can never see more than the user already sees in the apps or the
/// Command Center. There is no service-role key anywhere in this path.

export const SUPABASE_URL  = process.env.NEXT_PUBLIC_SUPABASE_URL!
export const SUPABASE_ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

/// The issuer Supabase's OAuth server advertises (RFC 8414 metadata lives at
/// `<origin>/.well-known/oauth-authorization-server/auth/v1`).
export const AUTH_ISSUER = `${SUPABASE_URL}/auth/v1`

/// `clientId` marks the request as coming from the MCP connector. The
/// database stamps `meta.via = "mcp"` (and the client id) on any audit row
/// written during it, including rows a security-definer RPC writes itself,
/// such as `set_scorecard_excluded` (A7/A8).
export function supabaseAs(token: string, clientId?: string): SupabaseClient {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    if (clientId) {
        headers["x-talkpilot-via"] = "mcp"
        headers["x-talkpilot-client"] = clientId.slice(0, 100)
    }
    return createClient(SUPABASE_URL, SUPABASE_ANON, {
        global: { headers },
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
}

function jwtClaims(token: string): Record<string, unknown> {
    try {
        const part = token.split(".")[1]
        return JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    } catch {
        return {}
    }
}

/// HIPAA mode (D-1141): call content for a HIPAA org lives in the AWS vault,
/// and HIPAA v1 is core only, so the Claude / ChatGPT connector is off for
/// those orgs. This server runs on Vercel, which has no BAA. The text is what
/// Claude or ChatGPT shows the person; it says why and what to use instead.
/// The request carries no locale, so it is English and es-419 together, and
/// the AI client answers in the person's language anyway.
export const HIPAA_REFUSAL_MESSAGE =
    "Your TalkPilot workspace uses HIPAA mode, so the Claude and ChatGPT connector is off. " +
    "The connector would send your call transcripts and summaries to Claude or ChatGPT, " +
    "and they are not covered by your HIPAA agreement (BAA) with TalkPilot. " +
    "Your calls are safe and still open in the TalkPilot app and at https://teams.talkpilot.co. / " +
    "Tu espacio de TalkPilot usa el modo HIPAA, así que el conector de Claude y ChatGPT está apagado. " +
    "El conector enviaría las transcripciones y los resúmenes de tus llamadas a Claude o ChatGPT, " +
    "y ellos no están cubiertos por tu acuerdo HIPAA (BAA) con TalkPilot. " +
    "Tus llamadas están seguras y se siguen abriendo en la app de TalkPilot y en https://teams.talkpilot.co."
const UNAVAILABLE_MESSAGE =
    "TalkPilot couldn't check if your workspace uses HIPAA mode, so it stopped here to keep patient data safe. " +
    "Try again in a minute. / " +
    "TalkPilot no pudo revisar si tu espacio usa el modo HIPAA, así que se detuvo aquí para proteger los datos de los pacientes. " +
    "Inténtalo de nuevo en un minuto."

/// Thrown when the user is fine but must not use the connector.
export class HipaaOrgRefusal extends Error {
    constructor() { super("hipaa_org") }
}

/// `true` when the user's workspace is in HIPAA mode. Reads `get_org_context`
/// as the user, so it needs no service key. Fails closed: if the answer can't
/// be read, the caller must refuse.
async function orgIsHipaa(sb: SupabaseClient): Promise<boolean> {
    const { data, error } = await sb.rpc("get_org_context")
    if (error) throw new Error("org_context_unavailable")
    return !!(data && typeof data === "object" && (data as { hipaa?: unknown }).hipaa === true)
}

type Checked =
    | { ok: true; info: AuthInfo }
    | { ok: false; reason: "invalid" | "hipaa" | "unavailable" }

/// One check per request, shared by `hipaaRefusalResponse` (which runs first
/// and can answer with a readable 403) and `verifyToken` (which mcp-handler
/// calls and which only knows how to say "invalid token").
const checks = new WeakMap<Request, Promise<Checked>>()

function check(req: Request, bearer?: string): Promise<Checked> {
    const cached = checks.get(req)
    if (cached) return cached
    const p = (async (): Promise<Checked> => {
        if (!bearer) return { ok: false, reason: "invalid" }
        const sb = supabaseAs(bearer)
        const { data, error } = await sb.auth.getUser(bearer)
        if (error || !data.user) return { ok: false, reason: "invalid" }
        try {
            if (await orgIsHipaa(sb)) return { ok: false, reason: "hipaa" }
        } catch {
            return { ok: false, reason: "unavailable" }
        }
        const claims = jwtClaims(bearer)
        return {
            ok: true,
            info: {
                token: bearer,
                clientId: typeof claims.client_id === "string" ? claims.client_id : "talkpilot",
                scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
                expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
                extra: { userId: data.user.id, email: data.user.email ?? null },
            },
        }
    })()
    checks.set(req, p)
    return p
}

function bearerOf(req: Request): string | undefined {
    const [type, token] = (req.headers.get("Authorization") ?? "").split(" ")
    return type?.toLowerCase() === "bearer" && token ? token : undefined
}

/// Runs before mcp-handler. A signed-in member of a HIPAA org gets a 403 with
/// a message the AI client can show, instead of the bare 401 that would send
/// it into a sign-in loop. If the HIPAA answer can't be read, 503 (fail
/// closed). Returns null when the request should go on.
export async function hipaaRefusalResponse(req: Request): Promise<Response | null> {
    const bearer = bearerOf(req)
    if (!bearer) return null
    const r = await check(req, bearer)
    if (r.ok || r.reason === "invalid") return null
    const hipaa = r.reason === "hipaa"
    return new Response(JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
            code: -32001,
            message: hipaa ? HIPAA_REFUSAL_MESSAGE : UNAVAILABLE_MESSAGE,
            data: { reason: hipaa ? "hipaa_org" : "org_context_unavailable" },
        },
    }), {
        status: hipaa ? 403 : 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    })
}

/// Verifies the bearer with Supabase Auth (a real round-trip, so a revoked
/// grant or a signed-out session stops working immediately, not at expiry),
/// and refuses members of HIPAA orgs (D-1141). The route answers those with
/// `hipaaRefusalResponse` first; this refusal is the backstop, so no tool can
/// ever run for them even if that check is skipped.
export async function verifyToken(req: Request, bearer?: string): Promise<AuthInfo | undefined> {
    const r = await check(req, bearer)
    if (r.ok) return r.info
    if (r.reason === "invalid") return undefined
    throw new HipaaOrgRefusal()
}
