---
"@stellarsafe/sdk": minor
---

**Breaking:** the SDK now works with the treasury in `stellarsafe-contracts` (release `v0.1.0-rc.1`, pinned in `contract.lock.json`). Earlier versions targeted a different contract interface and cannot drive it.

- Every change is a proposal: `propose` or `proposePayment`, then `approve`, then `execute`, plus `revokeApproval`, `cancel`, `pause`, `deposit`, `prune` and `migrate`. These replace the previous member, policy and payment methods.
- Roles are a bitmask (`Proposer`, `Approver`, `Executor`, `Guardian`) with helpers `toRoleMask`, `roleNames` and `hasRole`.
- Rules are per token (`AssetPolicy` with approval tiers, `PaymentTimelock`), budgets are per department and token, and departments are numbers.
- `getProposalState` explains why a proposal cannot be executed yet. Every other contract view has a method too.
- `deployTreasury` takes the contract's `InitConfig`.
- Error codes and events match the contract. Transaction results only include events emitted by the treasury itself.
- Actions, periods, events and error codes added by a newer contract are reported as unknown instead of failing.
