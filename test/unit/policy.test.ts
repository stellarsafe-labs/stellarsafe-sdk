import { describe, expect, it } from "vitest";
import {
  actionDelay,
  budgetWindow,
  type CheckPaymentContext,
  canApprove,
  canCancel,
  checkExecution,
  checkPayment,
  countedApprovers,
  type InitConfig,
  type KnownAction,
  LIMITS,
  type Payment,
  type ProposalState,
  requiredApprovals,
  ValidationError,
  validateAction,
  validateAssetPolicy,
  validateBudget,
  validateInitConfig,
  validatePaymentTimelock,
} from "../../src/index.js";
import {
  APPROVER,
  contractId,
  DAY,
  EXECUTOR,
  GUARDIAN,
  keypair,
  MEMBERS,
  makeBudget,
  makeConfig,
  makeInit,
  makePolicy,
  makeProposal,
  PROPOSER,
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

describe("budgetWindow", () => {
  const utc = (iso: string) => BigInt(Date.parse(iso) / 1000);
  const month = { type: "CalendarMonth" } as const;
  const quarter = { type: "CalendarQuarter" } as const;

  it("matches the contract's own month vectors", () => {
    // From contracts/treasury/src/test/policy_math.rs.
    expect(budgetWindow(month, 1_793_491_199n).id).toBe(BigInt(2026 * 12 + 9));
    expect(budgetWindow(month, 1_793_491_200n).id).toBe(BigInt(2026 * 12 + 10));
    const dec = budgetWindow(month, 1_798_761_599n).id;
    expect(budgetWindow(month, 1_798_761_600n).id).toBe(dec + 1n);
  });

  it.each([
    [1_767_225_600n, 0],
    [1_775_001_600n, 1],
    [1_782_864_000n, 2],
    [1_790_812_800n, 3],
  ])("matches the contract's own quarter vector %s", (start, q) => {
    const window = budgetWindow(quarter, start);
    expect(window.id).toBe(BigInt(2026 * 4 + q));
    expect(window.start).toBe(start);
    expect(budgetWindow(quarter, start - 1n)).toMatchObject({ id: window.id - 1n, end: start });
  });

  it("gives calendar bounds in UTC, across leap years and year ends", () => {
    expect(budgetWindow(month, utc("2028-02-29T23:59:59Z"))).toMatchObject({
      start: utc("2028-02-01T00:00:00Z"),
      end: utc("2028-03-01T00:00:00Z"),
    });
    expect(budgetWindow(quarter, utc("2026-12-31T12:00:00Z"))).toMatchObject({
      start: utc("2026-10-01T00:00:00Z"),
      end: utc("2027-01-01T00:00:00Z"),
    });
  });

  it("aligns fixed periods to the Unix epoch", () => {
    const day = { type: "Fixed", seconds: DAY } as const;
    expect(budgetWindow(day, 3n * DAY - 1n)).toEqual({ id: 2n, start: 2n * DAY, end: 3n * DAY });
    expect(budgetWindow(day, 3n * DAY).id).toBe(3n);
  });

  it("rejects periods and times it cannot evaluate", () => {
    expect(() => budgetWindow({ type: "Unknown", name: "Decade" }, 1n)).toThrow(/Decade/);
    expect(() => budgetWindow({ type: "Fixed", seconds: 0n }, 1n)).toThrow(ValidationError);
    expect(() => budgetWindow(month, 10n ** 18n)).toThrow(/out of range/);
  });
});

const payment: Payment = { token: USDC, to: RECIPIENT, amount: 1_000n, department: 1 };

describe("actionDelay", () => {
  const config = makeConfig({ governanceDelay: 90n });
  const timelock = { delayFrom: 1_000n, delay: 60n };

  it("delays large payments and all governance", () => {
    const pay = (amount: bigint) => ({ type: "Payment", ...payment, amount }) as const;
    expect(actionDelay(pay(999n), config, timelock)).toBeUndefined();
    expect(actionDelay(pay(1_000n), config, timelock)).toBe(60n);
    expect(actionDelay(pay(1_000n), config)).toBeUndefined();
    expect(actionDelay({ type: "Unpause" }, config, timelock)).toBe(90n);
    expect(actionDelay({ type: "Unknown", name: "Teleport" }, config)).toBe(90n);
  });
});

describe("checkPayment", () => {
  const ctx: CheckPaymentContext = {
    config: makeConfig(),
    policy: makePolicy(),
    budget: makeBudget(),
    recipientAllowed: true,
    treasuryId: contractId(10),
    ttl: 3_600n,
  };
  const codes = (p: Partial<Payment>, c: Partial<CheckPaymentContext> = {}) =>
    checkPayment({ ...payment, ...p }, { ...ctx, ...c }).map((v) => v.code);

  it("passes a compliant payment, up to exactly the budget left", () => {
    expect(codes({})).toEqual([]);
    expect(codes({ amount: 6_000_000_000n })).toEqual([]);
  });

  it.each<[string, Partial<Payment>, Partial<CheckPaymentContext>]>([
    ["InvalidAmount", { amount: 0n }, {}],
    ["InvalidRecipient", { to: contractId(10) }, {}],
    ["AssetNotAllowed", {}, { policy: undefined }],
    ["AmountExceedsCap", {}, { policy: makePolicy({ maxAmount: 999n }) }],
    ["RecipientNotAllowed", {}, { recipientAllowed: false }],
    ["BudgetNotFound", {}, { budget: undefined }],
    ["BudgetExceeded", { amount: 6_000_000_001n }, {}],
    ["Paused", {}, { config: makeConfig({ paused: true }) }],
    ["InvalidTtl", {}, { ttl: 0n }],
    ["InvalidTtl", {}, { ttl: 7n * DAY + 1n }],
    ["InvalidTtl", {}, { ttl: 60n, timelock: { delayFrom: 1_000n, delay: 60n } }],
  ])("reports %s (%#)", (code, p, c) => {
    expect(codes(p, c)).toEqual([code]);
  });

  it("reports every problem at once", () => {
    expect(codes({}, { policy: undefined, budget: undefined })).toEqual([
      "AssetNotAllowed",
      "BudgetNotFound",
    ]);
  });

  it("ignores the allowlist while it is off", () => {
    const config = makeConfig({ allowlistEnabled: false });
    expect(codes({}, { config, recipientAllowed: false })).toEqual([]);
  });
});

describe("who can act on a proposal", () => {
  const [approver, executor] = [APPROVER.publicKey(), EXECUTOR.publicKey()];
  const [proposer, guardian] = [PROPOSER.publicKey(), GUARDIAN.publicKey()];
  const state = (overrides: Partial<ProposalState> = {}): ProposalState => ({
    status: "Pending",
    approvals: 1,
    required: 1,
    readyAt: undefined,
    blockedBy: undefined,
    ...overrides,
  });
  const approvedBy = (...approvals: [string, number][]) =>
    makeProposal({ approvals: approvals.map(([a, epoch]) => ({ approver: a, epoch })) });

  it("counts approvals of the current epoch by current approvers", () => {
    // The executor approved before the rules changed, the approver after.
    const p = approvedBy([executor, 1], [approver, 2]);
    expect(countedApprovers(p, state(), MEMBERS)).toEqual([approver]);
    // Nobody approved since the last change.
    expect(countedApprovers(p, state({ approvals: 0 }), MEMBERS)).toEqual([]);
    // No longer an approver.
    const q = approvedBy([proposer, 2], [approver, 2]);
    expect(countedApprovers(q, state(), MEMBERS)).toEqual([approver]);
  });

  it("canApprove needs the role, an open proposal and no approval that counts", () => {
    const p = approvedBy([approver, 2]);
    expect(canApprove(p, state(), MEMBERS, executor)).toBe(true);
    expect(canApprove(p, state(), MEMBERS, approver)).toBe(false);
    expect(canApprove(p, state(), MEMBERS, proposer)).toBe(false);
    expect(canApprove(p, state(), MEMBERS, RECIPIENT)).toBe(false);
    expect(canApprove(p, state({ status: "Expired" }), MEMBERS, executor)).toBe(false);
    // An approval that stopped counting can be renewed.
    expect(canApprove(p, state({ approvals: 0 }), MEMBERS, approver)).toBe(true);
  });

  it("canCancel lets guardians veto anything but changes to a guardian", () => {
    const can = (action: KnownAction, who: string) =>
      canCancel(makeProposal({ action }), MEMBERS, who);
    expect(can({ type: "Unpause" }, proposer)).toBe(true);
    expect(can({ type: "Unpause" }, guardian)).toBe(true);
    expect(can({ type: "Unpause" }, approver)).toBe(false);
    expect(can({ type: "RemoveMember", member: approver }, guardian)).toBe(true);
    expect(can({ type: "RemoveMember", member: guardian }, guardian)).toBe(false);
    expect(can({ type: "UpdateMember", member: guardian, roles: 1 }, guardian)).toBe(false);
    expect(can({ type: "RemoveMember", member: guardian }, proposer)).toBe(true);
    expect(canCancel(makeProposal({ status: "Executed" }), MEMBERS, proposer)).toBe(false);
  });

  it("checkExecution covers the role, the independent executor and the state", () => {
    const p = approvedBy([executor, 2]);
    const check = (who: string, independentExecutor: boolean, s = state()) =>
      checkExecution(p, who, { state: s, members: MEMBERS, independentExecutor })?.code;
    expect(check(executor, false)).toBeUndefined();
    expect(check(approver, false)).toBe("Unauthorized");
    expect(check(executor, true)).toBe("ExecutorApproved");
    // Their approval no longer counts, so the rule does not apply.
    const blockedBy = { code: 305, name: "InsufficientApprovals", message: "" } as const;
    expect(check(executor, true, state({ approvals: 0, blockedBy }))).toBe("InsufficientApprovals");
    const closed = { code: 301, name: "ProposalNotPending", message: "" } as const;
    expect(check(executor, true, state({ status: "Executed", blockedBy: closed }))).toBe(
      "ProposalNotPending",
    );
  });

  describe("checkExecution with a payment balance", () => {
    const proposal = makeProposal({ action: { type: "Payment", ...payment } });
    const context = { state: state(), members: MEMBERS, independentExecutor: false };

    it("accepts the exact payment amount", () => {
      expect(
        checkExecution(proposal, executor, { ...context, balance: payment.amount }),
      ).toBeUndefined();
    });

    it.each([0n, payment.amount - 1n])("reports the shortfall for a balance of %s", (balance) => {
      expect(checkExecution(proposal, executor, { ...context, balance })).toMatchObject({
        code: "InsufficientBalance",
        shortfall: payment.amount - balance,
      });
    });

    it("skips the check when the balance is missing or unreadable", () => {
      expect(checkExecution(proposal, executor, context)).toBeUndefined();
      expect(
        checkExecution(proposal, executor, { ...context, balance: undefined }),
      ).toBeUndefined();
    });

    it("ignores the balance for governance actions", () => {
      const governance = makeProposal({ action: { type: "Unpause" } });
      expect(checkExecution(governance, executor, { ...context, balance: 0n })).toBeUndefined();
    });

    it("reports a treasury error before a balance shortfall", () => {
      const blockedBy = { code: 406, name: "Paused", message: "Payments are paused." } as const;
      const ctx = { ...context, state: state({ blockedBy }), balance: 0n };
      expect(checkExecution(proposal, executor, ctx)).toEqual({
        code: blockedBy.name,
        message: blockedBy.message,
      });
    });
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
