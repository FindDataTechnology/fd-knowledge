// Self-test for the feed chain probe: it must distinguish ok / violation /
// cannot-judge / not-electrified, and a broken slice must read as a violation
// rather than a pass. The "key model absent" state is the real current state of
// this build, so the live run is exit 3; these cases pin the classifier and the
// arms so a future build that adds keys does not silently skip them.
import test from "node:test";
import assert from "node:assert/strict";
import { classify } from "./knowledge_feed_chain.mjs";

test("classify: unreadable store is cannot-judge", () => {
  assert.equal(classify({ db: "bad", dbError: "x" })[0], 2);
});

test("classify: absent key model is not-electrified (the build's real state)", () => {
  assert.equal(classify({ db: "ok", feedKeyModelAbsent: true })[0], 3);
});

test("classify: an arm that did not fire is cannot-judge, never ok", () => {
  assert.equal(classify({ db: "ok", armsMissing: ["arm 3"] })[0], 2);
});

test("classify: a disagreeing arm is a violation", () => {
  assert.equal(classify({ db: "ok", violations: ["arm 2"] })[0], 1);
});

test("classify: all fired and agreed is ok", () => {
  assert.equal(classify({ db: "ok", fired: 6 })[0], 0);
});

test("classify: violation outranks not-electrified only when keys exist", () => {
  // Key model present + a real violation => violation (1), not ok.
  assert.equal(classify({ db: "ok", feedKeyModelAbsent: false, violations: ["arm 2"] })[0], 1);
});
