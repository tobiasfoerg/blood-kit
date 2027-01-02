import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalize } from "./model.mjs";

const one = (idl, source = "spec") => new Map([[source, idl]]);
const findDef = (model, name) => {
  const definition = model.definitions.find((item) => item.name === name);
  assert.ok(definition, `missing definition ${name}`);
  return definition;
};
const findMember = (definition, name, type) => {
  const member = definition.members.find(
    (item) => item.name === name && (!type || item.type === type),
  );
  assert.ok(member, `missing member ${type || ""} ${name} in ${definition.name}`);
  return member;
};
const assertExposureArrays = (model) => {
  for (const definition of model.definitions) {
    assert.ok(Array.isArray(definition.exposure));
    for (const member of definition.members) {
      assert.ok(
        Array.isArray(member.exposure),
        `missing exposure for ${definition.name}.${member.name || member.type}`,
      );
      for (const global of member.exposure) assert.equal(typeof global, "string");
    }
  }
};
const leafTypeNames = (node, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) leafTypeNames(item, out);
    return out;
  }
  if (node.union || node.generic) {
    leafTypeNames(node.idlType, out);
    return out;
  }
  if (typeof node.idlType === "string") out.push(node.idlType);
  else leafTypeNames(node.idlType, out);
  return out;
};

let passed = 0;
const test = (name, fn) => {
  fn();
  passed += 1;
};

