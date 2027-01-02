// This list authorizes specific calls, not interfaces. An arity below the
// declared argument count means we deliberately omit trailing optional values.
// Neither the argument types nor the return types come from this file.
export const baseline = [
  ["URL", "constructor", 1],
  ["URL", "href"],
  ["URL", "origin"],
  ["URL", "searchParams"],
  ["URLSearchParams", "get", 1],
  ["URLSearchParams", "append", 2],
  ["Headers", "constructor", 0],
  ["Headers", "get", 1],
  ["Headers", "append", 2],
  ["Headers", "set", 2],
  ["TextEncoder", "constructor", 0],
  ["TextEncoder", "encode", 1],
];

export const extras = [
  ["URL", "constructor", 2, "with_base"],
  ["URL", "protocol"],
  ["URL", "username"],
  ["URL", "password"],
  ["URL", "host"],
  ["URL", "hostname"],
  ["URL", "port"],
  ["URL", "pathname"],
  ["URL", "search"],
  ["URL", "hash"],
  ["URL", "toJSON", 0],
  ["URLSearchParams", "size"],
  ["URLSearchParams", "delete", 1],
  ["URLSearchParams", "delete", 2, "delete_value"],
  ["URLSearchParams", "has", 1],
  ["URLSearchParams", "has", 2, "has_value"],
  ["URLSearchParams", "getAll", 1],
  ["URLSearchParams", "set", 2],
  ["URLSearchParams", "sort", 0],
  ["Headers", "has", 1],
  ["Headers", "delete", 1],
  ["Headers", "getSetCookie", 0],
  ["TextEncoder", "encoding"],
  ["TextEncoder", "encode", 0, "encode_empty"],
  ["TextDecoder", "constructor", 0],
  ["TextDecoder", "constructor", 1, "with_label"],
  ["TextDecoder", "encoding"],
  ["TextDecoder", "fatal"],
  ["TextDecoder", "ignoreBOM"],
  ["Event", "constructor", 1],
  ["Event", "type", undefined, "type_"],
  ["Event", "cancelable"],
  ["Event", "preventDefault", 0],
  ["Event", "defaultPrevented"],
  ["Event", "bubbles"],
  ["Event", "composed"],
  ["AbortController", "constructor", 0],
  ["AbortController", "signal"],
  ["AbortController", "abort", 0],
  ["AbortSignal", "aborted"],
  ["Request", "constructor", 1],
  ["Request", "method"],
  ["Request", "url"],
  ["Request", "headers"],
  ["Request", "referrer"],
  ["Request", "mode"],
  ["Request", "credentials"],
  ["Request", "cache"],
  ["Request", "redirect"],
  ["Request", "integrity"],
  ["Request", "keepalive"],
  ["Request", "signal"],
  ["Request", "bodyUsed"],
  ["Request", "clone", 0, "clone_request"],
  ["Response", "constructor", 0],
  ["Response", "constructor", 1, "with_text"],
  ["Response", "type", undefined, "type_"],
  ["Response", "url"],
  ["Response", "redirected"],
  ["Response", "status"],
  ["Response", "ok"],
  ["Response", "statusText"],
  ["Response", "headers"],
  ["Response", "bodyUsed"],
  ["Response", "clone", 0, "clone_response"],
];

const specs = {
  URL: "url",
  URLSearchParams: "url",
  Headers: "fetch",
  TextEncoder: "encoding",
  TextDecoder: "encoding",
  Event: "dom",
  AbortController: "dom",
  AbortSignal: "dom",
  Request: "fetch",
  Response: "fetch",
};

// Only these two constructor positions admit the string branch of a union.
// In particular, do not treat strings inside a sequence or record as branches.
function stringBranch(t) {
  if (t.extAttrs?.length || t.generic) return false;
  return t.union ? t.idlType.some(stringBranch) : t.idlType === "USVString";
}

const enumResults = new Map([
  ["Request.mode", "RequestMode"],
  ["Request.credentials", "RequestCredentials"],
  ["Request.cache", "RequestCache"],
  ["Request.redirect", "RequestRedirect"],
  ["Response.type", "ResponseType"],
]);
const snake = (name) =>
  name
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();

