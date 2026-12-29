/**
 * Read-only checks against a real treasury on testnet.
 *
 *   STELLARSAFE_TREASURY_ID=C… npm run test:integration
 */
import { describe, expect, it } from "vitest";
import { hasRole, StellarSafeClient } from "../../src/index.js";

const treasuryId = process.env.STELLARSAFE_TREASURY_ID;

describe.skipIf(!treasuryId)("testnet treasury", () => {
  const client = new StellarSafeClient({
    network: "testnet",
    ...(process.env.STELLAR_RPC_URL ? { rpcUrl: process.env.STELLAR_RPC_URL } : {}),
  });
  const safe = client.treasury(treasuryId as string);

  it("is on the expected network", async () => {
    await client.verifyNetwork();
  });

  it("implements the supported interface", async () => {
    await safe.assertCompatible();
  });

  it("decodes a full snapshot", async () => {
    const snap = await safe.getSnapshot();
    for (const role of ["Proposer", "Approver", "Executor"] as const) {
      expect(snap.members.some((m) => hasRole(m.roles, role))).toBe(true);
    }
    expect(snap.assets).toHaveLength(snap.balances.length);
    for (const p of snap.recentProposals) {
      const state = await safe.getProposalState(p.id);
      if (p.status !== "Pending") expect(state.status).toBe(p.status);
    }
  });

  it("decodes recent events", async () => {
    const { sequence } = await client.getLedgerTime();
    const page = await client.getEvents({
      contractIds: [treasuryId as string],
      startLedger: Math.max(1, sequence - 100_000),
      limit: 50,
    });
    expect(page.scanned).toBe(page.events.length);
    for (const e of page.events) expect(e.meta.contractId).toBe(treasuryId);
  });
});
