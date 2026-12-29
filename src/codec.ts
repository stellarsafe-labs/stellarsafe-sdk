/**
 * Strict ScVal encoders/decoders for the StellarSafe contract types.
 *
 * Encoding follows the Soroban SDK `#[contracttype]` conventions:
 * - structs → `ScMap` keyed by field-name symbols, sorted by key
 * - enum variants → `ScVec[Symbol(variant), ...fields]`
 * - integer enums (`ProposalStatus`) → `u32`
 * - `Map<Address, T>` → `ScMap` sorted by raw address
 * - `Option<T>` → `ScVoid` or the value
 *
 * Encoders check ranges and addresses and throw {@link ValidationError}.
 * Decoders validate every field and throw {@link DecodeError} with the full
 * field path (e.g. `proposal.approvals[2]`) when the contract returns
 * something unexpected, instead of passing malformed data to the caller.
 *
 * @module
 */
import { nativeToScVal, Address as StellarAddress, scValToBigInt, xdr } from "@stellar/stellar-sdk";
import { bytesToHex, hexToBytes } from "./encoding.js";
import {
  contractErrorName,
  DecodeError,
  describeContractError,
  ValidationError,
} from "./errors.js";
import { toRoleMask } from "./roles.js";
import type {
  Action,
  ApprovalTier,
  AssetPolicy,
  Budget,
  BudgetInit,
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
  ProposalStatus,
} from "./types.js";
import { assertAddress, assertBool, assertI128, assertU32, assertU64 } from "./validation.js";

type ScVal = xdr.ScVal;
type ScValOf<T extends ScVal["type"]> = Extract<ScVal, { type: T }>;

// ---------------------------------------------------------------------------
// Primitive encoders
// ---------------------------------------------------------------------------

type Encode<T> = (item: T, path: string) => ScVal;

export const enc = {
  u32: (v: number, path = "value"): ScVal => {
    assertU32(v, path);
    return xdr.ScVal.scvU32(v);
  },
  u64: (v: bigint, path = "value"): ScVal => {
    assertU64(v, path);
    return xdr.ScVal.scvU64(v);
  },
  i128: (v: bigint, path = "value"): ScVal => {
    assertI128(v, path);
    return nativeToScVal(v, { type: "i128" });
  },
  bool: (v: boolean, path = "value"): ScVal => {
    assertBool(v, path);
    return xdr.ScVal.scvBool(v);
  },
  symbol: (v: string): ScVal => xdr.ScVal.scvSymbol(v),
  string: (v: string): ScVal => xdr.ScVal.scvString(v),
  /** A 32-byte hash given as hex. */
  hash: (v: string, path = "hash"): ScVal => {
    if (typeof v !== "string" || !/^[0-9a-fA-F]{64}$/.test(v)) {
      throw new ValidationError(`${path} must be 32 bytes of hex, got ${JSON.stringify(v)}`);
    }
    return xdr.ScVal.scvBytes(hexToBytes(v, 32));
  },
  address: (v: string, path = "address"): ScVal => {
    assertAddress(v, path);
    return StellarAddress.fromString(v).toScVal();
  },
  vec: <T>(items: readonly T[], encode: Encode<T>, path = "items"): ScVal =>
    xdr.ScVal.scvVec(items.map((item, i) => encode(item, `${path}[${i}]`))),
  /** A variant of an enum with data, or of a unit-only `#[contracttype]` enum. */
  variant: (name: string, ...fields: ScVal[]): ScVal =>
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), ...fields]),
  option: <T>(value: T | undefined, encode: Encode<T>, path = "value"): ScVal =>
    value === undefined ? xdr.ScVal.scvVoid() : encode(value, path),
  /** Encode a struct as a symbol-keyed map with keys in sorted order. */
  struct: (fields: Record<string, ScVal>): ScVal =>
    xdr.ScVal.scvMap(
      Object.keys(fields)
        .sort()
        .map(
          (key) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: fields[key] as ScVal }),
        ),
    ),
  /**
   * Encode a `Map<Address, T>`. The host rejects maps whose keys are not in
   * its own order: accounts before contracts, then by raw bytes. That differs
   * from the order of the strkey text.
   */
  addressMap: <T>(
    items: readonly T[],
    key: (item: T) => string,
    encode: Encode<T>,
    path = "map",
  ): ScVal => {
    const entries = items.map((item, i) => {
      const address = enc.address(key(item), `${path}[${i}]`);
      return {
        sortKey: bytesToHex(address.toXdr()),
        entry: new xdr.ScMapEntry({ key: address, val: encode(item, `${path}[${i}]`) }),
      };
    });
    entries.sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
    entries.forEach((e, i) => {
      if (i > 0 && entries[i - 1]?.sortKey === e.sortKey) {
        throw new ValidationError(`${path} lists the same address twice`);
      }
    });
    return xdr.ScVal.scvMap(entries.map((e) => e.entry));
  },
};

