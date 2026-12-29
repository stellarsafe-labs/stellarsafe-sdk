/**
 * Typed client for a single StellarSafe treasury contract.
 *
 * @module
 */
import type { xdr } from "@stellar/stellar-sdk";
import {
  dec,
  decodeAssetPolicy,
  decodeBudgetStatus,
  decodeConfig,
  decodeMembers,
  decodePaymentTimelock,
  decodeProposal,
  decodeProposalState,
  enc,
  encodeAction,
} from "./codec.js";
import { ContractError, SimulationError, StellarSafeError, ValidationError } from "./errors.js";
import { GovernanceProposals } from "./governance.js";
import { LIMITS, validateAction } from "./policy.js";
import type { RoleMask } from "./roles.js";
import type { TransactionSigner } from "./signer.js";
import type {
  PreparedTransaction,
  PrepareOptions,
  ReadConsistency,
  SubmitOptions,
  TransactionPipeline,
  TransactionResult,
} from "./transaction.js";
import type {
  Address,
  AssetPolicy,
  BudgetStatus,
  Config,
  KnownAction,
  Member,
  Payment,
  PaymentTimelock,
  Proposal,
  ProposalState,
  TokenBalance,
  TreasurySnapshot,
} from "./types.js";
import {
  assertAccountId,
  assertAddress,
  assertContractId,
  assertI128,
  toU64,
} from "./validation.js";

/**
 * Contract version this SDK targets, as reported by `contract_version()`.
 * Release candidates report the version without their suffix.
 */
export const SUPPORTED_CONTRACT_VERSION = "0.1.0";

/** Options accepted by every write method. `source` defaults to the acting member. */
export type WriteOptions = Omit<PrepareOptions, "source"> & { readonly source?: string };

/** Options for writes anyone may send: `source` pays, and no member is implied. */
export type OpenWriteOptions = WriteOptions & { readonly source: string };

/** Options accepted by every read method. */
export interface ReadOptions extends ReadConsistency {
  readonly signal?: AbortSignal;
}

/** Options for {@link TreasuryClient.getBalances}. */
export interface BalanceOptions extends ReadOptions {
  /**
   * Token contracts to read instead of the ones with an asset policy.
   * Duplicates are read once.
   */
  readonly tokens?: readonly Address[];
}

/** A proposal id as `bigint`, or a safe-integer `number`/decimal `string`. */
export type ProposalId = bigint | number | string;

/** Fields shared by every proposal. */
export interface ProposalOptions {
  /**
   * Seconds until the proposal expires: at most `Config.maxProposalTtl`, and
   * longer than its timelock, if it has one.
   */
  readonly ttl: bigint | number;
  /** Hex SHA-256 of off-chain metadata, so approvers can check what they sign. */
  readonly metadataHash?: string | undefined;
}

const decodeVoid = (): void => undefined;

/**
 * Client for one treasury contract.
 *
 * - **Reads** simulate a call and return decoded data. They need no
 *   account or signature.
 * - **Writes** (`propose*`, `approve`, `execute`, …) return a {@link PreparedTransaction}:
 *   simulated, fee-estimated and ready to sign. Nothing is sent until you call
 *   `sign`/`submit`/`signAndSubmit`.
 *
 * Use {@link connect} for a signer-bound variant whose writes sign and submit
 * immediately.
 */
export class TreasuryClient extends GovernanceProposals<
  { readonly proposer: Address },
  PreparedTransaction<bigint>
