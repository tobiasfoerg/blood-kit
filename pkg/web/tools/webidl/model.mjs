import { parse } from "webidl2";

const DEFINITION_TYPES = new Set([
  "interface",
  "callback interface",
  "dictionary",
  "enum",
  "typedef",
  "callback",
  "namespace",
  "interface mixin",
]);
const PARTIAL_TYPES = new Set(["interface", "interface mixin", "dictionary", "namespace"]);
const INHERITABLE_TYPES = new Set(["interface", "callback interface", "dictionary"]);
const COLLECTION_MEMBER_TYPES = new Set(["iterable", "async_iterable", "maplike", "setlike"]);
const BUILTIN_TYPES = new Set([
  "any",
  "undefined",
  "void",
  "boolean",
  "byte",
  "octet",
  "short",
  "unsigned short",
  "long",
  "unsigned long",
  "long long",
  "unsigned long long",
  "float",
  "unrestricted float",
  "double",
  "unrestricted double",
  "bigint",
  "DOMString",
  "ByteString",
  "USVString",
  "object",
  "symbol",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Uint8Array",
  "Uint16Array",
  "Uint32Array",
  "Uint8ClampedArray",
  "BigInt64Array",
  "BigUint64Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
]);

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function uniqueOrdered(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function exposureFromExtAttrs(extAttrs) {
  if (!Array.isArray(extAttrs)) return null;
  const exposed = extAttrs.find((attr) => attr && attr.name === "Exposed");
  if (!exposed || !exposed.rhs) return null;
  const rhs = exposed.rhs;
  if (rhs.type === "*") return ["*"];
  if (rhs.type === "identifier" && typeof rhs.value === "string") return [rhs.value];
  if (rhs.type === "identifier-list" && Array.isArray(rhs.value)) {
    const names = rhs.value
      .map((item) => (item && typeof item.value === "string" ? item.value : null))
      .filter((item) => item !== null);
    return names.length ? uniqueOrdered(names) : null;
  }
  return null;
}

// WebIDL2 keeps comments in token trivia, not in its JSON AST.  Pull the
// leading comments for a raw node before we discard the token-bearing tree.
function leadingDocs(rawNode) {
  if (!rawNode || typeof rawNode !== "object") return undefined;
  let earliest = null;
  const seen = new Set();

  const visit = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      // ExtendedAttributes and some member lists are array subclasses carrying
      // a non-index `tokens` map (the leading trivia lives on its first token).
      if (value.tokens) visit(value.tokens);
      return;
    }
    if (
      typeof value.index === "number" &&
      typeof value.value === "string" &&
      typeof value.trivia === "string"
    ) {
      if (!earliest || value.index < earliest.index) earliest = value;
      return;
    }
    let keys;
    try {
      keys = Object.getOwnPropertyNames(value);
    } catch {
      return;
    }
    for (const key of keys) {
      if (key === "parent" || key === "source" || key === "this") continue;
      let child;
      try {
        child = value[key];
      } catch {
        continue;
      }
      if (child && typeof child === "object") visit(child);
    }
  };

  visit(rawNode);
  if (!earliest || !earliest.trivia) return undefined;
  const comments = earliest.trivia.match(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g);
  if (!comments || comments.length === 0) return undefined;
  const text = comments
    .map((comment) => comment.trim())
    .join("\n")
    .trim();
  return text || undefined;
}

function typeSignature(type) {
  if (typeof type === "string") return type;
  if (Array.isArray(type)) return `(${type.map(typeSignature).join("|")})`;
  if (!type || typeof type !== "object") return String(type);
  let body;
  if (type.union && Array.isArray(type.idlType)) {
    body = `(${type.idlType.map(typeSignature).join(" | ")})`;
  } else if (type.generic) {
    const inner = Array.isArray(type.idlType)
      ? type.idlType.map(typeSignature).join(", ")
      : typeSignature(type.idlType);
    body = `${type.generic}<${inner}>`;
  } else {
    body = typeSignature(type.idlType);
  }
  return `${body}${type.nullable ? "?" : ""}`;
}

function argumentSignature(args) {
  return (args || [])
    .map(
      (arg) =>
        `${arg.optional ? "optional " : ""}${typeSignature(arg.idlType)}${
          arg.variadic ? "..." : ""
        }`,
    )
    .join(", ");
}

