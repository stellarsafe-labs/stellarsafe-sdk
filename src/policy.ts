/**
 * Pure, offline evaluation of StellarSafe policies.
 *
 * These helpers mirror the contract's rules so applications can explain
 * *why* a call would fail before spending fees on it. They are advisory:
 * **the contract is the only authority**. Always simulate before submitting —
 * the SDK does this automatically for every write.
 *
 * @module
 */
import { CONTRACT_ERROR_DESCRIPTIONS, type ContractErrorName, ValidationError } from "./errors.js";
import { hasRole, type RoleName, toRoleMask } from "./roles.js";
import type {
  Action,
  Address,
  AssetPolicy,
  Budget,
  BudgetStatus,
  Config,
  InitConfig,
  KnownAction,
  Member,
  Payment,
  PaymentTimelock,
  Period,
  Proposal,
  ProposalState,
} from "./types.js";
import { assertI128, assertU32, assertU64 } from "./validation.js";

const HOUR = 3_600n;
const DAY = 24n * HOUR;

/** Limits enforced by the contract. Durations are in seconds. */
export const LIMITS = Object.freeze({
  maxMembers: 50,
  maxAssets: 20,
  maxTiersPerAsset: 8,
  /** Largest page for `listProposals` and largest batch for `prune`. */
  maxPage: 50,
  minProposalTtl: HOUR,
  maxProposalTtl: 90n * DAY,
  maxGovernanceDelay: 30n * DAY,
  maxPaymentDelay: 30n * DAY,
  minFixedPeriod: HOUR,
  maxFixedPeriod: 366n * DAY,
  /** How long a closed proposal must be kept before it can be pruned. */
  proposalRetention: 30n * DAY,
  /** Extra limits at deployment. Governance can add more later. */
  maxInitTiers: 60,
  maxInitBudgets: 20,
  maxInitAllowlist: 20,
});

/** Approvals a payment of `amount` needs: those of the highest tier it reaches. */
export function requiredApprovals(policy: AssetPolicy, amount: bigint): number {
  let required = 0;
  for (const tier of policy.tiers) {
    if (amount < tier.minAmount) break;
    required = tier.approvals;
  }
  return required;
}

/** An accounting window: `start` inclusive, `end` exclusive, in Unix seconds. */
export interface BudgetWindow {
  /** Matches `BudgetStatus.window` and the `payment_executed` event. */
  readonly id: bigint;
  readonly start: bigint;
  readonly end: bigint;
}

/**
 * The accounting window of `period` that contains `timestamp` (Unix seconds).
 * Spending starts again at zero in each window. All windows are UTC.
 */
export function budgetWindow(period: Period, timestamp: bigint): BudgetWindow {
  assertU64(timestamp, "timestamp");
  switch (period.type) {
    case "Fixed": {
      if (period.seconds <= 0n) throw new ValidationError("period.seconds must be positive");
      const id = timestamp / period.seconds;
      return { id, start: id * period.seconds, end: (id + 1n) * period.seconds };
    }
    case "CalendarMonth":
      return calendarWindow(timestamp, 1);
    case "CalendarQuarter":
      return calendarWindow(timestamp, 3);
    default:
      throw new ValidationError(`Unknown period "${period.name}"; this SDK may be out of date`);
  }
}

/** Windows of `months` months, numbered from year 0. */
function calendarWindow(timestamp: bigint, months: 1 | 3): BudgetWindow {
  const date = new Date(Number(timestamp) * 1000);
  const year = date.getUTCFullYear();
  if (Number.isNaN(year)) throw new ValidationError(`timestamp ${timestamp} is out of range`);
  const index = Math.floor(date.getUTCMonth() / months);
  const startOf = (i: number) => BigInt(Date.UTC(year, i * months) / 1000);
  return {
    id: BigInt(year * (12 / months) + index),
    start: startOf(index),
    end: startOf(index + 1),
  };
}

/**
 * Seconds `action` must wait once it has its approvals: the governance delay,
 * or the token's payment timelock for a large payment. `undefined` means it
 * can execute at once. A proposal's `ttl` must be longer than this.
 *
 * @param timelock - the payment token's timelock, from `getPaymentTimelock`.
 */
export function actionDelay(
  action: Action,
  config: Config,
  timelock?: PaymentTimelock,
): bigint | undefined {
  if (action.type !== "Payment") return config.governanceDelay;
  return timelock && action.amount >= timelock.delayFrom ? timelock.delay : undefined;
}

