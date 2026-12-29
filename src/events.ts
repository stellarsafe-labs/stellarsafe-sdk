/**
 * Decoding of StellarSafe contract events.
 *
 * An event's first topic is its name, such as `proposal_created`. Nothing in
 * an event proves which contract emitted it, so always filter by contract id;
 * `StellarSafeClient.getEvents` and transaction results do.
 *
 * @module
 */
import type { xdr } from "@stellar/stellar-sdk";
import {
  dec,
  decodeAction,
  decodeAssetPolicy,
  decodeBudgetInit,
  decodeConfig,
  decodeMembers,
  enc,
} from "./codec.js";
import { DecodeError } from "./errors.js";
import type { Action, Address, AssetPolicy, BudgetInit, Config, Member, Payment } from "./types.js";

/** Payloads keyed by event type. */
export interface EventPayloads {
  /** The full starting state, emitted once by the constructor. */
  treasury_initialized: {
    config: Config;
    members: Member[];
    assetPolicies: { token: Address; policy: AssetPolicy }[];
    /** In the order applied: for a repeated (department, token) pair the last entry wins. */
    budgets: BudgetInit[];
    allowlist: Address[];
  };
  proposal_created: {
    proposalId: bigint;
    proposer: Address;
    action: Action;
    expiresAt: bigint;
    configVersion: number;
    metadataHash: string | undefined;
  };
  /** `approvals` is the number that count after this one. */
  proposal_approved: { proposalId: bigint; approver: Address; approvals: number };
  /** A timelocked proposal got its approvals and can execute at `readyAt`. */
  proposal_ready: { proposalId: bigint; readyAt: bigint };
  approval_revoked: { proposalId: bigint; approver: Address };
  proposal_cancelled: { proposalId: bigint; by: Address };
  proposal_executed: { proposalId: bigint; executor: Address };
  /** `windowSpent` is the department's total in `window`, including this payment. */
  payment_executed: Payment & { proposalId: bigint; window: bigint; windowSpent: bigint };
  /** A governance action was executed; `version` is the new `Config.version`. */
  config_updated: { proposalId: bigint; version: number; action: Action };
  paused: { by: Address };
  /** Only trust deposits of tokens you recognise: any contract can pose as a token. */
  deposited: { token: Address; from: Address; amount: bigint };
  /** A closed proposal was deleted from storage. */
  proposal_pruned: { proposalId: bigint };
  storage_migrated: { from: number; to: number };
}

export type StellarSafeEventType = keyof EventPayloads;

/** Where and when an event was emitted. Present for events fetched from RPC. */
export interface EventMeta {
  /** RPC event id, usable as a stable unique key and as a pagination cursor. */
  readonly id: string;
  readonly contractId: Address;
  readonly ledger: number;
  /** ISO-8601 ledger close time. */
  readonly ledgerClosedAt: string;
  readonly txHash: string;
}

/** A decoded StellarSafe event: `{ type, data }` discriminated union. */
export type StellarSafeEvent = {
  [K in StellarSafeEventType]: { readonly type: K; readonly data: EventPayloads[K] };
}[StellarSafeEventType];

/** A decoded event together with its on-chain location. */
export type StellarSafeEventWithMeta = StellarSafeEvent & { readonly meta: EventMeta };

/** Raw event shape: topics and data as ScVals. */
export interface RawEvent {
  readonly topics: readonly xdr.ScVal[];
  readonly value: xdr.ScVal;
}

/** Reads topics (by position after the name) and data fields of one event. */
class EventReader {
  constructor(
    private readonly type: string,
    private readonly raw: RawEvent,
  ) {}

  topic<T>(index: number, decode: (v: xdr.ScVal, path: string) => T): T {
    const t = this.raw.topics[index];
    if (t === undefined) throw new DecodeError(`event ${this.type}: missing topic ${index}`);
    return decode(t, `${this.type}.topics[${index}]`);
  }

  get data() {
    return dec.struct(this.raw.value, `${this.type}.data`);
  }

  get proposalId(): bigint {
    return this.topic(1, dec.u64);
  }
}

