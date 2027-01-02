import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";

export const fixture = readFileSync(
  new URL("../fixtures/event_target.blood.in", import.meta.url),
  "utf8",
);

export async function reference() {
  const calls = [];
  const target = new EventTarget();
  const event = new Event("x", { cancelable: true });
  const error = new Error("raised");
  const report = (reason) => {
    assert.equal(reason, error);
    calls.push(reason.message);
  };
  target.addEventListener(
    "x",
    () => {
      calls.push("outer");
      assert.throws(() => target.dispatchEvent(event), { code: "ERR_EVENT_RECURSION" });
      calls.push("busy");
      if (target.dispatchEvent(new Event("x"))) calls.push("accepted");
      throw error;
    },
    { once: true },
  );
  function stop(e) {
    calls.push("stop");
    e.stopPropagation();
    e.preventDefault();
  }
  target.addEventListener("x", stop);
  target.addEventListener("x", stop);
  target.addEventListener("x", (e) => {
    calls.push("immediate");
    e.stopImmediatePropagation();
  });
  target.addEventListener("x", () => calls.push("last"));
  process.once("uncaughtException", report);
  try {
    if (!target.dispatchEvent(event) && event.defaultPrevented) calls.push("canceled");
    await setImmediate();
  } finally {
    process.off("uncaughtException", report);
  }
  assert.deepEqual(calls, [
    "outer",
    "busy",
    "stop",
    "immediate",
    "accepted",
    "stop",
    "immediate",
    "canceled",
    "raised",
  ]);
  return calls;
}
