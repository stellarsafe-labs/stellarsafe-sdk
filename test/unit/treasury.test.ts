import { Address, Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { dec, enc } from "../../src/codec.js";
import {
  ContractError,
  ContractErrorCode,
  type ContractErrorName,
  encodeAction,
  encodeAssetPolicy,
  encodeBudgetStatus,
  encodeConfig,
  encodeMembers,
  encodePaymentTimelock,
  encodeProposal,
  encodeProposalState,
  keypairSigner,
  RestoreRequiredError,
  SimulationError,
  StellarSafeClient,
  StellarSafeError,
  TransactionError,
  type TransactionSigner,
  ValidationError,
} from "../../src/index.js";
import {
  ContractFailure,
  contractErrorEvent,
  type FakeRpc,
  fakeRpc,
  VOID,
} from "../helpers/fake-rpc.js";
import {
  APPROVER,
  contractId,
  EXECUTOR,
  GUARDIAN,
  HASH,
  MEMBERS,
  makeBudget,
  makeConfig,
  makePolicy,
  makeProposal,
  PROPOSER,
  RECIPIENT,
  TREASURY_ID,
  USDC,
} from "../helpers/fixtures.js";

const proposal = makeProposal();
const timelock = { delayFrom: 5_000_000_000n, delay: 60n };
const EURC = contractId(12);
const XLM_SAC = contractId(13);
/** Balances served by the fake `balance` handler, per token contract. */
let balances: Map<string, bigint>;
/** Tokens with an asset policy. */
let assets: string[];

const fail = (name: ContractErrorName) => new ContractFailure(ContractErrorCode[name]);

let rpc: FakeRpc;
let client: StellarSafeClient;

beforeEach(() => {
  balances = new Map([[USDC, 50_0000000n]]);
  assets = [USDC];
  const isUsdc = (v: Parameters<typeof dec.address>[0] | undefined) =>
    v !== undefined && dec.address(v, "token") === USDC;
  rpc = fakeRpc({
    handlers: {
      get_config: () => encodeConfig(makeConfig()),
      get_members: () => encodeMembers(MEMBERS),
      get_roles: (args) =>
        enc.u32(args[0] && dec.address(args[0], "a") === EXECUTOR.publicKey() ? 6 : 0),
      get_policy_assets: () => enc.vec(assets, enc.address),
      get_asset_policy: ([token]) => (isUsdc(token) ? encodeAssetPolicy(makePolicy()) : VOID),
      get_payment_timelock: ([token]) => (isUsdc(token) ? encodePaymentTimelock(timelock) : VOID),
      get_budget: ([department]) =>
        department && dec.u32(department, "d") === 1 ? encodeBudgetStatus(makeBudget()) : VOID,
      is_recipient_allowed: ([who]) =>
        enc.bool(who !== undefined && dec.address(who, "w") === RECIPIENT),
      independent_executor: () => enc.bool(true),
      contract_version: () => enc.string("0.1.0"),
      storage_version: () => enc.u32(1),
      get_proposal: (args) => {
        if (args[0] && dec.u64(args[0], "id") !== 0n) throw fail("ProposalNotFound");
        return encodeProposal(proposal);
      },
      get_proposal_state: () =>
        encodeProposalState({
          status: "Pending",
          approvals: 2,
          required: 2,
          readyAt: 1_800_000_060n,
          blockedBy: { code: ContractErrorCode.TimelockActive },
        }),
      get_proposals: () => enc.vec([proposal], encodeProposal),
      proposal_count: () => enc.u64(1n),
      propose: () => enc.u64(1n),
      propose_payment: () => enc.u64(1n),
      approve: () => enc.u32(1),
      revoke_approval: () => VOID,
      execute: () => VOID,
      cancel: () => VOID,
      pause: () => VOID,
      deposit: () => VOID,
      prune_proposals: ([ids]) => enc.u32(ids?.type === "scvVec" ? (ids.vec?.length ?? 0) : 0),
      migrate: () => enc.u32(1),
      balance: (_args, token) => {
        const balance = balances.get(token);
        if (balance === undefined) throw new ContractFailure(6);
        return enc.i128(balance);
      },
    },
  });
  client = new StellarSafeClient({ network: "testnet", rpc, retry: { retries: 0 } });
});

const treasury = () => client.treasury(TREASURY_ID);

describe("reads", () => {
  it("getTreasury returns a full snapshot", async () => {
    expect(await client.getTreasury(TREASURY_ID)).toEqual({
      contractId: TREASURY_ID,
      config: makeConfig(),
      members: MEMBERS,
      assets: [{ token: USDC, policy: makePolicy(), timelock }],
      independentExecutor: true,
      proposalCount: 1n,
      recentProposals: [proposal],
      balances: [{ token: USDC, balance: 50_0000000n }],
      ledger: 1000,
    });
  });

  it("snapshots read the newest 50 proposals", async () => {
    const start = async (count: bigint) => {
      rpc.calls.length = 0;
      rpc.handlers.proposal_count = () => enc.u64(count);
      await treasury().getSnapshot();
      const args = rpc.calls.find((c) => c.method === "get_proposals")?.args;
      return args?.[0] && dec.u64(args[0], "start");
    };
    expect(await start(0n)).toBeUndefined();
    expect(await start(50n)).toBe(0n);
    expect(await start(120n)).toBe(70n);
  });

  it("simulates reads from the null account without fetching it", async () => {
    await treasury().getConfig();
    expect(rpc.calls.map((c) => c.method)).toEqual(["get_config"]);
  });

  it("getRoles", async () => {
    expect(await treasury().getRoles(EXECUTOR.publicKey())).toBe(6);
    expect(await treasury().getRoles(RECIPIENT)).toBe(0);
    await expect(treasury().getRoles("nope")).rejects.toThrow(ValidationError);
  });

  it("reads the rules of one token", async () => {
    const safe = treasury();
    expect(await safe.getPolicyAssets()).toEqual([USDC]);
    expect(await safe.getAssetPolicy(USDC)).toEqual(makePolicy());
    expect(await safe.getAssetPolicy(EURC)).toBeUndefined();
    expect(await safe.getPaymentTimelock(USDC)).toEqual(timelock);
    expect(await safe.getPaymentTimelock(EURC)).toBeUndefined();
    expect(await safe.getBudget(1, USDC)).toEqual(makeBudget());
    expect(await safe.getBudget(2, USDC)).toBeUndefined();
    await expect(safe.getBudget("ops" as never, USDC)).rejects.toThrow(/department/);
  });

  it("reads single settings", async () => {
    const safe = treasury();
    expect(await safe.isRecipientAllowed(RECIPIENT)).toBe(true);
    expect(await safe.isRecipientAllowed(USDC)).toBe(false);
    expect(await safe.getIndependentExecutor()).toBe(true);
    expect(await safe.getProposalCount()).toBe(1n);
    expect(await safe.getStorageVersion()).toBe(1);
  });

  it("getProposal accepts number, string and bigint ids", async () => {
    for (const id of [0, "0", 0n]) {
      expect(await treasury().getProposal(id)).toEqual(proposal);
    }
  });

  it("getProposalState explains what blocks a proposal", async () => {
    const state = await treasury().getProposalState(0);
    expect(state.blockedBy?.name).toBe("TimelockActive");
    expect(state.readyAt).toBe(1_800_000_060n);
  });

  it("maps contract errors", async () => {
    const err = await treasury()
      .getProposal(9)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ContractError);
    expect(err.contractErrorName).toBe("ProposalNotFound");
  });

  it("listProposals starts at 0 and validates paging", async () => {
    expect(await treasury().listProposals()).toEqual([proposal]);
    const [start, limit] = rpc.calls.at(-1)?.args ?? [];
    expect(start && dec.u64(start, "start")).toBe(0n);
    expect(limit && dec.u32(limit, "limit")).toBe(50);
    await expect(treasury().listProposals({ limit: 0 })).rejects.toThrow(ValidationError);
    await expect(treasury().listProposals({ limit: 51 })).rejects.toThrow(ValidationError);
  });

  it("assertCompatible accepts patch versions of the supported series only", async () => {
    await expect(treasury().assertCompatible()).resolves.toBeUndefined();
    rpc.handlers.contract_version = () => enc.string("0.1.7");
    await expect(treasury().assertCompatible()).resolves.toBeUndefined();
    rpc.handlers.contract_version = () => enc.string("0.2.0");
    await expect(treasury().assertCompatible()).rejects.toThrow(/0\.2\.0.*supports 0\.1\.x/);
  });

  it("wraps simulation failures", async () => {
    rpc.rawSimError = "HostError: Error(Budget, ExceededLimit)";
    await expect(treasury().getConfig()).rejects.toBeInstanceOf(SimulationError);
  });

  it("surfaces archived state and builds the restore transaction", async () => {
    rpc.restore = true;
    const err = await treasury()
      .getConfig()
      .catch((e) => e);
    expect(err).toBeInstanceOf(RestoreRequiredError);
    expect(err.minResourceFee).toBe("777");
    expect(typeof err.transactionData).toBe("string");

    const restore = await client.prepareRestore(err, { source: EXECUTOR.publicKey(), fee: 200 });
    expect(restore.transaction.operations[0]?.type).toBe("restoreFootprint");
    expect(restore.fee.total).toBe("977");
    expect(restore.authRequired).toEqual([]);
    rpc.restore = false;
    const res = await restore.signAndSubmit(keypairSigner(EXECUTOR), { pollIntervalMs: 1 });
    expect(res.result).toBeUndefined();
  });

  it("wraps decode failures with field paths", async () => {
    rpc.handlers.get_config = () => enc.u32(1);
    await expect(treasury().getConfig()).rejects.toMatchObject({ code: "DECODE_ERROR" });
  });
});

