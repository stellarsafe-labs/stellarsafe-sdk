/**
 * One `propose…` helper per governance action.
 *
 * @module
 */
import { type RolesInput, toRoleMask } from "./roles.js";
import type { ProposalOptions, WriteOptions } from "./treasury.js";
import type { Address, AssetPolicy, BudgetInit, KnownAction, PaymentTimelock } from "./types.js";

/**
 * Governance helpers shared by `TreasuryClient` (where `Actor` adds the
 * proposer to the parameters) and `ConnectedTreasury` (where it is the signer).
 *
 * Every action needs `Config.governanceThreshold` approvals, then waits
 * `Config.governanceDelay` before it can be executed. `ttl` must be longer
 * than that delay. The result is the new proposal id.
 */
export abstract class GovernanceProposals<Actor extends object, Result> {
  /** Propose any action. */
  abstract propose(
    params: Actor & ProposalOptions & { readonly action: KnownAction },
    opts?: WriteOptions,
  ): Promise<Result>;

  /** Add a member with one or more roles. */
  proposeAddMember(
    params: Actor & ProposalOptions & { readonly member: Address; readonly roles: RolesInput },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "AddMember",
      member: params.member,
      roles: toRoleMask(params.roles),
    }));
  }

  /** Replace a member's roles. Guardians cannot veto this for a guardian. */
  proposeUpdateMember(
    params: Actor & ProposalOptions & { readonly member: Address; readonly roles: RolesInput },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "UpdateMember",
      member: params.member,
      roles: toRoleMask(params.roles),
    }));
  }

  /** Remove a member. Their approvals stop counting. */
  proposeRemoveMember(
    params: Actor & ProposalOptions & { readonly member: Address },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({ type: "RemoveMember", member: params.member }));
  }

  /** Change how many approvals governance actions need. */
  proposeSetGovernanceThreshold(
    params: Actor & ProposalOptions & { readonly threshold: number },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetGovernanceThreshold",
      threshold: params.threshold,
    }));
  }

  /** Change the governance timelock (seconds, up to 30 days). */
  proposeSetGovernanceDelay(
    params: Actor & ProposalOptions & { readonly seconds: bigint },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetGovernanceDelay",
      seconds: params.seconds,
    }));
  }

  /** Change the longest allowed proposal lifetime (seconds, 1 hour to 90 days). */
  proposeSetMaxProposalTtl(
    params: Actor & ProposalOptions & { readonly seconds: bigint },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetMaxProposalTtl",
      seconds: params.seconds,
    }));
  }

  /** Allow payments in `token`, or change its cap and tiers. Resets its payment approvals. */
  proposeSetAssetPolicy(
    params: Actor & ProposalOptions & { readonly token: Address; readonly policy: AssetPolicy },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetAssetPolicy",
      token: params.token,
      policy: params.policy,
    }));
  }

  /** Stop all payments in `token`. */
  proposeRemoveAssetPolicy(
    params: Actor & ProposalOptions & { readonly token: Address },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "RemoveAssetPolicy",
      token: params.token,
    }));
  }

  /** Create or replace a department's budget. Resets approvals on payments in the token. */
  proposeSetBudget(
    params: Actor & ProposalOptions & BudgetInit,
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetBudget",
      department: params.department,
      token: params.token,
      budget: params.budget,
    }));
  }

  /** Remove a department's budget, so it can no longer spend the token. */
  proposeRemoveBudget(
    params: Actor & ProposalOptions & { readonly department: number; readonly token: Address },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "RemoveBudget",
      department: params.department,
      token: params.token,
    }));
  }

  /** Turn the recipient allowlist on or off. */
  proposeSetAllowlistEnabled(
    params: Actor & ProposalOptions & { readonly enabled: boolean },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetAllowlistEnabled",
      enabled: params.enabled,
    }));
  }

  /** Add a recipient to the allowlist, or remove it. */
  proposeSetRecipientAllowed(
    params: Actor & ProposalOptions & { readonly recipient: Address; readonly allowed: boolean },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetRecipientAllowed",
      recipient: params.recipient,
      allowed: params.allowed,
    }));
  }

  /** Resume payments after a guardian paused them. */
  proposeUnpause(params: Actor & ProposalOptions, opts?: WriteOptions): Promise<Result> {
    return this.governance(params, opts, () => ({ type: "Unpause" }));
  }

  /**
   * Replace the contract code with uploaded wasm. Everything the treasury
   * holds depends on that code, so check what the hash stands for first.
   * Run `migrate` after executing it.
   */
  proposeUpgrade(
    params: Actor & ProposalOptions & { readonly wasmHash: string },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({ type: "Upgrade", wasmHash: params.wasmHash }));
  }

  /** Bar members whose approval counts on a proposal from executing it, or stop doing so. */
  proposeSetIndependentExecutor(
    params: Actor & ProposalOptions & { readonly enabled: boolean },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetIndependentExecutor",
      enabled: params.enabled,
    }));
  }

  /** Delay large payments in `token`. Resets approvals on payments in the token. */
  proposeSetPaymentTimelock(
    params: Actor &
      ProposalOptions & { readonly token: Address; readonly timelock: PaymentTimelock },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "SetPaymentTimelock",
      token: params.token,
      timelock: params.timelock,
    }));
  }

  /** Remove the timelock on large payments in `token`. */
  proposeRemovePaymentTimelock(
    params: Actor & ProposalOptions & { readonly token: Address },
    opts?: WriteOptions,
  ): Promise<Result> {
    return this.governance(params, opts, () => ({
      type: "RemovePaymentTimelock",
      token: params.token,
    }));
  }

  /** Async, so invalid input rejects the promise instead of throwing. */
  private async governance(
    params: Actor & ProposalOptions,
    opts: WriteOptions | undefined,
    action: () => KnownAction,
  ): Promise<Result> {
    return this.propose({ ...params, action: action() }, opts);
  }
}
