/**
 * Entry point: {@link StellarSafeClient}.
 *
 * @module
 */
import { Operation, rpc, Address as StellarAddress } from "@stellar/stellar-sdk";
import { dec, encodeInitConfig } from "./codec.js";
import { bytesToHex, hexToBytes } from "./encoding.js";
import { type RestoreRequiredError, StellarSafeError, ValidationError } from "./errors.js";
import {
  decodeEvent,
  eventTopicFilter,
  type StellarSafeEventType,
  type StellarSafeEventWithMeta,
} from "./events.js";
import { isNetworkName, NETWORKS, type NetworkName } from "./networks.js";
import { validateInitConfig } from "./policy.js";
import { type RetryOptions, sleep } from "./retry.js";
import {
  type PreparedTransaction,
  type PrepareOptions,
  type RpcCallInfo,
  type RpcClient,
  TransactionPipeline,
} from "./transaction.js";
import { type ReadOptions, TreasuryClient } from "./treasury.js";
import type { InitConfig, TreasurySnapshot } from "./types.js";
import { assertAccountId, assertContractId } from "./validation.js";

/** Options for {@link StellarSafeClient}. */
export interface StellarSafeClientOptions {
  /**
   * Built-in network name, or `"custom"` together with `networkPassphrase`.
   */
  readonly network: NetworkName | "custom";
  /** Soroban RPC URL. Required for mainnet and custom networks. */
  readonly rpcUrl?: string;
  /** Required when `network` is `"custom"`; must match the network's passphrase otherwise. */
  readonly networkPassphrase?: string;
  /** Allow `http://` RPC URLs. Only for local development. Default `false`. */
  readonly allowHttp?: boolean;
  /** Extra HTTP headers sent with every RPC request (e.g. an API key). */
  readonly headers?: Record<string, string>;
  /** Per-request RPC timeout in ms. Default 30_000. */
  readonly timeoutMs?: number;
  /** Retry policy for transient RPC failures. */
  readonly retry?: RetryOptions;
  /**
   * Called after each SDK RPC attempt, including retries. Only the metadata in
   * {@link RpcCallInfo} is shared. Hook failures are ignored, and the SDK does
   * not wait for promises returned by the hook.
   */
  readonly onRpcCall?: (info: RpcCallInfo) => void;
  /**
   * Use this RPC client instead of creating one from `rpcUrl`. Useful for
   * sharing a connection, custom transports and testing.
   */
  readonly rpc?: RpcClient;
}

/** Request for {@link StellarSafeClient.getEvents}. Provide exactly one of `startLedger` or `cursor`. */
export interface GetEventsOptions {
  /** Treasury contract ids to watch (1–25). */
  readonly contractIds: readonly string[];
  /** Only these event types. Default: all. */
  readonly types?: readonly StellarSafeEventType[];
  /** First ledger to scan (inclusive). */
  readonly startLedger?: number;
  /** Resume after a previous page; use the `cursor` returned by the last call. */
  readonly cursor?: string;
  /** Page size, 1–10_000. Default 100. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** A page of decoded events. */
export interface EventPage {
  readonly events: StellarSafeEventWithMeta[];
  /** Pass to the next {@link GetEventsOptions.cursor} to continue. */
  readonly cursor: string;
  readonly latestLedger: number;
  /** Oldest ledger the RPC server still retains events for. */
  readonly oldestLedger: number;
  /** Raw events scanned for this page, including skipped events of unknown types. */
  readonly scanned: number;
}

/** Parameters for {@link StellarSafeClient.deployTreasury}. */
export interface DeployTreasuryParams {
  /** Hex SHA-256 of the uploaded treasury wasm (see {@link StellarSafeClient.uploadWasm}). */
  readonly wasmHash: string;
  /** Starting members, rules and budgets. */
  readonly init: InitConfig;
  /**
   * 32-byte hex salt. Together with the deployer it determines the contract
   * id. Default: random.
   */
  readonly salt?: string;
}

/** Options for deploy, upload and restore transactions. `source` signs and pays. */
export type DeployOptions = PrepareOptions;

/** Options for {@link StellarSafeClient.streamEvents}. */
export interface StreamEventsOptions extends Omit<GetEventsOptions, "limit"> {
  /** Delay between polls when caught up, in ms. Default 5_000. */
  readonly pollIntervalMs?: number;
  /** Page size per poll. Default 100. */
  readonly pageSize?: number;
}

const MAX_FILTERS = 5;
const MAX_PER_FILTER = 5;

/**
 * Client for StellarSafe treasuries on a Stellar network.
 *
 * @example
 * ```ts
 * const client = new StellarSafeClient({ network: "testnet" });
 * const treasury = await client.getTreasury("C…");
 * console.log(treasury.config, treasury.recentProposals);
 * ```
 */
export class StellarSafeClient {
  readonly networkPassphrase: string;
  readonly rpc: RpcClient;
  private readonly pipeline: TransactionPipeline;