describe("getBalances", () => {
  beforeEach(() => {
    assets = [USDC, EURC, XLM_SAC];
    balances.set(EURC, 7n).set(XLM_SAC, 0n);
  });

  const balanceCalls = () => rpc.calls.filter((c) => c.method === "balance");

  it("reads each token with a policy, in order", async () => {
    expect(await treasury().getBalances()).toEqual([
      { token: USDC, balance: 50_0000000n },
      { token: EURC, balance: 7n },
      { token: XLM_SAC, balance: 0n },
    ]);
    const calls = balanceCalls();
    expect(calls.map((c) => c.contractId)).toEqual([USDC, EURC, XLM_SAC]);
    for (const call of calls) {
      expect(call.args).toHaveLength(1);
      expect(Address.fromScVal(call.args[0] as never).toString()).toBe(TREASURY_ID);
    }
    // Read-only: no account is loaded.
    expect(rpc.simAuthModes.every((m) => m === undefined)).toBe(true);
  });

  it("reads the tokens in parallel", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const simulate = rpc.simulateTransaction.bind(rpc);
    rpc.simulateTransaction = async (...a) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      try {
        return await simulate(...a);
      } finally {
        inFlight--;
      }
    };
    await treasury().getBalances();
    expect(maxInFlight).toBe(3);
  });

  it("returns an empty list when no token has a policy", async () => {
    assets = [];
    expect(await treasury().getBalances()).toEqual([]);
    expect(balanceCalls()).toHaveLength(0);
  });

  it("reads only the given tokens, de-duplicated, without listing the policies", async () => {
    expect(await treasury().getBalances({ tokens: [EURC, EURC, USDC] })).toEqual([
      { token: EURC, balance: 7n },
      { token: USDC, balance: 50_0000000n },
    ]);
    expect(rpc.calls.map((c) => c.method)).toEqual(["balance", "balance"]);
    await expect(treasury().getBalances({ tokens: [USDC, "nope"] })).rejects.toThrow(/tokens\[1\]/);
  });

  it("reports a failing token without failing the others", async () => {
    balances.delete(EURC); // the fake token traps with Error(Contract, #6)
    rpc.handlers.balance = ((handler) => (args, token) => {
      if (token === XLM_SAC) return enc.u32(1); // not an i128
      return handler(args, token);
    })(rpc.handlers.balance as NonNullable<typeof rpc.handlers.balance>);

    const [usdc, eurc, xlm] = await treasury().getBalances();
    expect(usdc).toEqual({ token: USDC, balance: 50_0000000n });

    expect(eurc?.token).toBe(EURC);
    expect(eurc?.balance).toBeUndefined();
    // A token's error code is not a treasury ContractError.
    expect(eurc?.error).toBeInstanceOf(SimulationError);
    expect(eurc?.error).not.toBeInstanceOf(ContractError);
    expect(eurc?.error?.message).toMatch(/Error\(Contract, #6\)/);

    expect(xlm?.error).toMatchObject({ code: "DECODE_ERROR" });
  });

  it("reports a policy token that is not a contract", async () => {
    assets = [USDC, RECIPIENT];
    const [usdc, account] = (await treasury().getSnapshot()).balances;
    expect(usdc?.balance).toBe(50_0000000n);
    expect(account?.error).toBeInstanceOf(ValidationError);
  });

  it("still fails as a whole when the tokens cannot be listed", async () => {
    rpc.handlers.get_policy_assets = () => {
      throw new ContractFailure(1);
    };
    await expect(treasury().getBalances()).rejects.toBeInstanceOf(ContractError);
  });

  it("uses the pipeline's retries", async () => {
    const retrying = new StellarSafeClient({
      network: "testnet",
      rpc,
      retry: { retries: 2, baseDelayMs: 1, maxDelayMs: 1 },
    });
    const simulate = rpc.simulateTransaction.bind(rpc);
    let failures = 1;
    rpc.simulateTransaction = async (...a) => {
      if (failures-- > 0) throw Object.assign(new Error("ECONNRESET"), { code: "ECONNRESET" });
      return simulate(...a);
    };
    expect(await retrying.treasury(TREASURY_ID).getBalances({ tokens: [USDC] })).toEqual([
      { token: USDC, balance: 50_0000000n },
    ]);
  });

  it("rejects as a whole when aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      treasury().getBalances({ tokens: [USDC], signal: ac.signal }),
    ).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("is included in the snapshot, with failures reported per token", async () => {
    balances.delete(XLM_SAC);
    rpc.simLedgers = [1000, 1000, 1000, 1000, 1002, 1001];
    const snap = await treasury().getSnapshot();
    expect(snap.balances.map((b) => [b.token, b.balance])).toEqual([
      [USDC, 50_0000000n],
      [EURC, 7n],
      [XLM_SAC, undefined],
    ]);
    expect(snap.balances[2]?.error).toBeInstanceOf(SimulationError);
    expect(snap.ledger).toBe(1002);
  });
});