// ---------------------------------------------------------------------------
// Primitive decoders
// ---------------------------------------------------------------------------

function expect<T extends ScVal["type"]>(val: ScVal, type: T, path: string): ScValOf<T> {
  if (val.type !== type) {
    throw new DecodeError(`${path}: expected ${type}, got ${val.type}`);
  }
  return val as ScValOf<T>;
}

export const dec = {
  u32: (v: ScVal, path: string): number => expect(v, "scvU32", path).u32,
  u64: (v: ScVal, path: string): bigint => expect(v, "scvU64", path).u64,
  i128: (v: ScVal, path: string): bigint => scValToBigInt(expect(v, "scvI128", path)),
  bool: (v: ScVal, path: string): boolean => expect(v, "scvBool", path).b,
  symbol: (v: ScVal, path: string): string => expect(v, "scvSymbol", path).sym.toString(),
  string: (v: ScVal, path: string): string => expect(v, "scvString", path).str.toString(),
  bytes: (v: ScVal, path: string): Uint8Array => expect(v, "scvBytes", path).bytes.value,
  address: (v: ScVal, path: string): string =>
    StellarAddress.fromScVal(expect(v, "scvAddress", path)).toString(),
  vec: <T>(v: ScVal, path: string, decode: (item: ScVal, path: string) => T): T[] =>
    (expect(v, "scvVec", path).vec ?? []).map((item, i) => decode(item, `${path}[${i}]`)),
  option: <T>(v: ScVal, path: string, decode: (item: ScVal, path: string) => T): T | undefined =>
    v.type === "scvVoid" ? undefined : decode(v, path),
  hash: (v: ScVal, path: string): string => {
    const bytes = dec.bytes(v, path);
    if (bytes.length !== 32) {
      throw new DecodeError(`${path}: expected 32 bytes, got ${bytes.length}`);
    }
    return bytesToHex(bytes);
  },
  /** Split an enum value into its variant name and fields. */
  variant: (v: ScVal, path: string): { name: string; fields: readonly ScVal[] } => {
    const [tag, ...fields] = expect(v, "scvVec", path).vec ?? [];
    if (tag === undefined) throw new DecodeError(`${path}: expected an enum variant, got []`);
    return { name: dec.symbol(tag, `${path}.tag`), fields };
  },
  addressMap: <T>(
    v: ScVal,
    path: string,
    decode: (address: string, value: ScVal, path: string) => T,
  ): T[] =>
    (expect(v, "scvMap", path).map ?? []).map((e, i) =>
      decode(dec.address(e.key, `${path}.<key ${i}>`), e.val, `${path}[${i}]`),
    ),
  /** Decode a symbol-keyed map into a field accessor that reports missing fields by path. */
  struct: (v: ScVal, path: string): StructReader => {
    const fields = new Map<string, ScVal>();
    for (const entry of expect(v, "scvMap", path).map ?? []) {
      fields.set(dec.symbol(entry.key, `${path}.<key>`), entry.val);
    }
    return {
      field<T>(name: string, decode: (item: ScVal, path: string) => T): T {
        const item = fields.get(name);
        if (item === undefined) {
          throw new DecodeError(`${path}: missing field "${name}"`);
        }
        return decode(item, `${path}.${name}`);
      },
      optional<T>(name: string, decode: (item: ScVal, path: string) => T): T | undefined {
        const item = fields.get(name);
        return item === undefined ? undefined : dec.option(item, `${path}.${name}`, decode);
      },
    };
  },
};

interface StructReader {
  field<T>(name: string, decode: (item: ScVal, path: string) => T): T;
  /** An `Option` field. Events leave out fields that are `None`. */
  optional<T>(name: string, decode: (item: ScVal, path: string) => T): T | undefined;
}

