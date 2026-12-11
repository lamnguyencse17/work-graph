import type { ProviderProfile } from "@work-graph/contracts";
import { resolveToolGrant, type ToolGrant } from "../shared/tools";

/**
 * The grant a Hermes run carries, from the profile the run names.
 *
 * Hermes takes its tool groups from `--toolsets`, which the operator configures
 * on the profile; the engine cannot narrow argv per tool the way the Claude
 * adapter does with `--allowedTools`. What it can do is decide from the same
 * permissions which tools the child is told it may use and which the adapter
 * denies, so a profile that allows `Read` and denies `Bash` produces a brief
 * that says exactly that instead of one that repeats the toolset string.
 *
 * Approval policy is Hermes' own: the operator's profile decides whether a
 * command prompt is answered, and the engine has no approval path to gate on, so
 * a command tool is judged here by scope and network only.
 */
export function hermesToolGrant(
  permissions: ProviderProfile["tool_permissions"],
): ToolGrant {
  return resolveToolGrant({
    allowedTools: permissions.allowed_tools,
    deniedTools: permissions.denied_tools,
    filesystemScope: permissions.filesystem_scope,
    networkAccess: permissions.network_access,
    unattendedApprovals: true,
    // Hermes has no dialog transport here: its approval policy is the child's
    // own, so an approval-class tool can never be turned into an ask.
    dialogApprovals: false,
  });
}
