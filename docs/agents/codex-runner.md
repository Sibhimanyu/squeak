# Codex in the session host

How Codex's app-server behaves where it differs from Claude's SDK. `src/native/codex-runner.ts` maps Squeak onto it;
`src/adapters/codex-app-server.ts` is the JSON-RPC client.

## Reading the protocol

The installed Codex is the source of truth, not memory:

```bash
codex app-server generate-json-schema --out /tmp/codex-schema   # every request, response and notification
# then e.g. definitions.AskForApproval in codex_app_server_protocol.v2.schemas.json
```

Behaviour the schema doesn't state (error texts, `_meta` keys) is in the binary: `strings ~/.local/bin/codex | grep -i <word>`.
What a turn actually ran with is in its rollout, `~/.codex/sessions/YYYY/MM/DD/rollout-*-<threadId>.jsonl`: each
`turn_context` line carries `approval_policy` and `sandbox_policy`.

## Differences that have caused bugs

- **The approval policy is fixed when a turn starts.** `turn/start` carries it; switching a chat's mode mid-turn reaches
  Codex only on the next turn. The host answers for the person meanwhile (`SessionHost.autoAllow`, Codex chats only).
- **Plain `never` rejects every MCP tool call that needs approval** ("MCP tool call requires approval, but approval
  policy is never"), so connector writes (GitHub) fail. Skip approvals sends `SKIP_APPROVALS`, a `granular` policy that
  asks only for MCP elicitations. The runner accepts the ones Codex tags as its own tool-call approval
  (`codex_approval_kind` is `mcp_tool_call` in the request's `_meta`); real MCP forms are not auto-accepted.
- **Items can land after `turn/completed`.** A background command finishing late sends `item/completed` with no turn
  open. Codex never starts a turn without `turn/started`, so the runner records it as a `system/note`; fed as an agent row
  it would open a self-started turn nothing ends (the chat shows Working for good).
- **A role's tool kinds are not enforced on Codex** (spec 22.8). Claude's PreToolUse hook sees every tool in every mode;
  Codex only asks for approval of file changes and commands, and not at all under Skip approvals (`SKIP_APPROVALS`), so a
  decline there would limit a Duck sometimes and not others. A Codex Duck started with a role gets the role's model, effort
  and instructions and has the role recorded, but its tools are not limited. Say so rather than assume Claude's behaviour.
- **Ducklings never exceed their Duck (21.13, Claude only).** `subagentDenial` (`src/native/agent-tools.ts`) denies a
  subagent's `AskUserQuestion`, `start_chat`, `hand_off`, `Agent` and `Task` ("ask your Duck instead"), in `canUseTool`
  (context `agentID`) and in the PreToolUse hook (`agent_id`, every mode). Codex has no subagents, so it has nothing to bound.
- **`on-request` + `workspace-write` is Codex's Auto preset** (edits without asking), so ask-first is `untrusted`.
- **The `/` list is the host's.** `GET /native/sessions/<id>/commands`: Squeak built-ins only for a Codex chat (no Claude skills). `/compact` (typed or from Compact) runs `thread/compact/start` in place of a turn and queues while busy; the RPC takes only the thread id, so instructions are ignored.