  constructor(options: StellarSafeClientOptions) {
    const { network } = options;
    let passphrase: string;
    let defaultRpcUrl: string | undefined;
    if (network === "custom") {
      if (!options.networkPassphrase) {
        throw new StellarSafeError(
          "INVALID_CONFIG",
          'networkPassphrase is required when network is "custom"',
        );
      }
      passphrase = options.networkPassphrase;
    } else if (isNetworkName(network)) {
      passphrase = NETWORKS[network].networkPassphrase;
      defaultRpcUrl = NETWORKS[network].defaultRpcUrl;
      if (options.networkPassphrase !== undefined && options.networkPassphrase !== passphrase) {
        throw new StellarSafeError(
          "INVALID_CONFIG",
          `networkPassphrase does not match the "${network}" network`,
        );
      }
    } else {
      throw new StellarSafeError("INVALID_CONFIG", `Unknown network "${String(network)}"`);
    }
    this.networkPassphrase = passphrase;

    if (options.rpc) {
      this.rpc = options.rpc;
    } else {
      const url = options.rpcUrl ?? defaultRpcUrl;
      if (!url) {
        throw new StellarSafeError(
          "INVALID_CONFIG",
          `rpcUrl is required for the "${network}" network`,
        );
      }
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new StellarSafeError("INVALID_CONFIG", `rpcUrl is not a valid URL: ${url}`);
      }
      const allowHttp = options.allowHttp ?? network === "local";
      if (parsed.protocol === "http:" && !allowHttp) {
        throw new StellarSafeError(
          "INVALID_CONFIG",
          "rpcUrl uses http://; set allowHttp: true for local development only",
        );
      }
      this.rpc = new rpc.Server(url, {
        allowHttp,
        timeout: options.timeoutMs ?? 30_000,
        ...(options.headers ? { headers: options.headers } : {}),
      });
    }

    this.pipeline = new TransactionPipeline({
      rpc: this.rpc,
      networkPassphrase: passphrase,
      retry: options.retry ?? {},
      onRpcCall: options.onRpcCall,
    });
  }

  /** A typed client for one treasury contract. Does not make any network calls. */
  treasury(contractId: string): TreasuryClient {
    assertContractId(contractId, "contractId");
    return new TreasuryClient(this.pipeline, contractId);
  }

  /** Read a treasury's config, members, token rules, recent proposals and balances. */
  async getTreasury(contractId: string, opts?: ReadOptions): Promise<TreasurySnapshot> {
    return this.treasury(contractId).getSnapshot(opts);
  }

  /**
   * Upload contract wasm to the network so treasuries can be deployed from
   * it. Uploading the same wasm twice is harmless.
   *
   * @returns prepared transaction whose result is the wasm hash (hex).
   */
  async uploadWasm(wasm: Uint8Array, opts: DeployOptions): Promise<PreparedTransaction<string>> {
    if (!(wasm instanceof Uint8Array) || wasm.length === 0) {
      throw new ValidationError("wasm must be a non-empty Uint8Array");
    }
    return this.pipeline.prepareOperation(
      Operation.uploadContractWasm({ wasm }),
      (v) => bytesToHex(dec.bytes(v, "wasmHash")),
      opts,
    );
  }

  /**
   * Deploy a new treasury. Setup runs in the contract constructor, in the
   * same transaction as deployment, so it cannot be front-run. The account
   * that deploys gets no special rights: only `init.members` control the treasury.
   *
   * @returns prepared transaction whose result is the new treasury contract id.
   *
   * @example
   * ```ts
   * const tx = await client.deployTreasury({ wasmHash, init }, { source: me });
   * const { result: treasuryId } = await tx.signAndSubmit(wallet);
   * ```
   */
  async deployTreasury(
    params: DeployTreasuryParams,
    opts: DeployOptions,
  ): Promise<PreparedTransaction<string>> {
    assertAccountId(opts.source, "source");
    const wasmHash = hexToBytes(params.wasmHash, 32);
    validateInitConfig(params.init);
    const salt =
      params.salt === undefined
        ? globalThis.crypto.getRandomValues(new Uint8Array(32))
        : hexToBytes(params.salt, 32);
    return this.pipeline.prepareOperation(
      Operation.createCustomContract({
        address: StellarAddress.fromString(opts.source),
        wasmHash,
        salt,
        constructorArgs: [encodeInitConfig(params.init)],
      }),
      (v) => dec.address(v, "contractId"),
      opts,
    );
  }

  /**
   * Build the transaction that restores archived contract state reported by
   * a {@link RestoreRequiredError}. Sign and submit it, then retry the call.
   */
  prepareRestore(
    error: RestoreRequiredError,
    opts: DeployOptions,
  ): Promise<PreparedTransaction<void>> {
    return this.pipeline.prepareRestore(error, opts);
  }

