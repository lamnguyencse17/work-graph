export function hermesChildEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment = { ...source };
  for (const key of Object.keys(environment)) {
    const normalized = key.toUpperCase();
    if (
      normalized === "LOCAL_TOKEN" ||
      normalized.startsWith("WORK_GRAPH_") ||
      normalized === "HERMES_YOLO_MODE" ||
      normalized === "HERMES_ACCEPT_HOOKS"
    ) {
      delete environment[key];
    }
  }
  return environment;
}