test("native AST shapes, docs, defaults, unions, variadics, overloads", () => {
  const model = normalize(
    one(
      `// Base docs
[Exposed=(Window,Worker), SecureContext]
interface Base {
  // attribute docs
  [SameObject, Reflect] readonly attribute DOMString? name;
  undefined method(optional long count = 7, DOMString... rest);
  attribute (DOMString or sequence<unsigned long>)? unionAttr;
  const unsigned short LIMIT = 255;
  constructor(optional DOMString label = "x");
};

[Exposed=Window]
interface Overloaded {
  // root operation docs
  undefined pick(long value);
  undefined pick(DOMString value, optional boolean flag = false);
  constructor();
  constructor(DOMString label);
};

callback Done = undefined (optional long code = 0);
enum Color { "red", "green" };
namespace Util { readonly attribute long version; };
`,
      "shapes",
    ),
  );

  const base = findDef(model, "Base");
  assert.equal(base.type, "interface");
  assert.equal(base.name, "Base");
  assert.equal(base.inheritance, null);
  assert.equal(base.source, "shapes");
  assert.equal(base.partial, false);
  assert.equal(base.partials.length, 0);
  assert.deepEqual(base.declaration.source, "shapes");
  assert.deepEqual(base.sources, ["shapes"]);
  assert.deepEqual(
    base.extAttrs.map((attr) => attr.name),
    ["Exposed", "SecureContext"],
  );
  assert.equal(base.extAttrs[0].rhs.type, "identifier-list");
  assert.deepEqual(
    base.extAttrs[0].rhs.value.map((item) => item.value),
    ["Window", "Worker"],
  );
  assert.match(base.docs, /Base docs/);

  const name = findMember(base, "name", "attribute");
  assert.equal(name.readonly, true);
  assert.equal(name.special, "");
  assert.deepEqual(
    name.extAttrs.map((attr) => attr.name),
    ["SameObject", "Reflect"],
  );
  assert.equal(name.idlType.type, "attribute-type");
  assert.equal(name.idlType.nullable, true);
  assert.equal(name.idlType.union, false);
  assert.equal(name.idlType.idlType, "DOMString");
  assert.equal(name.source, "shapes");
  assert.equal(name.declaredBy, "Base");
  assert.deepEqual(name.exposure, ["Window", "Worker"]);
  assert.equal(name.partial, false);
  assert.match(name.docs, /attribute docs/);

  const method = findMember(base, "method", "operation");
  assert.equal(method.idlType.type, "return-type");
  assert.equal(method.idlType.idlType, "undefined");
  assert.equal(method.arguments.length, 2);
  assert.equal(method.arguments[0].name, "count");
  assert.equal(method.arguments[0].optional, true);
  assert.equal(method.arguments[0].variadic, false);
  assert.deepEqual(method.arguments[0].default, { type: "number", value: "7" });
  assert.equal(method.arguments[0].idlType.idlType, "long");
  assert.equal(method.arguments[1].name, "rest");
  assert.equal(method.arguments[1].optional, false);
  assert.equal(method.arguments[1].variadic, true);
  assert.equal(method.arguments[1].default, null);
  assert.equal(method.arguments[1].idlType.idlType, "DOMString");

  const unionAttr = findMember(base, "unionAttr", "attribute");
  assert.equal(unionAttr.idlType.nullable, true);
  assert.equal(unionAttr.idlType.union, true);
  assert.equal(unionAttr.idlType.idlType.length, 2);
  assert.equal(unionAttr.idlType.idlType[0].idlType, "DOMString");
  assert.equal(unionAttr.idlType.idlType[1].generic, "sequence");
  assert.equal(unionAttr.idlType.idlType[1].idlType[0].idlType, "unsigned long");

  const limit = findMember(base, "LIMIT", "const");
  assert.equal(limit.idlType.type, "const-type");
  assert.equal(limit.idlType.idlType, "unsigned short");
  assert.deepEqual(limit.value, { type: "number", value: "255" });

  const ctor = base.members.find((member) => member.type === "constructor");
  assert.ok(ctor);
  assert.deepEqual(ctor.extAttrs, []);
  assert.equal(ctor.arguments[0].name, "label");
  assert.equal(ctor.arguments[0].default.type, "string");
  assert.equal(ctor.arguments[0].default.value, "x");

  const overloaded = findDef(model, "Overloaded");
  const picks = overloaded.members.filter((member) => member.name === "pick");
  assert.equal(picks.length, 2);
  assert.equal(picks[0].arguments[0].idlType.idlType, "long");
  assert.equal(picks[1].arguments[0].idlType.idlType, "DOMString");
  assert.equal(picks[1].arguments[1].optional, true);
  assert.equal(picks[1].arguments[1].default.value, false);
  assert.match(picks[0].docs, /root operation docs/);
  assert.equal(overloaded.members.filter((member) => member.type === "constructor").length, 2);

  const callback = findDef(model, "Done");
  assert.equal(callback.type, "callback");
  assert.equal(callback.idlType.idlType, "undefined");
  assert.equal(callback.arguments[0].name, "code");
  assert.equal(callback.arguments[0].default.value, "0");
  assert.deepEqual(callback.members, []);
  assert.equal(callback.inheritance, null);

  const color = findDef(model, "Color");
  assert.equal(color.type, "enum");
  assert.deepEqual(
    color.values.map((value) => value.value),
    ["red", "green"],
  );
  assert.deepEqual(color.members, []);
  assert.equal(color.inheritance, null);

  const util = findDef(model, "Util");
  assert.equal(util.type, "namespace");
  assert.equal(findMember(util, "version", "attribute").readonly, true);

  assertExposureArrays(model);
});

