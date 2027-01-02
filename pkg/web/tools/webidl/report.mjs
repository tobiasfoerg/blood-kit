import { idlType } from "./policy.mjs";

function reason(def, m) {
  if (def.type === "dictionary") return "dictionary field";
  if (def.type === "interface mixin") return "mixin (count bindings on including interfaces)";
  if (def.type === "callback interface") return "callback lifetime";
  if (def.type === "namespace") return "namespace";
  if (!["attribute", "operation", "constructor"].includes(m.type)) return m.type;
  if (
    ![...m.exposure].includes("*") &&
    !(
      m.exposure.includes("Window") &&
      (m.exposure.includes("Worker") || m.exposure.includes("DedicatedWorker"))
    )
  )
    return "restricted or unspecified exposure";
  if (m.special) return `${m.special} member`;
  if (m.idlType?.generic === "Promise") return "async completion";
  if (m.arguments?.some((a) => a.variadic)) return "variadic calls";
  if (m.arguments?.some((a) => a.idlType.union) || m.idlType?.union) return "union conversion";
  if (m.arguments?.some((a) => a.idlType.generic) || m.idlType?.generic)
    return "container conversion";
  return "outside reviewed call list";
}

function argument(a) {
  const value = a.default;
  const fallback = !value
    ? ""
    : " = " +
      (value.type === "dictionary"
        ? "{}"
        : value.type === "sequence"
          ? "[]"
          : value.type === "string"
            ? JSON.stringify(value.value)
            : String(value.value ?? value.type));
  return `${a.optional ? "optional " : ""}${idlType(a.idlType)}${a.variadic ? "..." : ""} ${a.name}${fallback}`;
}

function signature(m) {
  if (m.type === "attribute")
    return `${m.readonly ? "readonly " : ""}attribute ${idlType(m.idlType)} ${m.name}`;
  const name = m.type === "constructor" ? "constructor" : `${idlType(m.idlType)} ${m.name}`;
  return `${name}(${m.arguments.map(argument).join(", ")})`;
}

function projection(m, calls) {
  const notes = calls.flatMap((c) => c.limits);
  if (m.type === "attribute" && !m.readonly) notes.push("getter only");
  if (m.arguments) {
    const min = m.arguments.filter((a) => !a.optional).length;
    for (let i = min; i <= m.arguments.length; i++) {
      if (!calls.some((b) => b.args.length === i)) notes.push(`arity ${i} not selected`);
    }
  }
  return notes;
}