describe("writes", () => {
  const request = {
    token: USDC,
    to: RECIPIENT,
    amount: 1_000_000_000n,
    department: 1,
    ttl: 3_600,
    metadataHash: HASH,
  };

  it("prepares a proposal with simulated result and fees", async () => {
    const tx = await treasury().proposePayment({ proposer: PROPOSER.publicKey(), ...request });
    expect(tx.result).toBe(1n);
    expect(tx.fee.inclusion).toBe("100000");
    expect(tx.fee.resource).toBe("54321");
    expect(tx.simulatedAtLedger).toBe(1000);
    expect(tx.transaction.source).toBe(PROPOSER.publicKey());
    expect(tx.hash).toMatch(/^[0-9a-f]{64}$/);
    const call = rpc.calls.at(-1);
    expect(call?.method).toBe("propose_payment");
    expect(call?.args.map((a) => a.toXdr("base64"))).toEqual(
      [
        enc.address(PROPOSER.publicKey()),
        enc.address(USDC),
        enc.address(RECIPIENT),
        enc.i128(1_000_000_000n),
        enc.u32(1),
        enc.u64(3_600n),
        enc.hash(HASH),
      ].map((a) => a.toXdr("base64")),
    );
  });

  it("respects fee, timeout and source overrides", async () => {
    const tx = await treasury().approve(
      { approver: APPROVER.publicKey(), proposalId: 0 },
      { fee: 500, timeoutSeconds: 60, source: EXECUTOR.publicKey() },
    );
    expect(tx.fee.inclusion).toBe("500");
    expect(tx.transaction.source).toBe(EXECUTOR.publicKey());
    expect(tx.transaction.timeBounds?.maxTime).not.toBe("0");
  });

  it("signs, submits and decodes the result and events", async () => {
    const action = { type: "Payment", token: USDC, to: RECIPIENT, amount: 1n, department: 1 };
    rpc.txEvents = [
      {
        topics: [enc.symbol("proposal_created"), enc.u64(1n), enc.address(PROPOSER.publicKey())],
        data: enc.struct({
          action: encodeAction(action as never),
          expires_at: enc.u64(1n),
          config_version: enc.u32(3),
        }),
      },
      { topics: [enc.symbol("unknown_event")], data: VOID },
      // Another contract in the same transaction must not pass for the treasury,
      // or break decoding with a payload of its own.
      { topics: [enc.symbol("paused")], data: VOID, contractSeed: 11 },
      {
        topics: [enc.symbol("paused")],
        data: enc.struct({ by: enc.address(RECIPIENT) }),
        contractSeed: 11,
      },
    ];
    rpc.txStatuses = ["NOT_FOUND", "SUCCESS"];
    const tx = await treasury().proposePayment({ proposer: PROPOSER.publicKey(), ...request });
    const res = await tx.signAndSubmit(keypairSigner(PROPOSER), { pollIntervalMs: 1 });
    expect(res.result).toBe(1n);
    expect(res.hash).toBe(tx.hash);
    expect(res.ledger).toBe(1001);
    expect(res.feeCharged).toBe(12345n);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]?.type).toBe("proposal_created");
    expect(res.events[0]?.meta.contractId).toBe(TREASURY_ID);
    expect(res.events[0]?.meta.txHash).toBe(tx.hash);
    expect(rpc.submitted).toHaveLength(1);
    expect(rpc.submitted[0]?.signatures).toHaveLength(1);
  });

  const id = { proposalId: 0n };
  it.each([
    ["revokeApproval", { approver: APPROVER.publicKey(), ...id }, "revoke_approval", undefined],
    ["approve", { approver: APPROVER.publicKey(), ...id }, "approve", 1],
    ["execute", { executor: EXECUTOR.publicKey(), ...id }, "execute", undefined],
    ["cancel", { caller: PROPOSER.publicKey(), ...id }, "cancel", undefined],
    ["pause", { guardian: GUARDIAN.publicKey() }, "pause", undefined],
    ["deposit", { from: RECIPIENT, token: USDC, amount: 5n }, "deposit", undefined],
    ["propose", { proposer: RECIPIENT, action: { type: "Unpause" }, ttl: 60n }, "propose", 1n],
  ] as const)("%s calls the contract as its first argument", async (fn, params, method, result) => {
    const t = treasury() as unknown as Record<string, (p: unknown) => Promise<{ result: unknown }>>;
    const tx = await t[fn]?.(params);
    expect(tx?.result).toBe(result);
    const call = rpc.calls.at(-1);
    expect(call?.method).toBe(method);
    expect(call?.args[0] && dec.address(call.args[0], "actor")).toBe(Object.values(params)[0]);
  });

  it("prune and migrate name no member, only a payer", async () => {
    const source = RECIPIENT;
    const pruned = await treasury().prune({ proposalIds: [0, "1", 2n] }, { source });
    expect(pruned.result).toBe(3);
    expect(pruned.transaction.source).toBe(source);
    const migrated = await treasury().migrate({ source });
    expect(migrated.result).toBe(1);
    expect(rpc.calls.at(-1)?.args).toEqual([]);
    const prune = (proposalIds: number[]) => treasury().prune({ proposalIds }, { source });
    await expect(prune([])).rejects.toThrow(/1 to 50 entries/);
    await expect(prune(Array(51).fill(0))).rejects.toThrow(/1 to 50 entries/);
  });

  it("validates governance actions locally", async () => {
    const policy = makePolicy({ tiers: [] });
    await expect(
      treasury().propose({
        proposer: PROPOSER.publicKey(),
        action: { type: "SetAssetPolicy", token: USDC, policy },
        ttl: 60,
      }),
    ).rejects.toThrow(/policy\.tiers/);
    expect(rpc.calls).toHaveLength(0);
  });

  it.each([
    [{ amount: 0n }, /amount/],
    [{ amount: 1 as unknown as bigint }, /amount/],
    [{ to: "bad" }, /to must be/],
    [{ department: -1 }, /department/],
    [{ ttl: 0 }, /ttl/],
    [{ metadataHash: "Invoice #42" }, /metadataHash must be 32 bytes/],
  ])("rejects invalid payments (%#)", async (overrides, msg) => {
    await expect(
      treasury().proposePayment({ proposer: PROPOSER.publicKey(), ...request, ...overrides }),
    ).rejects.toThrow(msg);
    expect(rpc.calls).toHaveLength(0);
  });

  it("requires an account (G…) as the acting member", async () => {
    await expect(treasury().approve({ approver: USDC, proposalId: 0n })).rejects.toThrow(
      /account address/,
    );
    await expect(
      treasury().approve({ approver: APPROVER.publicKey(), proposalId: 0n }, { source: USDC }),
    ).rejects.toThrow(/source must be an account/);
  });

  it("maps contract errors during preparation", async () => {
    rpc.handlers.execute = () => {
      throw fail("InsufficientApprovals");
    };
    const err = await treasury()
      .execute({ executor: EXECUTOR.publicKey(), proposalId: 0n })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ContractError);
    expect(err.is("InsufficientApprovals")).toBe(true);
  });

  it("lets a relayer pay while the member authorizes (auth entries)", async () => {
    rpc = fakeRpc({ handlers: rpc.handlers, authFor: [APPROVER.publicKey()] });
    client = new StellarSafeClient({ network: "testnet", rpc });
    const tx = await treasury().approve(
      { approver: APPROVER.publicKey(), proposalId: 0n },
      { source: EXECUTOR.publicKey() },
    );
    expect(tx.authRequired).toEqual([APPROVER.publicKey()]);
    await expect(tx.sign(keypairSigner(EXECUTOR))).rejects.toMatchObject({ code: "AUTH_REQUIRED" });

    // Only the pending signer may authorize.
    await expect(tx.signAuthEntries(keypairSigner(PROPOSER))).rejects.toThrow(
      /no pending authorization/,
    );

    const authorized = await tx.signAuthEntries(keypairSigner(APPROVER));
    expect(authorized.authRequired).toEqual([]);
    expect(authorized.hash).not.toBe(tx.hash);
    expect(authorized.transaction.source).toBe(EXECUTOR.publicKey());
    expect(authorized.transaction.sequence).toBe(tx.transaction.sequence);
    expect(rpc.simAuthModes.at(-1)).toBe("enforce");

    const op = authorized.transaction.operations[0];
    if (op?.type !== "invokeHostFunction") throw new Error("expected invoke");
    const cred = op.auth?.[0]?.credentials;
    expect(cred?.type).toBe("sorobanCredentialsAddress");
    if (cred?.type === "sorobanCredentialsAddress") {
      expect(cred.address.signature.type).not.toBe("scvVoid");
      expect(cred.address.signatureExpirationLedger).toBe(1100);
    }

    const res = await authorized.signAndSubmit(keypairSigner(EXECUTOR), { pollIntervalMs: 1 });
    expect(res.hash).toBe(authorized.hash);
  });

  it("signAuthEntries surfaces signer problems", async () => {
    rpc = fakeRpc({ handlers: rpc.handlers, authFor: [APPROVER.publicKey()] });
    client = new StellarSafeClient({ network: "testnet", rpc });
    const tx = await treasury().approve(
      { approver: APPROVER.publicKey(), proposalId: 0n },
      { source: EXECUTOR.publicKey() },
    );
    const base = keypairSigner(APPROVER);
    const noAuth: TransactionSigner = {
      address: base.address,
      signTransaction: base.signTransaction,
    };
    await expect(tx.signAuthEntries(noAuth)).rejects.toThrow(/does not implement signAuthEntry/);
    await expect(
      tx.signAuthEntries({
        ...base,
        signAuthEntry: async () => ({ signedAuthEntry: "", error: "nope" }),
      }),
    ).rejects.toThrow(/nope/);
    await expect(
      tx.signAuthEntries({
        ...base,
        signAuthEntry: async () => {
          throw new Error("locked");
        },
      }),
    ).rejects.toThrow(/locked/);
    // A forged signature from the wrong key is rejected by authorizeEntry's verification.
    const evil = keypairSigner(PROPOSER);
    await expect(
      tx.signAuthEntries({ ...base, signAuthEntry: (p, o) => evil.signAuthEntry?.(p, o) as never }),
    ).rejects.toMatchObject({ code: "SIGNING_FAILED", message: expect.stringMatching(/invalid/) });
  });

  it("refuses to run against the wrong network", async () => {
    rpc = fakeRpc({ handlers: rpc.handlers, passphrase: Networks.PUBLIC });
    client = new StellarSafeClient({ network: "testnet", rpc });
    await expect(
      treasury().approve({ approver: APPROVER.publicKey(), proposalId: 0n }),
    ).rejects.toMatchObject({ code: "NETWORK_MISMATCH" });
  });
});

