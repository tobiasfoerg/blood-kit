import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./model-fixtures.mjs";
import { generate, update } from "./generate.mjs";
import { select } from "./policy.mjs";
import { createHost } from "../../web_sys/host/index.mjs";
import { symbols } from "../../web_sys/host/generated.mjs";
import { createExtendedHost, extraOperations, extraSymbols } from "../../web_sys/host/extended.mjs";

const generated = await generate();
update(generated, "--check");
const { model, bindings, files, provenance } = generated;
// Review the corpus size and diagnostic budget when refreshing the pins.
assert.equal(provenance.sources.length, 349);
assert.equal(provenance.counts.declarations, 3729);
assert.equal(provenance.counts.members, 11783);
assert.equal(provenance.counts.legacyNoInterfaceObjectDiagnostics, 60);
assert.equal(bindings.filter((b) => !b.extra).length, 12);
assert.equal(extraSymbols.length, 65);
// Preserve the e771ef7 extension table, including operation order and arities.
assert.equal(
  createHash("sha256")
    .update(JSON.stringify(extraOperations.slice(0, 40)))
    .digest("hex"),
  "7cd748a6f50198a0a2d344038f0234c1b37c094ff4a33fcea4e401fad9fd93be",
);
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
  const body = files.get(`pkg/web/web_sys/${file}`).split("\n").slice(1).join("\n");
  assert.equal(createHash("sha256").update(body).digest("hex"), digest, file);
}
assert.equal(symbols.length, 14);
assert.equal(new Set([...symbols, ...extraSymbols]).size, 79);
const original = createHost({ extensions: ["Event"] });
assert.deepEqual(Object.keys(original.imports).sort(), [...symbols].sort());
assert.throws(() => createHost({ capabilities: ["Event"] }), /Unknown/);
assert.throws(() => createExtendedHost({ extensions: ["*"] }), /Unknown/);
for (const name of extraSymbols) {
  assert.ok(name.startsWith("web_ext_"));
  assert.ok(!files.get("pkg/web/web_sys/host/wasm.blood.in").includes(`"${name}"`));
  assert.ok(files.get("pkg/web/web_sys/host/extended.blood.in").includes(`"${name}"`));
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

for (const [type, union] of [
  ["Request", "RequestInfo"],
  ["Response", "BodyInit"],
]) {
  const d = model.definitions.find((d) => d.name === type);
  const ctor = d.members.find((m) => m.type === "constructor");
  assert.ok(ctor.binding.limits.includes(`${union}: USVString only`));
  assert.ok(ctor.binding.limits.includes("arity 2 not selected"));
  assert.throws(() => select(model, [[type, "constructor", 2]], true), /unsupported input/);
  const broken = structuredClone(model.typedefs[union]);
  broken.resolvedType.idlType = [{ generic: "sequence", idlType: [{ idlType: "USVString" }] }];
  assert.throws(
    () => select({ ...model, typedefs: { [union]: broken } }, [[type, "constructor", 1]], true),
    /string branch/,
  );
  assert.throws(() => createHost({ capabilities: [type] }), /Unknown/);
  assert.equal(d.members.find((m) => m.name === "text").binding.unsupported, "async completion");
}
const oldGrants = createExtendedHost({
  capabilities: ["URL", "URLSearchParams", "Headers", "TextEncoder"],
  extensions: [...new Set(extraOperations.slice(0, 40).map((row) => row[1]))],
});
oldGrants.run(() => {
  for (const name of extraSymbols.slice(40)) assert.equal(oldGrants.imports[name](), -1, name);
});

// Check returned handle grants independently of the rest of the example.
const memory = new WebAssembly.Memory({ initial: 1 });
const url = new TextEncoder().encode("https://example.org/");
new Uint8Array(memory.buffer).set(url);
for (const headers of ["none", "baseline", "extension", "both"]) {
  const host = createExtendedHost({
    memory: () => memory,
    capabilities: ["baseline", "both"].includes(headers) ? ["Headers"] : [],
    extensions: [
      "Request",
      "Response",
      ...(["extension", "both"].includes(headers) ? ["Headers"] : []),
    ],
  });
  const api = host.imports;
  const response = host.run(() => {
    const req = api.web_ext_request_new(0, url.length);
    const res = api.web_ext_response_new();
    assert.ok(req > 0 && res > 0);
    assert.equal(api.web_ext_request_signal(req), -1);
    for (const id of [api.web_ext_request_headers(req), api.web_ext_response_headers(res)]) {
      if (headers === "both") assert.ok(id > 0);
      else assert.equal(id, -1);
    }
    assert.equal(api.web_ext_response_status(req), -2);
    assert.equal(api.web_ext_response_status(res), 200);
    return res;
  });
  assert.equal(
    host.run(() => api.web_ext_response_status(response)),
    -2,
  );
}

// Exercise the bridge's unsigned short conversion before Wasm can truncate it.
const status = createExtendedHost({ extensions: ["Response"] });
const descriptor = Object.getOwnPropertyDescriptor(Response.prototype, "status");
try {
  for (const value of [0, 65535, -1, 65536, 1.5, NaN, "200"]) {
    Object.defineProperty(Response.prototype, "status", { ...descriptor, get: () => value });
    status.run(() => {
      const id = status.imports.web_ext_response_new();
      assert.equal(
        status.imports.web_ext_response_status(id),
        value === 0 || value === 65535 ? value : -5,
      );
    });
  }
} finally {
  Object.defineProperty(Response.prototype, "status", descriptor);
}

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
    mkdirSync(join(dir, "pkg/web/tools/webidl"), { recursive: true });
    const file = join(dir, "pkg/web/tools/webidl/provenance.json");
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
