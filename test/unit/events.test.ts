import type { xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { enc, encodeBudget } from "../../src/codec.js";
import {
  DecodeError,
  decodeEvent,
  encodeAction,
  encodeAssetPolicy,
  encodeConfig,
  encodeMembers,
  eventTopicFilter,
} from "../../src/index.js";
import {
  APPROVER,
  HASH,
  MEMBERS,
  makeConfig,
  makePolicy,
  PROPOSER,
  RECIPIENT,
  USDC,
} from "../helpers/fixtures.js";

const proposer = PROPOSER.publicKey();
const approver = APPROVER.publicKey();
const id = enc.u64(7n);
const topics = (name: string, ...rest: xdr.ScVal[]) => [enc.symbol(name), ...rest];
const payment = { token: USDC, to: RECIPIENT, amount: 500n, department: 1 };
const budget = { limit: 9n, period: { type: "CalendarQuarter" as const } };

// Field coverage of every event is checked in contract-spec.test.ts; these check values.
describe("decodeEvent", () => {
  it("treasury_initialized", () => {
    const value = enc.struct({
      config: encodeConfig(makeConfig()),
      members: encodeMembers(MEMBERS),
      asset_policies: enc.addressMap(
        [USDC],
        (t) => t,
        () => encodeAssetPolicy(makePolicy()),
      ),
      budgets: enc.vec([budget], (b) =>
        enc.struct({
          department: enc.u32(1),
          token: enc.address(USDC),
          budget: encodeBudget(b),
        }),
      ),
      allowlist: enc.vec([RECIPIENT], enc.address),
    });
    expect(decodeEvent({ topics: topics("treasury_initialized"), value })?.data).toEqual({
      config: makeConfig(),
      members: MEMBERS,
      assetPolicies: [{ token: USDC, policy: makePolicy() }],
      budgets: [{ department: 1, token: USDC, budget }],
      allowlist: [RECIPIENT],
    });
  });

  it("proposal_created, with and without a metadata hash", () => {
    const action = { type: "Payment", ...payment } as const;
    const fields = {
      action: encodeAction(action),
      expires_at: enc.u64(99n),
      config_version: enc.u32(3),
    };
    const t = topics("proposal_created", id, enc.address(proposer));
    const data = { proposalId: 7n, proposer, action, expiresAt: 99n, configVersion: 3 };
    expect(
      decodeEvent({ topics: t, value: enc.struct({ ...fields, metadata_hash: enc.hash(HASH) }) })
        ?.data,
    ).toEqual({ ...data, metadataHash: HASH });
    // The host leaves `None` fields out of the map.
    expect(decodeEvent({ topics: t, value: enc.struct(fields) })?.data).toEqual({
      ...data,
      metadataHash: undefined,
    });
  });

  it("payment_executed", () => {
    const value = enc.struct({
      to: enc.address(RECIPIENT),
      amount: enc.i128(500n),
      department: enc.u32(1),
      window: enc.u64(24_323n),
      window_spent: enc.i128(1_500n),
    });
    const event = decodeEvent({ topics: topics("payment_executed", id, enc.address(USDC)), value });
    expect(event).toEqual({
      type: "payment_executed",
      data: { proposalId: 7n, ...payment, window: 24_323n, windowSpent: 1_500n },
    });
  });

  it("reads members from topics", () => {
    const revoked = topics("approval_revoked", id, enc.address(approver));
    expect(decodeEvent({ topics: revoked, value: enc.struct({}) })?.data).toEqual({
      proposalId: 7n,
      approver,
    });
  });

  it("ignores unknown events and unknown fields", () => {
    expect(decodeEvent({ topics: topics("transfer"), value: enc.u32(1) })).toBeUndefined();
    expect(decodeEvent({ topics: topics("toString"), value: enc.u32(1) })).toBeUndefined();
    expect(decodeEvent({ topics: [], value: enc.u32(1) })).toBeUndefined();
    expect(decodeEvent({ topics: [enc.u32(1)], value: enc.u32(1) })).toBeUndefined();
    const value = enc.struct({ by: enc.address(approver), reason: enc.u32(1) });
    expect(decodeEvent({ topics: topics("paused"), value })?.data).toEqual({ by: approver });
  });

  it("throws on malformed known events", () => {
    expect(() => decodeEvent({ topics: topics("paused"), value: enc.u32(1) })).toThrow(DecodeError);
    expect(() =>
      decodeEvent({ topics: topics("proposal_approved", id), value: enc.struct({}) }),
    ).toThrow(/missing topic 2/);
  });
});

describe("eventTopicFilter", () => {
  it("matches all events by default", () => {
    expect(eventTopicFilter()).toEqual([["**"]]);
    expect(eventTopicFilter([])).toEqual([["**"]]);
  });

  it("builds one pattern per type", () => {
    expect(eventTopicFilter(["paused", "deposited"])).toEqual([
      [enc.symbol("paused").toXdr("base64"), "**"],
      [enc.symbol("deposited").toXdr("base64"), "**"],
    ]);
  });
});
