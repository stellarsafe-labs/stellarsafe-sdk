import { describe, expect, it } from "vitest";
import {
  ContractError,
  ContractErrorCode,
  contractErrorName,
  describeContractError,
  isContractError,
  isStellarSafeError,
  parseContractErrorCode,
  StellarSafeError,
  ValidationError,
} from "../../src/index.js";

describe("errors", () => {
  it("parses contract error codes from host errors", () => {
    expect(parseContractErrorCode("HostError: Error(Contract, #405)\n\nEvent log...")).toBe(405);
    expect(parseContractErrorCode("HostError: Error(Budget, ExceededLimit)")).toBeUndefined();
  });

  it("names known contract errors", () => {
    const err = new ContractError(ContractErrorCode.BudgetExceeded);
    expect(err.code).toBe("CONTRACT_ERROR");
    expect(err.contractErrorName).toBe("BudgetExceeded");
    expect(err.message).toMatch(/^BudgetExceeded \(#405\)/);
    expect(err.is("BudgetExceeded")).toBe(true);
    expect(isContractError(err, "BudgetExceeded")).toBe(true);
    expect(isContractError(err, "Unauthorized")).toBe(false);
    expect(isContractError(err)).toBe(true);
    expect(err).toBeInstanceOf(StellarSafeError);
    expect(err).toBeInstanceOf(Error);
  });

  it("handles unknown codes", () => {
    const err = new ContractError(999);
    expect(err.contractErrorName).toBeUndefined();
    expect(err.message).toMatch(/Unknown contract error #999/);
  });

  it("does not mistake a token contract's error for a treasury error", () => {
    // 10 is the Stellar Asset Contract's "balance too low".
    const err = new ContractError(10);
    expect(err.contractErrorName).toBeUndefined();
    expect(err.message).toMatch(/token contract/);
  });

  it("describes every code", () => {
    for (const [name, code] of Object.entries(ContractErrorCode)) {
      expect(contractErrorName(code)).toBe(name);
      expect(describeContractError(code)).toMatch(/^[A-Z].*\.$/);
    }
  });

  it("has unique codes", () => {
    const codes = Object.values(ContractErrorCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("type guards", () => {
    expect(isStellarSafeError(new ValidationError("x"))).toBe(true);
    expect(isStellarSafeError(new Error("x"))).toBe(false);
    expect(new ValidationError("x").name).toBe("ValidationError");
    expect(new ValidationError("x").code).toBe("INVALID_ARGUMENT");
  });
});