export function idlType(t) {
  if (!t) return "";
  if (Array.isArray(t)) return t.map(idlType).join(", ");
  const name = t.union
    ? `(${t.idlType.map(idlType).join(" or ")})`
    : t.generic
      ? `${t.generic}<${idlType(t.idlType)}>`
      : t.idlType;
  return name + (t.nullable ? "?" : "");
}

export function select(model, rules, extra) {
  const definitions = new Map(model.definitions.map((d) => [d.name, d]));
  const names = new Set();
  return rules.map(([type, name, arity, alias]) => {
    const def = definitions.get(type);
    const ctor = name === "constructor";
    const attr = arity === undefined;
    const kind = ctor ? "constructor" : attr ? "attribute" : "operation";
    const matches = def?.members?.filter(
      (m) =>
        m.type === kind &&
        (ctor || m.name === name) &&
        (attr ||
          (m.arguments.length >= arity && m.arguments.slice(arity).every((a) => a.optional))),
    );
    const label = `${type}.${name}/${arity ?? "get"}`;
    if (def?.type !== "interface" || matches?.length !== 1)
      throw new Error(`${label}: missing or ambiguous declaration`);
    const member = matches[0];
    if (!Object.hasOwn(specs, type) || def.source !== specs[type] || member.source !== specs[type])
      throw new Error(`${label}: unreviewed source`);
    if (
      !member.exposure.includes("*") &&
      !(
        member.exposure.includes("Window") &&
        (member.exposure.includes("Worker") || member.exposure.includes("DedicatedWorker"))
      )
    )
      throw new Error(`${label}: requires Window and dedicated Worker exposure`);
    if (member.special && !(member.special === "stringifier" && attr))
      throw new Error(`${label}: unsupported special operation`);
    const args = (member.arguments ?? []).slice(0, arity ?? 0);
    const limits = [];
    for (const [i, arg] of args.entries()) {
      const union =
        ctor &&
        i === 0 &&
        extra &&
        (type === "Request" ? "RequestInfo" : type === "Response" ? "BodyInit" : null);
      if (union) {
        const alias = model.typedefs[union];
        if (
          arg.variadic ||
          idlType(arg.idlType) !== (union === "BodyInit" ? "BodyInit?" : "RequestInfo") ||
          alias?.source !== "fetch" ||
          !alias.resolvedType.union ||
          !stringBranch(alias.resolvedType)
        )
          throw new Error(`${label}: missing reviewed ${union} string branch`);
        limits.push(`${union}: USVString only`);
        continue;
      }
      if (arg.variadic || !["USVString", "ByteString", "DOMString"].includes(idlType(arg.idlType)))
        throw new Error(`${label}: unsupported input ${idlType(arg.idlType)}`);
    }
    const attributes = [
      def,
      member,
      member.idlType,
      ...args,
      ...args.map((a) => a.idlType),
    ].flatMap((node) => node?.extAttrs ?? []);
    for (const a of attributes) {
      if (!["Exposed", "LegacyWindowAlias", "SameObject", "NewObject"].includes(a.name))
        throw new Error(`${label}: unreviewed [${a.name}]`);
    }
    const method = alias ?? (ctor ? "new" : snake(name));
    const op = `${snake(type)}_${method}`;
    if (names.has(op)) throw new Error(`Duplicate binding: ${op}`);
    names.add(op);
    const params = args.map((a) => (a.name === "type" ? "name" : snake(a.name)));
    for (const p of [method, ...params]) {
      if (!/^[a-z][a-z0-9_]*$/.test(p) || ["id", "code", "self_", "mut", "move", "fn"].includes(p))
        throw new Error(`${label}: unsafe Blood identifier ${p}`);
    }
    if (new Set(params).size !== params.length) throw new Error(`Duplicate parameters: ${label}`);
    const result = ctor ? type : idlType(member.idlType);
    const enumeration = enumResults.get(`${type}.${name}`);
    let variants;
    if (enumeration) {
      const d = definitions.get(enumeration);
      if (result !== enumeration || d?.type !== "enum" || d.source !== "fetch" || d.extAttrs.length)
        throw new Error(`${label}: expected Fetch enum ${enumeration}`);
      variants = d.values.map((v) => v.value);
    }
    return {
      type,
      name,
      ctor,
      attr,
      args: params,
      method,
      op,
      extra,
      member,
      symbol: `web_${extra ? "ext_" : ""}${op}`,
      result,
      variants,
      limits,
    };
  });
}
