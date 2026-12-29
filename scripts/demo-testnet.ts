/**
 * Create a public demo treasury on testnet with real activity, for the README.
 *
 *   npm run build && node scripts/demo-testnet.ts
 *
 * Prints the treasury id and transaction links as JSON. Accounts are fresh
 * and friendbot-funded; their secrets are not printed.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { keypairSigner, NETWORKS, parseAmount, StellarSafeClient } from "@stellarsafe/sdk";

const explorer = (kind: string, id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;
const client = new StellarSafeClient({ network: "testnet" });
const submit = { timeoutMs: 90_000 };

const [operator, approver, guardian, vendor] = [0, 1, 2, 3].map(() => Keypair.random()) as [
  Keypair,
  Keypair,
  Keypair,
  Keypair,
];
for (const kp of [operator, approver, guardian, vendor]) {
  const res = await fetch(`${NETWORKS.testnet.friendbotUrl}?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`friendbot: ${await res.text()}`);
}

const wasm = new Uint8Array(readFileSync("test/fixtures/stellarsafe_treasury.wasm"));
const { result: wasmHash } = await (
  await client.uploadWasm(wasm, { source: operator.publicKey() })
).signAndSubmit(keypairSigner(operator), submit);

const xlm = Asset.native().contractId(client.networkPassphrase);
const deployed = await (
  await client.deployTreasury(
    {
      wasmHash,
      init: {
        members: [
          { address: operator.publicKey(), roles: ["Proposer", "Approver", "Executor"] },
          { address: approver.publicKey(), roles: ["Proposer", "Approver"] },
          { address: guardian.publicKey(), roles: ["Guardian"] },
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
              maxAmount: parseAmount("100"),
              tiers: [
                { minAmount: 0n, approvals: 1 },
                { minAmount: parseAmount("25"), approvals: 2 },
              ],
            },
          },
        ],
        budgets: [
          {
            department: 1,
            token: xlm,
            budget: { limit: parseAmount("100"), period: { type: "CalendarMonth" } },
          },
        ],
      },
    },
    { source: operator.publicKey() },
  )
).signAndSubmit(keypairSigner(operator), submit);
const treasuryId = deployed.result;

const safe = client.treasury(treasuryId);
const asOperator = safe.connect(keypairSigner(operator), submit);
const asApprover = safe.connect(keypairSigner(approver), submit);
const funded = await asOperator.deposit({ token: xlm, amount: parseAmount("200") });

const payment = (amount: string, description: string) => ({
  token: xlm,
  to: vendor.publicKey(),
  amount: parseAmount(amount),
  department: 1,
  ttl: 6n * 86_400n,
  metadataHash: createHash("sha256").update(description).digest("hex"),
});

// 1. Small payment: one approval, executed.
const p1 = await asApprover.proposePayment(payment("10", "Invoice #1001 – hosting"));
await asApprover.approve({ proposalId: p1.result });
const e1 = await asOperator.execute({ proposalId: p1.result });

// 2. Large payment: two approvals, executed.
const p2 = await asApprover.proposePayment(payment("30", "Invoice #1002 – audit deposit"));
await asApprover.approve({ proposalId: p2.result });
await asOperator.approve({ proposalId: p2.result });
const e2 = await asOperator.execute({ proposalId: p2.result });

// 3. Left pending with one of two approvals, so the dashboard has something to show.
const p3 = await asApprover.proposePayment(payment("40", "Invoice #1003 – contractor"));
await asApprover.approve({ proposalId: p3.result });

console.log(
  JSON.stringify(
    {
      treasuryId,
      treasury: explorer("contract", treasuryId),
      wasmHash,
      deployTx: explorer("tx", deployed.hash),
      fundTx: explorer("tx", funded.hash),
      executedSmallPaymentTx: explorer("tx", e1.hash),
      executedTwoApprovalPaymentTx: explorer("tx", e2.hash),
      pendingProposalId: p3.result.toString(),
      members: {
        operator: operator.publicKey(),
        approver: approver.publicKey(),
        guardian: guardian.publicKey(),
        vendor: vendor.publicKey(),
      },
    },
    null,
    2,
  ),
);