// ---------------------------------------------------------------------------
// Domain codecs
// ---------------------------------------------------------------------------

/** On-chain value of each status, by position. */
export const PROPOSAL_STATUSES = [
  "Pending",
  "Executed",
  "Cancelled",
  "Expired",
] as const satisfies readonly ProposalStatus[];

function encodeStatus(status: ProposalStatus): ScVal {
  return enc.u32(PROPOSAL_STATUSES.indexOf(status));
}

function decodeStatus(v: ScVal, path: string): ProposalStatus {
  const value = dec.u32(v, path);
  const status = PROPOSAL_STATUSES[value];
  if (status === undefined) throw new DecodeError(`${path}: unknown proposal status ${value}`);
  return status;
}

/** Encode members as the contract's `Map<Address, u32>`. */
export function encodeMembers(members: InitConfig["members"], path = "members"): ScVal {
  return enc.addressMap(
    members,
    (m) => m.address,
    (m, p) => enc.u32(toRoleMask(m.roles, `${p}.roles`)),
    path,
  );
}

export function decodeMembers(v: ScVal, path = "members"): Member[] {
  return dec.addressMap(v, path, (address, roles, p) => ({ address, roles: dec.u32(roles, p) }));
}

function encodeTier(t: ApprovalTier, path: string): ScVal {
  return enc.struct({
    min_amount: enc.i128(t.minAmount, `${path}.minAmount`),
    approvals: enc.u32(t.approvals, `${path}.approvals`),
  });
}

function decodeTier(v: ScVal, path: string): ApprovalTier {
  const s = dec.struct(v, path);
  return { minAmount: s.field("min_amount", dec.i128), approvals: s.field("approvals", dec.u32) };
}

export function encodeAssetPolicy(p: AssetPolicy, path = "policy"): ScVal {
  return enc.struct({
    max_amount: enc.i128(p.maxAmount, `${path}.maxAmount`),
    tiers: enc.vec(p.tiers, encodeTier, `${path}.tiers`),
  });
}

export function decodeAssetPolicy(v: ScVal, path = "policy"): AssetPolicy {
  const s = dec.struct(v, path);
  return {
    maxAmount: s.field("max_amount", dec.i128),
    tiers: s.field("tiers", (x, p) => dec.vec(x, p, decodeTier)),
  };
}

export function encodePaymentTimelock(t: PaymentTimelock, path = "timelock"): ScVal {
  return enc.struct({
    delay_from: enc.i128(t.delayFrom, `${path}.delayFrom`),
    delay: enc.u64(t.delay, `${path}.delay`),
  });
}

export function decodePaymentTimelock(v: ScVal, path = "timelock"): PaymentTimelock {
  const s = dec.struct(v, path);
  return { delayFrom: s.field("delay_from", dec.i128), delay: s.field("delay", dec.u64) };
}

/** Period kinds this SDK can write. */
export const PERIOD_TYPES = ["CalendarMonth", "Fixed", "CalendarQuarter"] as const;

export function encodePeriod(p: Period, path = "period"): ScVal {
  switch (p.type) {
    case "CalendarMonth":
    case "CalendarQuarter":
      return enc.variant(p.type);
    case "Fixed":
      return enc.variant("Fixed", enc.u64(p.seconds, `${path}.seconds`));
    default:
      throw new ValidationError(`${path}: unknown period ${JSON.stringify(p)}`);
  }
}

export function decodePeriod(v: ScVal, path = "period"): Period {
  const { name, fields } = dec.variant(v, path);
  switch (name) {
    case "CalendarMonth":
    case "CalendarQuarter":
      return { type: name };
    case "Fixed":
      return { type: name, seconds: dec.u64(arg(fields, 0, path), `${path}.seconds`) };
    default:
      return { type: "Unknown", name };
  }
}

export function encodeBudget(b: Budget, path = "budget"): ScVal {
  return enc.struct({
    limit: enc.i128(b.limit, `${path}.limit`),
    period: encodePeriod(b.period, `${path}.period`),
  });
}

export function decodeBudget(v: ScVal, path = "budget"): Budget {
  const s = dec.struct(v, path);
  return { limit: s.field("limit", dec.i128), period: s.field("period", decodePeriod) };
}

