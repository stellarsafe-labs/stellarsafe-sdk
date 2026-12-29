/** Guardians can pause payments; only governance unpauses. */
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

describe.skipIf(!enabled)(`pause on ${networkName}`, () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup("pause", 5n * XLM);
  }, SETUP_TIMEOUT);

  it("pauses payments until governance unpauses", async () => {
    const { safe, as, tx, payment, signers } = h;
    const { result: id } = await tx("propose 1 XLM", as.bob.proposePayment(payment(XLM)));
    await tx("alice approves", as.alice.approve({ proposalId: id }));
    const paused = await tx("guardian pauses", as.guardian.pause());
    expect(paused.events[0]).toMatchObject({
      type: "paused",
      data: { by: signers.guardian.address },
    });
    expect((await safe.getProposalState(id)).blockedBy?.name).toBe("Paused");
    await expectContractError(
      safe.execute({ executor: signers.alice.address, proposalId: id }),
      "Paused",
    );

    const { result: unpauseId } = await tx(
      "propose Unpause",
      as.bob.propose({ action: { type: "Unpause" }, ttl: HOUR }),
    );
    await h.govern("Unpause", unpauseId);
    expect((await safe.getConfig()).paused).toBe(false);
    await tx("execute: 1 XLM paid", as.alice.execute({ proposalId: id }));
  }, 240_000);
});
