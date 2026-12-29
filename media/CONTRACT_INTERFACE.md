# StellarSafe contract interface

What the SDK expects from the treasury contract. **The contract is the source
of truth**: this page describes release `v0.1.0-rc.1` of
[`stellarsafe-contracts`](https://github.com/stellarsafe-labs/stellarsafe-contracts),
pinned in [`contract.lock.json`](../contract.lock.json). If they disagree, the
contract is right and this page has a bug.

Tests compare the SDK, and the names and codes on this page, with the interface
embedded in the released wasm.

## Moving to a new contract release

1. Set `tag` and `wasm.sha256` in `contract.lock.json`. The hash is in the
   release's `SHA256SUMS`.
2. Run `npm run sync:contract`, then `npm test`. The conformance test names
   everything the SDK does not know yet.
3. Update the SDK, this page and, if needed, `SUPPORTED_CONTRACT_VERSION`.

The contract's version numbers follow its
[compatibility rules](https://github.com/stellarsafe-labs/stellarsafe-contracts/blob/main/docs/COMPATIBILITY.md):
before 1.0, a new minor version is breaking and a new patch version is not. A
patch version may add functions, events, error codes, actions and periods, so
the SDK reports ones it does not know as unknown instead of failing.
`assertCompatible()` compares `contract_version()` with the version the SDK supports.

## Conventions

| Concept           | Contract                          | SDK                         |
| ----------------- | --------------------------------- | --------------------------- |
| Address           | `Address`                         | `string` (`G…` or `C…`)     |
| Token amount      | `i128`, smallest unit             | `bigint`                    |
| Time              | `u64`, Unix seconds (ledger time) | `bigint`                    |
| Duration          | `u64`, seconds                    | `bigint`                    |
| Proposal id       | `u64`, starting at 0              | `bigint`                    |
| Department        | `u32`                             | `number`                    |
| Hash              | `BytesN<32>`                      | `string`, 64 hex characters |
| `Option<T>`       | `T` or void                       | `T` or `undefined`          |
| `Map<Address, T>` | sorted map                        | array of objects            |

Roles are a bitmask: `Proposer` 1, `Approver` 2, `Executor` 4, `Guardian` 8.

## Functions

### Constructor

`__constructor(init: InitConfig)` runs in the deployment
transaction, so a treasury never exists without its rules. SDK: `client.deployTreasury`.

### Writes

| Function          | Arguments                                                                                                                    | Returns | SDK                                | Who                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------- | ---------------------------------- | ------------------------------------ |
| `propose`         | `proposer: Address, action: Action, ttl: u64, metadata_hash: Option<BytesN<32>>`                                             | `u64`   | `propose`, and a helper per action | a proposer                           |
| `propose_payment` | `proposer: Address, token: Address, to: Address, amount: i128, department: u32, ttl: u64, metadata_hash: Option<BytesN<32>>` | `u64`   | `proposePayment`                   | a proposer                           |
| `approve`         | `approver: Address, id: u64`                                                                                                 | `u32`   | `approve`                          | an approver                          |
| `revoke_approval` | `approver: Address, id: u64`                                                                                                 | `()`    | `revokeApproval`                   | the approver, even after leaving     |
| `execute`         | `executor: Address, id: u64`                                                                                                 | `()`    | `execute`                          | an executor                          |
| `cancel`          | `caller: Address, id: u64`                                                                                                   | `()`    | `cancel`                           | the proposer, or a guardian (rule 9) |
| `pause`           | `guardian: Address`                                                                                                          | `()`    | `pause`                            | a guardian                           |
| `deposit`         | `from: Address, token: Address, amount: i128`                                                                                | `()`    | `deposit`                          | `from`                               |
| `prune_proposals` | `ids: Vec<u64>`                                                                                                              | `u32`   | `prune`                            | anyone                               |
| `migrate`         | —                                                                                                                            | `u32`   | `migrate`                          | anyone                               |

The acting member must authorize the call. By default the SDK makes them the
transaction source; someone else can pay the fee instead.

### Reads

| Function               | Arguments                         | Returns                   | SDK                      |
| ---------------------- | --------------------------------- | ------------------------- | ------------------------ |
| `get_config`           | —                                 | `Config`                  | `getConfig`              |
| `get_members`          | —                                 | `Map<Address, u32>`       | `getMembers`             |
| `get_roles`            | `who: Address`                    | `u32`                     | `getRoles`               |
| `get_policy_assets`    | —                                 | `Vec<Address>`            | `getPolicyAssets`        |
| `get_asset_policy`     | `token: Address`                  | `Option<AssetPolicy>`     | `getAssetPolicy`         |
| `get_payment_timelock` | `token: Address`                  | `Option<PaymentTimelock>` | `getPaymentTimelock`     |
| `get_budget`           | `department: u32, token: Address` | `Option<BudgetStatus>`    | `getBudget`              |
| `is_recipient_allowed` | `recipient: Address`              | `bool`                    | `isRecipientAllowed`     |
| `independent_executor` | —                                 | `bool`                    | `getIndependentExecutor` |
| `get_proposal`         | `id: u64`                         | `Proposal`                | `getProposal`            |
| `get_proposals`        | `start: u64, limit: u32`          | `Vec<Proposal>`           | `listProposals`          |
| `get_proposal_state`   | `id: u64`                         | `ProposalState`           | `getProposalState`       |
| `proposal_count`       | —                                 | `u64`                     | `getProposalCount`       |
| `contract_version`     | —                                 | `String`                  | `getContractVersion`     |
| `storage_version`      | —                                 | `u32`                     | `getStorageVersion`      |

## Types

```rust
enum Action {
    Payment(Payment),
    AddMember(Address, u32),
    UpdateMember(Address, u32),
    RemoveMember(Address),
    SetGovernanceThreshold(u32),
    SetMaxProposalTtl(u64),
    SetAssetPolicy(Address, AssetPolicy),
    RemoveAssetPolicy(Address),
    SetBudget(u32, Address, Budget),
    RemoveBudget(u32, Address),
    SetAllowlistEnabled(bool),
    SetRecipientAllowed(Address, bool),
    Unpause,
    Upgrade(BytesN<32>),
    SetGovernanceDelay(u64),
    SetIndependentExecutor(bool),
    SetPaymentTimelock(Address, PaymentTimelock),
    RemovePaymentTimelock(Address),
}
struct Budget {
    limit: i128,
    period: Period,
}
struct Config {
    allowlist_enabled: bool,
    governance_delay: u64,
    governance_threshold: u32,
    max_proposal_ttl: u64,
    paused: bool,
    version: u32,
}
enum Period {
    CalendarMonth,
    Fixed(u64),
    CalendarQuarter,
}
struct Payment {
    amount: i128,
    department: u32,
    to: Address,
    token: Address,
}
struct Proposal {
    action: Action,
    approvals: Map<Address, u32>,
    closed_at: u64,
    config_version: u32,
    created_at: u64,
    expires_at: u64,
    id: u64,
    metadata_hash: Option<BytesN<32>>,
    proposer: Address,
    ready_at: Option<u64>,
    ready_epoch: u32,
    status: ProposalStatus,
}
struct BudgetInit {
    budget: Budget,
    department: u32,
    token: Address,
}
struct InitConfig {
    allowlist: Vec<Address>,
    allowlist_enabled: bool,
    asset_policies: Map<Address, AssetPolicy>,
    budgets: Vec<BudgetInit>,
    governance_delay: u64,
    governance_threshold: u32,
    max_proposal_ttl: u64,
    members: Map<Address, u32>,
}
struct AssetPolicy {
    max_amount: i128,
    tiers: Vec<ApprovalTier>,
}
struct ApprovalTier {
    approvals: u32,
    min_amount: i128,
}
struct BudgetStatus {
    limit: i128,
    period: Period,
    remaining: i128,
    spent: i128,
    window: u64,
}
struct ProposalState {
    approvals: u32,
    blocked_by: Option<u32>,
    ready_at: Option<u64>,
    required: u32,
    status: ProposalStatus,
}
enum ProposalStatus {
    Pending = 0,
    Executed = 1,
    Cancelled = 2,
    Expired = 3,
}
struct PaymentTimelock {
    delay: u64,
    delay_from: i128,
}
```

`closed_at` is 0 while a proposal is open. `blocked_by` is an error code from the
table below. The values in `approvals` are approval epochs (rule 3).

## Rules

1. **Approvals.** A payment needs the approvals of the highest tier whose
   `min_amount` it reaches. Other actions need `governance_threshold`.
2. **Only approvers count.** An approval stops counting when its author is no
   longer an approver.
3. **Epochs.** A change to the rules a proposal depends on makes earlier
   approvals stop counting. Approvers can approve again. For governance the
   epoch is `Config.version`; for payments it is tracked per token.
4. **Timelocks.** Governance waits `governance_delay` after its last needed
   approval. Payments of at least `delay_from` wait the token's `delay`. A
   proposal's `ttl` must be longer than its timelock.
5. **Expiry.** A proposal is open for `ttl` seconds, at most `max_proposal_ttl`.
6. **Payments fail closed.** The token needs an asset policy and the department a
   budget. The recipient must be allowlisted if the allowlist is on.
7. **Budgets** are counted per UTC month, UTC quarter, or fixed period counted
   from the Unix epoch. A payment above the limit cannot be proposed. What is
   already spent is checked at execution.
8. **Execution checks everything again**, and is the only way funds leave.
9. **Guardians** can pause payments and cancel any proposal, except one that
   removes a guardian or changes a guardian's roles. Only governance can unpause.
10. **Independent execution**, if on: nobody can execute a proposal on which their
    own approval counts.

Limits, exported as `LIMITS`: 50 members, 20 tokens, 8 tiers per token, 50
proposals per page. Proposals can be pruned 30 days after they close.

## Events

The first topic is the event name. There is no namespace, so filter events by
the contract that emitted them.

| Event                  | Other topics                      | Data                                                                                                                                               |
| ---------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paused`               | —                                 | `by: Address`                                                                                                                                      |
| `deposited`            | `token: Address`, `from: Address` | `amount: i128`                                                                                                                                     |
| `config_updated`       | `id: u64`                         | `version: u32`, `action: Action`                                                                                                                   |
| `proposal_ready`       | `id: u64`                         | `ready_at: u64`                                                                                                                                    |
| `proposal_pruned`      | `id: u64`                         | —                                                                                                                                                  |
| `approval_revoked`     | `id: u64`, `approver: Address`    | —                                                                                                                                                  |
| `payment_executed`     | `id: u64`, `token: Address`       | `to: Address`, `amount: i128`, `department: u32`, `window: u64`, `window_spent: i128`                                                              |
| `proposal_created`     | `id: u64`, `proposer: Address`    | `action: Action`, `expires_at: u64`, `config_version: u32`, `metadata_hash: Option<BytesN<32>>`                                                    |
| `storage_migrated`     | —                                 | `from: u32`, `to: u32`                                                                                                                             |
| `proposal_approved`    | `id: u64`, `approver: Address`    | `approvals: u32`                                                                                                                                   |
| `proposal_executed`    | `id: u64`                         | `executor: Address`                                                                                                                                |
| `proposal_cancelled`   | `id: u64`                         | `by: Address`                                                                                                                                      |
| `treasury_initialized` | —                                 | `config: Config`, `members: Map<Address, u32>`, `asset_policies: Map<Address, AssetPolicy>`, `budgets: Vec<BudgetInit>`, `allowlist: Vec<Address>` |

`None` fields are left out of the data.

## Error codes

| Code | Name                        |
| ---- | --------------------------- |
| 100  | `InvalidRoles`              |
| 101  | `InvalidMemberCount`        |
| 102  | `MissingRequiredRole`       |
| 103  | `InvalidThreshold`          |
| 104  | `InvalidTtl`                |
| 105  | `InvalidPolicy`             |
| 106  | `InvalidBudget`             |
| 107  | `TooManyAssets`             |
| 108  | `MemberExists`              |
| 109  | `MemberNotFound`            |
| 110  | `NotConfigured`             |
| 111  | `InvalidMember`             |
| 112  | `InvalidDelay`              |
| 113  | `NoIndependentExecutor`     |
| 114  | `InitTooLarge`              |
| 200  | `Unauthorized`              |
| 300  | `ProposalNotFound`          |
| 301  | `ProposalNotPending`        |
| 302  | `ProposalExpired`           |
| 303  | `AlreadyApproved`           |
| 304  | `NotApproved`               |
| 305  | `InsufficientApprovals`     |
| 306  | `InvalidPagination`         |
| 307  | `TimelockActive`            |
| 308  | `ProposalNotPrunable`       |
| 309  | `ExecutorApproved`          |
| 310  | `TimelockOutlivesProposal`  |
| 400  | `InvalidAmount`             |
| 401  | `AssetNotAllowed`           |
| 402  | `AmountExceedsCap`          |
| 403  | `RecipientNotAllowed`       |
| 404  | `BudgetNotFound`            |
| 405  | `BudgetExceeded`            |
| 406  | `Paused`                    |
| 407  | `InvalidRecipient`          |
| 500  | `Overflow`                  |
| 600  | `MigrationRequired`         |
| 601  | `UnsupportedStorageVersion` |

Codes below 100 come from the token contract during `execute`. For Stellar
assets, 10 means the treasury's balance is too low.
