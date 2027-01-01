import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./model-fixtures.mjs";
import { generate, update } from "./generate.mjs";
import { select } from "./policy.mjs";
import { createHost } from "../../pkg/web_sys/host/index.mjs";
import { symbols } from "../../pkg/web_sys/host/generated.mjs";
import { createExtendedHost, extraSymbols } from "../../pkg/web_sys/host/extended.mjs";

const generated = await generate();
update(generated, "--check");
const { model, bindings, files, provenance } = generated;
// Review the corpus size and diagnostic budget when refreshing the pins.
assert.equal(provenance.sources.length, 349);
assert.equal(provenance.counts.declarations, 3729);
assert.equal(provenance.counts.members, 11783);
assert.equal(provenance.counts.legacyNoInterfaceObjectDiagnostics, 60);
assert.equal(bindings.filter((b) => !b.extra).length, 12);
assert.equal(extraSymbols.length, 40);
for (const d of model.definitions) {
  assert.ok(d.coverage);
  for (const m of d.members ?? [])
    assert.ok(Boolean(m.binding.symbols?.length) !== Boolean(m.binding.unsupported));
}

// Blood .30 checks all extern declarations before linking, even unused ones.
// The three reviewed ABI snapshots from 41258ce omit only their banner line.
const legacy = {
  "src/host_generated.blood": "d24b026ed32efb24e6811526d003cc1f145ec690bc8ea25edeea151e401dc1aa",
  "host/wasm.blood.in": "a28f01e011aab463aa81c1a5ed5512515effadd890b299da24e7fec6570b1d15",
  "host/generated.mjs": "3bd4c53d24dbbddb5885aadcdf875da4c4794d0e30a32575468b04503e120be6",
};
for (const [file, digest] of Object.entries(legacy)) {
  const body = files.get(`pkg/web_sys/${file}`).split("\n").slice(1).join("\n");
  assert.equal(createHash("sha256").update(body).digest("hex"), digest, file);
}
assert.equal(symbols.length, 14);
assert.equal(new Set([...symbols, ...extraSymbols]).size, 54);
const original = createHost({ extensions: ["Event"] });
assert.deepEqual(Object.keys(original.imports).sort(), [...symbols].sort());
assert.throws(() => createHost({ capabilities: ["Event"] }), /Unknown/);
assert.throws(() => createExtendedHost({ extensions: ["*"] }), /Unknown/);
for (const name of extraSymbols) {
  assert.ok(name.startsWith("web_ext_"));
  assert.ok(!files.get("pkg/web_sys/host/wasm.blood.in").includes(`"${name}"`));
  assert.ok(files.get("pkg/web_sys/host/extended.blood.in").includes(`"${name}"`));
}

const denied = createExtendedHost({ capabilities: ["URL"] });
assert.equal(
  denied.run(() => denied.imports.web_ext_url_pathname(1)),
  -1,
);
const noBase = createExtendedHost({ extensions: ["URL"] });
assert.equal(
  noBase.run(() => noBase.imports.web_ext_url_with_base()),
  -1,
);
const controller = createExtendedHost({ extensions: ["AbortController"] });
controller.run(() => {
  const id = controller.imports.web_ext_abort_controller_new();
  assert.ok(id > 0);
  assert.equal(controller.imports.web_ext_abort_controller_signal(id), -1);
});

const def = model.definitions.find((d) => d.name === "URL");
const href = def.members.find((m) => m.name === "href");
const rule = ["URL", "href"];
function choose(members, rules = [rule]) {
  return select({ definitions: [{ ...def, members }] }, rules, false);
}
assert.throws(() => choose([]), /missing/);
assert.throws(() => choose([href, href]), /ambiguous/);
assert.throws(() => choose([href], [rule, rule]), /Duplicate/);
assert.throws(() => choose([{ ...href, source: "unreviewed" }]), /unreviewed/);
assert.throws(() => choose([{ ...href, exposure: ["Window"] }]), /exposure/);
assert.throws(() => choose([{ ...href, extAttrs: [{ name: "SecureContext" }] }]), /unreviewed/);
assert.throws(() => select(model, [["URL", "constructor", 0]], true), /missing/);
assert.throws(() => select(model, [["Headers", "constructor", 1]], true), /unsupported input/);
assert.throws(() => select(model, [["URL", "canParse", 1]], true), /special/);

const dir = mkdtempSync(join(tmpdir(), "webidl-drift-"));
try {
  const sample = { files: new Map([["fixture", "expected"]]), provenance };
  assert.throws(() => update(sample, "--check", dir), /stale/);
  writeFileSync(join(dir, "fixture"), "wrong");
  assert.throws(() => update(sample, "--check", dir), /stale/);
  const log = console.log;
  const lines = [];
  try {
    console.log = (line) => lines.push(line);
    const snapshot = {
      ...sample,
      provenance: {
        ...provenance,
        sources: [
          { name: "added", declarations: 1, sha256: "new" },
          { name: "changed", declarations: 3, sha256: "new" },
        ],
      },
    };
    update(snapshot, "--diff", dir);
    assert.match(lines[0], /no snapshot/);
    lines.length = 0;
    mkdirSync(join(dir, "tools/webidl"), { recursive: true });
    const file = join(dir, "tools/webidl/provenance.json");
    const previous = JSON.stringify({
      ...provenance,
      versions: { corpus: "old-corpus", parser: "old-parser" },
      sources: [
        { name: "removed", declarations: 2, sha256: "old" },
        { name: "changed", declarations: 1, sha256: "old" },
      ],
    });
    writeFileSync(file, previous);
    update(snapshot, "--diff", dir);
    assert.match(lines[0], /old-corpus.*old-parser/);
    assert.ok(
      lines[0].includes(
        `After:  @webref/idl ${provenance.versions.corpus}, webidl2 ${provenance.versions.parser}`,
      ),
    );
    assert.deepEqual(lines.slice(1), [
      "+ added: 0 -> 1 declarations",
      "~ changed: 1 -> 3 declarations",
      "- removed: 2 -> 0 declarations",
      "output: fixture",
    ]);
    assert.equal(readFileSync(file, "utf8"), previous);
    assert.equal(readFileSync(join(dir, "fixture"), "utf8"), "wrong");
  } finally {
    console.log = log;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("WebIDL: model, coverage, projections, ABI, grants and drift verified");