test("partials, mixins, inheritance, constructors and deterministic ordering", () => {
  const sources = new Map([
    [
      "mixin",
      `[Exposed=Window] interface mixin Inner { undefined innerOp(); };
[Exposed=Window] interface mixin Outer { undefined outerOp(); };
Outer includes Inner;
partial interface mixin Outer { attribute long outerPartial; };`,
    ],
    [
      "base",
      `[Exposed=Window] interface Root {
  constructor();
  // root op docs
  undefined rootOp();
  attribute long rootAttr;
};
[Exposed=Window] interface Unrelated {};`,
    ],
    [
      "partials",
      `partial interface Root { undefined partialOp(); };
[Exposed=ServiceWorker] partial interface Root { undefined servicePartial(); };`,
    ],
    [
      "child",
      `[Exposed=(Window,Worker)] interface Child : Root {
  constructor(DOMString label);
  undefined childOp();
};
Child includes Outer;`,
    ],
  ]);
  const model = normalize(sources);

  assert.deepEqual(
    model.definitions.map((definition) => definition.name),
    ["Child", "Inner", "Outer", "Root", "Unrelated"],
  );
  assert.deepEqual(model.sources, ["base", "child", "mixin", "partials"]);
  assert.equal(model.metrics.partials, 3);
  assert.equal(model.includes.length, 2);
  for (const edge of model.includes) {
    assert.equal(edge.type, "includes");
    assert.ok(["mixin", "child"].includes(edge.source));
    assert.equal(typeof edge.target, "string");
    assert.equal(typeof edge.includes, "string");
  }

  const outer = findDef(model, "Outer");
  assert.deepEqual(
    outer.members.map((member) => member.name),
    ["outerOp", "outerPartial", "innerOp"],
  );
  assert.deepEqual(
    outer.members.map((member) => member.declaredBy),
    ["Outer", "Outer", "Inner"],
  );
  assert.equal(outer.members[1].partial, true);
  assert.equal(outer.partials.length, 1);
  assert.equal(outer.partials[0].source, "mixin");
  assert.equal(outer.partials[0].partial, true);
  assert.equal(outer.partials[0].memberCount, 1);

  const root = findDef(model, "Root");
  assert.deepEqual(
    root.members.map((member) => member.name ?? "constructor"),
    ["constructor", "rootOp", "rootAttr", "partialOp", "servicePartial"],
  );
  assert.deepEqual(
    root.members.map((member) => member.source),
    ["base", "base", "base", "partials", "partials"],
  );
  assert.deepEqual(
    root.members.map((member) => member.partial),
    [false, false, false, true, true],
  );
  assert.deepEqual(root.sources, ["base", "partials"]);
  assert.deepEqual(
    root.partials.map((item) => item.source),
    ["partials", "partials"],
  );
  assert.equal(root.partials[1].exposure[0], "ServiceWorker");
  assert.deepEqual(root.members[4].exposure, []);
  assert.deepEqual(root.members[3].exposure, ["Window"]);
  assert.deepEqual(root.members[1].exposure, ["Window"]);
  assert.equal(root.members[1].declaredBy, "Root");
  assert.match(root.members[1].docs, /root op docs/);

  const child = findDef(model, "Child");
  assert.equal(child.inheritance, "Root");
  assert.deepEqual(child.sources, ["child"]);
  assert.deepEqual(
    child.members.map((member) => member.name ?? "constructor"),
    [
      "constructor",
      "childOp",
      "outerOp",
      "outerPartial",
      "innerOp",
      "rootOp",
      "rootAttr",
      "partialOp",
      "servicePartial",
    ],
  );
  assert.equal(child.members.filter((member) => member.type === "constructor").length, 1);
  assert.equal(child.members[0].declaredBy, "Child");
  assert.ok(
    !child.members.some((member) => member.declaredBy === "Root" && member.type === "constructor"),
  );
  assert.equal(findMember(child, "outerOp").declaredBy, "Outer");
  assert.equal(findMember(child, "innerOp").declaredBy, "Inner");
  assert.equal(findMember(child, "rootOp").declaredBy, "Root");
  assert.equal(findMember(child, "partialOp").source, "partials");
  assert.equal(findMember(child, "rootOp").source, "base");
  assert.match(findMember(child, "rootOp").docs, /root op docs/);
  for (const member of child.members) {
    assert.deepEqual(
      member.exposure,
      member.declaredBy === "Child"
        ? ["Window", "Worker"]
        : member.name === "servicePartial"
          ? []
          : ["Window"],
    );
    assert.equal(typeof member.source, "string");
    assert.equal(typeof member.declaredBy, "string");
  }

  // Map insertion order must not affect normalized JSON.
  const reversed = new Map([...sources].reverse());
  assert.equal(JSON.stringify(normalize(reversed)), JSON.stringify(model));
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(model))), JSON.stringify(model));
  assertExposureArrays(model);
});