describe("signing safeguards", () => {
  const prepare = () => treasury().approve({ approver: APPROVER.publicKey(), proposalId: 0n });

  const signer = (fn: TransactionSigner["signTransaction"]): TransactionSigner => ({
    address: APPROVER.publicKey(),
    signTransaction: fn,
  });

  it("rejects a wallet that swaps the transaction", async () => {
    const tx = await prepare();
    const other = await treasury().cancel({ caller: APPROVER.publicKey(), proposalId: 0n });
    const evil = signer(async () => {
      const t = TransactionBuilder.fromXDR(other.toXDR(), Networks.TESTNET);
      t.sign(APPROVER);
      return { signedTxXdr: t.toXDR() };
    });
    await expect(tx.sign(evil)).rejects.toThrow(/different transaction/);
  });

  it("rejects unsigned, invalid, erroring and throwing signers", async () => {
    const tx = await prepare();
    await expect(tx.sign(signer(async (x) => ({ signedTxXdr: x })))).rejects.toThrow(
      /without a signature/,
    );
    await expect(tx.sign(signer(async () => ({ signedTxXdr: "garbage" })))).rejects.toThrow(
      /invalid transaction XDR/,
    );
    await expect(
      tx.sign(signer(async () => ({ signedTxXdr: "", error: { message: "User declined" } }))),
    ).rejects.toThrow(/User declined/);
    await expect(
      tx.sign(
        signer(async () => {
          throw new Error("locked");
        }),
      ),
    ).rejects.toMatchObject({ code: "SIGNING_FAILED" });
  });

  it("submit rejects envelopes for another transaction", async () => {
    const tx = await prepare();
    const other = await treasury().cancel({ caller: APPROVER.publicKey(), proposalId: 0n });
    await expect(tx.submit(other.toXDR())).rejects.toThrow(/not a signed copy/);
  });

  it("keypairSigner requires a secret and a passphrase", async () => {
    expect(() => keypairSigner(Keypair.fromPublicKey(EXECUTOR.publicKey()))).toThrow(/cannot sign/);
    const s = keypairSigner(EXECUTOR.secret());
    expect(s.address).toBe(EXECUTOR.publicKey());
    await expect(s.signTransaction("x")).rejects.toThrow(/networkPassphrase/);
  });
});

