import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listAll } from "@webref/idl";
import { parse, validate } from "webidl2";
import { normalize } from "./model.mjs";
import { emit } from "./emit.mjs";
import { report } from "./report.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const manifest = "pkg/web/tools/webidl/provenance.json";
const hash = (text) => createHash("sha256").update(text).digest("hex");

function version(name) {
  let dir = dirname(createRequire(import.meta.url).resolve(name));
  while (dir !== dirname(dir)) {
    const file = join(dir, "package.json");
    if (existsSync(file)) {
      const pkg = JSON.parse(readFileSync(file, "utf8"));
      if (pkg.name === name) return pkg.version;
    }
    dir = dirname(dir);
  }
  throw new Error(`Missing package metadata for ${name}`);
}

export async function corpus() {
  const files = await listAll();
  const sources = [];
  const texts = new Map();
  const ast = [];
  const kinds = new Map();
  const versions = { corpus: version("@webref/idl"), parser: version("webidl2") };
  for (const name of Object.keys(files).sort()) {
    const text = await files[name].text();
    const source = text.split("\n").find((line) => line.startsWith("// Source: "));
    if (!source?.endsWith(")")) throw new Error(`Missing WebRef source: ${name}`);
    const url = new URL(source.slice(source.lastIndexOf("(") + 1, -1));
    if (!["http:", "https:"].includes(url.protocol)) throw new Error(`Bad source: ${name}`);
    const declarations = parse(text, { sourceName: name });
    for (const d of declarations) kinds.set(d.type, (kinds.get(d.type) ?? 0) + 1);
    texts.set(name, text);
    ast.push(...declarations);
    sources.push({
      name,
      url: url.href,
      sha256: hash(text),
      declarations: declarations.length,
      members: declarations.reduce((n, d) => n + (d.members?.length ?? 0), 0),
    });
  }
  if (!sources.length) throw new Error("Empty WebRef corpus");
  const diagnostics = validate(ast);
  const errors = diagnostics.filter((d) => d.ruleName !== "no-nointerfaceobject");
  if (errors.length) throw new Error(errors.map((e) => e.message).join("\n"));
  const counts = {
    declarations: ast.length,
    members: sources.reduce((n, s) => n + s.members, 0),
    kinds: Object.fromEntries([...kinds].sort()),
    legacyNoInterfaceObjectDiagnostics: diagnostics.length,
  };
  const model = normalize(texts);
  return { model, provenance: { versions, counts, sources } };
}

export async function generate() {
  const { model, provenance } = await corpus();
  const { bindings, files } = emit(model);
  for (const [file, body] of report(model, bindings, provenance)) files.set(file, body);
  // Store the digest, not a second copy of third-party IDL or a huge AST.
  provenance.modelSha256 = hash(JSON.stringify(model));
  files.set(manifest, JSON.stringify(provenance, null, 2) + "\n");
  return { model, provenance, bindings, files };
}

function diff(previous, current) {
  const describe = (p) =>
    p
      ? `@webref/idl ${p.versions.corpus}, webidl2 ${p.versions.parser}, ${p.sources.length} sources, ${p.counts.declarations} declarations, ${p.counts.members} members`
      : "no snapshot";
  console.log(`Before: ${describe(previous)}\nAfter:  ${describe(current)}`);
  const index = (p) => new Map((p?.sources ?? []).map((s) => [s.name, s]));
  const before = index(previous),
    after = index(current);
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(name),
      b = after.get(name);
    if (a?.sha256 !== b?.sha256)
      console.log(
        `${!a ? "+" : !b ? "-" : "~"} ${name}: ${a?.declarations ?? 0} -> ${b?.declarations ?? 0} declarations`,
      );
  }
}

export function update({ files, provenance }, mode, dir = root) {
  const read = (file) =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : null;
  if (mode === "--diff") diff(JSON.parse(read(manifest)), provenance);
  const changed = [];
  for (const [file, text] of files) {
    if (read(file) === text) continue;
    changed.push(file);
    if (mode === "--diff") console.log(`output: ${file}`);
    if (mode === undefined) writeFileSync(join(dir, file), text);
  }
  if (mode === "--check" && changed.length)
    throw new Error(`Missing or stale WebIDL outputs:\n${changed.join("\n")}`);
  if (mode !== "--diff")
    console.log(
      `WebIDL: ${provenance.sources.length} sources, ${provenance.counts.declarations} declarations, ${files.size} outputs, ${changed.length} changed`,
    );
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const mode = process.argv[2];
  if (process.argv.length > 3 || ![undefined, "--check", "--diff", "--model"].includes(mode))
    throw new Error("Usage: node pkg/web/tools/webidl/generate.mjs [--check | --diff | --model]");
  const generated = await generate();
  if (mode === "--model") console.log(JSON.stringify(generated.model));
  else update(generated, mode);
}
