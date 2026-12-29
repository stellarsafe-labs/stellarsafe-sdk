/** Payments below and above an approval tier. */
import { beforeAll, describe, expect, it } from "vitest";
import { roleNames } from "../../../src/index.js";
import {
  enabled,
  expectContractError,
  type Harness,
  networkName,
  SETUP_TIMEOUT,
  setup,
  XLM,
} from "./harness.js";

describe.skipIf(!enabled)(`payments on ${networkName}`, () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup("payments", 30n * XLM);
  }, SETUP_TIMEOUT);

  it("deploys with the requested state", async () => {
    const { safe, init, xlm, signers } = h;
    await safe.assertCompatible();
    const snap = await safe.getSnapshot();
    expect(snap.config).toEqual({
      governanceThreshold: init.governanceThreshold,
      governanceDelay: init.governanceDelay,
      maxProposalTtl: init.maxProposalTtl,
      allowlistEnabled: true,
      paused: false,
      version: 0,
    });
    expect(new Set(snap.members.map((m) => `${m.address} ${roleNames(m.roles)}`))).toEqual(
      new Set(init.members.map((m) => `${m.address} ${m.roles}`)),
    );
    expect(snap.assets).toEqual([{ ...init.assetPolicies[0], timelock: undefined }]);
    expect(snap.balances).toEqual([{ token: xlm, balance: 30n * XLM }]);
    expect(snap.recentProposals).toEqual([]);
    expect(await safe.getRoles(signers.stranger.address)).toBe(0);

    expect(h.deployed.events).toHaveLength(1);
    expect(h.deployed.events[0]).toMatchObject({
      type: "treasury_initialized",
      data: { config: snap.config, members: snap.members, budgets: init.budgets },
    });
    // The token's own transfer event is not reported as the treasury's.
    expect(h.deposited.events.map((e) => e.type)).toEqual(["deposited"]);
  });

  it("pays below a tier with one approval", async () => {
    const { safe, as, tx, payment, signers, xlm } = h;
    const prepared = await safe.proposePayment({
      proposer: signers.bob.address,
      ...payment(2n * XLM),
      metadataHash: "ab".repeat(32),
    });
    expect(prepared.result).toBe(0n);
    const proposed = await tx("propose 2 XLM", prepared.signAndSubmit(signers.bob, h.submit));
    expect(proposed.events[0]).toMatchObject({
      type: "proposal_created",
      data: { proposalId: 0n, action: { type: "Payment", amount: 2n * XLM } },
    });
    const approved = await tx("approve", as.bob.approve({ proposalId: 0n }));
    expect(approved.result).toBe(1);
    expect((await safe.getProposalState(0n)).blockedBy).toBeUndefined();

    const executed = await tx("execute: 2 XLM paid", as.alice.execute({ proposalId: 0n }));
    expect(executed.events.map((e) => e.type)).toEqual(["payment_executed", "proposal_executed"]);
    const p = await safe.getProposal(0n);
    expect(p).toMatchObject({ status: "Executed", metadataHash: "ab".repeat(32) });
    expect(p.closedAt).toBeDefined();
    expect(await safe.getBudget(1, xlm)).toMatchObject({ spent: 2n * XLM, remaining: 18n * XLM });
    await expectContractError(
      safe.execute({ executor: signers.alice.address, proposalId: 0n }),
      "ProposalNotPending",
    );
  });

  it("needs two approvals above a tier", async () => {
    const { safe, as, tx, payment, signers } = h;
    const { result: id } = await tx("propose 6 XLM", as.bob.proposePayment(payment(6n * XLM)));
    await tx("bob approves", as.bob.approve({ proposalId: id }));
    expect(await safe.getProposalState(id)).toMatchObject({
      status: "Pending",
      approvals: 1,
      required: 2,
      blockedBy: { name: "InsufficientApprovals" },
    });
    const executor = signers.alice.address;
    await expectContractError(safe.execute({ executor, proposalId: id }), "InsufficientApprovals");
    await expectContractError(
      safe.approve({ approver: signers.bob.address, proposalId: id }),
      "AlreadyApproved",
    );
    await tx("carol approves", as.carol.approve({ proposalId: id }));
    await tx("execute: 6 XLM paid", as.alice.execute({ proposalId: id }));
  });

  it("indexes the history and reports the balance left", async () => {
    const { safe, xlm } = h;
    expect(await h.history()).toEqual([
      "treasury_initialized",
      "deposited",
      "proposal_created",
      "proposal_approved",
      "payment_executed",
      "proposal_executed",
      "proposal_created",
      "proposal_approved",
      "proposal_approved",
      "payment_executed",
      "proposal_executed",
    ]);
    const proposals = await safe.listProposals();
    expect(proposals.map((p) => p.status)).toEqual(["Executed", "Executed"]);
    expect(await safe.getBalances()).toEqual([{ token: xlm, balance: 22n * XLM }]);
  });
});
