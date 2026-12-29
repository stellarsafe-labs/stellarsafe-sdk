/**
 * Member roles. On-chain a member's roles are a `u32` bitmask; these helpers
 * convert between the mask and readable names.
 *
 * @module
 */
import { ValidationError } from "./errors.js";

/**
 * Bit of each role in a member's mask. A member can hold any combination.
 *
 * - `Proposer` may create proposals.
 * - `Approver`: their approvals count towards the required number.
 * - `Executor` may execute approved proposals.
 * - `Guardian` may pause payments and veto pending proposals.
 */
export const ROLE_BITS = Object.freeze({
  Proposer: 1,
  Approver: 2,
  Executor: 4,
  Guardian: 8,
} as const);

export type RoleName = keyof typeof ROLE_BITS;

/** A role bitmask as stored on-chain, e.g. `7` for proposer + approver + executor. */
export type RoleMask = number;

/** Roles as names (`["Proposer", "Approver"]`) or as a bitmask. */
export type RolesInput = RoleMask | readonly RoleName[];

/** Mask with every role set. */
export const ALL_ROLES: RoleMask = 15;

/**
 * Convert roles to the on-chain bitmask.
 *
 * @throws {ValidationError} if no role, or an unknown one, is given.
 */
export function toRoleMask(roles: RolesInput, field = "roles"): RoleMask {
  let mask = 0;
  if (typeof roles === "number") {
    mask = roles;
  } else {
    for (const name of roles) {
      if (!Object.hasOwn(ROLE_BITS, name)) {
        throw new ValidationError(
          `${field}: unknown role ${JSON.stringify(name)}, expected one of ${Object.keys(ROLE_BITS).join(", ")}`,
        );
      }
      mask |= ROLE_BITS[name];
    }
  }
  if (!Number.isInteger(mask) || mask < 1 || mask > ALL_ROLES) {
    throw new ValidationError(
      `${field} must name at least one role (mask 1–${ALL_ROLES}), got ${mask}`,
    );
  }
  return mask;
}

/** Names of the roles set in `mask`. Bits unknown to this SDK are ignored. */
export function roleNames(mask: RoleMask): RoleName[] {
  return (Object.keys(ROLE_BITS) as RoleName[]).filter((name) => hasRole(mask, name));
}

/** Whether `mask` includes `role`. */
export function hasRole(mask: RoleMask, role: RoleName): boolean {
  return (mask & ROLE_BITS[role]) !== 0;
}
