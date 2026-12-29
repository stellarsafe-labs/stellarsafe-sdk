/** Guardians can veto changes, except changes to a guardian. */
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

describe.skipIf(!enabled)(`veto on ${networkName}`, () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setup("veto", 5n * XLM);
  }, SETUP_TIMEOUT);

  it("lets a guardian veto a change during its timelock", async () => {
    const { safe, as, tx, signers } = h;
    const { result: id } = await tx(
      "propose AddMember(stranger)",
      as.alice.propose({
        action: { type: "AddMember", member: signers.stranger.address, roles: 7 },
        ttl: HOUR,
      }),
    );
    await tx("alice approves", as.alice.approve({ proposalId: id }));
    await tx("bob approves", as.bob.approve({ proposalId: id }));
    const vetoed = await tx("guardian vetoes", as.guardian.cancel({ proposalId: id }));
    expect(vetoed.events[0]).toMatchObject({
      type: "proposal_cancelled",
      data: { by: signers.guardian.address },
    });
    await expectContractError(
      safe.execute({ executor: signers.alice.address, proposalId: id }),
      "ProposalNotPending",
    );
    expect(await safe.getRoles(signers.stranger.address)).toBe(0);
  });

  it("does not let a guardian veto a change to a guardian", async () => {
    const { safe, as, tx, signers } = h;
    const { result: id } = await tx(
      "propose RemoveMember(guardian)",
      as.alice.propose({
        action: { type: "RemoveMember", member: signers.guardian.address },
        ttl: HOUR,
      }),
    );
    await expectContractError(
      safe.cancel({ caller: signers.guardian.address, proposalId: id }),
      "Unauthorized",
    );
    await tx("alice withdraws it", as.alice.cancel({ proposalId: id }));
  });
});
