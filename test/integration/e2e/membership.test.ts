/** Membership changes and the approvals they affect. */
import { beforeAll, describe, expect, it } from "vitest";
import { enabled, type Harness, HOUR, networkName, SETUP_TIMEOUT, setup, XLM } from "./harness.js";

describe.skipIf(!enabled)(`membership on ${networkName}`, () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup("membership", 10n * XLM);
  }, SETUP_TIMEOUT);

  it("stops counting a removed member's approvals", async () => {
    const { safe, as, tx, payment, signers } = h;
    const { result: paymentId } = await tx("propose 1 XLM", as.bob.proposePayment(payment(XLM)));
    await tx("carol approves", as.carol.approve({ proposalId: paymentId }));
    const { result: id } = await tx(
      "propose RemoveMember(carol)",
      as.alice.propose({
        action: { type: "RemoveMember", member: signers.carol.address },
        ttl: HOUR,
      }),
    );
    await h.govern("RemoveMember", id);
    expect(await safe.getRoles(signers.carol.address)).toBe(0);
    expect((await safe.getProposalState(paymentId)).approvals).toBe(0);
  }, 240_000);
});
