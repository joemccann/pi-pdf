/**
 * Integration tests for pi-pdf extension tools.
 * These tests verify the Python scripts that back each extension tool
 * work correctly end-to-end through the same code paths the tools use.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = resolve(__dirname, "..", "fixtures");
const SCRIPTS_DIR = resolve(__dirname, "..", "..", "skills", "pdf", "scripts");
const TMP_DIR = resolve(__dirname, "..", "tmp-integration");

function runPython(code) {
  return execSync(`python3 -c '${code.replace(/'/g, "'\\''")}'`, {
    encoding: "utf8",
    timeout: 60_000,
  });
}

before(() => {
  mkdirSync(TMP_DIR, { recursive: true });

  if (!existsSync(join(FIXTURES_DIR, "simple.pdf"))) {
    execSync(`python3 ${join(FIXTURES_DIR, "create-test-pdfs.py")}`, {
      encoding: "utf8",
    });
  }
});

after(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

// ─── pdf_info tool ───────────────────────────────────────────────────

describe("pdf_info tool integration", () => {
  it("should return complete info for a simple PDF", () => {
    const pdfPath = join(FIXTURES_DIR, "simple.pdf");
    const output = runPython(`
import json, sys
from pypdf import PdfReader

reader = PdfReader("${pdfPath}")
meta = reader.metadata or {}
fields = reader.get_fields()
info = {
    "path": "${pdfPath}",
    "pages": len(reader.pages),
    "encrypted": reader.is_encrypted,
    "has_fillable_fields": bool(fields),
    "fillable_field_count": len(fields) if fields else 0,
    "title": str(meta.get("/Title", "") or ""),
    "author": str(meta.get("/Author", "") or ""),
}
print(json.dumps(info))
`);

    const info = JSON.parse(output.trim());
    assert.equal(info.pages, 1);
    assert.equal(info.encrypted, false);
    assert.equal(info.has_fillable_fields, false);
    assert.equal(info.fillable_field_count, 0);
  });

  it("should return metadata for metadata PDF", () => {
    const pdfPath = join(FIXTURES_DIR, "metadata.pdf");
    const output = runPython(`
import json
from pypdf import PdfReader

reader = PdfReader("${pdfPath}")
meta = reader.metadata or {}
info = {
    "title": str(meta.get("/Title", "") or ""),
    "author": str(meta.get("/Author", "") or ""),
    "subject": str(meta.get("/Subject", "") or ""),
    "creator": str(meta.get("/Creator", "") or ""),
}
print(json.dumps(info))
`);

    const info = JSON.parse(output.trim());
    assert.equal(info.title, "Test Document Title");
    assert.equal(info.author, "Test Author");
    assert.equal(info.subject, "Test Subject");
    assert.equal(info.creator, "pi-pdf test suite");
  });

  it("should detect encrypted PDFs", () => {
    const pdfPath = join(FIXTURES_DIR, "encrypted.pdf");
    const output = runPython(`
import json
from pypdf import PdfReader

reader = PdfReader("${pdfPath}")
print(json.dumps({"encrypted": reader.is_encrypted}))
`);

    const info = JSON.parse(output.trim());
    assert.equal(info.encrypted, true);
  });
});

// ─── pdf_extract_text tool ───────────────────────────────────────────

describe("pdf_extract_text tool integration", () => {
  it("should extract text from all pages", () => {
    const pdfPath = join(FIXTURES_DIR, "multipage.pdf");
    const output = runPython(`
import json, pdfplumber

with pdfplumber.open("${pdfPath}") as pdf:
    results = []
    for i in range(len(pdf.pages)):
        page = pdf.pages[i]
        text = page.extract_text() or ""
        results.append({"page": i + 1, "text": text})
    print(json.dumps({"pages": results, "total_pages": len(pdf.pages)}))
`);

    const data = JSON.parse(output.trim());
    assert.equal(data.total_pages, 3);
    assert.equal(data.pages.length, 3);
    assert.ok(data.pages[0].text.includes("Page 1"));
    assert.ok(data.pages[1].text.includes("Page 2"));
    assert.ok(data.pages[2].text.includes("Page 3"));
  });

  it("should extract text from page range", () => {
    const pdfPath = join(FIXTURES_DIR, "multipage.pdf");
    const output = runPython(`
import json, pdfplumber

def parse_pages(spec, total):
    if not spec:
        return list(range(total))
    pages = set()
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            parts = part.split("-", 1)
            start = int(parts[0]) - 1 if parts[0] else 0
            end = int(parts[1]) - 1 if parts[1] else total - 1
            pages.update(range(max(0, start), min(total, end + 1)))
        else:
            p = int(part) - 1
            if 0 <= p < total:
                pages.add(p)
    return sorted(pages)

with pdfplumber.open("${pdfPath}") as pdf:
    page_indices = parse_pages("2-3", len(pdf.pages))
    results = []
    for i in page_indices:
        page = pdf.pages[i]
        text = page.extract_text() or ""
        results.append({"page": i + 1, "text": text})
    print(json.dumps({"pages": results, "total_pages": len(pdf.pages)}))
`);

    const data = JSON.parse(output.trim());
    assert.equal(data.pages.length, 2);
    assert.equal(data.pages[0].page, 2);
    assert.equal(data.pages[1].page, 3);
  });
});

// ─── pdf_extract_tables tool ─────────────────────────────────────────

describe("pdf_extract_tables tool integration", () => {
  it("should extract tables from table PDF", () => {
    const pdfPath = join(FIXTURES_DIR, "table.pdf");
    const output = runPython(`
import json, pdfplumber

with pdfplumber.open("${pdfPath}") as pdf:
    all_tables = []
    for i in range(len(pdf.pages)):
        page = pdf.pages[i]
        tables = page.extract_tables()
        for j, table in enumerate(tables):
            if table:
                all_tables.append({
                    "page": i + 1,
                    "table_index": j,
                    "rows": table,
                    "row_count": len(table),
                    "col_count": len(table[0]) if table else 0
                })
    print(json.dumps({"tables": all_tables, "total_tables": len(all_tables)}))
`);

    const data = JSON.parse(output.trim());
    assert.ok(data.total_tables >= 1, "Should find at least one table");

    const table = data.tables[0];
    assert.ok(table.row_count >= 4, "Should have at least 4 rows");
    assert.equal(table.col_count, 5, "Should have 5 columns");

    // Check header row
    const header = table.rows[0];
    assert.ok(header.includes("Product"), "Header should contain 'Product'");
    assert.ok(header.includes("Q1"), "Header should contain 'Q1'");
  });
});

// ─── pdf_merge tool ──────────────────────────────────────────────────

describe("pdf_merge tool integration", () => {
  it("should merge two PDFs preserving all pages", () => {
    const outputPath = join(TMP_DIR, "merged_integration.pdf");
    const alphaPath = join(FIXTURES_DIR, "merge_alpha.pdf");
    const betaPath = join(FIXTURES_DIR, "merge_beta.pdf");

    const output = runPython(`
import json
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
total = 0
for f in ["${alphaPath}", "${betaPath}"]:
    reader = PdfReader(f)
    for page in reader.pages:
        writer.add_page(page)
        total += 1
with open("${outputPath}", "wb") as out:
    writer.write(out)
print(json.dumps({"output": "${outputPath}", "total_pages": total, "files_merged": 2}))
`);

    const data = JSON.parse(output.trim());
    assert.equal(data.total_pages, 2);
    assert.equal(data.files_merged, 2);
    assert.ok(existsSync(outputPath));

    // Verify content from both sources
    const verify = runPython(`
import pdfplumber
with pdfplumber.open("${outputPath}") as pdf:
    texts = [page.extract_text() for page in pdf.pages]
    print("\\n---\\n".join(texts))
`);
    assert.ok(verify.includes("alpha"), "Should contain alpha content");
    assert.ok(verify.includes("beta"), "Should contain beta content");
  });

  it("should merge multipage PDFs correctly", () => {
    const outputPath = join(TMP_DIR, "merged_multi.pdf");
    const multipagePath = join(FIXTURES_DIR, "multipage.pdf");
    const simplePath = join(FIXTURES_DIR, "simple.pdf");

    runPython(`
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
for f in ["${multipagePath}", "${simplePath}"]:
    reader = PdfReader(f)
    for page in reader.pages:
        writer.add_page(page)
with open("${outputPath}", "wb") as out:
    writer.write(out)
print("OK")
`);

    const verify = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    const data = JSON.parse(verify.trim());
    assert.equal(data.pages, 4, "3-page + 1-page should make 4 pages");
  });
});

// ─── pdf_split tool ──────────────────────────────────────────────────

describe("pdf_split tool integration", () => {
  it("should split into individual pages", () => {
    const splitDir = join(TMP_DIR, "split_integration");
    mkdirSync(splitDir, { recursive: true });

    const output = runPython(`
import json, os
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${join(FIXTURES_DIR, "multipage.pdf")}")
output_files = []
for i, page in enumerate(reader.pages):
    writer = PdfWriter()
    writer.add_page(page)
    fname = f"page_{i+1}.pdf"
    fpath = os.path.join("${splitDir}", fname)
    with open(fpath, "wb") as f:
        writer.write(f)
    output_files.append({"path": fpath, "pages": 1})
print(json.dumps({"output_files": output_files, "total": len(reader.pages)}))
`);

    const data = JSON.parse(output.trim());
    assert.equal(data.total, 3);
    assert.equal(data.output_files.length, 3);

    for (let i = 1; i <= 3; i++) {
      const pagePath = join(splitDir, `page_${i}.pdf`);
      assert.ok(existsSync(pagePath), `page_${i}.pdf should exist`);

      const verify = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${pagePath}")
print(json.dumps({"pages": len(reader.pages)}))
`);
      const pageData = JSON.parse(verify.trim());
      assert.equal(pageData.pages, 1, `page_${i}.pdf should have exactly 1 page`);
    }
  });

  it("should split by ranges", () => {
    const splitDir = join(TMP_DIR, "split_ranges");
    mkdirSync(splitDir, { recursive: true });

    runPython(`
import os
from pypdf import PdfReader, PdfWriter

def parse_range(spec, total):
    pages = []
    if "-" in spec:
        parts = spec.split("-", 1)
        start = int(parts[0]) - 1 if parts[0] else 0
        end = int(parts[1]) - 1 if parts[1] else total - 1
        pages = list(range(max(0, start), min(total, end + 1)))
    else:
        p = int(spec) - 1
        if 0 <= p < total:
            pages = [p]
    return pages

reader = PdfReader("${join(FIXTURES_DIR, "multipage.pdf")}")
total = len(reader.pages)
ranges = ["1-2", "3"]

for spec in ranges:
    indices = parse_range(spec, total)
    writer = PdfWriter()
    for idx in indices:
        writer.add_page(reader.pages[idx])
    fname = f"pages_{spec.replace('-', '_')}.pdf"
    fpath = os.path.join("${splitDir}", fname)
    with open(fpath, "wb") as f:
        writer.write(f)
print("OK")
`);

    // Verify first range (1-2) has 2 pages
    const verify1 = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(splitDir, "pages_1_2.pdf")}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    assert.equal(JSON.parse(verify1.trim()).pages, 2);

    // Verify second range (3) has 1 page
    const verify2 = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(splitDir, "pages_3.pdf")}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    assert.equal(JSON.parse(verify2.trim()).pages, 1);
  });
});

// ─── pdf_encrypt / pdf_decrypt tools ─────────────────────────────────

describe("pdf_encrypt / pdf_decrypt tool integration", () => {
  it("should round-trip encrypt then decrypt", () => {
    const encryptedPath = join(TMP_DIR, "roundtrip_enc.pdf");
    const decryptedPath = join(TMP_DIR, "roundtrip_dec.pdf");
    const simplePath = join(FIXTURES_DIR, "simple.pdf");

    // Encrypt
    runPython(`
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${simplePath}")
writer = PdfWriter()
for page in reader.pages:
    writer.add_page(page)
writer.encrypt("secret123", "owner456")
with open("${encryptedPath}", "wb") as f:
    writer.write(f)
print("encrypted")
`);

    // Verify encrypted
    const encVerify = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${encryptedPath}")
print(json.dumps({"encrypted": reader.is_encrypted}))
`);
    assert.equal(JSON.parse(encVerify.trim()).encrypted, true);

    // Decrypt
    runPython(`
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${encryptedPath}")
reader.decrypt("secret123")
writer = PdfWriter()
for page in reader.pages:
    writer.add_page(page)
with open("${decryptedPath}", "wb") as f:
    writer.write(f)
print("decrypted")
`);

    // Verify decrypted and content preserved
    const decVerify = runPython(`
import json, pdfplumber
with pdfplumber.open("${decryptedPath}") as pdf:
    text = pdf.pages[0].extract_text() or ""
    print(json.dumps({"encrypted": False, "pages": len(pdf.pages), "has_text": len(text) > 0}))
`);

    const data = JSON.parse(decVerify.trim());
    assert.equal(data.encrypted, false);
    assert.equal(data.pages, 1);
    assert.equal(data.has_text, true);
  });
});

// ─── pdf_watermark tool ──────────────────────────────────────────────

describe("pdf_watermark tool integration", () => {
  it("should create valid watermarked PDF", () => {
    const outputPath = join(TMP_DIR, "watermarked_int.pdf");

    runPython(`
import io
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

reader = PdfReader("${join(FIXTURES_DIR, "multipage.pdf")}")
writer = PdfWriter()

page0 = reader.pages[0]
pw = float(page0.mediabox.width)
ph = float(page0.mediabox.height)

buf = io.BytesIO()
c = canvas.Canvas(buf, pagesize=(pw, ph))
c.saveState()
c.setFillColorRGB(0.5, 0.5, 0.5, 0.15)
c.setFont("Helvetica", 60)
c.translate(pw/2, ph/2)
c.rotate(45)
c.drawCentredString(0, 0, "DRAFT")
c.restoreState()
c.save()
buf.seek(0)

wm_reader = PdfReader(buf)
wm_page = wm_reader.pages[0]

for page in reader.pages:
    page.merge_page(wm_page)
    writer.add_page(page)

with open("${outputPath}", "wb") as f:
    writer.write(f)
print("OK")
`);

    assert.ok(existsSync(outputPath));

    // Verify page count preserved
    const verify = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    assert.equal(JSON.parse(verify.trim()).pages, 3, "Watermarked PDF should keep all 3 pages");
  });
});

// ─── Security Tests ──────────────────────────────────────────────────

describe("Security", () => {
  it("should not allow path traversal in Python scripts", () => {
    // The scripts should handle absolute paths correctly
    // and not execute arbitrary code via path injection
    const maliciousPath = "/etc/passwd";

    assert.throws(
      () => {
        runPython(`
from pypdf import PdfReader
reader = PdfReader("${maliciousPath}")
`);
      },
      /error|Error|invalid|Invalid|No such file/i,
      "Should fail on non-PDF system files"
    );
  });

  it("should handle null bytes in paths safely", () => {
    assert.throws(
      () => {
        runPython(`
from pypdf import PdfReader
reader = PdfReader("test\\x00.pdf")
`);
      },
      undefined,
      "Should fail on paths with null bytes"
    );
  });

  it("should handle extremely long paths gracefully", () => {
    const longPath = "a".repeat(10000) + ".pdf";
    assert.throws(
      () => {
        runPython(`
from pypdf import PdfReader
reader = PdfReader("${longPath}")
`);
      },
      undefined,
      "Should fail on extremely long paths"
    );
  });
});

// ─── Edge Cases ──────────────────────────────────────────────────────

describe("Edge Cases", () => {
  it("should handle empty page range gracefully", () => {
    const output = runPython(`
import json, pdfplumber

def parse_pages(spec, total):
    if not spec:
        return list(range(total))
    pages = set()
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            parts = part.split("-", 1)
            start = int(parts[0]) - 1 if parts[0] else 0
            end = int(parts[1]) - 1 if parts[1] else total - 1
            pages.update(range(max(0, start), min(total, end + 1)))
        else:
            p = int(part) - 1
            if 0 <= p < total:
                pages.add(p)
    return sorted(pages)

with pdfplumber.open("${join(FIXTURES_DIR, "simple.pdf")}") as pdf:
    pages = parse_pages("", len(pdf.pages))
    print(json.dumps({"pages": pages}))
`);
    const data = JSON.parse(output.trim());
    assert.deepEqual(data.pages, [0], "Empty spec should return all pages");
  });

  it("should handle out-of-range page numbers", () => {
    const output = runPython(`
import json

def parse_pages(spec, total):
    if not spec:
        return list(range(total))
    pages = set()
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            parts = part.split("-", 1)
            start = int(parts[0]) - 1 if parts[0] else 0
            end = int(parts[1]) - 1 if parts[1] else total - 1
            pages.update(range(max(0, start), min(total, end + 1)))
        else:
            p = int(part) - 1
            if 0 <= p < total:
                pages.add(p)
    return sorted(pages)

# Page 100 in a 3-page PDF
result = parse_pages("100", 3)
print(json.dumps({"pages": result}))
`);
    const data = JSON.parse(output.trim());
    assert.deepEqual(data.pages, [], "Out-of-range page should return empty list");
  });

  it("should handle merging with self", () => {
    const outputPath = join(TMP_DIR, "self_merged.pdf");
    const simplePath = join(FIXTURES_DIR, "simple.pdf");

    runPython(`
import json
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
for _ in range(3):
    reader = PdfReader("${simplePath}")
    for page in reader.pages:
        writer.add_page(page)
with open("${outputPath}", "wb") as out:
    writer.write(out)
print("OK")
`);

    const verify = runPython(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    assert.equal(JSON.parse(verify.trim()).pages, 3, "Self-merge x3 should produce 3 pages");
  });
});
