#!/usr/bin/env node

/**
 * Check that required Python dependencies are available.
 * Run with: node scripts/check-deps.js
 */

import { execSync } from "node:child_process";

const PYTHON_DEPS = [
  { name: "pypdf", import: "pypdf", required: true },
  { name: "pdfplumber", import: "pdfplumber", required: true },
  { name: "reportlab", import: "reportlab", required: false },
  { name: "pdf2image", import: "pdf2image", required: false },
  { name: "pytesseract", import: "pytesseract", required: false },
  { name: "pypdfium2", import: "pypdfium2", required: false },
  { name: "Pillow", import: "PIL", required: false },
];

const CLI_TOOLS = [
  { name: "pdftotext", cmd: "pdftotext -v", required: false },
  { name: "qpdf", cmd: "qpdf --version", required: false },
  { name: "pdftk", cmd: "pdftk --version", required: false },
];

let hasError = false;

console.log("=== Python Dependencies ===\n");

// Check Python
try {
  const pyVersion = execSync("python3 --version 2>&1", { encoding: "utf8" }).trim();
  console.log(`✓ ${pyVersion}`);
} catch {
  console.error("✗ python3 not found — install Python 3.9+");
  process.exit(1);
}

for (const dep of PYTHON_DEPS) {
  try {
    execSync(`python3 -c "import ${dep.import}" 2>&1`, { encoding: "utf8" });
    console.log(`✓ ${dep.name}`);
  } catch {
    const icon = dep.required ? "✗" : "○";
    const status = dep.required ? "REQUIRED" : "optional";
    console.log(`${icon} ${dep.name} — ${status}, install: pip install ${dep.name}`);
    if (dep.required) hasError = true;
  }
}

console.log("\n=== CLI Tools (optional) ===\n");

for (const tool of CLI_TOOLS) {
  try {
    execSync(`${tool.cmd} 2>&1`, { encoding: "utf8" });
    console.log(`✓ ${tool.name}`);
  } catch {
    console.log(`○ ${tool.name} — not found (optional)`);
  }
}

console.log("");

if (hasError) {
  console.error("Some required dependencies are missing. Install them with:");
  console.error("  pip install pypdf pdfplumber");
  process.exit(1);
} else {
  console.log("All required dependencies are available.");
}
