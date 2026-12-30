/**
 * TypeScript SDK for StellarSafe treasuries on Stellar/Soroban.
 *
 * @packageDocumentation
 */

export { formatAmount, parseAmount, STELLAR_ASSET_DECIMALS } from "./amount.js";
export type {
  DeployOptions,
  DeployTreasuryParams,
  EventPage,
  GetEventsOptions,
  StellarSafeClientOptions,
  StreamEventsOptions,
} from "./client.js";
export { StellarSafeClient } from "./client.js";
export {
  ACTION_TYPES,
  decodeAction,
  decodeAssetPolicy,
  decodeBudgetStatus,
  decodeConfig,
  decodeMembers,
  decodePaymentTimelock,
  decodeProposal,
  decodeProposalState,
  encodeAction,
  encodeAssetPolicy,
  encodeBudgetStatus,
  encodeConfig,
  encodeInitConfig,
  encodeMembers,
  encodePaymentTimelock,
  encodeProposal,
  encodeProposalState,
} from "./codec.js";
export type { ContractErrorName, StellarSafeErrorCode } from "./errors.js";
export {
  CONTRACT_ERROR_DESCRIPTIONS,
  ContractError,
  ContractErrorCode,
  contractErrorName,
  DecodeError,
  describeContractError,
  isContractError,
  isStellarSafeError,
  parseContractErrorCode,
  RestoreRequiredError,
  RpcError,
  SimulationError,
  StellarSafeError,
  TransactionError,
  ValidationError,
} from "./errors.js";
export type {
  EventMeta,
  EventPayloads,
  RawEvent,
  StellarSafeEvent,
  StellarSafeEventType,
  StellarSafeEventWithMeta,
} from "./events.js";
export { decodeEvent, EVENT_TYPES, eventTopicFilter } from "./events.js";
export { GovernanceProposals } from "./governance.js";
export type { NetworkConfig, NetworkName } from "./networks.js";
export { NETWORKS } from "./networks.js";
export type {
  BudgetWindow,
  CheckExecutionContext,
  CheckPaymentContext,
  ExecutionBlocker,
  PolicyViolation,
} from "./policy.js";
export {
  actionDelay,
  budgetWindow,
  canApprove,
  canCancel,
  checkExecution,
  checkPayment,
  countedApprovers,
  LIMITS,
  requiredApprovals,
  validateAction,
  validateAssetPolicy,
  validateBudget,
  validateInitConfig,
  validatePaymentTimelock,
} from "./policy.js";
export type { RetryOptions } from "./retry.js";
export type { RoleMask, RoleName, RolesInput } from "./roles.js";
export { ALL_ROLES, hasRole, ROLE_BITS, roleNames, toRoleMask } from "./roles.js";
export type { TransactionSigner } from "./signer.js";
export { keypairSigner } from "./signer.js";
export type {
  FeeEstimate,
  PrepareOptions,
  ReadConsistency,
  RpcClient,
  SubmitOptions,
  TransactionResult,
} from "./transaction.js";
export { PreparedTransaction, READ_ONLY_SOURCE } from "./transaction.js";
export type {
  BalanceOptions,
  OpenWriteOptions,
  ProposalId,
  ProposalOptions,
  ReadOptions,
  WriteOptions,
} from "./treasury.js";
export { ConnectedTreasury, SUPPORTED_CONTRACT_VERSION, TreasuryClient } from "./treasury.js";
export type * from "./types.js";
export { isValidAddress, isValidContractId } from "./validation.js";