function operationSignature(member) {
  return `${member.special || ""}|${member.name || ""}|${argumentSignature(member.arguments)}`;
}

function memberConflictKey(member) {
  if (member.type === "operation") return `operation:${operationSignature(member)}`;
  if (member.type === "constructor") {
    return `constructor:${argumentSignature(member.arguments)}`;
  }
  if (COLLECTION_MEMBER_TYPES.has(member.type)) return "collection";
  return `${member.type}:${member.name ?? ""}`;
}

function validateBlockMembers(block) {
  const seen = new Map();
  for (const record of block.members) {
    const member = record.rawJson;
    const key = memberConflictKey(member);
    if (seen.has(key)) {
      throw new Error(
        `Conflicting duplicate ${member.type}${
          member.name ? ` ${member.name}` : ""
        } in ${record.declaredBy} (${record.source})`,
      );
    }
    if (COLLECTION_MEMBER_TYPES.has(member.type)) {
      // Only one iterable/maplike/setlike family member is allowed per block.
      const hasCollection = [...seen.keys()].some((k) => k === "collection");
      if (hasCollection) {
        throw new Error(
          `Conflicting collection members in ${record.declaredBy} (${record.source})`,
        );
      }
    }
    seen.set(key, record);
  }
}

function forEachTypeLeaf(typeNode, callback) {
  if (!typeNode || typeof typeNode !== "object") return;
  if (Array.isArray(typeNode)) {
    for (const item of typeNode) forEachTypeLeaf(item, callback);
    return;
  }
  if (typeNode.union || typeNode.generic) {
    if (Array.isArray(typeNode.idlType)) {
      for (const child of typeNode.idlType) forEachTypeLeaf(child, callback);
    } else if (typeNode.idlType && typeof typeNode.idlType === "object") {
      forEachTypeLeaf(typeNode.idlType, callback);
    }
    return;
  }
  if (typeof typeNode.idlType === "string") {
    callback(typeNode.idlType, typeNode);
  } else if (typeNode.idlType && typeof typeNode.idlType === "object") {
    forEachTypeLeaf(typeNode.idlType, callback);
  }
}

function forEachDefinitionTypeNode(definitionJson, callback) {
  if (definitionJson.type === "typedef" || definitionJson.type === "callback") {
    if (definitionJson.idlType) forEachTypeLeaf(definitionJson.idlType, callback);
    for (const argument of definitionJson.arguments || []) {
      if (argument.idlType) forEachTypeLeaf(argument.idlType, callback);
    }
  }
  for (const member of definitionJson.members || []) {
    if (member.idlType) {
      if (Array.isArray(member.idlType)) {
        for (const typeNode of member.idlType) forEachTypeLeaf(typeNode, callback);
      } else {
        forEachTypeLeaf(member.idlType, callback);
      }
    }
    for (const argument of member.arguments || []) {
      if (argument.idlType) forEachTypeLeaf(argument.idlType, callback);
    }
  }
}

function expandTypeNode(node, stack, typedefDefs) {
  if (Array.isArray(node)) {
    return node.map((child) => expandTypeNode(child, stack, typedefDefs));
  }
  if (!node || typeof node !== "object") return node;

  const extAttrs = Array.isArray(node.extAttrs) ? cloneJson(node.extAttrs) : [];
  if (node.union || node.generic) {
    const out = { ...node, extAttrs };
    if (Array.isArray(node.idlType)) {
      out.idlType = node.idlType.map((child) => expandTypeNode(child, stack, typedefDefs));
    } else if (node.idlType && typeof node.idlType === "object") {
      out.idlType = expandTypeNode(node.idlType, stack, typedefDefs);
    }
    return out;
  }
  if (typeof node.idlType === "string") {
    const name = node.idlType;
    if (typedefDefs.has(name) && !stack.has(name)) {
      const nextStack = new Set(stack);
      nextStack.add(name);
      const expanded = expandTypeNode(typedefDefs.get(name).json.idlType, nextStack, typedefDefs);
      if (node.nullable || extAttrs.length > 0) {
        const merged = { ...expanded };
        merged.nullable = Boolean(node.nullable || expanded.nullable);
        merged.extAttrs = extAttrs.length
          ? [...extAttrs, ...(Array.isArray(expanded.extAttrs) ? cloneJson(expanded.extAttrs) : [])]
          : Array.isArray(expanded.extAttrs)
            ? cloneJson(expanded.extAttrs)
            : [];
        return merged;
      }
      return expanded;
    }
    return { ...node, extAttrs };
  }
  if (node.idlType && typeof node.idlType === "object") {
    return { ...node, extAttrs, idlType: expandTypeNode(node.idlType, stack, typedefDefs) };
  }
  return { ...node, extAttrs };
}

