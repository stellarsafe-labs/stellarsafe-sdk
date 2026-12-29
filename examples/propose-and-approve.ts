/**
 * Propose a payment, approve it and execute it.
 *
 *   npm run build
 *   STELLARSAFE_TREASURY_ID=C… TOKEN_ID=C… RECIPIENT=G… \
 *   PROPOSER_SECRET=S… APPROVER_SECRET=S… EXECUTOR_SECRET=S… \
 *   node examples/propose-and-approve.ts
 *
 * One secret can be used for several roles if the member holds them.
 */
import { createHash } from "node:crypto";
import { formatAmount, keypairSigner, parseAmount, StellarSafeClient } from "@stellarsafe/sdk";

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name}`);
  return v;
};

const client = new StellarSafeClient({ network: "testnet" });
const safe = client.treasury(env("STELLARSAFE_TREASURY_ID"));
const proposer = keypairSigner(env("PROPOSER_SECRET"));
const approver = keypairSigner(env("APPROVER_SECRET"));
const executor = keypairSigner(env("EXECUTOR_SECRET"));

const description = "SDK example payment";
const payment = {
  token: env("TOKEN_ID"),
  to: env("RECIPIENT"),
  amount: parseAmount("10"),
  department: 1,
};

// 1. What is already spent is only checked at execution, so look first.
const budget = await safe.getBudget(payment.department, payment.token);
if (!budget || budget.remaining < payment.amount) {
  throw new Error(`Department ${payment.department} has too little budget left`);
}

// 2. Prepare (simulates on-chain) and inspect before signing.
const proposal = await safe.proposePayment({
  proposer: proposer.address,
  ...payment,
  ttl: 24 * 3600,
  // Keep the text off-chain; its hash proves what the approvers saw.
  metadataHash: createHash("sha256").update(description).digest("hex"),
});
console.log(
  `Will create proposal #${proposal.result}, max fee ${formatAmount(BigInt(proposal.fee.total))} XLM`,
);
const { result: proposalId, hash } = await proposal.signAndSubmit(proposer);
console.log(`Proposed #${proposalId} in ${hash}`);

// 3. Approve with a bound signer, then ask the contract what is still missing.
await safe.connect(approver).approve({ proposalId });
const state = await safe.getProposalState(proposalId);
if (state.blockedBy) {
  console.log(`${state.approvals}/${state.required} approvals. ${state.blockedBy.message}`);
} else {
  const { hash: execHash, events } = await safe.connect(executor).execute({ proposalId });
  console.log(
    `Executed in ${execHash}`,
    events.map((e) => e.type),
  );
}