/** A rule a call would break, named after the contract error it would trigger. */
export interface PolicyViolation {
  readonly code: ContractErrorName;
  readonly message: string;
}

/** Treasury state needed by {@link checkPayment}. */
export interface CheckPaymentContext {
  readonly config: Config;
  /** From `getAssetPolicy(token)`; `undefined` means the token cannot be spent. */
  readonly policy: AssetPolicy | undefined;
  /** From `getBudget(department, token)`; `undefined` means there is none. */
  readonly budget: BudgetStatus | undefined;
  /** From `isRecipientAllowed(to)`. Only matters while the allowlist is on. */
  readonly recipientAllowed: boolean;
  /** From `getPaymentTimelock(token)`. Used to check `ttl`. */
  readonly timelock?: PaymentTimelock | undefined;
  /** Seconds the proposal will be open; checked if given. */
  readonly ttl?: bigint;
  /** The treasury's own address, which cannot be paid; checked if given. */
  readonly treasuryId?: Address;
}

/**
 * List every rule that would stop `payment` from being paid right now. An
 * empty array means it passes; it still needs its approvals.
 *
 * This is stricter than proposing: the contract accepts a proposal while
 * payments are paused or this window's budget is used up, and only rejects it
 * at execution, by which time either may have changed.
 */
export function checkPayment(payment: Payment, ctx: CheckPaymentContext): PolicyViolation[] {
  const { config, policy, budget, ttl } = ctx;
  const violations: PolicyViolation[] = [];
  const violate = (code: ContractErrorName, message: string = CONTRACT_ERROR_DESCRIPTIONS[code]) =>
    violations.push({ code, message });

  if (ttl !== undefined) {
    const delay = actionDelay({ type: "Payment", ...payment }, config, ctx.timelock);
    if (ttl <= 0n || ttl > config.maxProposalTtl) {
      violate("InvalidTtl", `The lifetime must be 1 to ${config.maxProposalTtl} seconds.`);
    } else if (delay !== undefined && ttl <= delay) {
      violate("InvalidTtl", `The lifetime must be longer than the ${delay} second timelock.`);
    }
  }
  if (config.paused) violate("Paused");
  if (payment.amount <= 0n) violate("InvalidAmount");
  if (payment.to === ctx.treasuryId) violate("InvalidRecipient");
  if (policy === undefined) {
    violate("AssetNotAllowed");
  } else if (payment.amount > policy.maxAmount) {
    violate("AmountExceedsCap", `The amount is above the cap of ${policy.maxAmount} per payment.`);
  }
  if (config.allowlistEnabled && !ctx.recipientAllowed) violate("RecipientNotAllowed");
  if (budget === undefined) {
    violate("BudgetNotFound");
  } else if (payment.amount > budget.limit - budget.spent) {
    violate("BudgetExceeded", `Only ${budget.remaining} of the budget is left in this window.`);
  }
  return violations;
}

/**
 * Members whose approval counts on a proposal right now.
 *
 * A recorded approval counts only if it was given in the current approval
 * epoch by someone who is still an approver. The contract does not expose the
 * epoch of payments, but `state.approvals` says how many approvals count, and
 * epochs only go up: if any approval counts, the current epoch is the highest
 * one recorded.
 *
 * @param state - from `getProposalState`, read together with `proposal`.
 */
export function countedApprovers(
  proposal: Proposal,
  state: ProposalState,
  members: readonly Member[],
): Address[] {
  if (state.approvals === 0) return [];
  const epoch = Math.max(...proposal.approvals.map((a) => a.epoch));
  return proposal.approvals
    .filter((a) => a.epoch === epoch && holds(members, a.approver, "Approver"))
    .map((a) => a.approver);
}

/**
 * Whether `address` can approve a proposal now: it is open, they are an
 * approver, and they hold no approval that still counts.
 */
export function canApprove(
  proposal: Proposal,
  state: ProposalState,
  members: readonly Member[],
  address: Address,
): boolean {
  return (
    state.status === "Pending" &&
    holds(members, address, "Approver") &&
    !countedApprovers(proposal, state, members).includes(address)
  );
}

/**
 * Whether `address` can cancel a proposal: its proposer always can, and a
 * guardian can unless it removes a guardian or changes a guardian's roles.
 */
