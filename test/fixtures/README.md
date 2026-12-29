# Test fixtures

`stellarsafe_treasury.wasm` is the treasury contract from the
[`stellarsafe-contracts`](https://github.com/stellarsafe-labs/stellarsafe-contracts)
release named in [`contract.lock.json`](../../contract.lock.json). The lock file
also holds its SHA-256. The contract is unaudited: testnet only.

It is used by:

- `test/unit/contract-spec.test.ts` — checks the SDK against the interface
  spec embedded in the wasm.
- `test/integration/e2e` — deploys it to testnet.

To move to a new contract release, set `tag` and `wasm.sha256` in the lock file
(the hash is in the release's `SHA256SUMS`), then run:

```sh
npm run sync:contract
```

The script fails, and leaves the fixture alone, if the download does not match
the hash.
