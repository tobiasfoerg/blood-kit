import { strict as assert } from "node:assert";
import { cases, sampleCount } from "./workload.mjs";

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// The trusted reporter computes every displayed value from checked observations.
export function summarize(row, id, count) {
  assert.equal(row.id, id);
  assert(Array.isArray(row.pairs) && row.pairs.length === count);
  const expected = sampleCount(cases.get(id));
  const changes = row.pairs.map(({ base, head }) => {
    for (const x of [base, head]) {
      assert.equal(x.errors, 0);
      assert.equal(x.correct, expected);
      assert(Number.isFinite(x.rps) && x.rps > 0 && x.rps < 1e10);
      assert(
        Number.isFinite(x.p50_ms) &&
          Number.isFinite(x.p95_ms) &&
          x.p95_ms >= x.p50_ms &&
          x.p50_ms > 0,
      );
    }
    const change = head.rps / base.rps - 1;
    assert(change >= -1 && change < 1e6);
    return change;
  });
  return {
    base: median(row.pairs.map((p) => p.base.rps)),
    head: median(row.pairs.map((p) => p.head.rps)),
    estimate: median(changes),
    lo: Math.min(...changes),
    hi: Math.max(...changes),
    n: count,
  };
}
