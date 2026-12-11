import { describe, expect, it } from "vitest";
import { hermesToolGrant } from "../../src/providers/hermes/grant";

const permissions = (overrides: Record<string, unknown> = {}) => ({
  allowed_tools: ["Read", "Write", "Bash", "WebFetch"],
  denied_tools: [] as string[],
  filesystem_scope: "workspace" as const,
  network_access: true,
  ...overrides,
});

describe("hermesToolGrant", () => {
  it("denies what the profile denies, and says so", () => {
    const grant = hermesToolGrant(
      permissions({ denied_tools: ["Bash"] }) as never,
    );

    expect(grant.granted).not.toContain("Bash");
    expect(grant.denied).toContain("Bash");
    expect(grant.withheld).toEqual([
      expect.objectContaining({
        tool: "Bash",
        reason: "the profile denies this tool",
      }),
    ]);
  });

  it("withholds writes from a read-only profile", () => {
    const grant = hermesToolGrant(
      permissions({ filesystem_scope: "read_only" }) as never,
    );

    expect(grant.granted).toContain("Read");
    expect(grant.granted).not.toContain("Write");
    expect(grant.denied).toContain("Write");
  });

  it("withholds the network tools when the profile grants no network", () => {
    const grant = hermesToolGrant(
      permissions({ network_access: false }) as never,
    );

    expect(grant.granted).not.toContain("WebFetch");
    expect(grant.withheld).toEqual([
      expect.objectContaining({
        tool: "WebFetch",
        reason: "the profile grants no network access",
      }),
    ]);
  });

  it("keeps a command tool the profile allows", () => {
    // Hermes answers its own approval prompts from the operator's profile, so the
    // engine gates a command tool on scope and network, not on an approval path
    // it does not have.
    const grant = hermesToolGrant(permissions() as never);

    expect(grant.granted).toContain("Bash");
    expect(grant.withheld).toEqual([]);
  });
});
