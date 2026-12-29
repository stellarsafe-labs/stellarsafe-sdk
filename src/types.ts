/**
 * Domain types mirroring the StellarSafe treasury contract's data model.
 *
 * Conventions:
 * - Addresses are strkey strings (`G…` accounts, `C…` contracts).
 * - Token amounts are `bigint` in the token's smallest unit (i128 on-chain).
 *   Use {@link parseAmount} / {@link formatAmount} to convert from decimals.
 * - Timestamps are `bigint` Unix seconds (u64 on-chain), matching ledger time.
 * - Durations are `bigint` seconds.
 * - Proposal ids are `bigint` (u64 on-chain) and start at 0.
 * - 32-byte hashes are hex strings.
 *
 * @module
 */

import type { ContractErrorName, StellarSafeError } from "./errors.js";
import type { RoleMask, RolesInput } from "./roles.js";

/** A Stellar address in strkey form (`G…` or `C…`). */
export type Address = string;

/** A treasury member. */
export interface Member {
  readonly address: Address;
  /** Role bitmask; see {@link roleNames} and {@link hasRole}. */
  readonly roles: RoleMask;
}

/** Payments of at least `minAmount` need at least `approvals` approvals. */
export interface ApprovalTier {
  readonly minAmount: bigint;
  readonly approvals: number;
}

/** Rules for paying out one token. A token without a policy cannot be spent. */
export interface AssetPolicy {
  /** Hard cap for a single payment. */
  readonly maxAmount: bigint;
  /**
   * 1–8 tiers sorted by `minAmount`: strictly increasing, the first at 0,
   * with non-decreasing `approvals`. The highest matching tier applies.
   */
  readonly tiers: readonly ApprovalTier[];
}

/**
 * Payments of at least `delayFrom` wait `delay` seconds after reaching their
 * required approvals. Guardians can veto them in that time.
 */
export interface PaymentTimelock {
  /** Smallest delayed amount (> 0). */
  readonly delayFrom: bigint;
  /** Seconds to wait: 1 second to 30 days, and below `maxProposalTtl`. */
  readonly delay: bigint;
}

/** Accounting period for department budgets. All periods are UTC. */
export type Period =
  | { readonly type: "CalendarMonth" }
  /** Quarters start on 1 January, April, July and October. */
  | { readonly type: "CalendarQuarter" }
  /** Consecutive windows of `seconds` (1 hour to 366 days), aligned to the Unix epoch. */
  | { readonly type: "Fixed"; readonly seconds: bigint }
  /** A period kind added by a newer contract. Can be read but not written. */
  | { readonly type: "Unknown"; readonly name: string };

/** Spending limit for one (department, token) pair. */
export interface Budget {
  readonly limit: bigint;
  readonly period: Period;
}

/** A budget and what has been spent in the current window. */
export interface BudgetStatus extends Budget {
  /** Id of the current accounting window; see {@link budgetWindow}. */
  readonly window: bigint;
  readonly spent: bigint;
  readonly remaining: bigint;
}

/** A budget as passed to the constructor. */
export interface BudgetInit {
  readonly department: number;
  readonly token: Address;
  readonly budget: Budget;
}

/** A payment out of the treasury. */
export interface Payment {
  readonly token: Address;
  readonly to: Address;
  /** Amount in the token's smallest unit. Must be > 0. */
  readonly amount: bigint;
  /** Department whose budget pays (u32). */
  readonly department: number;
}

/** Everything a proposal can do. All variants except `Payment` are governance actions. */
export type KnownAction =
  | ({ readonly type: "Payment" } & Payment)
  | { readonly type: "AddMember"; readonly member: Address; readonly roles: RoleMask }
  | { readonly type: "UpdateMember"; readonly member: Address; readonly roles: RoleMask }
  | { readonly type: "RemoveMember"; readonly member: Address }
  | { readonly type: "SetGovernanceThreshold"; readonly threshold: number }
  | { readonly type: "SetMaxProposalTtl"; readonly seconds: bigint }
  | { readonly type: "SetAssetPolicy"; readonly token: Address; readonly policy: AssetPolicy }
  | { readonly type: "RemoveAssetPolicy"; readonly token: Address }
  | ({ readonly type: "SetBudget" } & BudgetInit)
  | { readonly type: "RemoveBudget"; readonly department: number; readonly token: Address }
  | { readonly type: "SetAllowlistEnabled"; readonly enabled: boolean }
  | {
      readonly type: "SetRecipientAllowed";
      readonly recipient: Address;
      readonly allowed: boolean;
    }
  | { readonly type: "Unpause" }
  /** Replace the contract code. `wasmHash` is the hex hash of uploaded wasm. */
  | { readonly type: "Upgrade"; readonly wasmHash: string }
  | { readonly type: "SetGovernanceDelay"; readonly seconds: bigint }
  /** When on, a member whose approval counts on a proposal cannot execute it. */
  | { readonly type: "SetIndependentExecutor"; readonly enabled: boolean }
  | {
      readonly type: "SetPaymentTimelock";
      readonly token: Address;
      readonly timelock: PaymentTimelock;
    }
  | { readonly type: "RemovePaymentTimelock"; readonly token: Address };

/** An action read from the chain. `Unknown` is an action added by a newer contract. */
export type Action = KnownAction | { readonly type: "Unknown"; readonly name: string };

/**
 * Proposal status. The contract stores `Pending`, `Executed` and `Cancelled`;
 * `Expired` is only reported by {@link ProposalState}.
 */
