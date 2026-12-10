// Pure rules for user management (no ClickHouse, no next/*), shared by the server actions and scripts/users.ts.
import { MIN_PASSWORD_LENGTH } from "./password.ts";
import { USERNAME_RE } from "./session.ts";

export const ROLES = ["admin", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export type UserError = "username" | "password" | "mismatch" | "role" | "exists" | "notFound" | "self" | "lastAdmin" | "current" | "locked";

export const parseRole = (v: unknown): Role | null => (ROLES.includes(v as Role) ? (v as Role) : null);

/** A new password: long enough, and the same twice when a repeat was asked for. */
export function passwordError(password: string, repeat?: string): UserError | null {
  if (password.length < MIN_PASSWORD_LENGTH) return "password";
  return repeat !== undefined && repeat !== password ? "mismatch" : null;
}

export function newUserError(username: string, password: string, role: Role | null): UserError | null {
  if (!USERNAME_RE.test(username)) return "username";
  return role ? passwordError(password) : "role";
}

type Row = { username: string; role: Role; disabled: number };

/**
 * May `actor` set `target` to this role / disabled state? Nobody demotes or disables themself,
 * and the last enabled admin stays one, so the user page can never lock every admin out.
 */
export function changeError(users: Row[], actor: string, target: string, next: { role: Role; disabled: boolean }): UserError | null {
  const t = users.find((u) => u.username === target);
  if (!t) return "notFound";
  const losesAdmin = t.role === "admin" && !t.disabled && (next.role !== "admin" || next.disabled);
  if (!losesAdmin) return null;
  if (target === actor) return "self";
  return users.some((u) => u.username !== target && u.role === "admin" && !u.disabled) ? null : "lastAdmin";
}