describe("submission", () => {
  const prepare = () => treasury().approve({ approver: APPROVER.publicKey(), proposalId: 0n });
  const signer = keypairSigner(APPROVER);

  it("backs off on TRY_AGAIN_LATER", async () => {
    rpc.sendStatuses = ["TRY_AGAIN_LATER"];
    const tx = await prepare();
    const res = await tx.signAndSubmit(signer, { pollIntervalMs: 1 });
    expect(res.hash).toBe(tx.hash);
    expect(rpc.submitted).toHaveLength(2);
  }, 10_000);

  it("treats DUPLICATE as already submitted", async () => {
    rpc.sendStatuses = ["DUPLICATE"];
    const res = await (await prepare()).signAndSubmit(signer, { pollIntervalMs: 1 });
    expect(res.ledger).toBe(1001);
  });

  it("reports network rejection", async () => {
    rpc.sendStatuses = ["ERROR"];
    const err = await (await prepare()).signAndSubmit(signer).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionError);
    expect(err.code).toBe("SUBMISSION_FAILED");
    expect(err.message).toContain("txBadSeq");
  });

  it("reports on-chain failure", async () => {
    rpc.txStatuses = ["FAILED"];
    const err = await (await prepare()).signAndSubmit(signer).catch((e) => e);
    expect(err).toMatchObject({ code: "TRANSACTION_FAILED" });
    expect(err.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(err.contractError).toBeUndefined();
  });

  it("extracts the contract error from a failed transaction", async () => {
    rpc.txStatuses = ["FAILED"];
    rpc.failureEvents = [contractErrorEvent(ContractErrorCode.BudgetExceeded)];
    const err = await (await prepare()).signAndSubmit(signer).catch((e) => e);
    expect(err).toBeInstanceOf(TransactionError);
    expect(err.contractError).toBeInstanceOf(ContractError);
    expect(err.contractError.contractErrorName).toBe("BudgetExceeded");
    expect(err.message).toContain("BudgetExceeded");
  });

  it("extracts the contract error from a rejected submission", async () => {
    rpc.sendStatuses = ["ERROR"];
    rpc.failureEvents = [contractErrorEvent(ContractErrorCode.ProposalNotPending)];
    const err = await (await prepare()).signAndSubmit(signer).catch((e) => e);
    expect(err.contractError?.contractErrorName).toBe("ProposalNotPending");
  });

  it("times out waiting for confirmation", async () => {
    rpc.txStatuses = Array(100).fill("NOT_FOUND");
    const err = await (await prepare())
      .signAndSubmit(signer, { timeoutMs: 20, pollIntervalMs: 5 })
      .catch((e) => e);
    expect(err).toMatchObject({ code: "TRANSACTION_TIMEOUT" });
  });

  it("can be aborted while polling", async () => {
    rpc.txStatuses = Array(100).fill("NOT_FOUND");
    const ac = new AbortController();
    const p = (await prepare()).signAndSubmit(signer, { pollIntervalMs: 50, signal: ac.signal });
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
  });
});

