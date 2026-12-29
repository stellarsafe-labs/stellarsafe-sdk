/**
 * Conformance between the SDK and the compiled contract.
 *
 * Works from the interface spec embedded in the released wasm pinned by
 * contract.lock.json. It covers every function, type, error and event in the
 * spec, in both directions: anything the contract has and the SDK does not
 * know (or the reverse) fails here, offline.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { xdr } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { parseLock } from "../../scripts/sync-contract-wasm.js";
import {
  dec,
  decodeBudget,
  decodeBudgetInit,
  decodePeriod,
  enc,
  encodeBudget,
  encodePeriod,
  PERIOD_TYPES,
  PROPOSAL_STATUSES,
} from "../../src/codec.js";
import {
  ACTION_TYPES,
  ContractErrorCode,
  decodeAction,
  decodeAssetPolicy,
  decodeBudgetStatus,
  decodeConfig,
  decodeEvent,
  decodeMembers,
  decodePaymentTimelock,
  decodeProposal,
  decodeProposalState,
  EVENT_TYPES,
  encodeAction,
  encodeAssetPolicy,
  encodeBudgetStatus,
  encodeConfig,
  encodeInitConfig,
  encodeMembers,
  encodePaymentTimelock,
  encodeProposal,
  encodeProposalState,
  StellarSafeClient,
} from "../../src/index.js";
import { type FakeRpc, fakeRpc } from "../helpers/fake-rpc.js";
import {
  APPROVER,
  EXECUTOR,
  GUARDIAN,
  HASH,
  makeInit,
  PROPOSER,
  RECIPIENT,
  TREASURY_ID,
  USDC,
} from "../helpers/fixtures.js";
import {
  conforms,
  events,
  okType,
  sampleEvents,
  samples,
  spec,
  type TypeDef,
  udt,
  udts,
  WASM,
} from "../helpers/spec.js";

const camel = (s: string) => s.replace(/_(.)/g, (_, c: string) => c.toUpperCase());
const udtType = (name: string) => ({ type: "scSpecTypeUdt", udt: { name } }) as unknown as TypeDef;
const names = (xs: Iterable<string>) => [...xs].sort();

/** How the SDK reads and writes each contract type. */
const CODECS: Record<string, (v: xdr.ScVal) => xdr.ScVal> = {
  Action: (v) => encodeAction(decodeAction(v)),
  // These three only occur inside other types, so read them back out of one.
  Payment: (v) => at(CODECS.Action?.(enc.variant("Payment", v)), 1),
  ApprovalTier: (v) => {
    const policy = enc.struct({ max_amount: enc.i128(1n), tiers: enc.vec([v], (t) => t) });
    return at(field(CODECS.AssetPolicy?.(policy), "tiers"), 0);
  },
  BudgetInit: (v) => {
    const init = encodeInitConfig(makeInit({ budgets: [decodeBudgetInit(v, "budget")] }));
    return at(field(init, "budgets"), 0);
  },
  AssetPolicy: (v) => encodeAssetPolicy(decodeAssetPolicy(v)),
  Budget: (v) => encodeBudget(decodeBudget(v)),
  BudgetStatus: (v) => encodeBudgetStatus(decodeBudgetStatus(v)),
  Config: (v) => encodeConfig(decodeConfig(v)),
  InitConfig: () => encodeInitConfig(makeInit()), // write-only: checked with `conforms`
  PaymentTimelock: (v) => encodePaymentTimelock(decodePaymentTimelock(v)),
  Period: (v) => encodePeriod(decodePeriod(v)),
  Proposal: (v) => encodeProposal(decodeProposal(v)),
  ProposalState: (v) => encodeProposalState(decodeProposalState(v)),
  ProposalStatus: (v) => v, // checked against PROPOSAL_STATUSES below
};

function at(v: xdr.ScVal | undefined, index: number): xdr.ScVal {
  return (v?.type === "scvVec" ? v.vec?.[index] : undefined) as xdr.ScVal;
}

function field(v: xdr.ScVal | undefined, name: string): xdr.ScVal {
  const entries = v?.type === "scvMap" ? (v.map ?? []) : [];
  return entries.find((e) => e.key.type === "scvSymbol" && e.key.sym.toString() === name)
    ?.val as xdr.ScVal;
}