test("dictionary inheritance, enum/callback/namespace and typedef resolution/index", () => {
  const model = normalize(
    one(
      `typedef (DOMString or long) Scalar;
typedef sequence<Scalar> Scalars;
typedef record<DOMString, Scalars> ScalarMap;
typedef long? NullableLong;

dictionary ParentOptions { long a; };
dictionary ChildOptions : ParentOptions { DOMString b; };

[Exposed=Window]
interface Uses {
  undefined f(optional ScalarMap map = {}, Scalar? maybe, long... rest);
  attribute FrozenArray<Scalar> list;
  Promise<ScalarMap> get();
  attribute ArrayBuffer? buffer;
  attribute MissingType? missing;
};
callback Cb = Scalar (Scalar input, optional sequence<Scalar> more);`,
      "types",
    ),
  );

  const child = findDef(model, "ChildOptions");
  assert.equal(child.inheritance, "ParentOptions");
  assert.deepEqual(
    child.members.map((member) => member.name),
    ["b", "a"],
  );
  assert.equal(child.members[1].declaredBy, "ParentOptions");
  assert.equal(child.members[1].source, "types");
  assert.deepEqual(child.members[1].exposure, []);

  const scalar = model.typedefs.Scalar;
  assert.equal(scalar.name, "Scalar");
  assert.equal(scalar.source, "types");
  assert.equal(scalar.idlType.union, true);
  assert.equal(scalar.resolvedType.union, true);
  assert.deepEqual(
    scalar.resolvedType.idlType.map((childType) => childType.idlType),
    ["DOMString", "long"],
  );
  assert.deepEqual(scalar.dependencies, []);

  const scalars = model.typedefs.Scalars;
  assert.equal(scalars.resolvedType.generic, "sequence");
  assert.equal(scalars.resolvedType.idlType[0].union, true);
  assert.deepEqual(scalars.dependencies, ["Scalar"]);

  const scalarMap = model.typedefs.ScalarMap;
  assert.equal(scalarMap.resolvedType.generic, "record");
  assert.equal(scalarMap.resolvedType.idlType[0].idlType, "DOMString");
  assert.equal(scalarMap.resolvedType.idlType[1].generic, "sequence");
  assert.equal(scalarMap.resolvedType.idlType[1].idlType[0].union, true);
  assert.deepEqual(scalarMap.dependencies, ["Scalar", "Scalars"]);
  const resolvedLeaves = leafTypeNames(scalarMap.resolvedType);
  assert.ok(resolvedLeaves.includes("DOMString"));
  assert.ok(resolvedLeaves.includes("long"));
  assert.ok(!resolvedLeaves.includes("Scalar"));
  assert.ok(!resolvedLeaves.includes("Scalars"));

  const nullable = model.typedefs.NullableLong;
  assert.equal(nullable.resolvedType.nullable, true);
  assert.equal(nullable.resolvedType.idlType, "long");

  assert.equal(model.types.Scalar.kind, "typedef");
  assert.equal(model.types.Scalar.definitionType, "typedef");
  assert.equal(model.types.Scalar.typedef, true);
  assert.equal(model.types.Scalar.source, "types");
  assert.ok(model.types.Scalar.count >= 4);
  assert.ok(model.types.Scalar.sources.includes("types"));
  assert.equal(model.types.Scalar.resolvedType.union, true);
  assert.equal(model.types.DOMString.kind, "builtin");
  assert.equal(model.types.ArrayBuffer.kind, "builtin");
  assert.equal(model.types.Uses.kind, "definition");
  assert.equal(model.types.Uses.definitionType, "interface");
  assert.equal(model.types.Cb.definitionType, "callback");
  assert.equal(model.types.MissingType.kind, "unknown");

  const uses = findDef(model, "Uses");
  const method = findMember(uses, "f", "operation");
  assert.equal(method.arguments[0].idlType.idlType, "ScalarMap");
  assert.equal(method.arguments[1].idlType.nullable, true);
  assert.equal(method.arguments[1].idlType.idlType, "Scalar");
  assert.equal(method.arguments[2].variadic, true);

  assert.deepEqual(Object.keys(model.typedefs), ["NullableLong", "Scalar", "ScalarMap", "Scalars"]);
  assert.ok(
    Object.keys(model.types).every((name, index, list) => index === 0 || list[index - 1] < name),
  );
  assert.equal(model.typeIndex, model.types);
  assert.equal(model.typedefIndex, model.typedefs);
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(model))).includes('"typeIndex"'), false);
  assertExposureArrays(model);
});

