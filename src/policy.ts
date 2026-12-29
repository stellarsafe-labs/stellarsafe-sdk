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
import { ValidationError } from "./errors.js";
import { hasRole, toRoleMask } from "./roles.js";
import type { AssetPolicy, Budget, InitConfig, KnownAction, PaymentTimelock } from "./types.js";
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