describe("contract interface conformance", () => {
  it("uses the pinned contract release", () => {
    const lock = parseLock(
      readFileSync(new URL("../../contract.lock.json", import.meta.url), "utf8"),
    );
    expect(createHash("sha256").update(WASM).digest("hex")).toBe(lock.wasm.sha256);
  });

  it("error codes match the contract exactly", () => {
    const fromWasm = Object.fromEntries(spec.errorCases().map((e) => [e.name.toString(), e.value]));
    expect(ContractErrorCode).toEqual(fromWasm);
  });

  describe("types", () => {
    it("the SDK knows every type", () => {
      expect(names(Object.keys(CODECS))).toEqual(names(udts.keys()));
    });

    it("the SDK knows every variant", () => {
      const cases = (name: string) => {
        const t = udt(name);
        if (t.kind === "struct") throw new Error(`${name} is not an enum`);
        return t.cases.map((c) => c.name);
      };
      expect(ACTION_TYPES).toEqual(cases("Action"));
      expect(PERIOD_TYPES).toEqual(cases("Period"));
      expect(PROPOSAL_STATUSES).toEqual(cases("ProposalStatus"));
      const status = udt("ProposalStatus");
      expect(status.kind === "enum" && status.cases.map((c) => c.value)).toEqual([0, 1, 2, 3]);
    });

    it.each(names(udts.keys()))("%s survives a decode and encode unchanged", (name) => {
      const type = udtType(name);
      const values = samples(type);
      expect(values.length).toBeGreaterThan(0);
      for (const value of values) {
        conforms(value, type, name);
        const encoded = CODECS[name]?.(value) as xdr.ScVal;
        conforms(encoded, type, name);
        if (name !== "InitConfig") expect(encoded.toXdr("base64")).toBe(value.toXdr("base64"));
      }
    });
  });

  describe("events", () => {
    it("the SDK knows every event", () => {
      expect(names(EVENT_TYPES)).toEqual(names(events.keys()));
    });

    it.each(names(events.keys()))("decodes every field of %s", (name) => {
      for (const { none, ...raw } of sampleEvents(name)) {
        const event = decodeEvent(raw);
        expect(event?.type).toBe(name);
        const expected = (events.get(name) ?? []).map((p) =>
          p.name === "id" ? "proposalId" : camel(p.name),
        );
        const data = event?.data as Record<string, unknown>;
        expect(names(Object.keys(data))).toEqual(names(expected));
        for (const [key, value] of Object.entries(data)) {
          expect(value === undefined, `${name}.${key}`).toBe(none.map(camel).includes(key));
        }
      }
    });
  });

  describe("functions", () => {
    let rpc: FakeRpc;
    let client: StellarSafeClient;

    beforeEach(() => {
      rpc = fakeRpc();
      // Answer every call with a sample of the contract's return type.
      const answer = (method: string): xdr.ScVal => {
        const type =
          method === "balance" ? ({ type: "scSpecTypeI128" } as TypeDef) : okTypeOrVoid(method);
        return samples(type)[0] as xdr.ScVal;
      };
      rpc.handlers = new Proxy(
        {},
        { get: (_t, name: string) => () => answer(name), has: () => true },
      );
      client = new StellarSafeClient({ network: "testnet", rpc });
    });

    it("the SDK calls every function with the right arguments", async () => {
      const safe = client.treasury(TREASURY_ID);
      const proposer = PROPOSER.publicKey();
      const approver = APPROVER.publicKey();
      const executor = EXECUTOR.publicKey();
      const payment = { token: USDC, to: RECIPIENT, amount: 1n, department: 1 };

      await safe.getConfig();
      await safe.getMembers();
      await safe.getRoles(approver);
      await safe.getPolicyAssets();
      await safe.getAssetPolicy(USDC);
      await safe.getPaymentTimelock(USDC);
      await safe.getBudget(1, USDC);
      await safe.isRecipientAllowed(RECIPIENT);
      await safe.getIndependentExecutor();
      await safe.getProposal(0n);
      await safe.getProposalState(0n);
      await safe.getProposalCount();
      await safe.listProposals();
      await safe.getContractVersion();
      await safe.getStorageVersion();
      await safe.getBalances({ tokens: [USDC] });
      await safe.propose({ proposer, action: { type: "Unpause" }, ttl: 60n });
      await safe.proposePayment({ proposer, ...payment, ttl: 60n, metadataHash: HASH });
      await safe.approve({ approver, proposalId: 0n });
      await safe.revokeApproval({ approver, proposalId: 0n });
      await safe.cancel({ caller: proposer, proposalId: 0n });
      await safe.execute({ executor, proposalId: 0n });
      await safe.pause({ guardian: GUARDIAN.publicKey() });
      await safe.deposit({ from: proposer, token: USDC, amount: 1n });
      await safe.prune({ proposalIds: [0n, 1n] }, { source: proposer });
      await safe.migrate({ source: proposer });
      await client.deployTreasury({ wasmHash: HASH, init: makeInit() }, { source: proposer });

      const called = new Set<string>();
      for (const { method, args, contractId } of rpc.calls) {
        if (contractId && contractId !== TREASURY_ID) {
          // Token contracts: only the standard `balance(id: Address) -> i128` is used.
          expect(method).toBe("balance");
          expect(args.map((a) => a.type)).toEqual(["scvAddress"]);
          continue;
        }
        const name = method === "__deploy" ? "__constructor" : method;
        called.add(name);
        const fn = spec.getFunc(name);
        expect(args.length, `${name} arity`).toBe(fn.inputs.length);
        fn.inputs.forEach((input, i) => {
          conforms(args[i] as xdr.ScVal, input.type, `${name}(${input.name.toString()})`);
        });
      }
      expect(names(called)).toEqual(names(spec.funcs().map((f) => f.name.toString())));
    });
  });

  it("members decode from the contract's map", () => {
    const type = okType("get_members");
    const [value] = samples(type) as [xdr.ScVal];
    const [member] = decodeMembers(value);
    expect(member?.address).toBeDefined();
    conforms(encodeMembers([{ address: APPROVER.publicKey(), roles: 2 }]), type, "members");
    expect(dec.addressMap(value, "m", (a) => a)).toEqual([member?.address]);
  });
});

/** `__deploy` returns the new contract's address; functions without a return value return void. */
function okTypeOrVoid(method: string): TypeDef {
  if (method === "__deploy") return { type: "scSpecTypeAddress" } as TypeDef;
  if (spec.getFunc(method).outputs.length === 0) return { type: "scSpecTypeVoid" } as TypeDef;
  return okType(method);
}
