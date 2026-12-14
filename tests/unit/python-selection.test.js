import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("PI_PDF_PYTHON", () => {
  it("makes the dependency check use the configured executable, including paths with spaces", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-pdf-python-"));
    try {
      const python = join(dir, "tools python");
      const log = join(dir, "calls.log");
      writeFileSync(python, `#!/bin/sh\nprintf '%s\\n' "$1" >> "$PI_PDF_TEST_LOG"\nif [ "$1" = '--version' ]; then echo 'Python 3.12.0'; fi\n`);
      chmodSync(python, 0o755);
      const output = execFileSync(process.execPath, [join(root, "scripts", "check-deps.js")], {
        encoding: "utf8",
        env: { ...process.env, PI_PDF_PYTHON: python, PI_PDF_TEST_LOG: log },
      });
      assert.match(output, /All required dependencies are available/);
      const calls = readFileSync(log, "utf8").trim().split("\n");
      assert.equal(calls[0], "--version");
      assert.equal(calls.filter((arg) => arg === "-c").length, 7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
