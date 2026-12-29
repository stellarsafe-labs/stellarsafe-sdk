import { StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { dec, decodePeriod, enc, encodePeriod } from "../../src/codec.js";
import {
  type Action,
  DecodeError,
  decodeAction,
  decodeMembers,
  decodeProposal,
  decodeProposalState,
  encodeAction,
  encodeMembers,
  encodeProposal,
  encodeProposalState,
  ValidationError,
} from "../../src/index.js";
import {
  APPROVER,
  contractId,
  EXECUTOR,
  HASH,
  keypair,
  MEMBERS,
  makePolicy,
  makeProposal,
  NOW,
  RECIPIENT,
  USDC,
} from "../helpers/fixtures.js";

/** Serialize through XDR bytes to be sure values survive the wire. */
function wire(v: xdr.ScVal): xdr.ScVal {
  return xdr.ScVal.fromXdr(v.toXdr("base64"), "base64");
}

function mapKeys(v: xdr.ScVal): string[] {
  if (v.type !== "scvMap") throw new Error("not a map");
  return (v.map ?? []).map((e) => (e.key.type === "scvSymbol" ? e.key.sym.toString() : "?"));
}

describe("struct encoding", () => {
  it("sorts keys as Soroban requires", () => {
    const keys = mapKeys(enc.struct({ zeta: enc.u32(1), alpha: enc.u32(2), mid: enc.u32(3) }));
    expect(keys).toEqual(["alpha", "mid", "zeta"]);
  });
});

describe("address maps", () => {
  it("sorts accounts before contracts, then by raw bytes", () => {
    // In strkey text digits sort before letters, but in base32 they come after them.
    const addresses = [
      contractId(1),
      ...Array.from({ length: 40 }, (_, i) => keypair(i + 1).publicKey()),
    ];
    const decoded = decodeMembers(
      wire(encodeMembers(addresses.map((address) => ({ address, roles: 1 })))),
    );
    const accounts = decoded.slice(0, 40).map((m) => m.address);
    const raw = accounts.map((a) => Buffer.from(StrKey.decodeEd25519PublicKey(a)));
    expect(raw).toEqual([...raw].sort(Buffer.compare));
    expect(accounts).not.toEqual([...accounts].sort());
    expect(decoded[40]?.address).toBe(contractId(1));
  });

  it("rejects duplicate addresses", () => {
    const m = { address: RECIPIENT, roles: 1 };
    expect(() => encodeMembers([m, m])).toThrow("members lists the same address twice");
  });
});

describe("round trips", () => {
  it("members", () => {
    expect(decodeMembers(wire(encodeMembers(MEMBERS)))).toEqual(MEMBERS);
  });

  it("proposals: open, timelocked and closed", () => {
    for (const p of [
      makeProposal(),
      makeProposal({
        metadataHash: undefined,
        action: { type: "SetAssetPolicy", token: USDC, policy: makePolicy() },
        approvals: [{ approver: APPROVER.publicKey(), epoch: 3 }],
        readyAt: NOW,
        readyEpoch: 3,
      }),
      makeProposal({ status: "Executed", closedAt: 123n }),
    ]) {
      expect(decodeProposal(wire(encodeProposal(p)))).toEqual(p);
    }
  });

  it.each<Action>([
    { type: "UpdateMember", member: EXECUTOR.publicKey(), roles: 6 },
    { type: "RemoveBudget", department: 7, token: USDC },
    { type: "SetRecipientAllowed", recipient: RECIPIENT, allowed: false },
    { type: "Unpause" },
    { type: "Upgrade", wasmHash: HASH },
    {
      type: "SetBudget",
      department: 1,
      token: USDC,
      budget: { limit: 5n, period: { type: "Fixed", seconds: 86_400n } },
    },
  ])("action $type", (action) => {
    expect(decodeAction(wire(encodeAction(action)))).toEqual(action);
  });

  it("negative and large i128", () => {
    for (const n of [-1n, 0n, (1n << 126n) + 5n, -(1n << 120n)]) {
      expect(dec.i128(wire(enc.i128(n)), "n")).toBe(n);
    }
  });

  it("empty vec / null vec", () => {
    expect(dec.vec(xdr.ScVal.scvVec(null), "v", dec.u32)).toEqual([]);
    expect(dec.option(xdr.ScVal.scvVoid(), "o", dec.u32)).toBeUndefined();
  });
});

describe("proposal state", () => {
  const state = { status: "Pending", approvals: 1, required: 2, readyAt: undefined } as const;

  it("explains why execution is blocked", () => {
    const decoded = decodeProposalState(
      encodeProposalState({ ...state, blockedBy: { code: 305 } }),
    );
    expect(decoded).toEqual({
      ...state,
      blockedBy: {
        code: 305,
        name: "InsufficientApprovals",
        message: "The proposal does not have enough valid approvals.",
      },
    });
    const ready = decodeProposalState(encodeProposalState({ ...state, blockedBy: undefined }));
    expect(ready.blockedBy).toBeUndefined();
  });

  it("keeps error codes this SDK does not know", () => {
    const decoded = decodeProposalState(
      encodeProposalState({ ...state, blockedBy: { code: 499 } }),
    );
    expect(decoded.blockedBy).toMatchObject({ code: 499, name: undefined });
  });
});

describe("values from newer contracts", () => {
  it("reads unknown actions and periods as Unknown", () => {
    expect(decodeAction(enc.variant("Teleport", enc.u32(1)))).toEqual({
      type: "Unknown",
      name: "Teleport",
    });
    expect(decodeAction(enc.variant("toString"))).toMatchObject({ type: "Unknown" });
    expect(decodePeriod(enc.variant("Decade"))).toEqual({ type: "Unknown", name: "Decade" });
  });

  it("refuses to write them", () => {
    expect(() => encodeAction({ type: "Unknown", name: "Teleport" })).toThrow(ValidationError);
    expect(() => encodePeriod({ type: "Unknown", name: "Decade" })).toThrow(ValidationError);
  });
});

describe("encoders validate their input", () => {
  it.each<[unknown, RegExp]>([
    [{ type: "AddMember", member: "nope", roles: 1 }, /action\.member/],
    [{ type: "AddMember", member: RECIPIENT, roles: 0 }, /action\.roles/],
    [{ type: "Upgrade", wasmHash: "abcd" }, /action\.wasmHash must be 32 bytes/],
    [{ type: "SetGovernanceThreshold", threshold: -1 }, /action\.threshold/],
    [{ type: "SetAllowlistEnabled", enabled: "yes" }, /action\.enabled must be a boolean/],
    [{ type: "SetMaxProposalTtl", seconds: 5 }, /action\.seconds/],
  ])("case %#", (action, message) => {
    expect(() => encodeAction(action as Action)).toThrow(ValidationError);
    expect(() => encodeAction(action as Action)).toThrow(message);
  });
});

describe("strict decoding", () => {
  const fields = (p: xdr.ScVal) =>
    Object.fromEntries(
      (p.type === "scvMap" ? (p.map ?? []) : []).map((e) => [
        e.key.type === "scvSymbol" ? e.key.sym.toString() : "",
        e.val,
      ]),
    );
  const proposal = fields(encodeProposal(makeProposal()));

  it("reports wrong types and missing fields with the path", () => {
    expect(() => decodeProposal(enc.struct({ ...proposal, id: enc.u32(1) }))).toThrow(
      "proposal.id: expected scvU64, got scvU32",
    );
    const { proposer: _p, ...rest } = proposal;
    expect(() => decodeProposal(enc.struct(rest))).toThrow('proposal: missing field "proposer"');
    expect(() => decodeProposal(enc.u32(1))).toThrow(DecodeError);
  });

  it("reports nested paths", () => {
    const action = enc.variant("SetAssetPolicy", enc.address(USDC), enc.u32(1));
    expect(() => decodeProposal(enc.struct({ ...proposal, action }))).toThrow(
      "proposal.action.policy: expected scvMap",
    );
  });

  it("rejects malformed enums and hashes", () => {
    expect(() => decodeAction(xdr.ScVal.scvVec([]))).toThrow(/expected an enum variant/);
    expect(() => decodeAction(enc.variant("RemoveMember"))).toThrow(/missing enum field 0/);
    expect(() => decodeProposal(enc.struct({ ...proposal, status: enc.u32(9) }))).toThrow(
      /unknown proposal status 9/,
    );
    const short = xdr.ScVal.scvBytes(new Uint8Array(31));
    expect(() => decodeProposal(enc.struct({ ...proposal, metadata_hash: short }))).toThrow(
      /expected 32 bytes, got 31/,
    );
  });
});