export function report(model, bindings, provenance) {
  const selected = new Map();
  for (const binding of bindings) {
    if (!selected.has(binding.member)) selected.set(binding.member, []);
    selected.get(binding.member).push(binding);
  }
  const unsupported = new Map();
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let total = 0,
    supported = 0;
  const owners = [];
  for (const def of model.definitions) {
    const members = def.members ?? [];
    const reasons = new Map();
    let bound = 0;
    for (const m of members) {
      total++;
      const calls = selected.get(m);
      if (calls) {
        bound++;
        supported++;
        m.binding = { symbols: calls.map((c) => c.symbol), limits: projection(m, calls) };
      } else {
        const why = reason(def, m);
        m.binding = { unsupported: why };
        count(reasons, why);
        count(unsupported, why);
      }
    }
    def.coverage = { members: members.length, bound };
    if (!members.length)
      def.coverage.reason = ["typedef", "enum", "callback"].includes(def.type)
        ? `${def.type} type metadata`
        : "no callable members";
    if (bound)
      owners.push(
        `| ${def.name} | ${bound} | ${members.length} | ${[...reasons].map(([r, n]) => `${r}: ${n}`).join("; ") || "—"} |`,
      );
  }
  if (supported !== selected.size) throw new Error("Unaccounted selected member");
  const { sources, versions, counts } = provenance;
  const matrix = [
    "# WebIDL coverage",
    "",
    `Generated from @webref/idl ${versions.corpus} with webidl2 ${versions.parser}.`,
    `Parsed ${sources.length} specifications, ${counts.declarations} declarations and ${counts.members} directly declared members.`,
    `After resolution, ${supported} of ${total} effective member entries have at least one binding.`,
    `There are ${bindings.filter((b) => !b.extra).length} default calls and ${bindings.filter((b) => b.extra).length} opt-in calls.`,
    "",
    "Counts include mixin and inherited members on their receiving types, fields, constants and collection declarations.",
    "Overloads count separately. Multiple arities of one declaration count once in the bound column.",
    "These figures describe generated host calls. Portable Blood implementations have [separate coverage](../../web_sys/SUPPORT.md).",
    "",
    "## Bound interfaces",
    "",
    "| Interface | Bound | Effective | Remaining entries |",
    "| --- | ---: | ---: | --- |",
    ...owners,
    "",
    "See [typed signatures, arities and limits](../../web_sys/idl/README.md).",
    "",
    "## All declarations",
    "",
    "| Kind | Count |",
    "| --- | ---: |",
    ...Object.entries(counts.kinds).map(([k, n]) => `| ${k} | ${n} |`),
    "",
    "## Unbound effective members",
    "",
    `Names referenced without a declaration or built-in mapping: ${
      Object.values(model.types)
        .filter((t) => t.kind === "unknown")
        .map((t) => t.name)
        .join(", ") || "none"
    }.`,
    "These remain unresolved in the type index and have no implicit host conversion.",
    "",
    "Each entry has one primary reason. A type outside the reviewed list may also require several conversions or new host permissions.",
    "",
    "| Reason | Count |",
    "| --- | ---: |",
    ...[...unsupported]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([r, n]) => `| ${r} | ${n} |`),
    "",
    "For every definition and overload, run `node pkg/web/tools/webidl/generate.mjs --model` locally.",
    "Inspect `definitions[].coverage` and `definitions[].members[].binding` for decisions and limits.",
    "See [provenance](provenance.json) and [maintenance and licensing](README.md).",
    "",
  ].join("\n");
  const api = [
    "# Generated host API",
    "",
    `Selected from @webref/idl ${versions.corpus} using webidl2 ${versions.parser}.`,
    "This lists synchronous calls available in Window and dedicated Worker. All fail with `HostError`.",
    "See [permissions and examples](../README.md), [notices](../THIRD_PARTY_NOTICES.md) and the [full inventory](../../tools/webidl/coverage.md).",
    "",
    "Grant the receiver or constructor and any returned interface. An extension on a baseline type also needs its baseline grant.",
    "Only the listed argument counts are emitted. An omitted trailing argument is left to the native implementation.",
    "Setters are not implied by attribute getters. The integer bridge limits `unsigned long` results to 2³¹−1.",
    "Strings and JSON-encoded string sequences must fit the 1 MiB transfer limit.",
    "Request construction accepts only the URL string branch of `RequestInfo`. Response construction accepts no body or the text branch of `BodyInit`.",
    "Fetch enum getters use the portable enum types. Unknown values fail with `HostError.InvalidData`.",
    "The Fetch handles do not dispatch requests or expose asynchronous body readers.",
    "",
  ];
  for (const extra of [false, true]) {
    api.push(
      extra ? "## Opt-in extensions" : "## Default service",
      "",
      "| Blood call | Services | WebIDL declaration | Source | Wasm import |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const b of bindings.filter((b) => b.extra === extra)) {
      const m = b.member;
      const src = sources.find((s) => s.name === m.source);
      api.push(
        `| \`${b.signature}\` | ${b.needs} | \`${signature(m)}\` | [${m.declaredBy}](${src.url}) | \`${b.symbol}\` |`,
      );
    }
    api.push("");
  }
  return new Map([
    ["pkg/web/tools/webidl/coverage.md", matrix],
    ["pkg/web/web_sys/idl/README.md", api.join("\n")],
  ]);
}
