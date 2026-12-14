import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStatusForm, RESOLVED_SQL, saveStatusSql, type StatusRow } from "./error-status.ts";

const form = (o: Record<string, string>) => new Map(Object.entries(o));
const users = new Set(["kim", "lee"]);
const ok = { id: "b6809a66b16f2373", service: "api" };

test("parseStatusForm: group id, op enum, assignee must be an enabled user or empty", () => {
  assert.deepEqual(parseStatusForm(form({ ...ok, op: "resolved" }), users), { ok: true, value: { ...ok, op: "resolved", assignee: "" } });
  assert.deepEqual(parseStatusForm(form({ ...ok, op: "assign", assignee: "kim" }), users), { ok: true, value: { ...ok, op: "assign", assignee: "kim" } });
  assert.deepEqual(parseStatusForm(form({ ...ok, op: "assign", assignee: "" }), users).ok, true, "unassign");
  assert.deepEqual(parseStatusForm(form({ ...ok, op: "assign", assignee: "admin2" }), users), { ok: false, error: "assignee" });
  assert.deepEqual(parseStatusForm(form({ ...ok, op: "regressed" }), users), { ok: false, error: "op" });
  assert.deepEqual(parseStatusForm(form({ ...ok, id: "x' OR 1", op: "open" }), users), { ok: false, error: "id" });
  assert.deepEqual(parseStatusForm(form({ ...ok, service: "", op: "open" }), users), { ok: false, error: "service" });
});

test("saveStatusSql: a status change keeps the assignee, assign keeps the status and resolved_at", () => {
  const cur: StatusRow = { status: "resolved", assignee: "kim", resolvedAt: 1000, updated: 1000, updatedBy: "lee" };
  const resolve = saveStatusSql({ ...ok, op: "resolved", assignee: "" }, cur, "lee");
  assert.match(resolve.sql, /now64\(3\), now64\(3\)/, "resolving sets resolved_at to now");
  assert.deepEqual(resolve.params, { ...ok, status: "resolved", assignee: "kim", user: "lee" });
  const assign = saveStatusSql({ ...ok, op: "assign", assignee: "" }, cur, "lee");
  assert.match(assign.sql, /fromUnixTimestamp64Milli\(\{resolvedAt:Int64\}\)/);
  assert.deepEqual(assign.params, { ...ok, status: "resolved", assignee: "", resolvedAt: 1000, user: "lee" });
  assert.deepEqual(saveStatusSql({ ...ok, op: "ignored", assignee: "" }, cur, "lee").params.resolvedAt, 0);
  assert.deepEqual(saveStatusSql({ ...ok, op: "assign", assignee: "kim" }, undefined, "lee").params, { ...ok, status: "open", assignee: "kim", resolvedAt: 0, user: "lee" });
});

test("RESOLVED_SQL reads only resolved groups, bounded by raw retention and the earliest resolve", () => {
  assert.match(RESOLVED_SQL, /HAVING status = 'resolved'/);
  assert.match(RESOLVED_SQL, /Timestamp >= now\(\) - \{since:UInt32\} AND Timestamp > \(SELECT min\(resolved_at\) FROM st\)/);
});
