/**
 * Deploy a new StellarSafe treasury on testnet with fresh, friendbot-funded
 * accounts, fund it with XLM, then print its state.
 *
 *   npm run build
 *   node examples/deploy-treasury.ts [path/to/stellarsafe_treasury.wasm]
 *
 * Set WALLET_MEMBERS=G…,G… to also add your own (e.g. Freighter) testnet
 * accounts as proposers and approvers, for trying examples/web.
 */
import { readFileSync } from "node:fs";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { keypairSigner, NETWORKS, parseAmount, StellarSafeClient } from "@stellarsafe/sdk";

const wasmPath = process.argv[2] ?? "test/fixtures/stellarsafe_treasury.wasm";
const client = new StellarSafeClient({ network: "testnet" });

const walletMembers = (process.env.WALLET_MEMBERS ?? "")
  .split(",")
  .map((a) => a.trim())
  .filter(Boolean);

const operator = Keypair.random();
const approver = Keypair.random();
const guardian = Keypair.random();
const vendor = Keypair.random();
await Promise.all(
  [operator, approver, guardian, vendor].map(async (kp) => {
    const res = await fetch(`${NETWORKS.testnet.friendbotUrl}?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`friendbot: ${await res.text()}`);
  }),
);
const wallet = keypairSigner(operator);
const source = wallet.address;

const upload = await client.uploadWasm(new Uint8Array(readFileSync(wasmPath)), { source });
const { result: wasmHash } = await upload.signAndSubmit(wallet);
console.log("wasm hash:", wasmHash);

const xlm = Asset.native().contractId(client.networkPassphrase);
const deploy = await client.deployTreasury(
  {
    wasmHash,
    init: {
      members: [
        { address: operator.publicKey(), roles: ["Proposer", "Approver", "Executor"] },
        { address: approver.publicKey(), roles: ["Approver"] },
        { address: guardian.publicKey(), roles: ["Guardian"] },
        ...walletMembers.map((address) => ({
          address,
          roles: ["Proposer", "Approver"] as const,
        })),
      ],
      governanceThreshold: 2,
      governanceDelay: 60n,
      maxProposalTtl: 7n * 86_400n,
      allowlistEnabled: true,
      allowlist: [vendor.publicKey()],
      assetPolicies: [
        {
          token: xlm,
          policy: {
            maxAmount: parseAmount("500"),
            tiers: [
              { minAmount: 0n, approvals: 1 },
              { minAmount: parseAmount("100"), approvals: 2 },
            ],
          },
        },
      ],
      budgets: [
        {
          department: 1,
          token: xlm,
          budget: { limit: parseAmount("1000"), period: { type: "CalendarMonth" } },
        },
      ],
    },
  },
  { source },
);
const { result: treasuryId, hash } = await deploy.signAndSubmit(wallet);
console.log("treasury:", treasuryId);
console.log(`https://stellar.expert/explorer/testnet/tx/${hash}`);

await client
  .treasury(treasuryId)
  .connect(wallet)
  .deposit({ token: xlm, amount: parseAmount("200") });
console.dir(await client.getTreasury(treasuryId), { depth: null });
console.log("token (XLM):", xlm);
console.log("allowed recipient:", vendor.publicKey());
console.log("operator secret (testnet only):", operator.secret());
console.log("approver secret (testnet only):", approver.secret());
