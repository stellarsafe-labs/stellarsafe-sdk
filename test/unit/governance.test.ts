import type { xdr } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { dec, enc } from "../../src/codec.js";
import {
  ACTION_TYPES,
  decodeAction,
  type KnownAction,
  keypairSigner,
  StellarSafeClient,
  ValidationError,
} from "../../src/index.js";
import { type FakeRpc, fakeRpc } from "../helpers/fake-rpc.js";
import { HASH, makePolicy, PROPOSER, RECIPIENT, TREASURY_ID, USDC } from "../helpers/fixtures.js";

const member = RECIPIENT;
const token = USDC;
const budget = { limit: 5n, period: { type: "CalendarQuarter" as const } };
const timelock = { delayFrom: 5n, delay: 60n };

/** Each action, and the helper parameters when they are not simply its fields. */
const CASES: [KnownAction, params?: object][] = [
  [
    { type: "AddMember", member, roles: 3 },
    { member, roles: ["Proposer", "Approver"] },
  ],
  [
    { type: "UpdateMember", member, roles: 8 },
    { member, roles: ["Guardian"] },
  ],
  [{ type: "RemoveMember", member }],
  [{ type: "SetGovernanceThreshold", threshold: 3 }],
  [{ type: "SetGovernanceDelay", seconds: 60n }],
  [{ type: "SetMaxProposalTtl", seconds: 7_200n }],
  [{ type: "SetAssetPolicy", token, policy: makePolicy() }],
  [{ type: "RemoveAssetPolicy", token }],
  [{ type: "SetBudget", department: 2, token, budget }],
  [{ type: "RemoveBudget", department: 2, token }],
  [{ type: "SetAllowlistEnabled", enabled: false }],
  [{ type: "SetRecipientAllowed", recipient: member, allowed: true }],
  [{ type: "Unpause" }],
  [{ type: "Upgrade", wasmHash: HASH }],
  [{ type: "SetIndependentExecutor", enabled: true }],
  [{ type: "SetPaymentTimelock", token, timelock }],
  [{ type: "RemovePaymentTimelock", token }],
];

type Helpers = Record<string, (params: object) => Promise<{ result: bigint }>>;

let rpc: FakeRpc;
let client: StellarSafeClient;

beforeEach(() => {
  rpc = fakeRpc({ handlers: { propose: () => enc.u64(4n) } });
  client = new StellarSafeClient({ network: "testnet", rpc });
});

describe("governance helpers", () => {
  it("cover every action except payments", () => {
    const covered = CASES.map(([action]) => action.type);
    expect(["Payment", ...covered].sort()).toEqual([...ACTION_TYPES].sort());
  });

  it.each(CASES)("propose $type", async (action, params) => {
    const { type, ...fields } = action;
    const input = { ...(params ?? fields), ttl: 3_600n, metadataHash: HASH };
    const signer = keypairSigner(PROPOSER);
    const safe = client.treasury(TREASURY_ID);
    const connected = safe.connect(signer, { pollIntervalMs: 1 });

    for (const send of [
      () =>
        (safe as unknown as Helpers)[`propose${type}`]?.({ proposer: signer.address, ...input }),
      () => (connected as unknown as Helpers)[`propose${type}`]?.(input),
    ]) {
      expect((await send())?.result).toBe(4n);
      const { method, args } = rpc.calls.at(-1) ?? { method: "", args: [] };
      expect(method).toBe("propose");
      const [proposer, act, ttl, hash] = args as [xdr.ScVal, xdr.ScVal, xdr.ScVal, xdr.ScVal];
      expect(dec.address(proposer, "proposer")).toBe(signer.address);
      expect(decodeAction(act)).toEqual(action);
      expect(dec.u64(ttl, "ttl")).toBe(3_600n);
      expect(dec.hash(hash, "hash")).toBe(HASH);
    }
    expect(rpc.submitted).toHaveLength(1);
  });

  it("reject invalid input before calling the network", async () => {
    const safe = client.treasury(TREASURY_ID);
    const base = { proposer: PROPOSER.publicKey(), ttl: 60 };
    // Returned promises reject; nothing is thrown synchronously.
    const bad = safe.proposeAddMember({ ...base, member, roles: [] });
    await expect(bad).rejects.toThrow(ValidationError);
    await expect(safe.proposeUpgrade({ ...base, wasmHash: "ab" })).rejects.toThrow(/wasmHash/);
    expect(rpc.calls).toHaveLength(0);
  });
});