function encodeBudgetInit(b: BudgetInit, path: string): ScVal {
  return enc.struct({
    department: enc.u32(b.department, `${path}.department`),
    token: enc.address(b.token, `${path}.token`),
    budget: encodeBudget(b.budget, `${path}.budget`),
  });
}

export function decodeBudgetInit(v: ScVal, path: string): BudgetInit {
  const s = dec.struct(v, path);
  return {
    department: s.field("department", dec.u32),
    token: s.field("token", dec.address),
    budget: s.field("budget", decodeBudget),
  };
}

/** Encode a budget status (used by test fixtures and mock servers). */
export function encodeBudgetStatus(b: BudgetStatus): ScVal {
  return enc.struct({
    limit: enc.i128(b.limit),
    period: encodePeriod(b.period),
    window: enc.u64(b.window),
    spent: enc.i128(b.spent),
    remaining: enc.i128(b.remaining),
  });
}

export function decodeBudgetStatus(v: ScVal, path = "budget"): BudgetStatus {
  const s = dec.struct(v, path);
  return {
    limit: s.field("limit", dec.i128),
    period: s.field("period", decodePeriod),
    window: s.field("window", dec.u64),
    spent: s.field("spent", dec.i128),
    remaining: s.field("remaining", dec.i128),
  };
}

function encodePayment(p: Payment, path: string): ScVal {
  return enc.struct({
    token: enc.address(p.token, `${path}.token`),
    to: enc.address(p.to, `${path}.to`),
    amount: enc.i128(p.amount, `${path}.amount`),
    department: enc.u32(p.department, `${path}.department`),
  });
}

function decodePayment(v: ScVal, path: string): Payment {
  const s = dec.struct(v, path);
  return {
    token: s.field("token", dec.address),
    to: s.field("to", dec.address),
    amount: s.field("amount", dec.i128),
    department: s.field("department", dec.u32),
  };
}

function arg(fields: readonly ScVal[], index: number, path: string): ScVal {
  const field = fields[index];
  if (field === undefined) throw new DecodeError(`${path}: missing enum field ${index}`);
  return field;
}

type ActionOf<K extends KnownAction["type"]> = Extract<KnownAction, { type: K }>;
type FieldDecoder = <T>(index: number, name: string, decode: (v: ScVal, path: string) => T) => T;