function directTypedefDependencies(rawType, typedefDefs) {
  const names = [];
  const seen = new Set();
  const visit = (node) => {
    forEachTypeLeaf(node, (name) => {
      if (typedefDefs.has(name) && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    });
  };
  visit(rawType);
  return names;
}

/**
 * Normalize a Map<shortname, IDL text> into one deterministic, JSON-safe model.
 *
 * Contract:
 * - Parse with webidl2.parse(text, { sourceName: shortname }); never calls validate.
 * - definitions: sorted by name.  Every definition preserves its native JSON AST
 *   fields (extAttrs, values, idlType, arguments, ...), and adds source, members,
 *   inheritance (possibly null), partial=false, exposure, sources, declaration,
 *   partials, and includes (direct mixin names).
 * - members: fully resolved effective members.  Each is a native member JSON AST
 *   object plus source, declaredBy, exposure ([] when unspecified or disjoint), partial, and optional docs.
 *   Inherited constructors are omitted.  Overloads remain separate members.
 * - includes: preserved include-statement AST JSON objects plus source.
 * - typedefs: sorted name -> { name, source, idlType, resolvedType, dependencies }.
 * - types: sorted name -> named-type reference index built recursively through
 *   unions, generics, arguments, returns, attributes, fields, consts, callbacks,
 *   typedefs, and collection types.
 * - metrics: deterministic counts for reporting.
 *
 * The input Map order does not affect output.  Sources are parsed sorted by
 * shortname, definitions sorted by name, and member order is base declaration
 * order, partial declaration order, included mixin order, then inherited order.
 */
export function normalize(sources) {
  if (!(sources instanceof Map)) {
    throw new TypeError("normalize(sources) expects a Map<string, string>");
  }

  const sortedSources = [];
  for (const [shortname, text] of sources) {
    if (typeof shortname !== "string" || shortname.length === 0) {
      throw new TypeError("Source shortnames must be non-empty strings");
    }
    if (typeof text !== "string") {
      throw new TypeError(`IDL text for source ${shortname} must be a string`);
    }
    sortedSources.push([shortname, text]);
  }
  sortedSources.sort((a, b) => compareStrings(a[0], b[0]));

  const baseDefinitions = new Map();
  const partialBlocksByName = new Map();
  const includeEdges = [];
  const allBlocks = [];
  let nextOriginId = 0;

  for (const [source, text] of sortedSources) {
    let rawTree;
    try {
      rawTree = parse(text, { sourceName: source });
    } catch (error) {
      const wrapped = new Error(`Failed to parse ${source}: ${error.message}`);
      wrapped.cause = error;
      throw wrapped;
    }
    const jsonTree = JSON.parse(JSON.stringify(rawTree));

    for (let index = 0; index < jsonTree.length; index += 1) {
      const jsonNode = jsonTree[index];
      const rawNode = rawTree[index];

      if (!jsonNode || typeof jsonNode !== "object") {
        throw new Error(`Unsupported top-level AST node in ${source}`);
      }
      if (jsonNode.type === "includes") {
        const edge = { ...jsonNode, source };
        const docs = leadingDocs(rawNode);
        if (docs) edge.docs = docs;
        includeEdges.push(edge);
        continue;
      }
      if (!DEFINITION_TYPES.has(jsonNode.type)) {
        throw new Error(
          `Unsupported top-level definition type ${String(jsonNode.type)} in ${source}`,
        );
      }
      if (typeof jsonNode.name !== "string" || jsonNode.name.length === 0) {
        throw new Error(`Definition in ${source} has no name`);
      }

      const block = {
        source,
        partial: Boolean(jsonNode.partial),
        json: jsonNode,
        docs: leadingDocs(rawNode),
        exposure: exposureFromExtAttrs(jsonNode.extAttrs),
        members: [],
      };
      const rawMembers = Array.isArray(rawNode.members) ? rawNode.members : [];
      if (Array.isArray(jsonNode.members)) {
        for (let memberIndex = 0; memberIndex < jsonNode.members.length; memberIndex += 1) {
          const memberJson = jsonNode.members[memberIndex];
          const rawMember = rawMembers[memberIndex];
          block.members.push({
            originId: nextOriginId++,
            rawJson: memberJson,
            source,
            declaredBy: jsonNode.name,
            partial: block.partial,
            blockExposure: block.exposure,
            ownExposure: exposureFromExtAttrs(memberJson.extAttrs),
            docs: leadingDocs(rawMember),
          });
        }
      }
      allBlocks.push(block);

      if (block.partial) {
        if (!partialBlocksByName.has(jsonNode.name)) {
          partialBlocksByName.set(jsonNode.name, []);
        }
        partialBlocksByName.get(jsonNode.name).push(block);
      } else {
        if (baseDefinitions.has(jsonNode.name)) {
          const previous = baseDefinitions.get(jsonNode.name);
          throw new Error(
            `Duplicate definition ${jsonNode.name} in ${source} (already declared in ${previous.source})`,
          );
        }
        baseDefinitions.set(jsonNode.name, {
          name: jsonNode.name,
          type: jsonNode.type,
          source,
          json: jsonNode,
          docs: block.docs,
          block,
          partialBlocks: [],
        });
      }
    }
  }

  const sortedDefinitionNames = [...baseDefinitions.keys()].sort(compareStrings);

  // Attach and validate partials.
  for (const name of [...partialBlocksByName.keys()].sort(compareStrings)) {
    const blocks = partialBlocksByName.get(name);
    const base = baseDefinitions.get(name);
    if (!base) {
      const first = blocks[0];
      throw new Error(`Dangling partial ${first.json.type} ${name} in ${first.source}`);
    }
    if (!PARTIAL_TYPES.has(base.type)) {
      throw new Error(
        `Conflicting partial for ${name}: partial ${base.type} is not supported (source ${blocks[0].source})`,
      );
    }
    for (const block of blocks) {
      if (block.json.type !== base.type) {
        throw new Error(
          `Conflicting partial for ${name}: expected ${base.type}, found ${block.json.type} in ${block.source}`,
        );
      }
    }
    base.partialBlocks = blocks.slice();
  }

  // Validate inheritance parents and detect inheritance cycles.
  for (const name of sortedDefinitionNames) {
    const base = baseDefinitions.get(name);
    const inheritance = base.json.inheritance;
    if (inheritance === null || inheritance === undefined) continue;
    if (!INHERITABLE_TYPES.has(base.type)) {
      throw new Error(
        `Conflicting parent for ${name}: ${base.type} cannot inherit from ${inheritance} (${base.source})`,
      );
    }
    const parent = baseDefinitions.get(inheritance);
    if (!parent) {
      throw new Error(`Dangling parent ${inheritance} for ${name} in ${base.source}`);
    }
    if (parent.type !== base.type) {
      throw new Error(
        `Conflicting parent for ${name}: ${base.type} cannot inherit from ${parent.type} ${inheritance} (${base.source})`,
      );
    }
  }
  {
    const color = new Map();
    const stack = [];
    const visit = (name) => {
      const state = color.get(name);
      if (state === 1) {
        const start = stack.indexOf(name);
        throw new Error(`Inheritance cycle: ${[...stack.slice(start), name].join(" -> ")}`);
      }
      if (state === 2) return;
      color.set(name, 1);
      stack.push(name);
      const inheritance = baseDefinitions.get(name).json.inheritance;
      if (inheritance) visit(inheritance);
      stack.pop();
      color.set(name, 2);
    };
    for (const name of sortedDefinitionNames) {
      if (!color.has(name)) visit(name);
    }
  }

  // Validate include edges, reject duplicates/conflicts, and detect cycles.
  const includeTargets = new Map();
  const seenIncludePairs = new Set();
  for (const edge of includeEdges) {
    const target = baseDefinitions.get(edge.target);
    if (!target) {
      throw new Error(`Dangling include target ${edge.target} in ${edge.source}`);
    }
    const mixin = baseDefinitions.get(edge.includes);
    if (!mixin) {
      throw new Error(`Dangling include mixin ${edge.includes} in ${edge.source}`);
    }
    if (target.type !== "interface" && target.type !== "interface mixin") {
      throw new Error(
        `Conflicting include target ${edge.target}: ${target.type} cannot include ${edge.includes} (${edge.source})`,
      );
    }
    if (mixin.type !== "interface mixin") {
      throw new Error(
        `Conflicting include mixin ${edge.includes}: expected interface mixin, found ${mixin.type} (${edge.source})`,
      );
    }
    const pair = `${edge.target}\u0000${edge.includes}`;
    if (seenIncludePairs.has(pair)) {
      throw new Error(`Duplicate include edge ${edge.target} includes ${edge.includes}`);
    }
    seenIncludePairs.add(pair);
    if (!includeTargets.has(edge.target)) includeTargets.set(edge.target, []);
    includeTargets.get(edge.target).push(edge.includes);
  }
  {
    const color = new Map();
    const stack = [];
    const visit = (name) => {
      const state = color.get(name);
      if (state === 1) {
        const start = stack.indexOf(name);
        throw new Error(`Include cycle: ${[...stack.slice(start), name].join(" -> ")}`);
      }
      if (state === 2) return;
      color.set(name, 1);
      stack.push(name);
      for (const next of includeTargets.get(name) || []) visit(next);
      stack.pop();
      color.set(name, 2);
    };
    for (const name of sortedDefinitionNames) {
      if (!color.has(name)) visit(name);
    }
  }

  // Enum conflicts and block-local duplicate member validation.
  for (const block of allBlocks) {
    if (block.json.type === "enum") {
      const seen = new Set();
      for (const value of block.json.values || []) {
        if (seen.has(value.value)) {
          throw new Error(
            `Conflicting duplicate enum value ${JSON.stringify(value.value)} in ${block.json.name} (${block.source})`,
          );
        }
        seen.add(value.value);
      }
    }
    validateBlockMembers(block);
  }

  // Typedef cycle validation.
  const typedefDefs = new Map();
  for (const name of sortedDefinitionNames) {
    const base = baseDefinitions.get(name);
    if (base.type === "typedef") typedefDefs.set(name, base);
  }
  {
    const color = new Map();
    const stack = [];
    const visit = (name) => {
      const state = color.get(name);
      if (state === 1) {
        const start = stack.indexOf(name);
        throw new Error(`Typedef cycle: ${[...stack.slice(start), name].join(" -> ")}`);
      }
      if (state === 2) return;
      color.set(name, 1);
      stack.push(name);
      const base = typedefDefs.get(name);
      for (const dependency of directTypedefDependencies(base.json.idlType, typedefDefs)) {
        visit(dependency);
      }
      stack.pop();
      color.set(name, 2);
    };
    for (const name of [...typedefDefs.keys()].sort(compareStrings)) {
      if (!color.has(name)) visit(name);
    }
  }

  // Own + mixin contribution conflicts (inherited overrides are allowed by WebIDL).
  function collectContributionRecords(rootName) {
    const records = [];
    const seenOrigin = new Set();
    const seenDefs = new Set();
    const addDefinition = (name) => {
      if (seenDefs.has(name)) return;
      seenDefs.add(name);
      const base = baseDefinitions.get(name);
      if (!base) return;
      for (const record of [
        ...base.block.members,
        ...base.partialBlocks.flatMap((b) => b.members),
      ]) {
        if (!seenOrigin.has(record.originId)) {
          seenOrigin.add(record.originId);
          records.push(record);
        }
      }
      for (const edge of includeEdges) {
        if (edge.target === name) addDefinition(edge.includes);
      }
    };
    addDefinition(rootName);
    return records;
  }

  for (const name of sortedDefinitionNames) {
    const records = collectContributionRecords(name);
    const seen = new Map();
    const base = baseDefinitions.get(name);
    for (const record of records) {
      const member = record.rawJson;
      if (member.type === "constructor") continue;
      const key = memberConflictKey(member);
      if (seen.has(key)) {
        throw new Error(
          `Conflicting ${member.type}${
            member.name ? ` ${member.name}` : ""
          } in ${name}: declared by ${seen.get(key).declaredBy} (${seen.get(key).source}) and ${record.declaredBy} (${record.source})`,
        );
      }
      seen.set(key, record);
    }
    if (base.type === "dictionary") {
      const fields = new Set();
      for (const record of records) {
        if (record.rawJson.type !== "field") continue;
        if (fields.has(record.rawJson.name)) {
          throw new Error(
            `Conflicting duplicate dictionary field ${record.rawJson.name} in ${name}`,
          );
        }
        fields.add(record.rawJson.name);
      }
    }
  }

  // Memoized raw-record resolution: base + partials + included mixins + inherited
  // members (excluding constructors).  Same origin is never duplicated.
  const rawRecordCache = new Map();
  const rawRecordResolving = new Set();

  function collectRawRecords(name) {
    if (rawRecordCache.has(name)) return rawRecordCache.get(name);
    if (rawRecordResolving.has(name)) {
      throw new Error(`Cycle while resolving members of ${name}`);
    }
    rawRecordResolving.add(name);
    const records = [];
    const seenOrigin = new Set();
    const append = (record) => {
      if (!seenOrigin.has(record.originId)) {
        seenOrigin.add(record.originId);
        records.push(record);
      }
    };
    const base = baseDefinitions.get(name);
    if (!base) {
      rawRecordResolving.delete(name);
      return records;
    }
    for (const record of base.block.members) append(record);
    for (const block of base.partialBlocks) {
      for (const record of block.members) append(record);
    }
    for (const edge of includeEdges) {
      if (edge.target !== name) continue;
      for (const record of collectRawRecords(edge.includes)) append(record);
    }
    const inheritance = base.json.inheritance;
    if (inheritance) {
      for (const record of collectRawRecords(inheritance)) {
        if (record.rawJson.type === "constructor") continue;
        append(record);
      }
    }
    rawRecordResolving.delete(name);
    rawRecordCache.set(name, records);
    return records;
  }

  function intersect(left, right) {
    if (!right || right.includes("*")) return left;
    if (left.includes("*")) return right;
    const workers = ["DedicatedWorker", "SharedWorker", "ServiceWorker"];
    const result = [];
    for (const global of left) {
      if (right.includes(global) || (workers.includes(global) && right.includes("Worker")))
        result.push(global);
      else if (global === "Worker") result.push(...right.filter((name) => workers.includes(name)));
    }
    return uniqueOrdered(result);
  }

  const definitions = [];
  for (const name of sortedDefinitionNames) {
    const base = baseDefinitions.get(name);
    const targetExposure = base.block.exposure ?? [];
    const records = collectRawRecords(name);

    if (base.type === "dictionary") {
      const fields = new Set();
      for (const record of records) {
        if (record.rawJson.type !== "field") continue;
        if (fields.has(record.rawJson.name)) {
          throw new Error(
            `Conflicting inherited dictionary field ${record.rawJson.name} in ${name}`,
          );
        }
        fields.add(record.rawJson.name);
      }
    }

    const members = records.map((record) => {
      const owner = baseDefinitions.get(record.declaredBy);
      const exposure = [owner.block.exposure, record.blockExposure, record.ownExposure].reduce(
        intersect,
        targetExposure,
      );
      const member = {
        ...record.rawJson,
        source: record.source,
        declaredBy: record.declaredBy,
        exposure,
        partial: record.partial,
      };
      if (record.docs) member.docs = record.docs;
      return member;
    });

    const definition = { ...base.json };
    if (!Object.prototype.hasOwnProperty.call(definition, "inheritance")) {
      definition.inheritance = null;
    }
    definition.members = members;
    definition.extAttrs = base.json.extAttrs ?? [];
    definition.partial = false;
    definition.source = base.source;
    definition.exposure = targetExposure;
    definition.sources = uniqueOrdered([
      base.source,
      ...base.partialBlocks.map((block) => block.source),
    ]).sort(compareStrings);
    definition.declaration = {
      source: base.source,
      partial: false,
      memberCount: base.block.members.length,
    };
    definition.partials = base.partialBlocks.map((block) => {
      const metadata = {
        source: block.source,
        partial: true,
        memberCount: block.members.length,
        extAttrs: block.json.extAttrs ?? [],
      };
      if (block.exposure) metadata.exposure = block.exposure.slice();
      if (block.docs) metadata.docs = block.docs;
      return metadata;
    });
    definition.includes = includeEdges
      .filter((edge) => edge.target === name)
      .map((edge) => edge.includes);
    if (base.docs) definition.docs = base.docs;
    definitions.push(definition);
  }

  // Build typedef index with recursive expansion.
  const typedefs = {};
  for (const name of [...typedefDefs.keys()].sort(compareStrings)) {
    const base = typedefDefs.get(name);
    const idlType = base.json.idlType;
    const resolvedType = expandTypeNode(idlType, new Set([name]), typedefDefs);
    const dependencies = [];
    const seenDeps = new Set();
    const collectDeps = (depName) => {
      for (const direct of directTypedefDependencies(
        typedefDefs.get(depName).json.idlType,
        typedefDefs,
      )) {
        if (seenDeps.has(direct)) continue;
        seenDeps.add(direct);
        dependencies.push(direct);
        collectDeps(direct);
      }
    };
    collectDeps(name);
    typedefs[name] = {
      name,
      source: base.source,
      idlType,
      resolvedType,
      dependencies: dependencies.sort(compareStrings),
    };
  }

  // Recursive named type reference index.
  const typeStats = new Map();
  const bumpType = (name, source) => {
    if (!typeStats.has(name)) {
      typeStats.set(name, { count: 0, sources: new Set() });
    }
    const entry = typeStats.get(name);
    entry.count += 1;
    entry.sources.add(source);
  };
  for (const block of allBlocks) {
    forEachDefinitionTypeNode(block.json, (name) => bumpType(name, block.source));
  }
  for (const name of sortedDefinitionNames) {
    if (!typeStats.has(name)) typeStats.set(name, { count: 0, sources: new Set() });
  }

  const types = {};
  for (const name of [...typeStats.keys()].sort(compareStrings)) {
    const stats = typeStats.get(name);
    const base = baseDefinitions.get(name);
    const typedef = base && base.type === "typedef";
    let kind;
    let definitionType = null;
    let source = null;
    if (base) {
      kind = typedef ? "typedef" : "definition";
      definitionType = base.type;
      source = base.source;
    } else if (BUILTIN_TYPES.has(name)) {
      kind = "builtin";
    } else {
      kind = "unknown";
    }
    const entry = {
      name,
      kind,
      definitionType,
      source,
      typedef: Boolean(typedef),
      count: stats.count,
      sources: [...stats.sources].sort(compareStrings),
    };
    if (typedef) entry.resolvedType = typedefs[name].resolvedType;
    types[name] = entry;
  }

  const definitionsByType = {};
  for (const type of [...DEFINITION_TYPES].sort(compareStrings)) {
    const count = definitions.filter((definition) => definition.type === type).length;
    if (count > 0) definitionsByType[type] = count;
  }
  const metrics = {
    sources: sortedSources.length,
    definitions: definitions.length,
    definitionsByType,
    includes: includeEdges.length,
    partials: allBlocks.filter((block) => block.partial).length,
    members: definitions.reduce((total, definition) => total + definition.members.length, 0),
    declaredMembers: allBlocks.reduce((total, block) => total + block.members.length, 0),
    enumValues: allBlocks.reduce(
      (total, block) => total + (Array.isArray(block.json.values) ? block.json.values.length : 0),
      0,
    ),
    typedefs: Object.keys(typedefs).length,
    types: Object.keys(types).length,
    typeReferences: [...typeStats.values()].reduce((total, entry) => total + entry.count, 0),
  };

  const model = {
    definitions,
    includes: includeEdges,
    typedefs,
    types,
    sources: sortedSources.map(([source]) => source),
    metrics,
  };

  // Compatibility aliases for callers that use the longer names; these are
  // non-enumerable so JSON output stays single-copy and deterministic.
  Object.defineProperty(model, "typeIndex", {
    value: types,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.defineProperty(model, "typedefIndex", {
    value: typedefs,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.defineProperty(model, "includeEdges", {
    value: includeEdges,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  return model;
}

export default normalize;
