/**
 * Unit tests for pi-pdf Python operations.
 * Tests the underlying Python scripts directly (no pi extension runtime needed).
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync, exec } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = resolve(__dirname, "..", "fixtures");
const SCRIPTS_DIR = resolve(__dirname, "..", "..", "skills", "pdf", "scripts");
const TMP_DIR = resolve(__dirname, "..", "tmp");

function py(script, args = []) {
  const cmd = `python3 ${script} ${args.map(a => `'${a}'`).join(" ")}`;
  return execSync(cmd, { encoding: "utf8", timeout: 30_000, cwd: SCRIPTS_DIR });
}

function pyInline(code) {
  return execSync(`python3 -c '${code.replace(/'/g, "'\\''")}'`, {
    encoding: "utf8",
    timeout: 30_000,
  });
}

// ─── Setup & Teardown ────────────────────────────────────────────────

before(() => {
  mkdirSync(TMP_DIR, { recursive: true });

  // Ensure fixtures exist
  if (!existsSync(join(FIXTURES_DIR, "simple.pdf"))) {
    execSync(`python3 ${join(FIXTURES_DIR, "create-test-pdfs.py")}`, {
      encoding: "utf8",
    });
  }
});

after(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

// ─── PDF Info / Metadata ─────────────────────────────────────────────

describe("PDF Info", () => {
  it("should read page count from simple PDF", () => {
    const output = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "simple.pdf")}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    const data = JSON.parse(output.trim());
    assert.equal(data.pages, 1);
  });

  it("should read page count from multipage PDF", () => {
    const output = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "multipage.pdf")}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    const data = JSON.parse(output.trim());
    assert.equal(data.pages, 3);
  });

  it("should read metadata from metadata PDF", () => {
    const output = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "metadata.pdf")}")
meta = reader.metadata or {}
print(json.dumps({
    "title": str(meta.get("/Title", "") or ""),
    "author": str(meta.get("/Author", "") or ""),
    "creator": str(meta.get("/Creator", "") or ""),
}))
`);
    const data = JSON.parse(output.trim());
    assert.equal(data.title, "Test Document Title");
    assert.equal(data.author, "Test Author");
    assert.equal(data.creator, "pi-pdf test suite");
  });

  it("should detect encryption", () => {
    const output = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "encrypted.pdf")}")
print(json.dumps({"encrypted": reader.is_encrypted}))
`);
    const data = JSON.parse(output.trim());
    assert.equal(data.encrypted, true);
  });

  it("should detect non-encrypted PDF", () => {
    const output = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "simple.pdf")}")
print(json.dumps({"encrypted": reader.is_encrypted}))
`);
    const data = JSON.parse(output.trim());
    assert.equal(data.encrypted, false);
  });

  it("should detect fillable fields (none in simple PDF)", () => {
    const output = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "simple.pdf")}")
fields = reader.get_fields()
print(json.dumps({"has_fields": bool(fields)}))
`);
    const data = JSON.parse(output.trim());
    assert.equal(data.has_fields, false);
  });
});

// ─── Text Extraction ─────────────────────────────────────────────────

describe("Text Extraction", () => {
  it("should extract text from simple PDF", () => {
    const output = pyInline(`
import pdfplumber
with pdfplumber.open("${join(FIXTURES_DIR, "simple.pdf")}") as pdf:
    text = pdf.pages[0].extract_text()
    print(text)
`);
    assert.ok(output.includes("Hello World"), "Should contain 'Hello World'");
    assert.ok(output.includes("test PDF"), "Should contain 'test PDF'");
  });

  it("should extract text from all pages of multipage PDF", () => {
    const output = pyInline(`
import pdfplumber
with pdfplumber.open("${join(FIXTURES_DIR, "multipage.pdf")}") as pdf:
    for i, page in enumerate(pdf.pages):
        text = page.extract_text()
        print(f"PAGE {i+1}: {text[:50]}")
`);
    assert.ok(output.includes("PAGE 1:"), "Should have page 1");
    assert.ok(output.includes("PAGE 2:"), "Should have page 2");
    assert.ok(output.includes("PAGE 3:"), "Should have page 3");
  });

  it("should extract text from specific page range", () => {
    const output = pyInline(`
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

with pdfplumber.open("${join(FIXTURES_DIR, "multipage.pdf")}") as pdf:
    indices = parse_pages("2-3", len(pdf.pages))
    print(json.dumps({"pages": indices, "count": len(indices)}))
`);
    const data = JSON.parse(output.trim());
    assert.deepEqual(data.pages, [1, 2]); // 0-indexed
    assert.equal(data.count, 2);
  });
});

// ─── Table Extraction ────────────────────────────────────────────────

describe("Table Extraction", () => {
  it("should extract tables from table PDF", () => {
    const output = pyInline(`
import json, pdfplumber
with pdfplumber.open("${join(FIXTURES_DIR, "table.pdf")}") as pdf:
    tables = pdf.pages[0].extract_tables()
    result = []
    for table in tables:
        result.append({"rows": len(table), "cols": len(table[0]) if table else 0})
    print(json.dumps({"tables": result, "count": len(tables)}))
`);
    const data = JSON.parse(output.trim());
    assert.ok(data.count >= 1, "Should find at least one table");
    assert.ok(data.tables[0].rows >= 4, "Table should have at least 4 rows (header + 3 data)");
    assert.equal(data.tables[0].cols, 5, "Table should have 5 columns");
  });
});

// ─── Merge ───────────────────────────────────────────────────────────

describe("PDF Merge", () => {
  it("should merge two PDFs", () => {
    const outputPath = join(TMP_DIR, "merged.pdf");
    pyInline(`
import json
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
total = 0
for f in ["${join(FIXTURES_DIR, "merge_alpha.pdf")}", "${join(FIXTURES_DIR, "merge_beta.pdf")}"]:
    reader = PdfReader(f)
    for page in reader.pages:
        writer.add_page(page)
        total += 1
with open("${outputPath}", "wb") as out:
    writer.write(out)
print(json.dumps({"pages": total}))
`);
    assert.ok(existsSync(outputPath), "Merged file should exist");

    // Verify merged PDF has correct page count
    const verify = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    const data = JSON.parse(verify.trim());
    assert.equal(data.pages, 2, "Merged PDF should have 2 pages");
  });
});

// ─── Split ───────────────────────────────────────────────────────────

describe("PDF Split", () => {
  it("should split multipage PDF into individual pages", () => {
    const splitDir = join(TMP_DIR, "split");
    mkdirSync(splitDir, { recursive: true });

    pyInline(`
import os
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${join(FIXTURES_DIR, "multipage.pdf")}")
for i, page in enumerate(reader.pages):
    writer = PdfWriter()
    writer.add_page(page)
    path = os.path.join("${splitDir}", f"page_{i+1}.pdf")
    with open(path, "wb") as f:
        writer.write(f)
    print(f"Created: page_{i+1}.pdf")
`);

    assert.ok(existsSync(join(splitDir, "page_1.pdf")));
    assert.ok(existsSync(join(splitDir, "page_2.pdf")));
    assert.ok(existsSync(join(splitDir, "page_3.pdf")));
  });
});

// ─── Rotation ────────────────────────────────────────────────────────

describe("PDF Rotation", () => {
  it("should rotate a page by 90 degrees", () => {
    const outputPath = join(TMP_DIR, "rotated.pdf");
    pyInline(`
import json
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${join(FIXTURES_DIR, "simple.pdf")}")
writer = PdfWriter()

page = reader.pages[0]
original_width = float(page.mediabox.width)
original_height = float(page.mediabox.height)
page.rotate(90)
writer.add_page(page)

with open("${outputPath}", "wb") as f:
    writer.write(f)
print(json.dumps({"original_width": original_width, "original_height": original_height}))
`);

    assert.ok(existsSync(outputPath), "Rotated file should exist");

    // Verify rotation was applied
    const verify = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
page = reader.pages[0]
print(json.dumps({"rotation": page.get("/Rotate", 0)}))
`);
    const data = JSON.parse(verify.trim());
    assert.equal(data.rotation, 90);
  });
});

// ─── Encryption / Decryption ─────────────────────────────────────────

describe("PDF Encryption", () => {
  it("should encrypt a PDF", () => {
    const outputPath = join(TMP_DIR, "newly_encrypted.pdf");
    pyInline(`
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${join(FIXTURES_DIR, "simple.pdf")}")
writer = PdfWriter()
for page in reader.pages:
    writer.add_page(page)
writer.encrypt("mypass", "ownerpass")
with open("${outputPath}", "wb") as f:
    writer.write(f)
print("OK")
`);

    const verify = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"encrypted": reader.is_encrypted}))
`);
    const data = JSON.parse(verify.trim());
    assert.equal(data.encrypted, true);
  });

  it("should decrypt an encrypted PDF with correct password", () => {
    const outputPath = join(TMP_DIR, "decrypted.pdf");
    pyInline(`
from pypdf import PdfReader, PdfWriter

reader = PdfReader("${join(FIXTURES_DIR, "encrypted.pdf")}")
reader.decrypt("testpass")
writer = PdfWriter()
for page in reader.pages:
    writer.add_page(page)
with open("${outputPath}", "wb") as f:
    writer.write(f)
print("OK")
`);

    const verify = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"encrypted": reader.is_encrypted, "pages": len(reader.pages)}))
`);
    const data = JSON.parse(verify.trim());
    assert.equal(data.encrypted, false);
    assert.equal(data.pages, 1);
  });

  it("should fail with wrong password", () => {
    assert.throws(() => {
      pyInline(`
from pypdf import PdfReader
reader = PdfReader("${join(FIXTURES_DIR, "encrypted.pdf")}")
reader.decrypt("wrongpass")
text = reader.pages[0].extract_text()
print(text)
`);
    });
  });
});

// ─── Watermark ───────────────────────────────────────────────────────

describe("PDF Watermark", () => {
  it("should add watermark to PDF", () => {
    const outputPath = join(TMP_DIR, "watermarked.pdf");
    pyInline(`
import io
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

reader = PdfReader("${join(FIXTURES_DIR, "simple.pdf")}")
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
c.drawCentredString(0, 0, "CONFIDENTIAL")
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

    assert.ok(existsSync(outputPath), "Watermarked file should exist");

    // Verify file is a valid PDF with same page count
    const verify = pyInline(`
import json
from pypdf import PdfReader
reader = PdfReader("${outputPath}")
print(json.dumps({"pages": len(reader.pages)}))
`);
    const data = JSON.parse(verify.trim());
    assert.equal(data.pages, 1);
  });
});

// ─── Scripts ─────────────────────────────────────────────────────────

describe("check_bounding_boxes.py", () => {
  it("should validate non-intersecting bounding boxes", () => {
    const fieldsJson = join(TMP_DIR, "valid_fields.json");
    writeFileSync(
      fieldsJson,
      JSON.stringify({
        pages: [{ page_number: 1, image_width: 1700, image_height: 2200 }],
        form_fields: [
          {
            page_number: 1,
            description: "First name",
            field_label: "First Name",
            label_bounding_box: [50, 100, 150, 120],
            entry_bounding_box: [160, 100, 400, 120],
            entry_text: { text: "John", font_size: 10 },
          },
          {
            page_number: 1,
            description: "Last name",
            field_label: "Last Name",
            label_bounding_box: [50, 130, 150, 150],
            entry_bounding_box: [160, 130, 400, 150],
            entry_text: { text: "Doe", font_size: 10 },
          },
        ],
      })
    );

    const output = py("check_bounding_boxes.py", [fieldsJson]);
    assert.ok(output.includes("SUCCESS"), "Should report success for valid boxes");
  });

  it("should detect intersecting bounding boxes", () => {
    const fieldsJson = join(TMP_DIR, "invalid_fields.json");
    writeFileSync(
      fieldsJson,
      JSON.stringify({
        pages: [{ page_number: 1, image_width: 1700, image_height: 2200 }],
        form_fields: [
          {
            page_number: 1,
            description: "First name",
            field_label: "First Name",
            label_bounding_box: [50, 100, 200, 120],
            entry_bounding_box: [100, 100, 400, 120], // overlaps with label
            entry_text: { text: "John", font_size: 10 },
          },
        ],
      })
    );

    const output = py("check_bounding_boxes.py", [fieldsJson]);
    assert.ok(output.includes("FAILURE"), "Should report failure for overlapping boxes");
  });

  it("should detect font size too large for entry box", () => {
    const fieldsJson = join(TMP_DIR, "small_box_fields.json");
    writeFileSync(
      fieldsJson,
      JSON.stringify({
        pages: [{ page_number: 1, image_width: 1700, image_height: 2200 }],
        form_fields: [
          {
            page_number: 1,
            description: "Tiny box",
            field_label: "Name",
            label_bounding_box: [50, 100, 100, 110],
            entry_bounding_box: [110, 100, 400, 105], // height=5 but font=14
            entry_text: { text: "John", font_size: 14 },
          },
        ],
      })
    );

    const output = py("check_bounding_boxes.py", [fieldsJson]);
    assert.ok(output.includes("FAILURE"), "Should fail when box is too small for font");
    assert.ok(output.includes("too short"), "Should mention height is too short");
  });
});

describe("check_fillable_fields.py", () => {
  it("should report no fillable fields for simple PDF", () => {
    const output = py("check_fillable_fields.py", [
      join(FIXTURES_DIR, "simple.pdf"),
    ]);
    assert.ok(output.includes("does not have fillable"), "Simple PDF should not have fillable fields");
  });
});

describe("convert_pdf_to_images.py", () => {
  it("should convert PDF to images", () => {
    const outDir = join(TMP_DIR, "images");
    mkdirSync(outDir, { recursive: true });

    try {
      const output = py("convert_pdf_to_images.py", [
        join(FIXTURES_DIR, "simple.pdf"),
        outDir,
      ]);
      assert.ok(output.includes("Saved page 1"), "Should save page 1");
      assert.ok(existsSync(join(outDir, "page_1.png")), "Page 1 image should exist");
    } catch (e) {
      // pdf2image requires poppler - skip if not available
      if (e.message.includes("poppler") || e.message.includes("pdftoppm")) {
        console.log("  Skipped: poppler-utils not installed");
        return;
      }
      throw e;
    }
  });
});

describe("extract_form_structure.py", () => {
  it("should extract structure from a PDF", () => {
    const outputJson = join(TMP_DIR, "structure.json");
    const output = py("extract_form_structure.py", [
      join(FIXTURES_DIR, "simple.pdf"),
      outputJson,
    ]);
    assert.ok(output.includes("pages"), "Should report pages found");
    assert.ok(existsSync(outputJson), "Output JSON should exist");

    const structure = JSON.parse(readFileSync(outputJson, "utf8"));
    assert.ok(Array.isArray(structure.pages), "Should have pages array");
    assert.ok(Array.isArray(structure.labels), "Should have labels array");
    assert.equal(structure.pages.length, 1, "Simple PDF should have 1 page");
  });
});

// ─── Page Range Parsing ──────────────────────────────────────────────

describe("Page Range Parsing", () => {
  it("should parse various range formats", () => {
    const output = pyInline(`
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

total = 10
tests = {
    "": list(range(10)),
    "1": [0],
    "1,3,5": [0, 2, 4],
    "1-3": [0, 1, 2],
    "2-5": [1, 2, 3, 4],
    "8-": [7, 8, 9],
    "1,3-5,8": [0, 2, 3, 4, 7],
}

results = {}
for spec, expected in tests.items():
    actual = parse_pages(spec, total)
    results[spec] = {"expected": expected, "actual": actual, "pass": actual == expected}

print(json.dumps(results))
`);
    const results = JSON.parse(output.trim());
    for (const [spec, result] of Object.entries(results)) {
      assert.ok(result.pass, `Range "${spec}": expected ${JSON.stringify(result.expected)}, got ${JSON.stringify(result.actual)}`);
    }
  });
});

// ─── Error Handling ──────────────────────────────────────────────────

describe("Error Handling", () => {
  it("should handle non-existent PDF gracefully", () => {
    assert.throws(() => {
      pyInline(`
from pypdf import PdfReader
reader = PdfReader("/nonexistent/path/file.pdf")
`);
    });
  });

  it("should handle corrupt data gracefully", () => {
    const fakePdf = join(TMP_DIR, "fake.pdf");
    writeFileSync(fakePdf, "This is not a PDF file at all");

    assert.throws(() => {
      pyInline(`
from pypdf import PdfReader
reader = PdfReader("${fakePdf}")
`);
    });
  });
});
