/**
 * The child keeps the operator's own Claude Code authentication: an installed
 * CLI may resolve credentials through managed settings or a helper, and a
 * non-interactive run must inherit the environment that holds its endpoint.
 * Work Graph removes only its own secrets and never reads, copies, or invents a
 * provider credential.
 */
export function claudeChildEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment = { ...source };
  for (const key of Object.keys(environment)) {
    const normalized = key.toUpperCase();
    if (normalized === "LOCAL_TOKEN" || normalized.startsWith("WORK_GRAPH_")) {
      delete environment[key];
    }
  }
  return environment;
}