const DECODERS: { [K in StellarSafeEventType]: (e: EventReader) => EventPayloads[K] } = {
  treasury_initialized: ({ data }) => ({
    config: data.field("config", decodeConfig),
    members: data.field("members", decodeMembers),
    assetPolicies: data.field("asset_policies", (v, p) =>
      dec.addressMap(v, p, (token, policy, at) => ({
        token,
        policy: decodeAssetPolicy(policy, at),
      })),
    ),
    budgets: data.field("budgets", (v, p) => dec.vec(v, p, decodeBudgetInit)),
    allowlist: data.field("allowlist", (v, p) => dec.vec(v, p, dec.address)),
  }),
  proposal_created: (e) => {
    const { data } = e;
    return {
      proposalId: e.proposalId,
      proposer: e.topic(2, dec.address),
      action: data.field("action", decodeAction),
      expiresAt: data.field("expires_at", dec.u64),
      configVersion: data.field("config_version", dec.u32),
      metadataHash: data.optional("metadata_hash", dec.hash),
    };
  },
  proposal_approved: (e) => ({
    proposalId: e.proposalId,
    approver: e.topic(2, dec.address),
    approvals: e.data.field("approvals", dec.u32),
  }),
  proposal_ready: (e) => ({
    proposalId: e.proposalId,
    readyAt: e.data.field("ready_at", dec.u64),
  }),
  approval_revoked: (e) => ({ proposalId: e.proposalId, approver: e.topic(2, dec.address) }),
  proposal_cancelled: (e) => ({
    proposalId: e.proposalId,
    by: e.data.field("by", dec.address),
  }),
  proposal_executed: (e) => ({
    proposalId: e.proposalId,
    executor: e.data.field("executor", dec.address),
  }),
  payment_executed: (e) => {
    const { data } = e;
    return {
      proposalId: e.proposalId,
      token: e.topic(2, dec.address),
      to: data.field("to", dec.address),
      amount: data.field("amount", dec.i128),
      department: data.field("department", dec.u32),
      window: data.field("window", dec.u64),
      windowSpent: data.field("window_spent", dec.i128),
    };
  },
  config_updated: (e) => {
    const { data } = e;
    return {
      proposalId: e.proposalId,
      version: data.field("version", dec.u32),
      action: data.field("action", decodeAction),
    };
  },
  paused: (e) => ({ by: e.data.field("by", dec.address) }),
  deposited: (e) => ({
    token: e.topic(1, dec.address),
    from: e.topic(2, dec.address),
    amount: e.data.field("amount", dec.i128),
  }),
  proposal_pruned: (e) => ({ proposalId: e.proposalId }),
  storage_migrated: ({ data }) => ({
    from: data.field("from", dec.u32),
    to: data.field("to", dec.u32),
  }),
};

/** All event names emitted by the contract. */
export const EVENT_TYPES = Object.freeze(Object.keys(DECODERS)) as readonly StellarSafeEventType[];

/**
 * Decode a raw contract event. Check that a treasury emitted it first.
 *
 * @returns the decoded event, or `undefined` if its name is unknown to this
 *   SDK version (so indexers keep working when the contract adds new events).
 * @throws {DecodeError} if a known event has a malformed payload.
 */
export function decodeEvent(raw: RawEvent): StellarSafeEvent | undefined {
  const [name] = raw.topics;
  if (name?.type !== "scvSymbol") return undefined;
  const type = name.sym.toString();
  if (!Object.hasOwn(DECODERS, type)) return undefined;
  const data = DECODERS[type as StellarSafeEventType](new EventReader(type, raw));
  return { type, data } as StellarSafeEvent;
}

/** Build the RPC topic filter (base64 XDR segments) for some event types. Default: all events. */
export function eventTopicFilter(types?: readonly StellarSafeEventType[]): string[][] {
  // "**" matches zero or more trailing topics.
  if (!types || types.length === 0) return [["**"]];
  return types.map((type) => [enc.symbol(type).toXdr("base64"), "**"]);
}
