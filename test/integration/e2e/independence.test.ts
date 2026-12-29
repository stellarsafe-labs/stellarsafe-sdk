/** Independent execution: an approver cannot also execute. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  enabled,
  expectContractError,
  type Harness,
  HOUR,
  networkName,
  SETUP_TIMEOUT,
  setup,
  XLM,
} from "./harness.js";

describe.skipIf(!enabled)(`independence on ${networkName}`, () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup("independence", 5n * XLM);
  }, SETUP_TIMEOUT);

  it("bars an approver from executing once independent execution is on", async () => {
    const { safe, as, tx, payment, signers } = h;
    const { result: id } = await tx(
      "propose SetIndependentExecutor",
      as.alice.propose({ action: { type: "SetIndependentExecutor", enabled: true }, ttl: HOUR }),
    );
    await h.govern("SetIndependentExecutor", id);
    expect(await safe.getIndependentExecutor()).toBe(true);

    const executor = signers.alice.address;
    const { result: own } = await tx("propose 1 XLM", as.bob.proposePayment(payment(XLM)));
    await tx("alice approves", as.alice.approve({ proposalId: own }));
    await expectContractError(safe.execute({ executor, proposalId: own }), "ExecutorApproved");
    await tx("carol approves", as.carol.approve({ proposalId: own }));
    await tx("alice revokes", as.alice.revokeApproval({ proposalId: own }));
    await tx("execute: 1 XLM paid", as.alice.execute({ proposalId: own }));
  }, 240_000);
});
