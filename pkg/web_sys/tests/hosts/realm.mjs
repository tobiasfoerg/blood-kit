import { bindings } from "./bindings.mjs";
import { extended } from "./extended.mjs";

async function exercise() {
  const result = await bindings();
  const extendedResult = await extended();
  const { observations } = await import("../oracle.mjs");
  return { ...result, extended: extendedResult, observations: await observations() };
}

if (typeof document === "undefined") {
  try {
    self.postMessage(await exercise());
  } catch (error) {
    self.postMessage({ error: `Worker: ${error.stack}` });
  }
} else {
  let report;
  const worker = new Worker(import.meta.url, { type: "module" });
  try {
    const dedicated = new Promise((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error("Invalid Worker response"));
    });
    const [windowResult, workerResult] = await Promise.all([exercise(), dedicated]);
    if (workerResult.error) throw new Error(workerResult.error);
    report = { Window: windowResult, Worker: workerResult };
  } catch (error) {
    report = { error: error.stack ?? String(error) };
  } finally {
    worker.terminate();
  }
  await fetch("/result", { method: "POST", body: JSON.stringify(report) });
}
