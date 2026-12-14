/// Plain-JSON replies for the MCP route (2026-12-14).
///
/// Vercel showed ~6,700 requests in 7 days (90 users) hitting the 60 s
/// function limit on /api/mcp, while a direct call answered in well under a
/// second. mcp-handler 2.3 runs the SDK's stateless transport, which answers a
/// POST as a `text/event-stream` whenever the client's Accept allows it, and
/// serves GET / `subscriptions/listen` as long-lived SSE streams. On a
/// serverless function such a stream stays open until the platform kills it.
///
/// This module:
/// - collapses an SSE reply into one `application/json` body as soon as every
///   request id in the POST has its answer, then cancels the stream, so the
///   function returns;
/// - stops waiting a few seconds before the platform limit and answers with a
///   JSON-RPC error instead of a 504;
/// - logs one line per request (method, tool, status, ms) and a warning when a
///   method is slow, so the hanging one is visible in Vercel's logs.

export type JsonRpcId = string | number

/// Methods that only ever answer with a stream. A serverless function can't
/// hold one open, so they are refused up front with a JSON-RPC error.
const STREAM_ONLY_METHODS = new Set(["subscriptions/listen"])

/// Answer before Vercel's 60 s `maxDuration` cuts the function off.
export const DEFAULT_DEADLINE_MS = 55_000
/// A method slower than this gets a warning line even when it finishes.
export const SLOW_MS = 10_000

export interface RpcSummary {
    /// Ids of the requests (not notifications) in the POST body.
    ids: JsonRpcId[]
    /// "tools/call:get_conversation, initialize" — for logs.
    label: string
    /// True when one of the requests can only be answered with a stream.
    streamOnly: { id: JsonRpcId | null; method: string } | null
}

type RpcMessage = { jsonrpc?: string; id?: JsonRpcId | null; method?: string; params?: unknown; result?: unknown; error?: unknown }

export function summarize(body: unknown): RpcSummary {
    const messages: RpcMessage[] = Array.isArray(body) ? body : body && typeof body === "object" ? [body as RpcMessage] : []
    const ids: JsonRpcId[] = []
    const parts: string[] = []
    let streamOnly: RpcSummary["streamOnly"] = null
    for (const m of messages) {
        if (!m || typeof m !== "object" || typeof m.method !== "string") continue
        const tool = m.method === "tools/call" && m.params && typeof m.params === "object"
            ? (m.params as { name?: unknown }).name
            : undefined
        parts.push(typeof tool === "string" ? `${m.method}:${tool}` : m.method)
        const hasId = typeof m.id === "string" || typeof m.id === "number"
        if (hasId) ids.push(m.id as JsonRpcId)
        if (STREAM_ONLY_METHODS.has(m.method) && !streamOnly) {
            streamOnly = { id: hasId ? (m.id as JsonRpcId) : null, method: m.method }
        }
    }
    return { ids, label: parts.join(", ") || "(none)", streamOnly }
}

export function jsonRpcError(id: JsonRpcId | null, code: number, message: string): Response {
    return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status: 200 })
}

/// Reads an SSE body until every id in `ids` has a response, then cancels the
/// stream. Returns the responses in request order, or null on deadline / end
/// of stream with answers still missing.
export async function collectSseResponses(
    body: ReadableStream<Uint8Array>,
    ids: JsonRpcId[],
    deadlineMs: number,
): Promise<{ responses: RpcMessage[]; missing: JsonRpcId[]; timedOut: boolean }> {
    const wanted = new Map<string, RpcMessage | null>(ids.map(id => [JSON.stringify(id), null]))
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<"timeout">(resolve => {
        timer = setTimeout(() => resolve("timeout"), deadlineMs)
    })

    const remaining = () => [...wanted.values()].some(v => v === null)

    const takeEvent = (raw: string) => {
        const data = raw
            .split(/\r?\n/)
            .filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).replace(/^ /, ""))
            .join("\n")
        if (!data) return
        let parsed: unknown
        try { parsed = JSON.parse(data) } catch { return }
        for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
            if (!msg || typeof msg !== "object") continue
            const m = msg as RpcMessage
            if (m.id === undefined || m.id === null) continue // notification / progress
            if (!("result" in m) && !("error" in m)) continue // a server->client request
            const key = JSON.stringify(m.id)
            if (wanted.has(key)) wanted.set(key, m)
        }
    }

    try {
        while (remaining()) {
            const next = await Promise.race([reader.read(), deadline])
            if (next === "timeout") { timedOut = true; break }
            if (next.done) break
            buffer += decoder.decode(next.value, { stream: true })
            let cut: number
            while ((cut = buffer.search(/\r?\n\r?\n/)) !== -1) {
                const sep = buffer.slice(cut).match(/^\r?\n\r?\n/)![0].length
                takeEvent(buffer.slice(0, cut))
                buffer = buffer.slice(cut + sep)
            }
        }
        if (remaining() && buffer.trim()) takeEvent(buffer)
    } finally {
        clearTimeout(timer)
        // Close the stream either way: this is what lets the function end.
        reader.cancel().catch(() => {})
    }

    const responses: RpcMessage[] = []
    const missing: JsonRpcId[] = []
    for (const id of ids) {
        const m = wanted.get(JSON.stringify(id))
        if (m) responses.push(m)
        else missing.push(id)
    }
    return { responses, missing, timedOut }
}

