/**
 * Shared setup for the end-to-end tests, which run against a real network
 * (testnet by default). Each test file deploys its own treasury, from the
 * wasm pinned in contract.lock.json, with its own accounts. The files can
 * therefore run at the same time.
 *
 *   npm run test:e2e
 *
 * Env: STELLAR_RPC_URL (optional), STELLARSAFE_NETWORK=testnet|local (default testnet).
 */
import { readFileSync } from "node:fs";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { expect } from "vitest";
import {
  ContractError,
  type ContractErrorName,
  type InitConfig,
  keypairSigner,
  NETWORKS,
  type Payment,
  parseAmount,
  StellarSafeClient,
  type StellarSafeEventType,
  type TransactionResult,
} from "../../../src/index.js";

export const enabled = process.env.STELLARSAFE_E2E === "1";
export const networkName = (process.env.STELLARSAFE_NETWORK ?? "testnet") as "testnet" | "local";
const network = NETWORKS[networkName];

export const XLM = parseAmount("1");
export const HOUR = 3_600n;
/** Long enough to observe a running timelock, short enough to wait for. */
export const DELAY = 15n;
/** Setup sends a handful of transactions, each taking a ledger or two. */
export const SETUP_TIMEOUT = 300_000;

async function fund(publicKey: string): Promise<void> {
  const url = `${network.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url);
    if (res.ok) return;
    if ((await res.text()).includes("createAccountAlreadyExist")) return;
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  throw new Error(`friendbot failed for ${publicKey}`);
}

/** Expect a call to be rejected (in simulation) with a specific contract error. */
export async function expectContractError(
  call: Promise<unknown>,
  name: ContractErrorName,
): Promise<void> {
  const err = await call.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err, `expected ${name}, got ${String(err)}`).toBeInstanceOf(ContractError);
  expect((err as ContractError).contractErrorName).toBe(name);
}

/**
 * Deploy and fund a treasury:
 *
 * - alice: proposer, approver, executor; bob: proposer, approver; carol: approver
 * - XLM: 1 approval, 2 from 5 XLM, at most 50 per payment
 * - department 1 may spend 20 XLM per month
 * - governance: 2 approvals and a short timelock
 */
export async function setup(label: string, treasuryFunds: bigint) {
  const client = new StellarSafeClient({
    network: networkName,
    ...(process.env.STELLAR_RPC_URL ? { rpcUrl: process.env.STELLAR_RPC_URL } : {}),
    retry: { retries: 5 },
  });
  const submit = { timeoutMs: 90_000 };
  const alice = keypairSigner(Keypair.random());
  const bob = keypairSigner(Keypair.random());
  const carol = keypairSigner(Keypair.random());
  const guardian = keypairSigner(Keypair.random());
  const stranger = keypairSigner(Keypair.random());
  const recipient = Keypair.random().publicKey();
  const xlm = Asset.native().contractId(network.networkPassphrase);

  await client.verifyNetwork();
  await Promise.all(
    [alice, bob, carol, guardian, stranger].map((s) => fund(s.address)).concat(fund(recipient)),
  );
  const { sequence: startLedger } = await client.getLedgerTime();

  /** Log each confirmed transaction, so a run leaves evidence behind. */
  const tx = async <T>(what: string, sent: Promise<TransactionResult<T>>) => {
    const result = await sent;
    console.log(`[${label}] ${what}: ${result.hash}`);
    return result;
  };

  const source = alice.address;
  const wasm = new Uint8Array(
    readFileSync(new URL("../../fixtures/stellarsafe_treasury.wasm", import.meta.url)),
  );
  const upload = await client.uploadWasm(wasm, { source });
  const { result: wasmHash } = await tx("upload wasm", upload.signAndSubmit(alice, submit));

  const init: InitConfig = {
    members: [
      { address: alice.address, roles: ["Proposer", "Approver", "Executor"] },
      { address: bob.address, roles: ["Proposer", "Approver"] },
      { address: carol.address, roles: ["Approver"] },
      { address: guardian.address, roles: ["Guardian"] },
    ],
    governanceThreshold: 2,
    governanceDelay: DELAY,
    maxProposalTtl: 24n * HOUR,
    allowlistEnabled: true,
    allowlist: [recipient],
    assetPolicies: [
      {
        token: xlm,
        policy: {
          maxAmount: 50n * XLM,
          tiers: [
            { minAmount: 0n, approvals: 1 },
            { minAmount: 5n * XLM, approvals: 2 },
          ],
        },
      },
    ],
    budgets: [
      {
        department: 1,
        token: xlm,
        budget: { limit: 20n * XLM, period: { type: "CalendarMonth" } },
      },
    ],
  };
  const deploy = await client.deployTreasury({ wasmHash, init }, { source });
  const deployed = await tx("deploy", deploy.signAndSubmit(alice, submit));
  const safe = client.treasury(deployed.result);
  console.log(`[${label}] treasury ${safe.contractId}`);

  const as = {
    alice: safe.connect(alice, submit),
    bob: safe.connect(bob, submit),
    carol: safe.connect(carol, submit),
    guardian: safe.connect(guardian, submit),
  };
  const deposited = await tx("deposit", as.alice.deposit({ token: xlm, amount: treasuryFunds }));

  const payment = (amount: bigint, overrides: Partial<Payment> = {}) => ({
    token: xlm,
    to: recipient,
    amount,
    department: 1,
    ttl: HOUR,
    ...overrides,
  });

  /** Wait until ledger time reaches `time`. */
  const waitUntil = async (time: bigint) => {
    while ((await client.getLedgerTime()).closeTime < time) {
      await new Promise((r) => setTimeout(r, 2_000));
    }
  };

  /** Approve as alice and bob, wait out the timelock and execute. */
  const govern = async (what: string, proposalId: bigint) => {
    await tx(`${what}: alice approves`, as.alice.approve({ proposalId }));
    const { events } = await tx(`${what}: bob approves`, as.bob.approve({ proposalId }));
    const ready = events.find((e) => e.type === "proposal_ready");
    if (ready?.type !== "proposal_ready") throw new Error("the timelock did not start");
    await waitUntil(ready.data.readyAt);
    return tx(`${what}: execute`, as.alice.execute({ proposalId }));
  };

  /** Types of every event the treasury emitted, in order, read back from RPC. */
  const history = async () => {
    const seen: StellarSafeEventType[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await client.getEvents({
        contractIds: [safe.contractId],
        ...(cursor ? { cursor } : { startLedger }),
        limit: 200,
      });
      seen.push(...res.events.map((e) => e.type));
      for (const e of res.events) expect(e.meta.contractId).toBe(safe.contractId);
      if (res.scanned === 0) break;
      cursor = res.cursor;
    }
    return seen;
  };

  return {
    client,
    safe,
    as,
    tx,
    submit,
    xlm,
    init,
    deployed,
    deposited,
    payment,
    govern,
    waitUntil,
    history,
    signers: { alice, bob, carol, guardian, stranger },
    recipient,
  };
}

export type Harness = Awaited<ReturnType<typeof setup>>;
