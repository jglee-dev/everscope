import { test } from "node:test";
import assert from "node:assert/strict";
import { changeError, newUserError, parseRole, passwordError } from "./roles.ts";

test("parseRole and form validation", () => {
  assert.equal(parseRole("admin"), "admin");
  assert.equal(parseRole("viewer"), "viewer");
  assert.equal(parseRole("root"), null);
  assert.equal(parseRole(null), null);

  assert.equal(passwordError("short"), "password");
  assert.equal(passwordError("0123456789"), null);
  assert.equal(passwordError("0123456789", "0123456780"), "mismatch");
  assert.equal(passwordError("0123456789", "0123456789"), null);

  assert.equal(newUserError("kim", "0123456789", "viewer"), null);
  assert.equal(newUserError("Kim", "0123456789", "viewer"), "username"); // normalized before, never here
  assert.equal(newUserError("ab", "0123456789", "viewer"), "username");
  assert.equal(newUserError("kim", "0123456789", null), "role");
  assert.equal(newUserError("kim", "short", "admin"), "password");
});

test("changeError: no self demotion or disabling, the last enabled admin stays", () => {
  const users = [
    { username: "root", role: "admin" as const, disabled: 0 },
    { username: "ops", role: "admin" as const, disabled: 0 },
    { username: "old", role: "admin" as const, disabled: 1 },
    { username: "kim", role: "viewer" as const, disabled: 0 },
  ];
  const viewer = { role: "viewer" as const, disabled: false };
  const off = { role: "admin" as const, disabled: true };

  assert.equal(changeError(users, "root", "root", viewer), "self");
  assert.equal(changeError(users, "root", "root", off), "self");
  assert.equal(changeError(users, "root", "root", { role: "admin", disabled: false }), null);
  assert.equal(changeError(users, "root", "ops", viewer), null);
  assert.equal(changeError(users, "root", "ops", off), null);
  assert.equal(changeError(users, "root", "kim", { role: "admin", disabled: false }), null);
  assert.equal(changeError(users, "root", "kim", { role: "viewer", disabled: true }), null);
  assert.equal(changeError(users, "root", "old", { role: "viewer", disabled: true }), null); // not an enabled admin
  assert.equal(changeError(users, "root", "nobody", viewer), "notFound");

  // ops is the only enabled admin left (e.g. root lost its role in a concurrent change): refuse.
  const one = users.map((u) => (u.username === "root" ? { ...u, role: "viewer" as const } : u));
  assert.equal(changeError(one, "root", "ops", viewer), "lastAdmin");
  assert.equal(changeError(one, "root", "ops", off), "lastAdmin");
});