export type ProposalStatus = "Pending" | "Executed" | "Cancelled" | "Expired";

/** An approval and the approval epoch it was given under. */
export interface Approval {
  readonly approver: Address;
  /**
   * The approval counts only while this is the proposal's current epoch.
   * Changing a token's policy, budgets or timelock starts a new epoch for its
   * payments; any executed governance action does so for governance proposals.
   */
  readonly epoch: number;
}

/** A proposal as stored on-chain. Use {@link ProposalState} for its live status. */
export interface Proposal {
  readonly id: bigint;
  readonly proposer: Address;
  readonly action: Action;
  /** Hex SHA-256 of off-chain metadata (description, invoice, …), if any. */
  readonly metadataHash: string | undefined;
  readonly createdAt: bigint;
  /** Approvals and execution must happen strictly before this time. */
  readonly expiresAt: bigint;
  /** `Config.version` when the proposal was created (informational). */
  readonly configVersion: number;
  /** All recorded approvals, including ones that no longer count. */
  readonly approvals: readonly Approval[];
  /** End of the timelock, once it started. Ignored by the contract if `readyEpoch` is stale. */
  readonly readyAt: bigint | undefined;
  readonly readyEpoch: number;
  readonly status: ProposalStatus;
  /** Time of execution or cancellation, if any. */
  readonly closedAt: bigint | undefined;
}

/** Why a proposal cannot be executed right now. */
export interface BlockedReason {
  /** Contract error code `execute` would fail with. */
  readonly code: number;
  /** Name of the error, or `undefined` if this SDK does not know the code. */
  readonly name: ContractErrorName | undefined;
  readonly message: string;
}

/** Live status of a proposal under the current rules. */
export interface ProposalState {
  readonly status: ProposalStatus;
  /** Approvals that count right now. */
  readonly approvals: number;
  /** Approvals required right now, or 0 if a policy check fails. */
  readonly required: number;
  /** When the timelock ends, if it is running or over. */
  readonly readyAt: bigint | undefined;
  /** `undefined` if the proposal can be executed now. */
  readonly blockedBy: BlockedReason | undefined;
}

/** Treasury-wide configuration. */
export interface Config {
  /** Approvals every governance action needs. */
  readonly governanceThreshold: number;
  /** Seconds a governance proposal waits after reaching the threshold. */
  readonly governanceDelay: bigint;
  /** Longest allowed proposal lifetime in seconds. */
  readonly maxProposalTtl: bigint;
  /** When `true`, payments may only go to allowlisted recipients. */
  readonly allowlistEnabled: boolean;
  /** When `true`, no payment can be executed. */
  readonly paused: boolean;
  /** Raised by every executed governance action. */
  readonly version: number;
}

/** Starting state of a treasury (the contract's constructor argument). */
export interface InitConfig {
  /** 1–50 members, with at least one proposer, one approver and one executor. */
  readonly members: readonly { readonly address: Address; readonly roles: RolesInput }[];
  readonly governanceThreshold: number;
  /** Seconds; up to 30 days and shorter than `maxProposalTtl`. */
  readonly governanceDelay: bigint;
  /** Seconds; 1 hour to 90 days. */
  readonly maxProposalTtl: bigint;
  readonly allowlistEnabled: boolean;
  /** Up to 20 recipients. Add more through governance. */
  readonly allowlist: readonly Address[];
  /** Up to 20 tokens and 60 tiers in total. */
  readonly assetPolicies: readonly { readonly token: Address; readonly policy: AssetPolicy }[];
  /** Up to 20 budgets. Add more through governance. */
  readonly budgets: readonly BudgetInit[];
}

/**
 * Balance of one token held by a treasury, from `TreasuryClient.getBalances`.
 *
 * Exactly one of `balance` and `error` is set: a token whose `balance` call
 * fails (e.g. the contract does not exist or is archived) is reported with the
 * error instead of failing the whole read.
 */
export type TokenBalance =
  | {
      /** Token contract address (`C…`). */
      readonly token: Address;
      /** Balance in the token's smallest unit (i128 on-chain). */
      readonly balance: bigint;
      readonly error?: undefined;
    }
  | {
      readonly token: Address;
      readonly balance?: undefined;
      /** Why this token's balance could not be read. */
      readonly error: StellarSafeError;
    };

/** Payment rules of one token. */
export interface AssetRules {
  readonly token: Address;
  readonly policy: AssetPolicy;
  readonly timelock: PaymentTimelock | undefined;
}

/**
 * A treasury's state, read in one call.
 *
 * Budgets and allowlisted recipients are missing because the contract has no
 * view that lists them. Check single entries with `getBudget` and
 * `isRecipientAllowed`, or rebuild the lists from events.
 */
export interface TreasurySnapshot {
  readonly contractId: Address;
  readonly config: Config;
  readonly members: readonly Member[];
  /** Tokens the treasury can pay out, with their rules. */
  readonly assets: readonly AssetRules[];
  /** Whether an approver of a proposal is barred from executing it. */
  readonly independentExecutor: boolean;
  /** Number of proposals ever created. */
  readonly proposalCount: bigint;
  /**
   * The newest proposals (ids among the last 50), oldest first. Older ones
   * can still be open: page through `listProposals` to be sure.
   */
  readonly recentProposals: readonly Proposal[];
  /** Balances of the tokens in `assets`; see `TreasuryClient.getBalances`. */
  readonly balances: readonly TokenBalance[];
  /** Newest ledger sequence the snapshot was simulated against. */
  readonly ledger: number;
}
