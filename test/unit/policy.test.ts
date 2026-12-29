import { describe, expect, it } from "vitest";
import {
  type InitConfig,
  type KnownAction,
  LIMITS,
  requiredApprovals,
  ValidationError,
  validateAction,
  validateAssetPolicy,
  validateBudget,
  validateInitConfig,
  validatePaymentTimelock,
} from "../../src/index.js";
import {
  contractId,
  DAY,
  keypair,
  makeInit,
  makePolicy,
  RECIPIENT,
  USDC,
} from "../helpers/fixtures.js";

const tiers = (...list: [bigint, number][]) =>
  list.map(([minAmount, approvals]) => ({ minAmount, approvals }));

describe("requiredApprovals", () => {
  const policy = makePolicy({ tiers: tiers([0n, 1], [5_000n, 2], [50_000n, 3]) });

  it.each([
    [1n, 1],
    [4_999n, 1],
    [5_000n, 2],
    [49_999n, 2],
    [50_000n, 3],
    [10n ** 20n, 3],
  ])("amount %s needs %i", (amount, n) => {
    expect(requiredApprovals(policy, amount)).toBe(n);
  });
});

describe("validateAssetPolicy", () => {
  it("accepts equal approvals in consecutive tiers and a tier at the cap", () => {
    const policy = { maxAmount: 10n, tiers: tiers([0n, 1], [5n, 1], [10n, 2]) };
    expect(() => validateAssetPolicy(policy)).not.toThrow();
  });

  it.each([
    ["no cap", { maxAmount: 0n }, /maxAmount/],
    ["no tiers", { tiers: [] }, /1 to 8 tiers/],
    [
      "nine tiers",
      { tiers: tiers(...Array.from({ length: 9 }, (_, i): [bigint, number] => [BigInt(i), 1])) },
      /1 to 8 tiers/,
    ],
    ["first tier above 0", { tiers: tiers([1n, 1]) }, /tiers\[0\]\.minAmount must be 0/],
    ["zero approvals", { tiers: tiers([0n, 0]) }, /at least 1/],
    ["unsorted tiers", { tiers: tiers([0n, 1], [9n, 2], [5n, 3]) }, /tiers\[2\]\.minAmount/],
    ["repeated tier", { tiers: tiers([0n, 1], [0n, 2]) }, /tiers\[1\]\.minAmount/],
    ["fewer approvals for more", { tiers: tiers([0n, 2], [5n, 1]) }, /tiers\[1\]\.approvals/],
    ["tier above the cap", { maxAmount: 4n, tiers: tiers([0n, 1], [5n, 1]) }, /maxAmount/],
  ])("rejects %s", (_name, overrides, message) => {
    expect(() => validateAssetPolicy(makePolicy(overrides))).toThrow(ValidationError);
    expect(() => validateAssetPolicy(makePolicy(overrides))).toThrow(message);
  });
});

describe("validateBudget", () => {
  const fixed = (seconds: bigint) => ({ limit: 1n, period: { type: "Fixed" as const, seconds } });

  it("checks the limit and the bounds of fixed periods", () => {
    expect(() => validateBudget({ limit: 1n, period: { type: "CalendarQuarter" } })).not.toThrow();
    expect(() => validateBudget(fixed(3_600n))).not.toThrow();
    expect(() => validateBudget(fixed(366n * DAY))).not.toThrow();
    expect(() => validateBudget(fixed(3_599n))).toThrow(/period\.seconds/);
    expect(() => validateBudget(fixed(366n * DAY + 1n))).toThrow(/period\.seconds/);
    expect(() => validateBudget({ limit: 0n, period: { type: "CalendarMonth" } })).toThrow(/limit/);
  });
});

describe("validatePaymentTimelock", () => {
  it("needs a positive amount and 1 second to 30 days", () => {
    expect(() => validatePaymentTimelock({ delayFrom: 1n, delay: 30n * DAY })).not.toThrow();
    expect(() => validatePaymentTimelock({ delayFrom: 0n, delay: 1n })).toThrow(/delayFrom/);
    expect(() => validatePaymentTimelock({ delayFrom: 1n, delay: 0n })).toThrow(/delay/);
    expect(() => validatePaymentTimelock({ delayFrom: 1n, delay: 30n * DAY + 1n })).toThrow(
      /delay/,
    );
  });
});

