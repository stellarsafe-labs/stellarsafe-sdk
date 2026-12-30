---
"@stellarsafe/sdk": minor
---

Pass the treasury's token balance to `checkExecution` to detect underfunded payments. When the balance is too low, the SDK returns `InsufficientBalance` and the exact `shortfall` in the token's smallest unit.