export function canCancel(
  proposal: Proposal,
  members: readonly Member[],
  address: Address,
): boolean {
  if (proposal.status !== "Pending") return false;
  if (proposal.proposer === address) return true;
  const { action } = proposal;
  const targetsGuardian =
    (action.type === "RemoveMember" || action.type === "UpdateMember") &&
    holds(members, action.member, "Guardian");
  return holds(members, address, "Guardian") && !targetsGuardian;
}

/** State needed by {@link checkExecution}, all read at about the same time. */
export interface CheckExecutionContext {
  readonly state: ProposalState;
  readonly members: readonly Member[];
  /** From `getIndependentExecutor`. */
  readonly independentExecutor: boolean;
  /** Treasury balance in the payment token's smallest unit. Omit if unknown. */
  readonly balance?: bigint | undefined;
}

/** A treasury rule blocking execution or a payment shortfall detected by the SDK. */
export type ExecutionBlocker =
  | { readonly code: ContractErrorName | undefined; readonly message: string }
  | {
      /** SDK-only code for a payment the treasury cannot cover. */
      readonly code: "InsufficientBalance";
      /** Amount still needed in the payment token's smallest unit. */
      readonly shortfall: bigint;
      readonly message: string;
    };

/**
 * What stops `executor` from executing a proposal now, or `undefined` if
 * nothing known does. Checks the executor's role, the independent-executor
 * rule and `state.blockedBy` before comparing the optional `balance` with
 * the payment amount. Governance actions ignore the balance.
 *
 * This check is advisory. Prepare `execute` to simulate the full action.
 */
export function checkExecution(
  proposal: Proposal,
  executor: Address,
  { state, members, independentExecutor, balance }: CheckExecutionContext,
): ExecutionBlocker | undefined {
  const violation = (code: ContractErrorName): PolicyViolation => ({
    code,
    message: CONTRACT_ERROR_DESCRIPTIONS[code],
  });
  if (!holds(members, executor, "Executor")) return violation("Unauthorized");
  if (
    state.status === "Pending" &&
    independentExecutor &&
    countedApprovers(proposal, state, members).includes(executor)
  ) {
    return violation("ExecutorApproved");
  }
  const { blockedBy } = state;
  if (blockedBy) return { code: blockedBy.name, message: blockedBy.message };
  const { action } = proposal;
  if (action.type === "Payment" && balance !== undefined && balance < action.amount) {
    return {
      code: "InsufficientBalance",
      shortfall: action.amount - balance,
      message: `The treasury holds ${balance} of the ${action.amount} needed for this payment.`,
    };
  }
  return undefined;
}

function holds(members: readonly Member[], address: Address, role: RoleName): boolean {
  const member = members.find((m) => m.address === address);
  return member !== undefined && hasRole(member.roles, role);
}

/** @throws {ValidationError} if the contract would reject the policy as `InvalidPolicy`. */
export function validateAssetPolicy(policy: AssetPolicy, path = "policy"): void {
  assertI128(policy.maxAmount, `${path}.maxAmount`, { positive: true });
  const { tiers } = policy;
  if (tiers.length < 1 || tiers.length > LIMITS.maxTiersPerAsset) {
    throw new ValidationError(
      `${path}.tiers must have 1 to ${LIMITS.maxTiersPerAsset} tiers, got ${tiers.length}`,
    );
  }
  tiers.forEach((tier, i) => {
    const at = `${path}.tiers[${i}]`;
    const previous = tiers[i - 1];
    assertI128(tier.minAmount, `${at}.minAmount`);
    assertU32(tier.approvals, `${at}.approvals`);
    if (tier.approvals < 1) throw new ValidationError(`${at}.approvals must be at least 1`);
    if (previous === undefined) {
      if (tier.minAmount !== 0n) throw new ValidationError(`${at}.minAmount must be 0`);
      return;
    }
    if (tier.minAmount <= previous.minAmount) {
      throw new ValidationError(`${at}.minAmount must be greater than the previous tier's`);
    }
    if (tier.approvals < previous.approvals) {
      throw new ValidationError(`${at}.approvals must not be less than the previous tier's`);
    }
    if (tier.minAmount > policy.maxAmount) {
      throw new ValidationError(`${at}.minAmount must not exceed maxAmount`);
    }
  });
}