test("unspecified and disjoint exposures never imply universal access", () => {
  const model = normalize(
    one(
      `interface NoExposed { attribute long x; };
[Exposed=*] interface Star { attribute long x; };
[Exposed=Window] interface Win {
  [Exposed=Worker] undefined special();
  attribute long normal;
};
[Exposed=(Window,Worker)] interface Base2 { attribute long baseAttr; };
[Exposed=Window] partial interface Base2 { attribute long partialAttr; };
[Exposed=ServiceWorker] partial interface Base2 { attribute long partial2; };
[Exposed=Window] interface mixin Mix2 { attribute long mix; };
[Exposed=Worker] interface Target2 { attribute long own; };
Target2 includes Mix2;
callback interface CallbackI { undefined f(); };
`,
      "exposure",
    ),
  );

  assert.deepEqual(findDef(model, "NoExposed").exposure, []);
  assert.deepEqual(findMember(findDef(model, "NoExposed"), "x").exposure, []);
  assert.deepEqual(findDef(model, "Star").exposure, ["*"]);
  assert.deepEqual(findMember(findDef(model, "Star"), "x").exposure, ["*"]);

  const win = findDef(model, "Win");
  assert.deepEqual(findMember(win, "special").exposure, []);
  assert.deepEqual(findMember(win, "normal").exposure, ["Window"]);

  const base2 = findDef(model, "Base2");
  assert.deepEqual(base2.exposure, ["Window", "Worker"]);
  assert.deepEqual(findMember(base2, "baseAttr").exposure, ["Window", "Worker"]);
  assert.deepEqual(findMember(base2, "partialAttr").exposure, ["Window"]);
  assert.deepEqual(findMember(base2, "partial2").exposure, ["ServiceWorker"]);
  assert.equal(base2.partials.length, 2);
  assert.equal(base2.partials[0].extAttrs[0].name, "Exposed");
  assert.equal(findMember(base2, "partialAttr").partial, true);
  assert.equal(findMember(base2, "baseAttr").partial, false);

  const mix2 = findDef(model, "Mix2");
  assert.deepEqual(findMember(mix2, "mix").exposure, ["Window"]);
  const target2 = findDef(model, "Target2");
  assert.deepEqual(findMember(target2, "own").exposure, ["Worker"]);
  const included = findMember(target2, "mix");
  assert.deepEqual(included.exposure, []);
  assert.equal(included.declaredBy, "Mix2");
  assert.equal(included.source, "exposure");

  const callbackI = findDef(model, "CallbackI");
  assert.equal(callbackI.type, "callback interface");
  assert.deepEqual(callbackI.exposure, []);
  assert.deepEqual(findMember(callbackI, "f").exposure, []);
  assertExposureArrays(model);
});

