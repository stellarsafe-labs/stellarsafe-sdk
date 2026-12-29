/** Governance: timelocked changes and approval epochs. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  DELAY,
  enabled,
  expectContractError,
  type Harness,
  HOUR,
  networkName,
  SETUP_TIMEOUT,
  setup,
  XLM,
} from "./harness.js";

describe.skipIf(!enabled)(`governance on ${networkName}`, () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup("governance", 10n * XLM);
  }, SETUP_TIMEOUT);

  it("applies a budget change after its timelock, which resets payment approvals", async () => {
    const { safe, as, tx, payment, signers, xlm } = h;
    const executor = signers.alice.address;
    const { result: paymentId } = await tx("propose 1 XLM", as.bob.proposePayment(payment(XLM)));
    await tx("carol approves the payment", as.carol.approve({ proposalId: paymentId }));

    const budget = { limit: 40n * XLM, period: { type: "CalendarQuarter" as const } };
    const { result: id } = await tx(
      "propose SetBudget",
      as.alice.propose({
        action: { type: "SetBudget", department: 1, token: xlm, budget },
        ttl: HOUR,
      }),
    );
    await tx("alice approves SetBudget", as.alice.approve({ proposalId: id }));
    const second = await tx("bob approves SetBudget", as.bob.approve({ proposalId: id }));
    expect(second.events.map((e) => e.type)).toEqual(["proposal_approved", "proposal_ready"]);
    const state = await safe.getProposalState(id);
    expect(state.blockedBy?.name).toBe("TimelockActive");
    await expectContractError(safe.execute({ executor, proposalId: id }), "TimelockActive");

    await h.waitUntil(state.readyAt ?? 0n);
    const executed = await tx("execute SetBudget", as.alice.execute({ proposalId: id }));
    expect(executed.events.map((e) => e.type)).toEqual(["config_updated", "proposal_executed"]);
    expect(await safe.getBudget(1, xlm)).toMatchObject(budget);
    expect((await safe.getConfig()).version).toBe(1);

    // The payment was approved under the old budget: carol must approve again.
    expect((await safe.getProposal(paymentId)).approvals).toHaveLength(1);
    expect(await safe.getProposalState(paymentId)).toMatchObject({
      approvals: 0,
      blockedBy: { name: "InsufficientApprovals" },
    });
    await tx("carol approves the payment again", as.carol.approve({ proposalId: paymentId }));
    await tx("execute: 1 XLM paid", as.alice.execute({ proposalId: paymentId }));
  }, 240_000);

  it("rejects proposals that could not outlive their timelock", async () => {
    const { safe, signers } = h;
    await expectContractError(
      safe.propose({
        proposer: signers.alice.address,
        action: { type: "SetIndependentExecutor", enabled: true },
        ttl: DELAY,
      }),
      "InvalidTtl",
    );
  });
});