/// Wraps an MCP route handler so every reply is plain JSON and closed.
export function withJsonResponses(
    handler: (req: Request) => Promise<Response>,
    opts: { deadlineMs?: number; log?: Pick<Console, "log" | "warn" | "error"> } = {},
): (req: Request) => Promise<Response> {
    const deadlineMs = opts.deadlineMs ?? DEFAULT_DEADLINE_MS
    const log = opts.log ?? console

    return async function jsonOnly(req: Request): Promise<Response> {
        const started = Date.now()

        // The standalone GET stream is optional in the MCP spec ("405 if the
        // server does not offer one"). Every client falls back to POST.
        if (req.method === "GET") {
            log.log(`[mcp] GET refused (no server stream on serverless) ua=${(req.headers.get("user-agent") ?? "").slice(0, 60)}`)
            return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST, DELETE" } })
        }
        if (req.method !== "POST") return handler(req)

        let body: unknown = undefined
        try { body = await req.clone().json() } catch { /* the SDK answers malformed JSON itself */ }
        const rpc = summarize(body)

        if (rpc.streamOnly) {
            log.warn(`[mcp] ${rpc.streamOnly.method} refused: needs a long-lived stream`)
            return jsonRpcError(rpc.streamOnly.id, -32601, `${rpc.streamOnly.method} is not supported by this server`)
        }

        // Logged while still running, so a request the platform kills at 60 s
        // still leaves its method in the logs.
        const slowTimer = setTimeout(() => {
            log.warn(`[mcp] still running after ${SLOW_MS / 1000}s: ${rpc.label}`)
        }, SLOW_MS)

        try {
            const res = await handler(req)
            const type = res.headers.get("content-type") ?? ""
            if (!type.includes("text/event-stream") || !res.body) {
                log.log(`[mcp] ${rpc.label} -> ${res.status} ${Date.now() - started}ms`)
                return res
            }
            if (rpc.ids.length === 0) {
                // Only notifications: nothing to wait for.
                res.body.cancel().catch(() => {})
                log.log(`[mcp] ${rpc.label} -> 202 (stream closed) ${Date.now() - started}ms`)
                return new Response(null, { status: 202 })
            }

            const left = Math.max(1_000, deadlineMs - (Date.now() - started))
            const { responses, missing, timedOut } = await collectSseResponses(res.body, rpc.ids, left)
            const ms = Date.now() - started

            if (missing.length > 0) {
                log.error(`[mcp] HANG ${rpc.label}: no answer for id(s) ${missing.join(",")} after ${ms}ms (${timedOut ? "deadline" : "stream ended"})`)
                const errors = missing.map(id => ({
                    jsonrpc: "2.0", id,
                    error: { code: -32603, message: timedOut ? "TalkPilot took too long to answer. Try again." : "No response from TalkPilot. Try again." },
                }))
                const all = [...responses, ...errors]
                return Response.json(Array.isArray(body) ? all : all[0], { status: 200 })
            }

            if (ms >= SLOW_MS) log.warn(`[mcp] slow ${rpc.label} -> ${res.status} ${ms}ms`)
            else log.log(`[mcp] ${rpc.label} -> ${res.status} ${ms}ms`)

            const headers = new Headers(res.headers)
            headers.set("content-type", "application/json")
            headers.delete("content-length")
            headers.delete("cache-control")
            return new Response(JSON.stringify(Array.isArray(body) ? responses : responses[0]), {
                status: res.status,
                headers,
            })
        } catch (e) {
            log.error(`[mcp] ${rpc.label} threw after ${Date.now() - started}ms:`, e)
            throw e
        } finally {
            clearTimeout(slowTimer)
        }
    }
}
