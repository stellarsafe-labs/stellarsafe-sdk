import { describe, expect, it } from "vitest";
import { ALL_ROLES, hasRole, ROLE_BITS, roleNames, toRoleMask } from "../../src/index.js";

describe("roles", () => {
  it("uses the contract's bits", () => {
    // From contracts/treasury/src/types.rs; the wasm spec does not include constants.
    expect(ROLE_BITS).toEqual({ Proposer: 1, Approver: 2, Executor: 4, Guardian: 8 });
    expect(toRoleMask(["Proposer", "Approver", "Executor", "Guardian"])).toBe(ALL_ROLES);
  });

  it("converts between names and masks", () => {
    expect(toRoleMask(["Executor", "Proposer", "Proposer"])).toBe(5);
    expect(toRoleMask(5)).toBe(5);
    expect(roleNames(5)).toEqual(["Proposer", "Executor"]);
    expect(roleNames(0)).toEqual([]);
    expect(roleNames(16 + 8)).toEqual(["Guardian"]);
    expect(hasRole(5, "Executor")).toBe(true);
    expect(hasRole(5, "Approver")).toBe(false);
  });

  it.each([[[]], [0], [16], [1.5], [["Admin"]], [["toString"]]])("rejects %j", (roles) => {
    expect(() => toRoleMask(roles as never, "members[0].roles")).toThrow(/^members\[0\]\.roles/);
  });
});
