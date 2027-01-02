import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

export async function storageChecks(origin, alpha, restarted) {
  async function post(route, name, action, params = {}) {
    const query = new URLSearchParams({ name, action, ...params });
    const result = await fetch(`${origin}/objects/${route}?${query}`, {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    const text = await result.text();
    assert.equal(result.status, 200, `${route}/${action}: ${text.slice(0, 300)}`);
    return JSON.parse(text);
  }
  const value = "O'Brien ? β";
  const store = (action, name = "alpha") => post("storage", name, action, { value });
  const alarm = (name, action, delay = 0) => post("alarm", name, action, { delay });
  if (restarted) {
    assert.deepEqual(await store("read"), { value });
    assert.deepEqual(await alarm("alpha", "read"), { delivered: alpha });
    console.log("Wrangler restart: persisted SQLite row and alarm receipt");
    return;
  }
  assert.deepEqual(await store("read"), { value: "" });
  assert.deepEqual(await store("insert"), { value });
  assert.deepEqual(await store("commit"), { value });
  assert.deepEqual(await store("read", "second"), { value: "" });
  for (const action of ["rollback", "fail", "oversize"]) {
    assert.deepEqual(await post("storage", "alpha", action, { value: "discard me" }), { value });
    assert.deepEqual(await store("read"), { value });
  }
  console.log("Wrangler: SQLite binding, isolation, commit and rollback passed");

  // Replace a distant alarm with an imminent one. Cancel a separate object's
  // earlier alarm and allow its deadline to pass before checking its receipt.
  await alarm("alpha", "set", 60000);
  await alarm("second", "set", 1500);
  await alarm("second", "cancel");
  await alarm("alpha", "set", 2000);
  const deadline = Date.now() + 20000;
  let receipt;
  do {
    await wait(200);
    receipt = await alarm("alpha", "read");
  } while (!receipt.delivered && Date.now() < deadline);
  assert.deepEqual(receipt, { delivered: alpha });
  assert.deepEqual(await alarm("second", "read"), { delivered: "" });
  console.log("Wrangler: alarm replacement, cancellation and real delivery passed");
}
