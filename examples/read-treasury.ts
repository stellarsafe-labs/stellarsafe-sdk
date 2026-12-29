/**
 * Print a treasury's rules, members, balances and recent proposals. Needs no
 * account.
 *
 *   npm run build
 *   STELLARSAFE_TREASURY_ID=C… node examples/read-treasury.ts
 *
 * The contract cannot list budgets, so name the departments to show, for
 * example DEPARTMENTS=1,2 (default 1).
 */
import { formatAmount, roleNames, StellarSafeClient } from "@stellarsafe/sdk";

const treasuryId = process.env.STELLARSAFE_TREASURY_ID;
if (!treasuryId) throw new Error("Set STELLARSAFE_TREASURY_ID");
const departments = (process.env.DEPARTMENTS ?? "1").split(",").map(Number);

const client = new StellarSafeClient({
  network: "testnet",
  ...(process.env.STELLAR_RPC_URL ? { rpcUrl: process.env.STELLAR_RPC_URL } : {}),
});

const safe = client.treasury(treasuryId);
await safe.assertCompatible();
const { config, members, assets, balances, recentProposals } = await safe.getSnapshot();

console.log(`Payments are ${config.paused ? "PAUSED" : "active"}`);
console.log(
  `Governance: ${config.governanceThreshold} approvals, then ${config.governanceDelay}s timelock`,
);

console.log("\nMembers:");
for (const m of members) console.log(`  ${m.address}  ${roleNames(m.roles).join(", ")}`);

for (const { token, policy, timelock } of assets) {
  const held = balances.find((b) => b.token === token);
  console.log(`\nToken ${token}`);
  console.log(
    `  balance: ${held?.balance === undefined ? `unavailable (${held?.error?.message})` : formatAmount(held.balance)}`,
  );
  console.log(`  at most ${formatAmount(policy.maxAmount)} per payment`);
  for (const t of policy.tiers) {
    console.log(`  from ${formatAmount(t.minAmount)}: ${t.approvals} approval(s)`);
  }
  if (timelock) {
    console.log(`  from ${formatAmount(timelock.delayFrom)}: ${timelock.delay}s timelock`);
  }
  for (const department of departments) {
    const b = await safe.getBudget(department, token);
    if (!b) continue;
    console.log(
      `  department ${department}: ${formatAmount(b.remaining)} of ${formatAmount(b.limit)} left (${b.period.type})`,
    );
  }
}

console.log("\nRecent proposals:");
for (const { id, action, status } of recentProposals) {
  const what =
    action.type === "Payment" ? `pay ${formatAmount(action.amount)} to ${action.to}` : action.type;
  // Only an open proposal has something left to explain.
  const state = status === "Pending" ? await safe.getProposalState(id) : undefined;
  const why = state?.blockedBy ? ` — ${state.blockedBy.message}` : "";
  console.log(`  #${id} ${what} [${state?.status ?? status}]${why}`);
}