describe("connect()", () => {
  it("binds the signer as acting member and submits", async () => {
    const safe = treasury().connect(keypairSigner(APPROVER), { pollIntervalMs: 1 });
    expect(safe.address).toBe(APPROVER.publicKey());
    expect(safe.contractId).toBe(TREASURY_ID);

    await safe.approve({ proposalId: 0n });
    await safe.revokeApproval({ proposalId: 0n });
    await safe.execute({ proposalId: 0n });
    await safe.cancel({ proposalId: 0n });
    await safe.pause();
    await safe.deposit({ token: USDC, amount: 1n });
    expect((await safe.prune({ proposalIds: [0n] })).result).toBe(1);
    expect((await safe.migrate()).result).toBe(1);
    await safe.propose({ action: { type: "Unpause" }, ttl: 60n });
    const { result } = await safe.proposePayment({
      token: USDC,
      to: RECIPIENT,
      amount: 1n,
      department: 1,
      ttl: 60n,
    });
    expect(result).toBe(1n);
    expect(rpc.submitted).toHaveLength(10);
    for (const tx of rpc.submitted) {
      expect("source" in tx && tx.source).toBe(APPROVER.publicKey());
    }
  });
});

describe("errors are always StellarSafeError", () => {
  it("wraps unexpected RPC failures", async () => {
    rpc.simulateTransaction = async () => {
      throw new Error("socket hang up");
    };
    const err = await treasury()
      .getConfig()
      .catch((e) => e);
    expect(err).toBeInstanceOf(StellarSafeError);
    expect(err.code).toBe("RPC_ERROR");
    expect(err.cause).toBeInstanceOf(Error);
  });
});

