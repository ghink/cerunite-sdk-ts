import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  collections,
  mismatches,
  recordedOperations,
  responseMismatches,
} from "./helpers/response-shape.mjs";

const models = {
  Owner: {
    object: {
      uid: { shape: "string" },
      email: { optional: true, shape: "string" },
      phone: { shape: { anyOf: ["null", "string"] } },
    },
  },
};

test("a value that follows its shape has no mismatches", () => {
  const owner = { uid: "person1", phone: null };
  assert.deepEqual(mismatches(owner, { model: "Owner" }, "$", models), []);
  const page = {
    object: {
      items: { shape: { array: { model: "Owner" } } },
      labels: { shape: { record: "string" } },
      kind: { shape: { anyOf: [{ const: "user" }, { const: "client" }] } },
      extra: { shape: "any" },
    },
  };
  const value = {
    items: [owner, { uid: "person2", email: "a@example.test", phone: "1" }],
    labels: { en: "Owner" },
    kind: "client",
    extra: [1, { nested: true }],
  };
  assert.deepEqual(mismatches(value, page, "$", models), []);
});

test("missing, undeclared and differently typed members are each named by their path", () => {
  const list = { array: { model: "Owner" } };
  const found = mismatches(
    [{ uid: 7, phone: null, admin: true }, { phone: undefined }],
    list,
    "$",
    models,
  );
  assert.deepEqual(found, [
    "$[0].uid: expected string",
    "$[0].admin: undeclared",
    "$[1].uid: missing",
    "$[1].phone: expected null",
  ]);

  assert.deepEqual(mismatches(null, { model: "Owner" }, "$", models), ["$: expected an object"]);
  assert.deepEqual(mismatches({ a: 1 }, { record: "string" }, "$", models), [
    "$[a]: expected string",
  ]);
  assert.deepEqual(mismatches("text", "blob"), ["$: expected a binary body"]);
  assert.deepEqual(mismatches(new Blob(["a"]), "blob"), []);
});

test("an optional member may be absent but not null, and a union reports its closest alternative", () => {
  const owner = { model: "Owner" };
  assert.deepEqual(mismatches({ uid: "a", phone: "1" }, owner, "$", models), []);
  assert.deepEqual(mismatches({ uid: "a", phone: "1", email: null }, owner, "$", models), [
    "$.email: expected string",
  ]);
  const either = { anyOf: ["null", owner] };
  assert.deepEqual(mismatches({ uid: "a" }, either, "$", models), ["$.phone: missing"]);
  assert.deepEqual(mismatches("user", { const: "client" }), ['$: expected "client"']);
});

test("a collection of structures is reported with whether any response entry was there to check", () => {
  const page = {
    object: {
      items: { shape: { array: { model: "Owner" } } },
      labels: { shape: { record: "string" } },
      groups: { shape: { record: { array: { model: "Owner" } } } },
      latest: { shape: { anyOf: ["null", { array: { model: "Owner" } }] } },
    },
  };
  const owner = { uid: "person1", phone: null };
  const empty = { items: [], labels: {}, groups: {}, latest: null };
  assert.deepEqual(collections(empty, page, "$", models), [
    { path: "$.items[]", filled: false },
    { path: "$.groups{}", filled: false },
  ]);

  const filled = {
    items: [owner],
    labels: { en: "Owner" },
    groups: { staff: [] },
    latest: [owner],
  };
  assert.deepEqual(collections(filled, page, "$", models), [
    { path: "$.items[]", filled: true },
    { path: "$.groups{}", filled: true },
    { path: "$.groups{}[]", filled: false },
    { path: "$.latest[]", filled: true },
  ]);
});

test("every catalogued operation has a recorded response shape that follows the declared contracts", () => {
  const routes = JSON.parse(readFileSync(new URL("../api-routes.json", import.meta.url), "utf8"));
  assert.deepEqual(recordedOperations().sort(), Object.keys(routes).sort());
  assert.deepEqual(responseMismatches("postAuthLink", { ok: true }), []);
  assert.deepEqual(responseMismatches("postAuthLink", { ok: true, id: 1 }), [
    "postAuthLink.id: undeclared",
  ]);
  assert.deepEqual(responseMismatches("unknownOperation", {}), [
    "unknownOperation: no recorded response shape",
  ]);
  const script = fileURLToPath(new URL("../scripts/api-shapes.mjs", import.meta.url));
  execFileSync(process.execPath, [script, "--check"]);
});
