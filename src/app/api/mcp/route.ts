import { createMcpHandler, withMcpAuth } from "mcp-handler"
import { registerTalkPilotTools } from "@/lib/mcp/tools"
import { verifyToken, hipaaRefusalResponse } from "@/lib/mcp/auth"
import { withJsonResponses } from "@/lib/mcp/jsonResponse"

/// TalkPilot MCP server (D-538): the connector people add to Claude or
/// ChatGPT. URL: https://teams.talkpilot.co/api/mcp. OAuth via Supabase Auth's
/// OAuth 2.1 server; consent screen at /oauth/consent.

export const maxDuration = 60

const handler = createMcpHandler(
    server => registerTalkPilotTools(server),
    {
        serverInfo: { name: "TalkPilot", version: "1.8.0" },
        // No `subscriptions/listen` streams: a serverless function can't hold
        // one, and each open one ran to the 60 s limit (2026-12-14).
        maxSubscriptions: 0,
        instructions:
            "TalkPilot records and coaches the user's live conversations (sales calls, meetings, interviews). " +
            "Use these tools to read their past conversations (summaries, Deep Dive analysis, transcripts), " +
            "prepare for upcoming calls, manage follow-up action items, see coaching progress, and update what the live coach knows. " +
            "TalkPilot Teams managers can also review their reps' scored calls, and admins can edit playbooks, objections and the knowledge base. " +
            "In transcripts, \"You\" is the user and \"Them\" is the other side. Answer in the user's language. " +
            "If the user asks you to set up their TalkPilot workspace or their profile, call get_setup_status and get_my_context first. " +
            "Before asking the user anything, use everything you already know about them and their company: your memory of them and past chats, " +
            "the project's files and instructions, files in the chat, their other connected tools (drive, email, CRM, calendar, notes) and read_website. " +
            "Draft every part from that, then show a plan that marks each part as found (say where), guessed, or missing. Ask only about the guessed and missing parts, " +
            "in one message, numbered, each with your suggested answer so the user can just confirm. Never ask what you already know. " +
            "Save with the TalkPilot tools only after they agree. A playbook is live for the whole workspace as soon as create_playbook saves it, so reps can use it on their next call; show each one to the user before you save it. " +
            "When you finish saving, end with what you saved and what is left. If get_setup_status lists old draft playbooks, offer to turn on the ones the team uses with activate_playbook " +
            "(call it first without confirm to show what would change, and again with confirm: true only after the user says yes) and to archive the rest with archive_items. " +
            "To aim a playbook at one team or person, the admin opens the Playbook page (https://teams.talkpilot.co/playbook). " +
            "Always ask before activate_playbook, deactivate_playbook, exclude_call or include_call, because they change what the whole team sees and how calls are scored. " +
            "list_team_calls with status \"all\" also returns calls that were not scored, with the reason; use updated_since and next_cursor to read only what changed. " +
            "get_setup_status lists every playbook, objection and document with its id, plus warnings; point out old or wrong items in the plan and, if the user agrees, " +
            "replace them (add_knowledge with the same title, create_playbook with replace_draft) or take them out of use with archive_items. " +
            "Add the user's files with add_documents, sending their full text. " +
            "Ask which calls should get a score and what a good call looks like for the team, and save it with set_scoring; a team whose calls are not sales (a clinic front desk, support) wants all calls scored. " +
            "Give every live playbook its \"what success looks like\" with set_playbook_success (or success_criteria in create_playbook): the overall score is graded against it. " +
            "Set the team's message templates (CRM note, follow-up email, Slack recap, tasks) with get_templates and save_templates, best from a real example the team already sends. If a tool named in get_setup_status's tools_for_setup is missing from your tool list, " +
            "tell the user to disconnect and reconnect the TalkPilot connector instead of working around it.",
    },
)

const authed = withMcpAuth(handler, verifyToken, {
    required: true,
    resourceMetadataPath: "/.well-known/oauth-protected-resource/api/mcp",
})

/// Every reply is plain JSON and the response is closed (2026-12-14): SSE
/// replies left open ran to the 60 s limit ~6,700 times in a week. Also logs
/// each method's time, and which one hangs.
const jsonOnly = withJsonResponses(authed)

/// HIPAA orgs (D-1141) get a readable 403 before mcp-handler sees the request.
async function entry(req: Request): Promise<Response> {
    const refusal = await hipaaRefusalResponse(req)
    if (refusal) return refusal
    return jsonOnly(req)
}

export { entry as GET, entry as POST, entry as DELETE }