describe("read-your-writes (minLedger)", () => {
  it("re-simulates until the RPC node reaches minLedger", async () => {
    rpc.simLedgers = [998, 999];
    const p = await treasury().getProposal(0n, { minLedger: 1000 });
    expect(p.id).toBe(0n);
    expect(rpc.calls.filter((c) => c.method === "get_proposal")).toHaveLength(3);
  });

  it("does not wait when no minLedger is given", async () => {
    rpc.simLedgers = [5];
    await treasury().getConfig();
    expect(rpc.calls).toHaveLength(1);
  });

  it("applies to snapshots", async () => {
    rpc.simLedgers = [999];
    const snap = await treasury().getSnapshot({ minLedger: 1000 });
    expect(snap.ledger).toBe(1000);
  });

  it("gives up after minLedgerTimeoutMs", async () => {
    rpc.simLedgers = Array(50).fill(1);
    await expect(
      treasury().getConfig({ minLedger: 1000, minLedgerTimeoutMs: 1 }),
    ).rejects.toMatchObject({ code: "RPC_ERROR", message: expect.stringMatching(/behind/) });
  });
});

describe("session consistency", () => {
  it("reads after a write wait for the write's ledger automatically", async () => {
    const res = await (
      await treasury().approve({ approver: APPROVER.publicKey(), proposalId: 0n })
    ).signAndSubmit(keypairSigner(APPROVER), { pollIntervalMs: 1 });
    expect(res.ledger).toBe(1001);
    rpc.simLedgers = [1000]; // a lagging node answers first
    const before = rpc.calls.length;
    await treasury().getProposal(0n);
    expect(rpc.calls.length - before).toBe(2);
  });

  it("never reuses a sequence number when the RPC returns a stale account", async () => {
    // The fake always reports sequence 100, like a node that missed our last transaction.
    const signer = keypairSigner(APPROVER);
    const first = await treasury().approve({
      approver: APPROVER.publicKey(),
      proposalId: 0n,
    });
    await first.signAndSubmit(signer, { pollIntervalMs: 1 });
    const second = await treasury().revokeApproval({
      approver: APPROVER.publicKey(),
      proposalId: 0n,
    });
    expect(first.transaction.sequence).toBe("101");
    expect(second.transaction.sequence).toBe("102");
  });
});