test("rejects duplicate, conflicting, dangling and cyclic inputs", () => {
  const throws = (fn, pattern) => assert.throws(fn, pattern);
  const rejects = (name, idl, pattern) => {
    throws(() => normalize(one(idl)), pattern);
    passed += 1;
  };

  throws(() => normalize(null), TypeError);
  throws(() => normalize([]), TypeError);
  throws(() => normalize(new Map([["s", 42]])), TypeError);
  passed += 3;

  rejects("duplicate definition", "interface A {}; interface A {};", /Duplicate definition A/);
  rejects("duplicate different kind", "interface A {}; dictionary A {};", /Duplicate definition A/);
  rejects(
    "dangling partial",
    "partial interface Missing { attribute long x; };",
    /Dangling partial/,
  );
  rejects(
    "partial type mismatch",
    "interface A {}; partial dictionary A { long x; };",
    /Conflicting partial/,
  );
  rejects("dangling parent", "interface A : Missing {};", /Dangling parent/);
  rejects("parent type mismatch", "dictionary D {}; interface A : D {};", /Conflicting parent/);
  rejects("inheritance cycle", "interface A : B {}; interface B : A {};", /Inheritance cycle/);
  rejects("self inheritance", "interface A : A {};", /Inheritance cycle/);
  rejects(
    "dangling include target",
    "interface mixin M {}; Missing includes M;",
    /Dangling include target/,
  );
  rejects(
    "dangling include mixin",
    "interface A {}; A includes Missing;",
    /Dangling include mixin/,
  );
  rejects(
    "include target conflict",
    "dictionary D {}; interface mixin M {}; D includes M;",
    /Conflicting include target/,
  );
  rejects(
    "include mixin conflict",
    "interface A {}; interface B {}; A includes B;",
    /Conflicting include mixin/,
  );
  rejects(
    "duplicate include edge",
    "interface A {}; interface mixin M {}; A includes M; A includes M;",
    /Duplicate include edge/,
  );
  rejects(
    "include cycle",
    "interface mixin A {}; interface mixin B {}; A includes B; B includes A;",
    /Include cycle/,
  );
  rejects(
    "duplicate attribute",
    "interface A { attribute long x; attribute long x; };",
    /Conflicting duplicate attribute/,
  );
  rejects(
    "duplicate operation signature",
    "interface A { undefined f(); undefined f(); };",
    /Conflicting duplicate operation/,
  );
  rejects(
    "duplicate member across partials",
    "interface A {}; partial interface A { attribute long x; }; partial interface A { attribute long x; };",
    /Conflicting attribute/,
  );
  rejects(
    "duplicate member across mixin",
    "interface A { attribute long x; }; interface mixin M { attribute long x; }; A includes M;",
    /Conflicting attribute/,
  );
  rejects(
    "duplicate collection member",
    "interface A { iterable<long>; maplike<DOMString, long>; };",
    /Conflicting/,
  );
  rejects("duplicate field", "dictionary D { long x; long x; };", /Conflicting duplicate field/);
  rejects(
    "conflicting inherited dictionary field",
    "dictionary D { long x; }; dictionary E : D { long x; };",
    /Conflicting inherited dictionary field/,
  );
  rejects("duplicate enum value", 'enum E { "a", "a" };', /Conflicting duplicate enum value/);
  rejects("typedef alias cycle", "typedef B A; typedef A B;", /Typedef cycle/);
  rejects("typedef generic self cycle", "typedef sequence<A> A;", /Typedef cycle/);
  rejects("parse error", "interface A { attribute ; };", /Failed to parse spec/);
});

test("empty input is valid and deterministic", () => {
  const model = normalize(new Map());
  assert.deepEqual(model.definitions, []);
  assert.deepEqual(model.includes, []);
  assert.deepEqual(model.typedefs, {});
  assert.deepEqual(model.types, {});
  assert.deepEqual(model.sources, []);
  assert.deepEqual(model.metrics, {
    sources: 0,
    definitions: 0,
    definitionsByType: {},
    includes: 0,
    partials: 0,
    members: 0,
    declaredMembers: 0,
    enumValues: 0,
    typedefs: 0,
    types: 0,
    typeReferences: 0,
  });
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(model))), JSON.stringify(model));
});

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const corpusDir = path.resolve(moduleDir, "../../../../node_modules/@webref/idl");
let corpusMetrics = null;
let corpusHash = null;