/** @throws {ValidationError} if the contract would reject the budget as `InvalidBudget`. */
export function validateBudget(budget: Budget, path = "budget"): void {
  assertI128(budget.limit, `${path}.limit`, { positive: true });
  if (budget.period.type === "Fixed") {
    assertRange(
      budget.period.seconds,
      LIMITS.minFixedPeriod,
      LIMITS.maxFixedPeriod,
      `${path}.period.seconds`,
    );
  }
}

/** @throws {ValidationError} if the contract would reject the timelock. */
export function validatePaymentTimelock(timelock: PaymentTimelock, path = "timelock"): void {
  assertI128(timelock.delayFrom, `${path}.delayFrom`, { positive: true });
  assertRange(timelock.delay, 1n, LIMITS.maxPaymentDelay, `${path}.delay`);
}

/**
 * Check an action the way the contract does when it is proposed, except for
 * rules that depend on the treasury's state.
 *
 * @throws {ValidationError} describing the first problem found.
 */
export function validateAction(action: KnownAction): void {
  switch (action.type) {
    case "Payment":
      assertI128(action.amount, "amount", { positive: true });
      break;
    case "SetGovernanceThreshold":
      assertU32(action.threshold, "threshold");
      if (action.threshold < 1) throw new ValidationError("threshold must be at least 1");
      break;
    case "SetMaxProposalTtl":
      assertRange(action.seconds, LIMITS.minProposalTtl, LIMITS.maxProposalTtl, "seconds");
      break;
    case "SetGovernanceDelay":
      assertRange(action.seconds, 0n, LIMITS.maxGovernanceDelay, "seconds");
      break;
    case "SetAssetPolicy":
      validateAssetPolicy(action.policy);
      break;
    case "SetBudget":
      validateBudget(action.budget);
      break;
    case "SetPaymentTimelock":
      validatePaymentTimelock(action.timelock);
      break;
  }
}

/**
 * Check a starting state the way the contract's constructor does.
 *
 * @throws {ValidationError} describing the first problem found.
 */
export function validateInitConfig(init: InitConfig): void {
  const tierCount = init.assetPolicies.reduce((sum, a) => sum + a.policy.tiers.length, 0);
  assertCount(init.members.length, 1, LIMITS.maxMembers, "members");
  assertCount(init.assetPolicies.length, 0, LIMITS.maxAssets, "assetPolicies");
  assertCount(tierCount, 0, LIMITS.maxInitTiers, "tiers over all assetPolicies");
  assertCount(init.budgets.length, 0, LIMITS.maxInitBudgets, "budgets");
  assertCount(init.allowlist.length, 0, LIMITS.maxInitAllowlist, "allowlist");

  const masks = init.members.map((m, i) => toRoleMask(m.roles, `members[${i}].roles`));
  for (const role of ["Proposer", "Approver", "Executor"] as const) {
    if (!masks.some((mask) => hasRole(mask, role))) {
      throw new ValidationError(`members must include at least one ${role}`);
    }
  }
  const approvers = masks.filter((mask) => hasRole(mask, "Approver")).length;
  assertU32(init.governanceThreshold, "governanceThreshold");
  assertCount(init.governanceThreshold, 1, approvers, "governanceThreshold (limited by approvers)");

  assertRange(init.maxProposalTtl, LIMITS.minProposalTtl, LIMITS.maxProposalTtl, "maxProposalTtl");
  assertRange(init.governanceDelay, 0n, LIMITS.maxGovernanceDelay, "governanceDelay");
  if (init.governanceDelay >= init.maxProposalTtl) {
    throw new ValidationError("governanceDelay must be shorter than maxProposalTtl");
  }

  init.assetPolicies.forEach(({ policy }, i) => {
    const path = `assetPolicies[${i}].policy`;
    validateAssetPolicy(policy, path);
    const most = policy.tiers.at(-1)?.approvals ?? 0;
    if (most > approvers) {
      throw new ValidationError(
        `${path} needs up to ${most} approvals but there are only ${approvers} approvers`,
      );
    }
  });
  init.budgets.forEach(({ budget }, i) => {
    validateBudget(budget, `budgets[${i}].budget`);
  });
}

function assertRange(value: bigint, min: bigint, max: bigint, field: string): void {
  assertU64(value, field);
  if (value < min || value > max) {
    throw new ValidationError(`${field} must be between ${min} and ${max} seconds, got ${value}`);
  }
}

function assertCount(value: number, min: number, max: number, field: string): void {
  if (value < min || value > max) {
    throw new ValidationError(`${field} must be between ${min} and ${max}, got ${value}`);
  }
}