  /** Confirm the RPC server is on the configured network. Writes do this automatically. */
  verifyNetwork(opts?: ReadOptions): Promise<void> {
    return this.pipeline.verifyNetwork(opts?.signal);
  }

  /**
   * Latest ledger sequence and close time. Use `closeTime` as "now" for
   * expiry and spending-period calculations: the contract uses ledger time,
   * not your machine's clock.
   */
  async getLedgerTime(opts?: ReadOptions): Promise<{ sequence: number; closeTime: bigint }> {
    const latest = await this.pipeline.call(
      "getLatestLedger",
      (r) => r.getLatestLedger(),
      opts?.signal,
    );
    return { sequence: latest.sequence, closeTime: BigInt(latest.closeTime) };
  }

  /** Fetch one page of StellarSafe events. */
  async getEvents(options: GetEventsOptions): Promise<EventPage> {
    const filters = buildFilters(options.contractIds, options.types);
    const limit = options.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
      throw new ValidationError(`limit must be an integer between 1 and 10000, got ${limit}`);
    }
    let request: rpc.Api.GetEventsRequest;
    if (options.cursor !== undefined && options.startLedger === undefined) {
      request = { filters, cursor: options.cursor, limit };
    } else if (options.startLedger !== undefined && options.cursor === undefined) {
      if (!Number.isInteger(options.startLedger) || options.startLedger < 1) {
        throw new ValidationError("startLedger must be a positive integer");
      }
      request = { filters, startLedger: options.startLedger, limit };
    } else {
      throw new ValidationError("Provide exactly one of startLedger or cursor");
    }
    const res = await this.pipeline.call("getEvents", (r) => r.getEvents(request), options.signal);
    const events: StellarSafeEventWithMeta[] = [];
    for (const e of res.events) {
      const decoded = decodeEvent({ topics: e.topic, value: e.value });
      if (!decoded) continue;
      events.push({
        ...decoded,
        meta: {
          id: e.id,
          contractId: e.contractId?.contractId() ?? "",
          ledger: e.ledger,
          ledgerClosedAt: e.ledgerClosedAt,
          txHash: e.txHash,
        },
      });
    }
    return {
      events,
      cursor: res.cursor,
      latestLedger: res.latestLedger,
      oldestLedger: res.oldestLedger,
      scanned: res.events.length,
    };
  }

  /**
   * Continuously yield StellarSafe events, polling when caught up.
   *
   * Stops when `signal` aborts (the iterator then throws an `ABORTED`
   * error — wrap in try/catch or use `for await` with `break`). Persist
   * `event.meta.id` or the page cursor to resume after a restart.
   *
   * @example
   * ```ts
   * const ac = new AbortController();
   * for await (const event of client.streamEvents({ contractIds: [id], startLedger, signal: ac.signal })) {
   *   if (event.type === "payment_executed") console.log("paid", event.data.amount);
   * }
   * ```
   */
  async *streamEvents(
    options: StreamEventsOptions,
  ): AsyncGenerator<StellarSafeEventWithMeta, void, void> {
    const interval = options.pollIntervalMs ?? 5_000;
    const base = {
      contractIds: options.contractIds,
      limit: options.pageSize ?? 100,
      ...(options.types ? { types: options.types } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    };
    let page = await this.getEvents({
      ...base,
      ...(options.cursor !== undefined
        ? { cursor: options.cursor }
        : options.startLedger !== undefined
          ? { startLedger: options.startLedger }
          : {}),
    });
    for (;;) {
      yield* page.events;
      if (page.scanned < base.limit) {
        await sleep(interval, options.signal);
      }
      page = await this.getEvents({ ...base, cursor: page.cursor });
    }
  }
}

function buildFilters(
  contractIds: readonly string[],
  types: readonly StellarSafeEventType[] | undefined,
): rpc.Api.EventFilter[] {
  if (contractIds.length === 0) {
    throw new ValidationError("contractIds must contain at least one contract id");
  }
  contractIds.forEach((id, i) => {
    assertContractId(id, `contractIds[${i}]`);
  });
  const topics = eventTopicFilter(types);
  const filters: rpc.Api.EventFilter[] = [];
  for (const ids of chunk(contractIds, MAX_PER_FILTER)) {
    for (const t of chunk(topics, MAX_PER_FILTER)) {
      filters.push({ type: "contract", contractIds: ids, topics: t });
    }
  }
  if (filters.length > MAX_FILTERS) {
    throw new ValidationError(
      `Too many contracts/event types for one request (needs ${filters.length} filters, RPC allows ${MAX_FILTERS}). ` +
        "Watch fewer contracts per call, or omit `types` to match all events.",
    );
  }
  return filters;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