/** One entry per contract `Action` variant: how to write and read its fields. */
const ACTIONS: {
  [K in KnownAction["type"]]: {
    encode: (action: ActionOf<K>, path: string) => ScVal[];
    decode: (field: FieldDecoder) => Omit<ActionOf<K>, "type">;
  };
} = {
  Payment: {
    encode: (a, p) => [encodePayment(a, p)],
    decode: (f) => f(0, "payment", decodePayment),
  },
  AddMember: {
    encode: (a, p) => [
      enc.address(a.member, `${p}.member`),
      enc.u32(toRoleMask(a.roles, `${p}.roles`)),
    ],
    decode: (f) => ({ member: f(0, "member", dec.address), roles: f(1, "roles", dec.u32) }),
  },
  UpdateMember: {
    encode: (a, p) => [
      enc.address(a.member, `${p}.member`),
      enc.u32(toRoleMask(a.roles, `${p}.roles`)),
    ],
    decode: (f) => ({ member: f(0, "member", dec.address), roles: f(1, "roles", dec.u32) }),
  },
  RemoveMember: {
    encode: (a, p) => [enc.address(a.member, `${p}.member`)],
    decode: (f) => ({ member: f(0, "member", dec.address) }),
  },
  SetGovernanceThreshold: {
    encode: (a, p) => [enc.u32(a.threshold, `${p}.threshold`)],
    decode: (f) => ({ threshold: f(0, "threshold", dec.u32) }),
  },
  SetMaxProposalTtl: {
    encode: (a, p) => [enc.u64(a.seconds, `${p}.seconds`)],
    decode: (f) => ({ seconds: f(0, "seconds", dec.u64) }),
  },
  SetAssetPolicy: {
    encode: (a, p) => [
      enc.address(a.token, `${p}.token`),
      encodeAssetPolicy(a.policy, `${p}.policy`),
    ],
    decode: (f) => ({
      token: f(0, "token", dec.address),
      policy: f(1, "policy", decodeAssetPolicy),
    }),
  },
  RemoveAssetPolicy: {
    encode: (a, p) => [enc.address(a.token, `${p}.token`)],
    decode: (f) => ({ token: f(0, "token", dec.address) }),
  },
  SetBudget: {
    encode: (a, p) => [
      enc.u32(a.department, `${p}.department`),
      enc.address(a.token, `${p}.token`),
      encodeBudget(a.budget, `${p}.budget`),
    ],
    decode: (f) => ({
      department: f(0, "department", dec.u32),
      token: f(1, "token", dec.address),
      budget: f(2, "budget", decodeBudget),
    }),
  },
  RemoveBudget: {
    encode: (a, p) => [
      enc.u32(a.department, `${p}.department`),
      enc.address(a.token, `${p}.token`),
    ],
    decode: (f) => ({
      department: f(0, "department", dec.u32),
      token: f(1, "token", dec.address),
    }),
  },
  SetAllowlistEnabled: {
    encode: (a, p) => [enc.bool(a.enabled, `${p}.enabled`)],
    decode: (f) => ({ enabled: f(0, "enabled", dec.bool) }),
  },
  SetRecipientAllowed: {
    encode: (a, p) => [
      enc.address(a.recipient, `${p}.recipient`),
      enc.bool(a.allowed, `${p}.allowed`),
    ],
    decode: (f) => ({
      recipient: f(0, "recipient", dec.address),
      allowed: f(1, "allowed", dec.bool),
    }),
  },
  Unpause: { encode: () => [], decode: () => ({}) },
  Upgrade: {
    encode: (a, p) => [enc.hash(a.wasmHash, `${p}.wasmHash`)],
    decode: (f) => ({ wasmHash: f(0, "wasmHash", dec.hash) }),
  },
  SetGovernanceDelay: {
    encode: (a, p) => [enc.u64(a.seconds, `${p}.seconds`)],
    decode: (f) => ({ seconds: f(0, "seconds", dec.u64) }),
  },
  SetIndependentExecutor: {
    encode: (a, p) => [enc.bool(a.enabled, `${p}.enabled`)],
    decode: (f) => ({ enabled: f(0, "enabled", dec.bool) }),
  },
  SetPaymentTimelock: {
    encode: (a, p) => [
      enc.address(a.token, `${p}.token`),
      encodePaymentTimelock(a.timelock, `${p}.timelock`),
    ],
    decode: (f) => ({
      token: f(0, "token", dec.address),
      timelock: f(1, "timelock", decodePaymentTimelock),
    }),
  },
  RemovePaymentTimelock: {
    encode: (a, p) => [enc.address(a.token, `${p}.token`)],
    decode: (f) => ({ token: f(0, "token", dec.address) }),
  },
};

/** Every action this SDK can propose. */
export const ACTION_TYPES = Object.freeze(Object.keys(ACTIONS)) as readonly KnownAction["type"][];

export function encodeAction(action: Action, path = "action"): ScVal {
  if (!Object.hasOwn(ACTIONS, action.type)) {
    throw new ValidationError(`${path}: unknown action type ${JSON.stringify(action.type)}`);
  }
  const known = action as KnownAction;
  const encode = ACTIONS[known.type].encode as (a: KnownAction, path: string) => ScVal[];
  return enc.variant(known.type, ...encode(known, path));
}

export function decodeAction(v: ScVal, path = "action"): Action {
  const { name, fields } = dec.variant(v, path);
  if (!Object.hasOwn(ACTIONS, name)) return { type: "Unknown", name };
  const type = name as KnownAction["type"];
  const data = ACTIONS[type].decode((index, field, decode) =>
    decode(arg(fields, index, path), `${path}.${field}`),
  );
  return { type, ...data } as KnownAction;
}

/** Encode a stored proposal (used by test fixtures and mock servers). */
export function encodeProposal(p: Proposal): ScVal {
  return enc.struct({
    id: enc.u64(p.id),
    proposer: enc.address(p.proposer),
    action: encodeAction(p.action),
    metadata_hash: enc.option(p.metadataHash, enc.hash),
    created_at: enc.u64(p.createdAt),
    expires_at: enc.u64(p.expiresAt),
    config_version: enc.u32(p.configVersion),
    approvals: enc.addressMap(
      p.approvals,
      (a) => a.approver,
      (a) => enc.u32(a.epoch),
    ),
    ready_at: enc.option(p.readyAt, enc.u64),
    ready_epoch: enc.u32(p.readyEpoch),
    status: encodeStatus(p.status),
    closed_at: enc.u64(p.closedAt ?? 0n),
  });
}

