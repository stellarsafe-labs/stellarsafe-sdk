# @stellarsafe/sdk

TypeScript SDK for **StellarSafe**, an open-source **spending-policy engine**
for Stellar. Treasuries, DAOs and payroll apps hold funds in a Soroban
contract that enforces approval tiers, recipient allowlists, department
budgets, timelocks and proposal expiry **on-chain**. This SDK lets any app, not
just the StellarSafe dashboard, read a treasury's rules, prepare and simulate
payments, sign with any Stellar wallet and index contract events.

[![CI](https://github.com/stellarsafe-labs/stellarsafe-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/stellarsafe-labs/stellarsafe-sdk/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

> **Status: pre-1.0, testnet only.** The StellarSafe contracts have not been
> audited. Do not hold real funds in a StellarSafe treasury until they have.

Works with contract release
[`v0.1.0-rc.1`](https://github.com/stellarsafe-labs/stellarsafe-contracts/releases/tag/v0.1.0-rc.1),
pinned in [`contract.lock.json`](contract.lock.json).

## Try it: read the shared demo treasury

You need Node.js ≥ 22.12 and git. No account, wallet or key is needed.

```sh
git clone https://github.com/stellarsafe-labs/stellarsafe-sdk
cd stellarsafe-sdk
npm ci && npm run build
STELLARSAFE_TREASURY_ID=CDZOHWYXMD3MRVADMULV2AYZTTPEHWUGUHTB4QV7WPVQE6QEUQZ7NTG4 \
  DEPARTMENTS=1,2 node examples/read-treasury.ts
```

This prints the rules, members, balance, budgets and recent proposals of
[the StellarSafe demo treasury](https://stellar.expert/explorer/testnet/contract/CDZOHWYXMD3MRVADMULV2AYZTTPEHWUGUHTB4QV7WPVQE6QEUQZ7NTG4)
on testnet. It is deployed from the contracts repository, which
[lists its transactions](https://github.com/stellarsafe-labs/stellarsafe-contracts/blob/main/docs/TESTNET.md).

Testnet is reset from time to time. If the treasury is gone, look for its new
id on that page, or deploy your own with `node examples/deploy-treasury.ts`.

## Contents

- [Try it](#try-it-read-the-shared-demo-treasury)
- [Install](#install)
- [Quick start](#quick-start)
- [How a treasury works](#how-a-treasury-works)
- [Reading a treasury](#reading-a-treasury)
- [Writing: prepare → sign → submit](#writing-prepare--sign--submit)
- [Changing the rules](#changing-the-rules)
- [Deploying a treasury](#deploying-a-treasury)
- [Wallets and signers](#wallets-and-signers)
- [Policy helpers](#policy-helpers)
- [Events](#events)
- [Amounts](#amounts)
- [Errors](#errors)
- [Configuration](#configuration)
- [Security model](#security-model)
- [Development](#development)
- [Contributing](#contributing)

## Install

```sh
npm install @stellarsafe/sdk
```

If npm answers `404 Not Found`, the first release is not published yet. Until
then, build the package from source:

```sh
git clone https://github.com/stellarsafe-labs/stellarsafe-sdk
cd stellarsafe-sdk && npm ci && npm run build && npm pack
# in your app:
npm install /path/to/stellarsafe-sdk/stellarsafe-sdk-*.tgz
```

Requires Node.js ≥ 22.12 or a modern browser/bundler. `@stellar/stellar-sdk`
is a dependency and is installed automatically. Ships ESM, CommonJS and
TypeScript declarations.

## Quick start

```ts
import { StellarSafeClient } from "@stellarsafe/sdk";

const client = new StellarSafeClient({ network: "testnet" });

const treasury = await client.getTreasury(
  "CDZOHWYXMD3MRVADMULV2AYZTTPEHWUGUHTB4QV7WPVQE6QEUQZ7NTG4",
);

console.log(treasury.assets); // tokens it may spend, with caps and approval tiers
console.log(treasury.recentProposals);
```

## How a treasury works

Everything a treasury does is a **proposal**: propose, collect approvals, then
execute. A proposal is either a payment or a change to the rules (governance).

| Role       | Can                                                             |
| ---------- | --------------------------------------------------------------- |
| `Proposer` | create proposals                                                |
| `Approver` | approve proposals, and revoke their own approval                |
| `Executor` | execute approved proposals                                      |
| `Guardian` | pause payments, and cancel proposals (except against guardians) |

A member can hold several roles. A payment must pass every rule:

- **Asset policy**, per token: a cap per payment, and tiers that need more
  approvals for larger amounts. A token without a policy cannot be spent.
- **Budget**, per department (a number) and token, for each UTC month, UTC
  quarter or fixed period. A department without a budget cannot spend.
- **Recipient allowlist**, if it is on.
- **Payment timelock**, if the token has one: large payments wait after approval.

Governance changes need `governanceThreshold` approvals and then wait for the
governance timelock. A change to the rules can make earlier approvals stop
counting; approvers then approve again.

## Reading a treasury

Reads simulate a contract call. They need no account, signature or fee.

```ts
const safe = client.treasury("CBX…");

await safe.getConfig(); // governance threshold and delay, allowlist on/off, paused …
await safe.getMembers(); // [{ address, roles }]; see roleNames() and hasRole()
await safe.getRoles("GABC…"); // role bitmask, 0 if not a member
await safe.getPolicyAssets(); // tokens the treasury may spend
await safe.getAssetPolicy(USDC); // { maxAmount, tiers }
await safe.getPaymentTimelock(USDC); // { delayFrom, delay } | undefined
await safe.getBudget(1, USDC); // { limit, spent, remaining, period, window } | undefined
await safe.isRecipientAllowed("GVENDOR…");
await safe.getIndependentExecutor(); // may approvers execute what they approved?

await safe.getProposal(12n);
await safe.listProposals({ start: 0n, limit: 50 }); // ids start at 0
await safe.getProposalState(12n); // approvals that count, and what blocks execution

await safe.getBalances(); // [{ token, balance }] for each token with a policy
await safe.getSnapshot(); // all of the above that can be listed, read in parallel

await safe.assertCompatible(); // throws if this SDK does not support the contract version
```

The contract can look up a budget or an allowlisted recipient, but cannot list
them. To list them, follow the treasury's [events](#events).

### Why can't this be executed?

`getProposalState` asks the contract, so it is the best source for a UI:

```ts
const state = await safe.getProposalState(12n);
state.status; // "Pending" | "Executed" | "Cancelled" | "Expired"
`${state.approvals} of ${state.required} approvals`;
state.readyAt; // when the timelock ends, if there is one
state.blockedBy; // { code: 405, name: "BudgetExceeded", message: "…" } | undefined
```

[`checkExecution`](#policy-helpers) also checks who will execute and, if you
supply the treasury's token balance, whether it can cover the payment.

### Token balances

`getBalances()` reads what the treasury holds of every token with an asset
policy. Each token contract (any Soroban token, such as a Stellar Asset
Contract) is asked for `balance(treasury)` in parallel. Amounts are `bigint` in
the token's smallest unit.

```ts
const balances = await safe.getBalances();
// [{ token: "CDLZ…", balance: 50_0000000n }]

await safe.getBalances({ tokens: [USDC] }); // read specific tokens instead

for (const b of balances) {
  // A failed token (e.g. archived or missing contract) carries an error instead.
  if (b.error) console.warn(b.token, b.error.message);
  else console.log(b.token, formatAmount(b.balance, 7));
}
```

A token whose call fails is returned with an `error` (a `StellarSafeError`)
instead of a `balance`, so one broken token never hides the others. The same
list is in `snapshot.balances` from `getSnapshot()` / `client.getTreasury()`.

## Writing: prepare → sign → submit

Every write returns a `PreparedTransaction`: built, **simulated** against the
current ledger, and assembled with resources and fees. Nothing is sent until
you sign and submit, so you can show the user the outcome and fee first.

```ts
import { parseAmount } from "@stellarsafe/sdk";

const tx = await safe.proposePayment({
  proposer: "GPROPOSER…",
  token: USDC,
  to: "GVENDOR…",
  amount: parseAmount("750", 7), // 750 USDC → 7_500_000_000n
  department: 1,
  ttl: 3 * 86_400, // open for 3 days
  metadataHash, // optional: SHA-256 (hex) of the invoice, kept off-chain
});

console.log(tx.result); // the proposal id this call will return
console.log(tx.fee); // { inclusion, resource, total } in stroops

const { result: proposalId, hash, events } = await tx.signAndSubmit(signer);
```

The other writes follow the same shape:

| Method           | Who signs                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `propose`        | a proposer; any action, see [Changing the rules](#changing-the-rules)                     |
| `approve`        | an approver                                                                               |
| `revokeApproval` | whoever approved                                                                          |
| `execute`        | an executor                                                                               |
| `cancel`         | the proposer or a guardian                                                                |
| `pause`          | a guardian; undo it with `proposeUnpause`                                                 |
| `deposit`        | anyone; a plain token transfer to the treasury also works, but emits no `deposited` event |
| `prune`          | anyone; deletes proposals that closed at least 30 days ago                                |
| `migrate`        | anyone; needed once after some contract upgrades                                          |

The acting member is the transaction source by default. `prune` and `migrate`
have no acting member, so they need `{ source }`.

If a contract rule would be broken, preparation throws a `ContractError`
**before** anything is signed:

```ts
import { isContractError } from "@stellarsafe/sdk";

try {
  await safe.execute({ executor: me, proposalId });
} catch (err) {
  if (isContractError(err, "InsufficientApprovals")) {
    /* show approval progress */
  }
}
```

The contract accepts a proposal that is within the budget's limit even if
less than that is left in this period. What is left is checked at execution.

### Bound signer

For scripts and backends, `connect()` returns a client whose writes sign and
submit immediately:

```ts
import { keypairSigner } from "@stellarsafe/sdk";

const ops = client.treasury("CBX…").connect(keypairSigner(secret));
await ops.approve({ proposalId: 12n });
await ops.execute({ proposalId: 12n });
```

### External or multisig signing

```ts
const tx = await safe.approve({ approver: me, proposalId: 12n });
const xdr = tx.toXDR(); // hand to any signer
// … later …
await tx.submit(signedXdr); // verifies it is the same transaction
```

### Relayers and sponsored fees

Another account can pay the fee while the member only authorizes the call.
Preparation lists who still has to authorize; each of them signs an
authorization entry, then the fee payer signs the transaction:

```ts
const tx = await safe.approve(
  { approver: memberAddress, proposalId: 12n },
  { source: relayerAddress }, // relayer pays
);
tx.authRequired; // [memberAddress]
const authorized = await tx.signAuthEntries(memberWallet); // SEP-43 signAuthEntry
await authorized.signAndSubmit(relayerSigner);
```

`signAuthEntries` re-simulates with the signatures enforced, so fees stay
accurate. `sign()` refuses to run while `authRequired` is non-empty.

## Changing the rules

Every governance action has a helper on both `TreasuryClient` (pass
`proposer`) and the bound client (the signer proposes):

```ts
const { result: id } = await ops.proposeSetBudget({
  department: 2,
  token: USDC,
  budget: { limit: parseAmount("2000"), period: { type: "CalendarQuarter" } },
  ttl: 7 * 86_400, // must be longer than the governance timelock
});
await ops.proposeAddMember({ member: cfo, roles: ["Approver"], ttl: 7 * 86_400 });
```

| Area       | Helpers                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| Members    | `proposeAddMember`, `proposeUpdateMember`, `proposeRemoveMember`                                                          |
| Governance | `proposeSetGovernanceThreshold`, `proposeSetGovernanceDelay`, `proposeSetMaxProposalTtl`, `proposeSetIndependentExecutor` |
| Tokens     | `proposeSetAssetPolicy`, `proposeRemoveAssetPolicy`, `proposeSetPaymentTimelock`, `proposeRemovePaymentTimelock`          |
| Budgets    | `proposeSetBudget`, `proposeRemoveBudget`                                                                                 |
| Recipients | `proposeSetAllowlistEnabled`, `proposeSetRecipientAllowed`                                                                |
| Contract   | `proposeUnpause`, `proposeUpgrade`                                                                                        |

They are proposals like any other: approve them, wait for the timelock, then
`execute`. During the timelock a guardian can `cancel` them.

## Deploying a treasury

Setup runs in the contract constructor, in the same transaction as the
deployment, so nobody can claim a treasury between deploy and setup.

```ts
import { parseAmount } from "@stellarsafe/sdk";

// Once per network (uploading identical wasm again is harmless):
const { result: wasmHash } = await (await client.uploadWasm(wasm, { source: me })).signAndSubmit(
  wallet,
);

const tx = await client.deployTreasury(
  {
    wasmHash,
    init: {
      members: [
        { address: cfo, roles: ["Proposer", "Approver"] },
        { address: treasurer, roles: ["Approver", "Executor"] },
        { address: security, roles: ["Guardian"] },
      ],
      governanceThreshold: 2,
      governanceDelay: 86_400n, // 1 day
      maxProposalTtl: 7n * 86_400n,
      allowlistEnabled: true,
      allowlist: [vendor],
      assetPolicies: [
        {
          token: USDC,
          policy: {
            maxAmount: parseAmount("10000"),
            tiers: [
              { minAmount: 0n, approvals: 1 },
              { minAmount: parseAmount("500"), approvals: 2 },
            ],
          },
        },
      ],
      budgets: [
        {
          department: 1,
          token: USDC,
          budget: { limit: parseAmount("20000"), period: { type: "CalendarMonth" } },
        },
      ],
    },
  },
  { source: me },
);
const { result: treasuryId } = await tx.signAndSubmit(wallet);
```

The setup is validated locally first (for example, tiers must be reachable by
the approvers). Use the wasm from the contract release this SDK supports:
`npm run sync:contract` in this repository downloads it and checks its hash.

### Archived state

Soroban archives contract data that is not touched for a long time. If a call
hits archived state, the SDK throws `RestoreRequiredError`; restore and retry:

```ts
import { RestoreRequiredError } from "@stellarsafe/sdk";

try {
  await safe.getConfig();
} catch (err) {
  if (err instanceof RestoreRequiredError) {
    await (await client.prepareRestore(err, { source: me })).signAndSubmit(wallet);
  }
}
```

## Wallets and signers

Any object with `address` and a SEP-43 `signTransaction` works — Freighter,
[Stellar Wallets Kit](https://stellarwalletskit.dev), or `@stellar/stellar-sdk`'s
`contract.Signer`:

```ts
import type { TransactionSigner } from "@stellarsafe/sdk";

const signer: TransactionSigner = {
  address: await kit.getAddress().then((a) => a.address),
  signTransaction: (xdr, opts) => kit.signTransaction(xdr, opts),
};
```

Before submitting, the SDK checks that the wallet returned **the same
transaction** (identical hash) with a new signature, so a misbehaving wallet
cannot swap in a different payment.

To authorize as a member while someone else pays fees, the signer also needs
SEP-43 `signAuthEntry` (Freighter provides it).

For a working browser app (Freighter via Stellar Wallets Kit: connect, review
the fee, sign, handle rejection, relayed fees) see
[`examples/web`](examples/web). Its adapter is one file,
[`examples/web/src/wallet.ts`](examples/web/src/wallet.ts).

`keypairSigner(secret)` is provided for servers, scripts and tests. It
implements both methods and refuses to sign authorizations for another network.

## Policy helpers

Functions that apply the contract's rules offline, so a UI can explain a
problem early or enable the right buttons. They are advisory: the contract decides.

```ts
import {
  actionDelay,
  budgetWindow,
  canApprove,
  canCancel,
  checkExecution,
  checkPayment,
  requiredApprovals,
} from "@stellarsafe/sdk";

const payment = { token: USDC, to: vendor, amount: parseAmount("750"), department: 1 };
const [config, members, policy, budget, recipientAllowed, timelock, independentExecutor] =
  await Promise.all([
    safe.getConfig(),
    safe.getMembers(),
    safe.getAssetPolicy(payment.token),
    safe.getBudget(payment.department, payment.token),
    safe.isRecipientAllowed(payment.to),
    safe.getPaymentTimelock(payment.token),
    safe.getIndependentExecutor(),
  ]);

// Before proposing: every rule the payment would break, not just the first
checkPayment(payment, { config, policy, budget, recipientAllowed, timelock });
// → [{ code: "BudgetExceeded", message: "Only … of the budget is left in this window." }]
if (policy) requiredApprovals(policy, payment.amount); // → 2
actionDelay({ type: "Payment", ...payment }, config, timelock); // seconds, or undefined

// For an existing proposal: what can `me` do?
const proposal = await safe.getProposal(12n);
const state = await safe.getProposalState(12n);
canApprove(proposal, state, members, me);
canCancel(proposal, members, me);

const { action } = proposal;
const balance =
  action.type === "Payment"
    ? (await safe.getBalances({ tokens: [action.token] }))[0]?.balance
    : undefined;
const blocker = checkExecution(proposal, me, { state, members, independentExecutor, balance });
if (blocker?.code === "InsufficientBalance") {
  console.log("Additional token units needed", blocker.shortfall);
} else if (blocker) {
  console.log(blocker.message);
}

// When does the budget start again?
const { closeTime } = await client.getLedgerTime();
if (budget) budgetWindow(budget.period, closeTime).end; // Unix seconds, UTC calendar
```

`checkExecution` returns `undefined` when it finds no blocker. Treasury errors
take precedence. For payments, the SDK reports `InsufficientBalance` only when
the supplied balance is below the amount. This SDK-only code carries a
`shortfall` in the token's smallest unit (`bigint`). Omit `balance` or pass
`undefined` to skip this check, for example if the token read failed.

Use **ledger time** (`getLedgerTime().closeTime`), not `Date.now()`.

## Events

```ts
// One page
const page = await client.getEvents({ contractIds: [id], startLedger: 1_000_000 });

// Continuous stream, resumable by cursor
const ac = new AbortController();
for await (const event of client.streamEvents({
  contractIds: [id],
  startLedger,
  signal: ac.signal,
})) {
  switch (event.type) {
    case "proposal_approved":
      console.log(`${event.data.approver} approved #${event.data.proposalId}`);
      break;
    case "payment_executed":
      console.log(`paid ${event.data.amount} to ${event.data.to}`, event.meta.txHash);
      break;
  }
}
```

Events are a typed discriminated union: `event.data` is narrowed by
`event.type`. `decodeEvent()` is exported for decoding events from other
sources. Unknown events are skipped, so indexers keep working when the contract
adds new event types.

StellarSafe events carry no namespace, so another contract can emit an event
that looks the same. Always filter by `contractIds`, or check
`event.meta.contractId`. Treat `deposited` events with care: only trust them for
tokens you recognise.

`treasury_initialized` contains the whole initial setup and `config_updated`
every later change, so an indexer can rebuild the current rules, including the
budgets and allowlist the contract cannot list. RPC servers only keep recent
events, so start indexing soon after deployment.

## Amounts

Token amounts are `bigint` in the token's smallest unit, exactly as on-chain.
Convert with exact string arithmetic — never floats:

```ts
parseAmount("500.25", 7); // 5_002_500_000n
formatAmount(5_002_500_000n, 7); // "500.25"
parseAmount("0.00000001", 7); // throws: too many decimal places (no silent rounding)
```

## Errors

Everything the SDK throws is a `StellarSafeError` with a stable `code`:

| Class                  | `code`                                                                             | When                                                     |
| ---------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `ValidationError`      | `INVALID_ARGUMENT`                                                                 | Bad input, caught before any network call                |
| `ContractError`        | `CONTRACT_ERROR`                                                                   | The contract rejected the call; see `contractErrorName`  |
| `SimulationError`      | `SIMULATION_FAILED`                                                                | Simulation failed for another reason                     |
| `RestoreRequiredError` | `RESTORE_REQUIRED`                                                                 | Contract state is archived and must be restored          |
| `TransactionError`     | `SUBMISSION_FAILED`, `TRANSACTION_FAILED`, `TRANSACTION_TIMEOUT`                   | Includes `hash`                                          |
| `RpcError`             | `RPC_ERROR`                                                                        | RPC unreachable after retries                            |
| `DecodeError`          | `DECODE_ERROR`                                                                     | Contract returned data that does not match the interface |
| `StellarSafeError`     | `SIGNING_FAILED`, `NETWORK_MISMATCH`, `AUTH_REQUIRED`, `INVALID_CONFIG`, `ABORTED` |                                                          |

A `TRANSACTION_TIMEOUT` means the transaction _may still land_: check its
status by hash before resubmitting.

Use `describeContractError` to get the user-facing description by contract error
name or numeric code. `CONTRACT_ERROR_DESCRIPTIONS` exposes the complete
read-only mapping for interfaces that need to display or list every error.
Executing a payment also calls the token contract. Its errors have codes below
100 and no `contractErrorName`; for Stellar assets, `10` means the balance is too low.

```ts
import { describeContractError } from "@stellarsafe/sdk";

describeContractError("InsufficientApprovals");
// "The proposal does not have enough valid approvals."
describeContractError(305); // the same description
describeContractError(999); // generic message for an unknown code
```

If state changes between simulation and inclusion (for example another
approver executed first), the transaction fails on-chain. When the RPC
reports the cause, `err.contractError` holds it:

```ts
import { TransactionError } from "@stellarsafe/sdk";

try {
  await tx.signAndSubmit(signer);
} catch (err) {
  if (err instanceof TransactionError && err.contractError?.is("ProposalNotPending")) {
    /* someone else was faster */
  }
}
```

## Configuration

```ts
import { StellarSafeClient } from "@stellarsafe/sdk";

new StellarSafeClient({
  network: "testnet", // "testnet" | "mainnet" | "futurenet" | "local" | "custom"
  rpcUrl: "https://…", // required for mainnet and custom
  networkPassphrase: "…", // required for custom
  headers: { Authorization: "Bearer …" },
  timeoutMs: 30_000,
  retry: { retries: 3, baseDelayMs: 250, maxDelayMs: 5_000 },
  allowHttp: false, // only for local development
  rpc: myRpcServer, // bring your own rpc.Server (or a test double)
});
```

**Read-your-writes.** Public RPC endpoints are load-balanced, so a read
right after a write can reach a node that is a ledger behind. After a client
confirms one of its transactions, its later reads and simulations wait until
the RPC has caught up to that ledger, and it never reuses an account sequence
number a lagging node reports. For writes made elsewhere (another client, a
backend), pass the ledger explicitly: `safe.getProposal(id, { minLedger })`.

Transient RPC failures (network errors, 429, 5xx) are retried with
exponential backoff and jitter. Before the first write the client checks the
RPC server's network passphrase matches its configuration.

All network methods accept an `AbortSignal`.

## Security model

- **The contract is the authority.** The SDK never treats local checks,
  backend records or simulation as final. Only a confirmed transaction is.
- **No key custody.** The SDK never asks for secret keys except through the
  optional `keypairSigner` helper for server-side use.
- **Signed-transaction integrity.** Signed envelopes are verified against the
  prepared transaction hash before submission.
- **Network pinning.** Writes are refused if the RPC server is on a different
  network than configured. `http://` RPC URLs are refused unless opted in.
- **Strict decoding.** Contract responses are validated field-by-field.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities and the SDK
threat model, and [docs/CONTRACT_INTERFACE.md](docs/CONTRACT_INTERFACE.md)
for the contract interface the SDK targets.

## Development

```sh
npm ci
npm run ci          # lint, typecheck, README code, unit tests with coverage, build, package checks
npm test            # unit tests
npm run docs        # API reference into docs/api
```

### How the SDK is tested

- **Unit tests** (`npm test`) run offline against a fake RPC server.
- **Contract conformance** (`test/unit/contract-spec.test.ts`) reads the interface
  embedded in the released contract named in `contract.lock.json`. It covers every
  function, type, error code and event; anything the SDK does not know fails.
- **End-to-end** (`npm run test:e2e`) deploys treasuries to **testnet** with fresh
  accounts and runs real payments and governance: approval tiers, budgets, blocked
  recipients, timelocks, vetoes, pausing, expiry and relayed fees. It also compares
  the policy helpers with the contract's answers. It needs no secrets and runs
  every night in CI.
- **Documentation** (`npm run check:docs`) type-checks the code in this README.
- **Browser bundle** (`npm run check:browser`) ensures no Node-only imports.

To check a treasury you already deployed (read-only):

```sh
STELLARSAFE_TREASURY_ID=C… npm run test:integration
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Runnable examples live in
[`examples/`](https://github.com/stellarsafe-labs/stellarsafe-sdk/tree/main/examples).

## License

[Apache-2.0](LICENSE)

## Contributing

Contributions are welcome. Issues labelled
[`good first issue`](https://github.com/stellarsafe-labs/stellarsafe-sdk/labels/good%20first%20issue)
and [`help wanted`](https://github.com/stellarsafe-labs/stellarsafe-sdk/labels/help%20wanted)
each come with context, acceptance criteria and a suggested complexity.
Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and how to claim an issue, and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations.
