---
"@stellarsafe/sdk": minor
---

Rewrite the offline policy helpers for the real contract's rules: `requiredApprovals` and `checkPayment` for asset policies and budgets, `budgetWindow` for UTC months, quarters and fixed periods, `actionDelay` for timelocks, `countedApprovers` for approval epochs, and `canApprove`, `canCancel` and `checkExecution` (including the independent-executor rule). They are advisory: the contract stays the authority. `canApprove` and `checkPayment` have new parameters; `getProposalState`, `periodIndex`, `periodBounds`, `monthlyPeriod`, `findDepartmentLimit` and `validatePolicyConfig` are gone.