export function decodeProposal(v: ScVal, path = "proposal"): Proposal {
  const s = dec.struct(v, path);
  const closedAt = s.field("closed_at", dec.u64);
  return {
    id: s.field("id", dec.u64),
    proposer: s.field("proposer", dec.address),
    action: s.field("action", decodeAction),
    metadataHash: s.optional("metadata_hash", dec.hash),
    createdAt: s.field("created_at", dec.u64),
    expiresAt: s.field("expires_at", dec.u64),
    configVersion: s.field("config_version", dec.u32),
    approvals: s.field("approvals", (x, p) =>
      dec.addressMap(x, p, (approver, epoch, at) => ({ approver, epoch: dec.u32(epoch, at) })),
    ),
    readyAt: s.optional("ready_at", dec.u64),
    readyEpoch: s.field("ready_epoch", dec.u32),
    status: s.field("status", decodeStatus),
    closedAt: closedAt === 0n ? undefined : closedAt,
  };
}

/** Encode a proposal state (used by test fixtures and mock servers). */
export function encodeProposalState(
  s: Omit<ProposalState, "blockedBy"> & { blockedBy: { code: number } | undefined },
): ScVal {
  return enc.struct({
    status: encodeStatus(s.status),
    approvals: enc.u32(s.approvals),
    required: enc.u32(s.required),
    ready_at: enc.option(s.readyAt, enc.u64),
    blocked_by: enc.option(s.blockedBy?.code, enc.u32),
  });
}

export function decodeProposalState(v: ScVal, path = "state"): ProposalState {
  const s = dec.struct(v, path);
  const code = s.optional("blocked_by", dec.u32);
  return {
    status: s.field("status", decodeStatus),
    approvals: s.field("approvals", dec.u32),
    required: s.field("required", dec.u32),
    readyAt: s.optional("ready_at", dec.u64),
    blockedBy:
      code === undefined
        ? undefined
        : { code, name: contractErrorName(code), message: describeContractError(code) },
  };
}

/** Encode the treasury configuration (used by test fixtures and mock servers). */
export function encodeConfig(c: Config): ScVal {
  return enc.struct({
    governance_threshold: enc.u32(c.governanceThreshold),
    governance_delay: enc.u64(c.governanceDelay),
    max_proposal_ttl: enc.u64(c.maxProposalTtl),
    allowlist_enabled: enc.bool(c.allowlistEnabled),
    paused: enc.bool(c.paused),
    version: enc.u32(c.version),
  });
}

export function decodeConfig(v: ScVal, path = "config"): Config {
  const s = dec.struct(v, path);
  return {
    governanceThreshold: s.field("governance_threshold", dec.u32),
    governanceDelay: s.field("governance_delay", dec.u64),
    maxProposalTtl: s.field("max_proposal_ttl", dec.u64),
    allowlistEnabled: s.field("allowlist_enabled", dec.bool),
    paused: s.field("paused", dec.bool),
    version: s.field("version", dec.u32),
  };
}

/** Encode the constructor argument. */
export function encodeInitConfig(c: InitConfig, path = "init"): ScVal {
  return enc.struct({
    members: encodeMembers(c.members, `${path}.members`),
    governance_threshold: enc.u32(c.governanceThreshold, `${path}.governanceThreshold`),
    governance_delay: enc.u64(c.governanceDelay, `${path}.governanceDelay`),
    max_proposal_ttl: enc.u64(c.maxProposalTtl, `${path}.maxProposalTtl`),
    allowlist_enabled: enc.bool(c.allowlistEnabled, `${path}.allowlistEnabled`),
    allowlist: enc.vec(c.allowlist, enc.address, `${path}.allowlist`),
    asset_policies: enc.addressMap(
      c.assetPolicies,
      (a) => a.token,
      (a, p) => encodeAssetPolicy(a.policy, `${p}.policy`),
      `${path}.assetPolicies`,
    ),
    budgets: enc.vec(c.budgets, encodeBudgetInit, `${path}.budgets`),
  });
}
