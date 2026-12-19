import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the lockfile contains only TypeScript and its official native compiler packages", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));

  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    assert.deepEqual(manifest[field] ?? {}, {});
  }
  assert.deepEqual(Object.keys(manifest.devDependencies), ["typescript"]);
  const compiler = lock.packages["node_modules/typescript"];
  const version = manifest.devDependencies.typescript;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(compiler.version, version);
  assert.equal(compiler.dev, true);

  const nativePackages = Object.entries(compiler.optionalDependencies ?? {});
  assert.ok(nativePackages.length > 0, "TypeScript must lock its native compiler packages");
  assert.deepEqual(compiler.dependencies ?? compiler.optionalDependencies, compiler.optionalDependencies);
  assert.deepEqual(compiler.peerDependencies ?? {}, {});

  const expectedPaths = ["", "node_modules/typescript"];
  for (const [name, requiredVersion] of nativePackages) {
    assert.match(name, /^@typescript\/typescript-[a-z0-9]+-[a-z0-9]+$/);
    assert.equal(requiredVersion, version);
    const path = `node_modules/${name}`;
    expectedPaths.push(path);
    const platform = lock.packages[path];
    assert.equal(platform.version, version);
    assert.equal(platform.dev, true);
    assert.equal(platform.optional, true);
    assert.deepEqual(platform.os, [name.split("-").at(-2)]);
    assert.deepEqual(platform.cpu, [name.split("-").at(-1)]);
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      assert.deepEqual(platform[field] ?? {}, {});
    }
  }
  assert.deepEqual(Object.keys(lock.packages).sort(), expectedPaths.sort());
});