describe("validateAction", () => {
  it.each<[KnownAction, boolean]>([
    [{ type: "Payment", token: USDC, to: RECIPIENT, amount: 0n, department: 1 }, false],
    [{ type: "Payment", token: USDC, to: RECIPIENT, amount: 1n, department: 1 }, true],
    [{ type: "SetGovernanceThreshold", threshold: 0 }, false],
    [{ type: "SetGovernanceThreshold", threshold: 1 }, true],
    [{ type: "SetMaxProposalTtl", seconds: 3_599n }, false],
    [{ type: "SetMaxProposalTtl", seconds: 90n * DAY }, true],
    [{ type: "SetGovernanceDelay", seconds: 0n }, true],
    [{ type: "SetGovernanceDelay", seconds: 30n * DAY + 1n }, false],
    [{ type: "SetAssetPolicy", token: USDC, policy: makePolicy({ tiers: [] }) }, false],
    [
      {
        type: "SetBudget",
        department: 1,
        token: USDC,
        budget: { limit: 0n, period: { type: "CalendarMonth" } },
      },
      false,
    ],
    [{ type: "SetPaymentTimelock", token: USDC, timelock: { delayFrom: 0n, delay: 1n } }, false],
    [{ type: "Unpause" }, true],
  ])("case %#", (action, valid) => {
    if (valid) expect(() => validateAction(action)).not.toThrow();
    else expect(() => validateAction(action)).toThrow(ValidationError);
  });
});

describe("validateInitConfig", () => {
  const budget = makeInit().budgets[0] as InitConfig["budgets"][number];
  const asset = (i: number, count: number) => ({
    token: contractId(i),
    policy: makePolicy({
      tiers: tiers(...Array.from({ length: count }, (_, t): [bigint, number] => [BigInt(t), 1])),
    }),
  });

  it("accepts a valid config", () => {
    expect(() => validateInitConfig(makeInit())).not.toThrow();
  });

  it.each<[string, Partial<InitConfig>, RegExp]>([
    ["no members", { members: [] }, /members/],
    [
      "51 members",
      {
        members: Array.from({ length: 51 }, (_, i) => ({
          address: keypair(i + 1).publicKey(),
          roles: 7,
        })),
      },
      /members/,
    ],
    ["no executor", { members: [{ address: RECIPIENT, roles: 3 }] }, /at least one Executor/],
    ["unreachable governance threshold", { governanceThreshold: 3 }, /governanceThreshold/],
    ["zero governance threshold", { governanceThreshold: 0 }, /governanceThreshold/],
    ["delay as long as the ttl", { governanceDelay: 7n * DAY }, /shorter than maxProposalTtl/],
    ["ttl below an hour", { maxProposalTtl: 3_599n }, /maxProposalTtl/],
    [
      "unreachable tier",
      { assetPolicies: [{ token: USDC, policy: makePolicy({ tiers: tiers([0n, 3]) }) }] },
      /only 2 approvers/,
    ],
    ["bad budget", { budgets: [{ ...budget, budget: { ...budget.budget, limit: 0n } }] }, /limit/],
    ["21 budgets", { budgets: Array(21).fill(budget) }, /budgets/],
    ["21 recipients", { allowlist: Array(21).fill(RECIPIENT) }, /allowlist/],
    ["21 assets", { assetPolicies: Array.from({ length: 21 }, (_, i) => asset(i, 1)) }, /assetPol/],
    [
      "61 tiers",
      { assetPolicies: [...Array.from({ length: 7 }, (_, i) => asset(i, 8)), asset(9, 5)] },
      /tiers over all/,
    ],
  ])("rejects %s", (_name, overrides, message) => {
    expect(() => validateInitConfig(makeInit(overrides))).toThrow(ValidationError);
    expect(() => validateInitConfig(makeInit(overrides))).toThrow(message);
  });

  it("exposes the contract's limits", () => {
    expect(Object.isFrozen(LIMITS)).toBe(true);
    expect(LIMITS.proposalRetention).toBe(30n * DAY);
  });
});
