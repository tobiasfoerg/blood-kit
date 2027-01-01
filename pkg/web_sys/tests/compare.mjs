#!/usr/bin/env node
// Minimal transport: run the native Blood showcase and compare its 22
// observations with the Node oracle, or with a JSON array of observations
// captured from the same oracle in a browser Window or Worker.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { observations as nodeObservations } from "./oracle.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const referencePath = process.argv[2];

function fail(message) {
  console.error(message);
  process.exit(1);
}

let provider = "Node";
let reference;
if (referencePath) {
  provider = "browser";
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path.resolve(process.cwd(), referencePath), "utf8"));
  } catch (error) {
    fail(`could not read observation file ${referencePath}: ${error.message}`);
  }
  reference = parsed;
} else {
  reference = await nodeObservations();
}

if (!Array.isArray(reference)) fail("reference observations must be a JSON array");
if (reference.length !== 22) fail(`expected 22 observations, got ${reference.length}`);
const expected = new Map();
for (const observation of reference) {
  if (!observation || typeof observation.id !== "string" || typeof observation.value !== "string") {
    fail("each reference observation must be { id: string, value: string }");
  }
  if (expected.has(observation.id)) fail(`duplicate reference observation: ${observation.id}`);
  expected.set(observation.id, observation.value);
}

const nativeRun = spawnSync(process.execPath, ["scripts/native.mjs", "--json"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
  env: {
    ...process.env,
    BLOOD_TOOLCHAIN: process.env.BLOOD_TOOLCHAIN ?? "local",
    BLOOD_OFFLINE: process.env.BLOOD_OFFLINE ?? "1",
  },
});

if (nativeRun.error) fail(`failed to launch native showcase: ${nativeRun.error.message}`);
if (nativeRun.status !== 0) {
  process.stderr.write(nativeRun.stderr);
  process.stdout.write(nativeRun.stdout);
  fail(`native showcase exited with status ${nativeRun.status}`);
}

let report;
try {
  report = JSON.parse(nativeRun.stdout);
} catch (error) {
  fail(`native output was not JSON: ${error.message}`);
}

const nativeValues = new Map();
for (const observation of report.observations ?? []) {
  if (nativeValues.has(observation.id)) {
    fail(`native emitted duplicate observation: ${observation.id}`);
  }
  nativeValues.set(observation.id, observation.value);
}

let failures = 0;
if (report.name !== "web_sys portable showcase") {
  console.error(`unexpected report name: ${JSON.stringify(report.name)}`);
  failures += 1;
}

for (const [id, wanted] of expected) {
  if (!nativeValues.has(id)) {
    console.error(`FAIL ${id}\n  native:   <missing>\n  ${provider}:     ${wanted}`);
    failures += 1;
    continue;
  }
  const actual = nativeValues.get(id);
  if (actual !== wanted) {
    console.error(`FAIL ${id}\n  native:   ${actual}\n  ${provider}:     ${wanted}`);
    failures += 1;
  } else {
    console.log(`ok   ${id}`);
  }
}

for (const id of nativeValues.keys()) {
  if (!expected.has(id)) {
    console.error(`FAIL ${id}: native emitted an observation missing from the reference`);
    failures += 1;
  }
}

if (failures > 0) {
  console.error(
    `\n${failures} comparison failure(s) across ${nativeValues.size} native observations.`,
  );
  process.exit(1);
}
console.log(`\nall ${expected.size} native-vs-${provider} comparisons matched`);