test("349-file @webref/idl corpus normalizes deterministically", () => {
  assert.ok(existsSync(corpusDir), `missing corpus ${corpusDir}`);
  const corpusFiles = readdirSync(corpusDir)
    .filter((file) => file.endsWith(".idl"))
    .sort();
  assert.equal(corpusFiles.length, 349);
  const corpusSources = new Map(
    corpusFiles.map((file) => [
      file.replace(/\.idl$/, ""),
      readFileSync(path.join(corpusDir, file), "utf8"),
    ]),
  );

  const expectedMetrics = {
    sources: 349,
    definitions: 2854,
    definitionsByType: {
      callback: 76,
      "callback interface": 3,
      dictionary: 947,
      enum: 404,
      interface: 1167,
      "interface mixin": 99,
      namespace: 9,
      typedef: 149,
    },
    includes: 273,
    partials: 602,
    members: 79242,
    declaredMembers: 11783,
    enumValues: 1694,
    typedefs: 149,
    types: 2894,
    typeReferences: 16411,
  };

  {
    const model = normalize(corpusSources);
    assert.deepEqual(model.metrics, expectedMetrics);
    corpusMetrics = model.metrics;
    assert.equal(model.definitions.length, 2854);
    assert.equal(model.includes.length, 273);
    assert.equal(model.sources.length, 349);
    assert.ok(
      model.sources.every((source, index, list) => index === 0 || list[index - 1] < source),
    );

    const names = model.definitions.map((definition) => definition.name);
    assert.equal(new Set(names).size, names.length);
    assert.deepEqual(names, [...names].sort());
    for (const definition of model.definitions) {
      assert.equal(typeof definition.name, "string");
      assert.equal(typeof definition.type, "string");
      assert.equal(typeof definition.source, "string");
      assert.ok(Array.isArray(definition.extAttrs));
      assert.ok(Array.isArray(definition.members));
      assert.ok(Object.prototype.hasOwnProperty.call(definition, "inheritance"));
      assert.ok(Array.isArray(definition.exposure));
      assert.ok(Array.isArray(definition.sources));
      assert.ok(Array.isArray(definition.partials));
      assert.equal(typeof definition.declaration.source, "string");
      assert.equal(definition.partial, false);
      for (const member of definition.members) {
        assert.equal(typeof member.source, "string");
        assert.equal(typeof member.declaredBy, "string");
        assert.ok(Array.isArray(member.exposure));
        assert.equal(typeof member.partial, "boolean");
        assert.ok(Array.isArray(member.extAttrs));
        if (member.type === "constructor" || member.type === "operation") {
          assert.ok(Array.isArray(member.arguments));
        }
        if (["attribute", "const", "field"].includes(member.type)) {
          assert.ok(member.idlType && typeof member.idlType === "object");
        }
        assert.ok(!(member.type === "constructor" && member.declaredBy !== definition.name));
      }
    }
    for (const edge of model.includes) {
      assert.equal(edge.type, "includes");
      assert.equal(typeof edge.source, "string");
      assert.equal(typeof edge.target, "string");
      assert.equal(typeof edge.includes, "string");
      assert.ok(Array.isArray(edge.extAttrs));
    }

    const bufferSource = model.typedefs.BufferSource;
    assert.equal(model.types.BufferSource.kind, "typedef");
    assert.equal(bufferSource.resolvedType.union, true);
    const bufferLeaves = leafTypeNames(bufferSource.resolvedType);
    assert.ok(bufferLeaves.includes("ArrayBuffer"));
    assert.ok(bufferLeaves.includes("Int8Array"));
    assert.ok(!bufferLeaves.includes("ArrayBufferView"));

    const document = findDef(model, "Document");
    assert.ok(document.members.some((member) => member.declaredBy === "ParentNode"));
    const workerNavigator = findDef(model, "WorkerNavigator");
    const hid = findMember(workerNavigator, "hid", "attribute");
    assert.equal(hid.declaredBy, "WorkerNavigator");
    assert.equal(hid.partial, true);
    assert.deepEqual(hid.exposure, ["DedicatedWorker", "ServiceWorker"]);
    assert.equal(hid.source, "hid");

    const domPoint = findDef(model, "DOMPoint");
    assert.ok(
      domPoint.members.some(
        (member) => member.name === "x" && member.declaredBy === "DOMPointReadOnly",
      ),
    );
    assertExposureArrays(model);

    const json = JSON.stringify(model);
    assert.ok(json.length > 1_000_000);
    assert.equal(JSON.stringify(JSON.parse(json)).length, json.length);
    corpusHash = createHash("sha256").update(json).digest("hex");
  }

  // A different Map insertion order must produce byte-identical JSON.
  const reversedModel = normalize(new Map([...corpusSources].reverse()));
  const reversedJson = JSON.stringify(reversedModel);
  assert.equal(createHash("sha256").update(reversedJson).digest("hex"), corpusHash);
  assert.deepEqual(reversedModel.metrics, expectedMetrics);
});

const result = {
  ok: true,
  passed,
  corpus: {
    files: corpusMetrics?.sources ?? 0,
    metrics: corpusMetrics,
    sha256: corpusHash,
  },
};
console.log(
  `model-fixtures: ok (${passed} groups; corpus ${result.corpus.files} files, ` +
    `${corpusMetrics?.definitions} definitions, ${corpusMetrics?.members} effective members, ` +
    `${corpusMetrics?.includes} includes, sha256 ${corpusHash})`,
);
export { result as modelFixtureResult };
