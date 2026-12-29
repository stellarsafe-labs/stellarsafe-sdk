/**
 * Error types thrown by the SDK.
 *
 * Every error the SDK throws is a {@link StellarSafeError} with a stable
 * machine-readable `code`, so callers can branch on `err.code` instead of
 * parsing messages.
 *
 * @module
 */

/** Stable error codes for {@link StellarSafeError}. */
export type StellarSafeErrorCode =
  | "INVALID_ARGUMENT"
  | "INVALID_CONFIG"
  | "CONTRACT_ERROR"
  | "SIMULATION_FAILED"
  | "RESTORE_REQUIRED"
  | "SUBMISSION_FAILED"
  | "TRANSACTION_FAILED"
  | "TRANSACTION_TIMEOUT"
  | "SIGNING_FAILED"
  | "AUTH_REQUIRED"
  | "NETWORK_MISMATCH"
  | "RPC_ERROR"
  | "DECODE_ERROR"
  | "ABORTED";

/** Base class for every error thrown by `@stellarsafe/sdk`. */
export class StellarSafeError extends Error {
  override readonly name: string = "StellarSafeError";
  readonly code: StellarSafeErrorCode;

  constructor(code: StellarSafeErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

/** Thrown when a caller passes an invalid value (bad address, negative amount, ...). */
export class ValidationError extends StellarSafeError {
  override readonly name = "ValidationError";
  constructor(message: string, options?: { cause?: unknown }) {
    super("INVALID_ARGUMENT", message, options);
  }
}

/** Thrown when an XDR value returned by the network does not match the expected contract types. */
export class DecodeError extends StellarSafeError {
  override readonly name = "DecodeError";
  constructor(message: string, options?: { cause?: unknown }) {
    super("DECODE_ERROR", message, options);
  }
}

/**
 * Error codes defined by the StellarSafe treasury contract (`#[contracterror]`).
 *
 * These numeric values are part of the contract interface: see
 * `docs/CONTRACT_INTERFACE.md`. The SDK and contract must agree on them.
 */
export const ContractErrorCode = {
  InvalidRoles: 100,
  InvalidMemberCount: 101,
  MissingRequiredRole: 102,
  InvalidThreshold: 103,
  InvalidTtl: 104,
  InvalidPolicy: 105,
  InvalidBudget: 106,
  TooManyAssets: 107,
  MemberExists: 108,
  MemberNotFound: 109,
  NotConfigured: 110,
  InvalidMember: 111,
  InvalidDelay: 112,
  NoIndependentExecutor: 113,
  InitTooLarge: 114,
  Unauthorized: 200,
  ProposalNotFound: 300,
  ProposalNotPending: 301,
  ProposalExpired: 302,
  AlreadyApproved: 303,
  NotApproved: 304,
  InsufficientApprovals: 305,
  InvalidPagination: 306,
  TimelockActive: 307,
  ProposalNotPrunable: 308,
  ExecutorApproved: 309,
  TimelockOutlivesProposal: 310,
  InvalidAmount: 400,
  AssetNotAllowed: 401,
  AmountExceedsCap: 402,
  RecipientNotAllowed: 403,
  BudgetNotFound: 404,
  BudgetExceeded: 405,
  Paused: 406,
  InvalidRecipient: 407,
  Overflow: 500,
  MigrationRequired: 600,
  UnsupportedStorageVersion: 601,
} as const;

/** Name of a contract error, e.g. `"BudgetExceeded"`. */
export type ContractErrorName = keyof typeof ContractErrorCode;

/**
 * Readable descriptions for every contract error defined by the SDK.
 *
 * The mapping is frozen so callers can safely share it with user interfaces.
 */
export const CONTRACT_ERROR_DESCRIPTIONS: Readonly<Record<ContractErrorName, string>> =
  Object.freeze({
    InvalidRoles: "The role mask is empty or has unknown roles.",
    InvalidMemberCount: "A treasury must have between 1 and 50 members.",
    MissingRequiredRole: "The treasury needs at least one proposer, one approver and one executor.",
    InvalidThreshold: "A threshold or approval tier is 0 or exceeds the number of approvers.",
    InvalidTtl: "The proposal lifetime is out of bounds, or not longer than the timelock.",
    InvalidPolicy: "The asset policy or payment timelock is malformed.",
    InvalidBudget: "The budget limit or period is invalid.",
    TooManyAssets: "At most 20 tokens can have a policy.",
    MemberExists: "The address is already a member of this treasury.",
    MemberNotFound: "The address is not a member of this treasury.",
    NotConfigured: "The policy, budget or timelock to remove does not exist.",
    InvalidMember: "The treasury cannot be its own member.",
    InvalidDelay:
      "The timelock is longer than 30 days or not shorter than the maximum proposal lifetime.",
    NoIndependentExecutor:
      "Independent execution needs an executor who is not required as an approver.",
    InitTooLarge:
      "Deployment allows at most 60 tiers, 20 budgets and 20 recipients. Add the rest later.",
    Unauthorized: "The caller does not have the role required for this action.",
    ProposalNotFound: "No proposal exists with this id (it may have been pruned).",
    ProposalNotPending: "The proposal was already executed or cancelled.",
    ProposalExpired: "The proposal has expired.",
    AlreadyApproved: "This member has already approved the proposal.",
    NotApproved: "This member has no approval to revoke.",
    InsufficientApprovals: "The proposal does not have enough valid approvals.",
    InvalidPagination: "A page must have between 1 and 50 entries.",
    TimelockActive: "The proposal is approved but its timelock has not ended.",
    ProposalNotPrunable: "The proposal is still open or closed less than 30 days ago.",
    ExecutorApproved:
      "The executor's own approval counts on this proposal; another executor must run it.",
    TimelockOutlivesProposal:
      "The timelock would end after the proposal expires. Propose again with a longer lifetime.",
    InvalidAmount: "The amount must be greater than zero.",
    AssetNotAllowed: "The token has no asset policy, so it cannot be spent.",
    AmountExceedsCap: "The amount is above the token's per-payment cap.",
    RecipientNotAllowed: "The recipient is not on the treasury's allowlist.",
    BudgetNotFound: "The department has no budget for this token.",
    BudgetExceeded: "The payment would exceed the department's budget for this period.",
    Paused: "Payments are paused.",
    InvalidRecipient: "The treasury cannot pay itself.",
    Overflow: "An arithmetic overflow occurred.",
    MigrationRequired:
      "The contract was upgraded; call migrate() before anything else (anyone can).",
    UnsupportedStorageVersion: "The stored data is newer than the contract code.",
  });

const NAME_BY_CODE: ReadonlyMap<number, ContractErrorName> = new Map<number, ContractErrorName>(
  (Object.entries(ContractErrorCode) as [ContractErrorName, number][]).map(([name, code]) => [
    code,
    name,
  ]),
);

/** Name of a contract error code, or `undefined` if this SDK does not know it. */
export function contractErrorName(code: number): ContractErrorName | undefined {
  return NAME_BY_CODE.get(code);
}

/**
 * Get the readable description for a contract error name or numeric code.
 *
 * Unknown numeric codes use the same fallback message as {@link ContractError}.
 */
export function describeContractError(nameOrCode: ContractErrorName | number): string {
  const name = typeof nameOrCode === "number" ? NAME_BY_CODE.get(nameOrCode) : nameOrCode;
  return name === undefined
    ? `Unknown contract error #${nameOrCode}. It may come from the token contract, or the treasury may be newer than this SDK.`
    : CONTRACT_ERROR_DESCRIPTIONS[name];
}

/**
 * Thrown when a treasury call fails with a contract error code.
 *
 * Executing a payment also calls the token contract, whose errors arrive the
 * same way. Stellar Asset Contract codes are below 100, so they have no
 * {@link contractErrorName} here (`10`, for example, is too low a balance).
 */
export class ContractError extends StellarSafeError {
  override readonly name = "ContractError";
  /** Numeric contract error code (`Error(Contract, #N)`). */
  readonly contractCode: number;
  /** Symbolic name, or `undefined` if the code is unknown to this SDK version. */
  readonly contractErrorName: ContractErrorName | undefined;

  constructor(contractCode: number, options?: { cause?: unknown }) {
    const name = NAME_BY_CODE.get(contractCode);
    const message = name
      ? `${name} (#${contractCode}): ${describeContractError(name)}`
      : describeContractError(contractCode);
    super("CONTRACT_ERROR", message, options);
    this.contractCode = contractCode;
    this.contractErrorName = name;
  }

  /** Type-safe check for a specific contract error. */
  is(name: ContractErrorName): boolean {
    return this.contractErrorName === name;
  }
}

/**
 * Extract a contract error code from a host error string such as
 * `"HostError: Error(Contract, #405)"`. Returns `undefined` when the string
 * contains no contract error.
 */
export function parseContractErrorCode(message: string): number | undefined {
  const match = /Error\(Contract, #(\d+)\)/.exec(message);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** Thrown when simulation fails for a reason other than a contract error. */
export class SimulationError extends StellarSafeError {
  override readonly name = "SimulationError";
  /** Raw error string from the RPC server. */
  readonly rpcError: string;
  constructor(rpcError: string) {
    super("SIMULATION_FAILED", `Transaction simulation failed: ${rpcError}`);
    this.rpcError = rpcError;
  }
}

/**
 * Thrown when the call touches archived ledger entries that must be restored
 * first. Pass it to `StellarSafeClient.prepareRestore()` to build the restore
 * transaction, submit that, then retry the original call.
 */
export class RestoreRequiredError extends StellarSafeError {
  override readonly name = "RestoreRequiredError";
  /** Minimum resource fee (stroops) for the restore transaction. */
  readonly minResourceFee: string;
  /** Base64 `SorobanTransactionData` describing the entries to restore. */
  readonly transactionData: string;
  constructor(minResourceFee: string, transactionData: string) {
    super(
      "RESTORE_REQUIRED",
      "Contract state is archived and must be restored before this call. " +
        "Use client.prepareRestore(error, { source }) to restore it, then retry.",
    );
    this.minResourceFee = minResourceFee;
    this.transactionData = transactionData;
  }
}

/** Thrown when a transaction was submitted but did not succeed on-chain. */
export class TransactionError extends StellarSafeError {
  override readonly name: string = "TransactionError";
  /** Transaction hash (hex). */
  readonly hash: string;
  constructor(
    code: "SUBMISSION_FAILED" | "TRANSACTION_FAILED" | "TRANSACTION_TIMEOUT",
    hash: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options);
    this.hash = hash;
  }

  /** The contract error that made the transaction fail, when the RPC reported one. */
  get contractError(): ContractError | undefined {
    return this.cause instanceof ContractError ? this.cause : undefined;
  }
}

/** Thrown when an RPC request fails (network error, 5xx, rate limit) after retries. */
export class RpcError extends StellarSafeError {
  override readonly name = "RpcError";
  constructor(message: string, options?: { cause?: unknown }) {
    super("RPC_ERROR", message, options);
  }
}

/** Type guard for {@link StellarSafeError}. */
export function isStellarSafeError(err: unknown): err is StellarSafeError {
  return err instanceof StellarSafeError;
}

/** Type guard for {@link ContractError}, optionally for a specific error name. */
export function isContractError(err: unknown, name?: ContractErrorName): err is ContractError {
  return err instanceof ContractError && (name === undefined || err.is(name));
}
