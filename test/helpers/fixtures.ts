import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  type AssetPolicy,
  type BudgetStatus,
  type Config,
  type InitConfig,
  type Proposal,
  toRoleMask,
} from "../../src/index.js";

/** Deterministic keypairs so test output is stable. */
export function keypair(seed: number): Keypair {
  return Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(seed));
}

export function contractId(seed: number): string {
  return StrKey.encodeContract(new Uint8Array(32).fill(seed));
}

export const EXECUTOR = keypair(1);
export const APPROVER = keypair(2);
export const PROPOSER = keypair(3);
export const RECIPIENT = keypair(4).publicKey();
export const GUARDIAN = keypair(5);
export const TREASURY_ID = contractId(10);
export const USDC = contractId(11);

export const NOW = 1_800_000_000n;
export const DAY = 86_400n;
export const HASH = "ab".repeat(32);

/** Sorted by raw address, the order the contract returns them in. */
export const MEMBERS = [
  { address: APPROVER.publicKey(), roles: toRoleMask(["Approver"]) },
  { address: EXECUTOR.publicKey(), roles: toRoleMask(["Approver", "Executor"]) },
  { address: PROPOSER.publicKey(), roles: toRoleMask(["Proposer"]) },
  { address: GUARDIAN.publicKey(), roles: toRoleMask(["Guardian"]) },
].sort((a, b) =>
  Buffer.compare(
    StrKey.decodeEd25519PublicKey(a.address),
    StrKey.decodeEd25519PublicKey(b.address),
  ),
);

export function makePolicy(overrides: Partial<AssetPolicy> = {}): AssetPolicy {
  return {
    maxAmount: 10_000_000_000n,
    tiers: [
      { minAmount: 0n, approvals: 1 },
      { minAmount: 5_000_000_000n, approvals: 2 },
    ],
    ...overrides,
  };
}

export function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    governanceThreshold: 2,
    governanceDelay: 3_600n,
    maxProposalTtl: 7n * DAY,
    allowlistEnabled: true,
    paused: false,
    version: 3,
    ...overrides,
  };
}

export function makeBudget(overrides: Partial<BudgetStatus> = {}): BudgetStatus {
  return {
    limit: 10_000_000_000n,
    period: { type: "CalendarMonth" },
    window: 24_324n,
    spent: 4_000_000_000n,
    remaining: 6_000_000_000n,
    ...overrides,
  };
}

export function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 0n,
    proposer: PROPOSER.publicKey(),
    action: { type: "Payment", token: USDC, to: RECIPIENT, amount: 1_000_000_000n, department: 1 },
    metadataHash: HASH,
    createdAt: NOW - 60n,
    expiresAt: NOW + DAY,
    configVersion: 3,
    approvals: [],
    readyAt: undefined,
    readyEpoch: 0,
    status: "Pending",
    closedAt: undefined,
    ...overrides,
  };
}

export function makeInit(overrides: Partial<InitConfig> = {}): InitConfig {
  return {
    members: [
      { address: PROPOSER.publicKey(), roles: ["Proposer"] },
      { address: APPROVER.publicKey(), roles: ["Approver"] },
      { address: EXECUTOR.publicKey(), roles: ["Approver", "Executor"] },
      { address: GUARDIAN.publicKey(), roles: ["Guardian"] },
    ],
    governanceThreshold: 2,
    governanceDelay: 3_600n,
    maxProposalTtl: 7n * DAY,
    allowlistEnabled: true,
    allowlist: [RECIPIENT],
    assetPolicies: [{ token: USDC, policy: makePolicy() }],
    budgets: [
      {
        department: 1,
        token: USDC,
        budget: { limit: 10_000_000_000n, period: { type: "CalendarMonth" } },
      },
    ],
    ...overrides,
  };
}