> {
  /** @internal */
  constructor(
    private readonly pipeline: TransactionPipeline,
    /** Treasury contract address (`C…`). */
    readonly contractId: Address,
  ) {
    super();
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /** Governance settings, allowlist switch and pause state. */
  async getConfig(opts?: ReadOptions): Promise<Config> {
    return this.read("get_config", [], (v) => decodeConfig(v), opts);
  }

  /** All members and their role masks. */
  async getMembers(opts?: ReadOptions): Promise<Member[]> {
    return this.read("get_members", [], (v) => decodeMembers(v), opts);
  }

  /** Role mask of `address`, or 0 if it is not a member. See {@link roleNames}. */
  async getRoles(address: Address, opts?: ReadOptions): Promise<RoleMask> {
    return this.read("get_roles", [enc.address(address)], (v) => dec.u32(v, "roles"), opts);
  }

  /** Tokens with an asset policy: the only ones the treasury can pay out. */
  async getPolicyAssets(opts?: ReadOptions): Promise<Address[]> {
    return this.read("get_policy_assets", [], decodeAddresses, opts);
  }

  /** Payment cap and approval tiers of `token`, or `undefined` if it cannot be spent. */
  async getAssetPolicy(token: Address, opts?: ReadOptions): Promise<AssetPolicy | undefined> {
    return this.read(
      "get_asset_policy",
      [enc.address(token, "token")],
      (v) => dec.option(v, "policy", decodeAssetPolicy),
      opts,
    );
  }

  /** Timelock on large payments in `token`, if any. */
  async getPaymentTimelock(
    token: Address,
    opts?: ReadOptions,
  ): Promise<PaymentTimelock | undefined> {
    return this.read(
      "get_payment_timelock",
      [enc.address(token, "token")],
      (v) => dec.option(v, "timelock", decodePaymentTimelock),
      opts,
    );
  }

  /**
   * Budget of a department for `token` and what is left in the current
   * window, or `undefined` if there is none. The contract cannot list budgets.
   */
  async getBudget(
    department: number,
    token: Address,
    opts?: ReadOptions,
  ): Promise<BudgetStatus | undefined> {
    return this.read(
      "get_budget",
      [enc.u32(department, "department"), enc.address(token, "token")],
      (v) => dec.option(v, "budget", decodeBudgetStatus),
      opts,
    );
  }

  /** Whether `recipient` is on the allowlist (even while the allowlist is off). */
  async isRecipientAllowed(recipient: Address, opts?: ReadOptions): Promise<boolean> {
    return this.read(
      "is_recipient_allowed",
      [enc.address(recipient, "recipient")],
      (v) => dec.bool(v, "allowed"),
      opts,
    );
  }

  /** Whether a member whose approval counts on a proposal is barred from executing it. */
  async getIndependentExecutor(opts?: ReadOptions): Promise<boolean> {
    return this.read("independent_executor", [], (v) => dec.bool(v, "independentExecutor"), opts);
  }

  /** A proposal by id. Throws `ContractError` (`ProposalNotFound`) if it does not exist. */
  async getProposal(id: ProposalId, opts?: ReadOptions): Promise<Proposal> {
    return this.read("get_proposal", [proposalIdArg(id)], (v) => decodeProposal(v), opts);
  }

  /**
   * Live status of a proposal: approvals that count, approvals needed, when
   * its timelock ends, and in `blockedBy` why it cannot be executed yet.
   *
   * `blockedBy` does not cover the independent-executor rule, which depends on
   * who executes, or checks on the outcome of a governance action. Prepare
   * {@link execute} for a definitive answer.
   */
  async getProposalState(id: ProposalId, opts?: ReadOptions): Promise<ProposalState> {
    return this.read(
      "get_proposal_state",
      [proposalIdArg(id)],
      (v) => decodeProposalState(v),
      opts,
    );
  }

  /** Number of proposals ever created. Ids are `0` to `count - 1`. */
  async getProposalCount(opts?: ReadOptions): Promise<bigint> {
    return this.read("proposal_count", [], (v) => dec.u64(v, "count"), opts);
  }

  /**
   * Proposals with ids in `start` to `start + limit - 1`, oldest first.
   * Pruned proposals are left out, so a page can be short before the end; use
   * {@link getProposalCount} to know when to stop.
   *
   * - `start` — first id of the page. Default 0.
   * - `limit` — page size, 1–50. Default 50.
   */
  async listProposals(
    { start = 0n, limit = LIMITS.maxPage }: { start?: ProposalId; limit?: number } = {},
    opts?: ReadOptions,
  ): Promise<Proposal[]> {
    const from = toU64(start, "start");
    if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.maxPage) {
      throw new ValidationError(
        `limit must be an integer between 1 and ${LIMITS.maxPage}, got ${limit}`,
      );
    }
    return this.read("get_proposals", [enc.u64(from), enc.u32(limit)], decodeProposals, opts);
  }

  /** Version of the contract code, e.g. `"0.1.0"`. */
  async getContractVersion(opts?: ReadOptions): Promise<string> {
    return this.read("contract_version", [], (v) => dec.string(v, "version"), opts);
  }

  /** Layout version of the stored data. See {@link migrate}. */
  async getStorageVersion(opts?: ReadOptions): Promise<number> {
    return this.read("storage_version", [], (v) => dec.u32(v, "storageVersion"), opts);
  }

  /**
   * Balances the treasury holds of each token with an asset policy.
   *
   * Each balance is read by simulating `balance(treasury)` on the token
   * contract (any Soroban token, e.g. a Stellar Asset Contract). The calls run
   * in parallel and need no account or fee. A token whose call fails is
   * returned with an `error` instead of a `balance`; the read as a whole only
   * fails on invalid input, a failure listing the tokens, or an abort.
   *
   * @example
   * ```ts
   * for (const b of await safe.getBalances()) {
   *   if (b.error) console.warn(b.token, b.error.message);
   *   else console.log(b.token, formatAmount(b.balance, 7));
   * }
   * await safe.getBalances({ tokens: [USDC] }); // specific tokens only
   * ```
   */
  async getBalances(opts: BalanceOptions = {}): Promise<TokenBalance[]> {
    const { tokens, ...readOpts } = opts;
    if (tokens) {
      tokens.forEach((t, i) => {
        assertAddress(t, `tokens[${i}]`);
      });
    }
    const list = tokens ?? (await this.getPolicyAssets(readOpts));
    const results = await this.readBalances([...new Set(list)], readOpts);
    return results.map((r) => r.balance);
  }

  /**
   * Config, members, token rules, recent proposals and balances in one call.
   *
   * Reads run in parallel where possible and may observe consecutive ledgers;
   * `ledger` is the newest one seen.
   */
  async getSnapshot(opts?: ReadOptions): Promise<TreasurySnapshot> {
    let ledger = 0;
    const read = async <T>(
      method: string,
      args: xdr.ScVal[],
      decode: (v: xdr.ScVal) => T,
    ): Promise<T> => {
      const res = await this.readWithLedger(method, args, decode, opts);
      ledger = Math.max(ledger, res.latestLedger);
      return res.result;
    };

    const readAssets = async () => {
      const tokens = await read("get_policy_assets", [], decodeAddresses);
      const [rules, balances] = await Promise.all([
        Promise.all(
          tokens.map(async (token) => {
            const [policy, timelock] = await Promise.all([
              read("get_asset_policy", [enc.address(token)], (v) =>
                dec.option(v, "policy", decodeAssetPolicy),
              ),
              read("get_payment_timelock", [enc.address(token)], (v) =>
                dec.option(v, "timelock", decodePaymentTimelock),
              ),
            ]);
            // Removed by governance between the two reads.
            return policy && { token, policy, timelock };
          }),
        ),
        this.readBalances(tokens, opts),
      ]);
      ledger = Math.max(ledger, ...balances.map((b) => b.latestLedger));
      return {
        assets: rules.filter((r) => r !== undefined),
        balances: balances.map((b) => b.balance),
      };
    };
    const readProposals = async () => {
      const proposalCount = await read("proposal_count", [], (v) => dec.u64(v, "count"));
      const page = BigInt(LIMITS.maxPage);
      const start = proposalCount > page ? proposalCount - page : 0n;
      const recentProposals =
        proposalCount === 0n
          ? []
          : await read("get_proposals", [enc.u64(start), enc.u32(LIMITS.maxPage)], decodeProposals);
      return { proposalCount, recentProposals };
    };

    const [config, members, independentExecutor, assets, proposals] = await Promise.all([
      read("get_config", [], (v) => decodeConfig(v)),
      read("get_members", [], (v) => decodeMembers(v)),
      read("independent_executor", [], (v) => dec.bool(v, "independentExecutor")),
      readAssets(),
      readProposals(),
    ]);
    return {
      contractId: this.contractId,
      config,
      members,
      independentExecutor,
      ...assets,
      ...proposals,
      ledger,
    };
  }

  /**
   * Check that the deployed contract is a version this SDK supports. Before
   * 1.0 a new minor version is breaking and a new patch version is not.
   *
   * @throws {ValidationError} if it is not.
   */
  async assertCompatible(opts?: ReadOptions): Promise<void> {
    const version = await this.getContractVersion(opts);
    const series = (v: string) => v.split(".").slice(0, 2).join(".");
    if (series(version) !== series(SUPPORTED_CONTRACT_VERSION)) {
      throw new ValidationError(
        `Treasury ${this.contractId} runs contract version ${version}, ` +
          `but this SDK supports ${series(SUPPORTED_CONTRACT_VERSION)}.x`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  /**
   * Propose any action. Caller must be a proposer. For a single governance
   * action the `propose…` helpers, such as {@link proposeSetBudget}, are shorter.
   *
   * @returns prepared transaction whose result is the new proposal id.
   */
  override async propose(
    params: ProposalOptions & { proposer: Address; action: KnownAction },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<bigint>> {
    assertAccountId(params.proposer, "proposer");
    validateAction(params.action);
    return this.write(
      "propose",
      [enc.address(params.proposer), encodeAction(params.action), ...proposalArgs(params)],
      decodeProposalId,
      params.proposer,
      opts,
    );
  }

  /**
   * Propose a payment. Caller must be a proposer.
   *
   * The contract checks the policy, allowlist and budget limit now, but what
   * the department already spent only when the payment is executed. Compare
   * the amount with `remaining` from {@link getBudget} first.
   *
   * @returns prepared transaction whose result is the new proposal id.
   */
  async proposePayment(
    params: ProposalOptions & Payment & { proposer: Address },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<bigint>> {
    assertAccountId(params.proposer, "proposer");
    assertI128(params.amount, "amount", { positive: true });
    return this.write(
      "propose_payment",
      [
        enc.address(params.proposer),
        enc.address(params.token, "token"),
        enc.address(params.to, "to"),
        enc.i128(params.amount),
        enc.u32(params.department, "department"),
        ...proposalArgs(params),
      ],
      decodeProposalId,
      params.proposer,
      opts,
    );
  }

  /**
   * Approve a proposal. Caller must be an approver. Approve again to renew an
   * approval that stopped counting because the rules changed.
   *
   * @returns prepared transaction whose result is the number of approvals that count.
   */
  async approve(
    params: { approver: Address; proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<number>> {
    return this.act(
      "approve",
      params.approver,
      "approver",
      [proposalIdArg(params.proposalId)],
      (v) => dec.u32(v, "approvals"),
      opts,
    );
  }

  /** Withdraw a previously given approval. */
  async revokeApproval(
    params: { approver: Address; proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<void>> {
    return this.act(
      "revoke_approval",
      params.approver,
      "approver",
      [proposalIdArg(params.proposalId)],
      decodeVoid,
      opts,
    );
  }

  /**
   * Cancel a pending proposal. Caller must be its proposer or a guardian.
   * Guardians cannot cancel a proposal that removes or changes a guardian.
   */
  async cancel(
    params: { caller: Address; proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<void>> {
    return this.act(
      "cancel",
      params.caller,
      "caller",
      [proposalIdArg(params.proposalId)],
      decodeVoid,
      opts,
    );
  }

  /**
   * Execute an approved proposal: re-checks every rule on-chain, then pays or
   * applies the change. Caller must be an executor.
   */
  async execute(
    params: { executor: Address; proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<void>> {
    return this.act(
      "execute",
      params.executor,
      "executor",
      [proposalIdArg(params.proposalId)],
      decodeVoid,
      opts,
    );
  }

  /**
   * Stop all payments at once. Caller must be a guardian. Only an executed
   * `Unpause` proposal resumes them.
   */
  async pause(
    params: { guardian: Address },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<void>> {
    return this.act("pause", params.guardian, "guardian", [], decodeVoid, opts);
  }

  /** Move tokens into the treasury and emit a `deposited` event. Anyone may deposit. */
  async deposit(
    params: { from: Address; token: Address; amount: bigint },
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<void>> {
    assertI128(params.amount, "amount", { positive: true });
    return this.act(
      "deposit",
      params.from,
      "from",
      [enc.address(params.token, "token"), enc.i128(params.amount)],
      decodeVoid,
      opts,
    );
  }

  /**
   * Delete up to 50 proposals that closed at least 30 days ago from storage.
   * Anyone may do this. If one cannot be pruned, none are.
   *
   * @returns prepared transaction whose result is the number pruned.
   */
  async prune(
    params: { proposalIds: readonly ProposalId[] },
    opts: OpenWriteOptions,
  ): Promise<PreparedTransaction<number>> {
    const { length } = params.proposalIds;
    if (length < 1 || length > LIMITS.maxPage) {
      throw new ValidationError(
        `proposalIds must have 1 to ${LIMITS.maxPage} entries, got ${length}`,
      );
    }
    return this.write(
      "prune_proposals",
      [enc.vec(params.proposalIds, (id) => proposalIdArg(id))],
      (v) => dec.u32(v, "pruned"),
      opts.source,
      opts,
    );
  }

  /**
   * Convert stored data after an upgrade. Anyone may do this; it does nothing
   * if the data is current. Needed when writes fail with `MigrationRequired`.
   *
   * @returns prepared transaction whose result is the storage version.
   */
  async migrate(opts: OpenWriteOptions): Promise<PreparedTransaction<number>> {
    return this.write("migrate", [], (v) => dec.u32(v, "storageVersion"), opts.source, opts);
  }

  /**
   * Bind a signer: writes on the returned object omit the acting member
   * (it is `signer.address`), and sign and submit immediately.
   *
   * @example
   * ```ts
   * const safe = client.treasury(id).connect(keypairSigner(secret));
   * const { result: proposalId } = await safe.proposePayment({ ... });
   * await safe.approve({ proposalId });
   * ```
   */
  connect(signer: TransactionSigner, submitOptions?: SubmitOptions): ConnectedTreasury {
    return new ConnectedTreasury(this, signer, submitOptions);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async read<T>(
    method: string,
    args: xdr.ScVal[],
    decode: (v: xdr.ScVal) => T,
    opts?: ReadOptions,
  ): Promise<T> {
    return (await this.readWithLedger(method, args, decode, opts)).result;
  }

  private readWithLedger<T>(
    method: string,
    args: xdr.ScVal[],
    decode: (v: xdr.ScVal) => T,
    opts: ReadOptions | undefined,
  ): Promise<{ result: T; latestLedger: number }> {
    return this.pipeline.read(this.contractId, method, args, decode, opts);
  }

  /** Simulate `balance(treasury)` on each token, isolating per-token failures. */
  private readBalances(
    tokens: readonly Address[],
    opts: ReadOptions | undefined,
  ): Promise<{ balance: TokenBalance; latestLedger: number }[]> {
    const id = enc.address(this.contractId);
    return Promise.all(
      tokens.map(async (token) => {
        try {
          // The contract accepts any address as a token, even an account.
          assertContractId(token, "token");
          const { result, latestLedger } = await this.pipeline.read(
            token,
            "balance",
            [id],
            (v) => dec.i128(v, "balance"),
            opts,
          );
          return { balance: { token, balance: result }, latestLedger };
        } catch (err) {
          // An abort cancels the whole read rather than being reported per token.
          if (opts?.signal?.aborted || !(err instanceof StellarSafeError)) throw err;
          return { balance: { token, error: tokenError(err) }, latestLedger: 0 };
        }
      }),
    );
  }

  private write<T>(
    method: string,
    args: xdr.ScVal[],
    decode: (v: xdr.ScVal) => T,
    actor: Address,
    opts: WriteOptions = {},
  ): Promise<PreparedTransaction<T>> {
    return this.pipeline.prepare(this.contractId, method, args, decode, {
      ...opts,
      source: opts.source ?? actor,
    });
  }

  /** A write whose first argument is the acting account. */
  private async act<T>(
    method: string,
    actor: Address,
    field: string,
    args: xdr.ScVal[],
    decode: (v: xdr.ScVal) => T,
    opts?: WriteOptions,
  ): Promise<PreparedTransaction<T>> {
    assertAccountId(actor, field);
    return this.write(method, [enc.address(actor), ...args], decode, actor, opts);
  }
}

const decodeProposalId = (v: xdr.ScVal): bigint => dec.u64(v, "proposalId");
const decodeProposals = (v: xdr.ScVal): Proposal[] => dec.vec(v, "proposals", decodeProposal);
const decodeAddresses = (v: xdr.ScVal): Address[] => dec.vec(v, "assets", dec.address);

function proposalIdArg(id: ProposalId): xdr.ScVal {
  return enc.u64(toU64(id, "proposalId"));
}

function proposalArgs({ ttl, metadataHash }: ProposalOptions): xdr.ScVal[] {
  const seconds = toU64(ttl, "ttl");
  if (seconds === 0n) throw new ValidationError("ttl must be greater than zero");
  return [enc.u64(seconds), enc.option(metadataHash, enc.hash, "metadataHash")];
}

/**
 * A {@link TreasuryClient} bound to a signer. Write methods sign and submit
 * immediately and resolve once the transaction is confirmed.
 */
export class ConnectedTreasury extends GovernanceProposals<object, TransactionResult<bigint>> {
  /** @internal */
  constructor(
    /** The underlying unbound client, for reads. */
    readonly client: TreasuryClient,
    readonly signer: TransactionSigner,
    private readonly submitOptions: SubmitOptions = {},
  ) {
    super();
  }

  get contractId(): Address {
    return this.client.contractId;
  }

  get address(): Address {
    return this.signer.address;
  }

  override propose(
    params: ProposalOptions & { action: KnownAction },
    opts?: WriteOptions,
  ): Promise<TransactionResult<bigint>> {
    return this.run(this.client.propose({ ...params, proposer: this.address }, opts));
  }

  proposePayment(
    params: ProposalOptions & Payment,
    opts?: WriteOptions,
  ): Promise<TransactionResult<bigint>> {
    return this.run(this.client.proposePayment({ ...params, proposer: this.address }, opts));
  }

  approve(
    params: { proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<TransactionResult<number>> {
    return this.run(this.client.approve({ ...params, approver: this.address }, opts));
  }

  revokeApproval(
    params: { proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<TransactionResult<void>> {
    return this.run(this.client.revokeApproval({ ...params, approver: this.address }, opts));
  }

  cancel(
    params: { proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<TransactionResult<void>> {
    return this.run(this.client.cancel({ ...params, caller: this.address }, opts));
  }

  execute(
    params: { proposalId: ProposalId },
    opts?: WriteOptions,
  ): Promise<TransactionResult<void>> {
    return this.run(this.client.execute({ ...params, executor: this.address }, opts));
  }

  pause(opts?: WriteOptions): Promise<TransactionResult<void>> {
    return this.run(this.client.pause({ guardian: this.address }, opts));
  }

  deposit(
    params: { token: Address; amount: bigint },
    opts?: WriteOptions,
  ): Promise<TransactionResult<void>> {
    return this.run(this.client.deposit({ ...params, from: this.address }, opts));
  }

  prune(
    params: { proposalIds: readonly ProposalId[] },
    opts?: WriteOptions,
  ): Promise<TransactionResult<number>> {
    return this.run(this.client.prune(params, { source: this.address, ...opts }));
  }

  migrate(opts?: WriteOptions): Promise<TransactionResult<number>> {
    return this.run(this.client.migrate({ source: this.address, ...opts }));
  }

  private async run<T>(prepared: Promise<PreparedTransaction<T>>): Promise<TransactionResult<T>> {
    return (await prepared).signAndSubmit(this.signer, this.submitOptions);
  }
}

/**
 * `ContractError` names describe the treasury's error codes, not a token's, so
 * a token contract's error is reported as a plain simulation failure.
 */
function tokenError(err: StellarSafeError): StellarSafeError {
  if (!(err instanceof ContractError)) return err;
  return new SimulationError(
    typeof err.cause === "string" ? err.cause : `Error(Contract, #${err.contractCode})`,
  );
}
