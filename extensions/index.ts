import { getAgentDir, type ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { StringEnum } from "@mariozechner/pi-ai";
import { resolve, dirname, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { DEFAULT_PYTHON, getConfigPath, readPython, savePython } from "../scripts/python-config.js";
import { fileURLToPath } from "node:url";

// Resolve the package root for script paths
const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(__dirname, "..");
const SCRIPTS_DIR = resolve(PACKAGE_ROOT, "skills", "pdf", "scripts");
export default function (pi: ExtensionAPI) {
  const configPath = getConfigPath(getAgentDir());
  let python = readPython(configPath);

  pi.registerCommand("pdf-python", {
    description: "Choose the Python interpreter for PDF tools",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      const choice = await ctx.ui.select(`PDF Python (current: ${python})`, [
        "Use python3 from PATH",
        "Enter interpreter path",
      ]);
      if (!choice) return;

      let selected = DEFAULT_PYTHON;
      if (choice === "Enter interpreter path") {
        const input = await ctx.ui.input("Absolute path to Python executable:", python === DEFAULT_PYTHON ? "" : python);
        if (input === undefined) return;
        selected = input.trim().replace(/^~(?=\/)/, homedir());
        if (!isAbsolute(selected)) {
          ctx.ui.notify("Enter an absolute path to the Python executable", "error");
          return;
        }
      }

      try {
        if (selected !== DEFAULT_PYTHON) {
          const result = await pi.exec(selected, ["-c", "import sys, pypdf, pdfplumber; assert sys.version_info >= (3, 9)"], {
            timeout: 30_000,
          });
          if (result.code !== 0) {
            ctx.ui.notify(`Python is missing required PDF libraries or is too old: ${result.stderr || result.stdout}`, "error");
            return;
          }
        }
        savePython(selected, configPath);
        python = selected;
        ctx.ui.notify(`PDF tools now use ${python}`, "info");
      } catch (error) {
        ctx.ui.notify(`Cannot use Python: ${String(error)}`, "error");
      }
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_info — Quick metadata and page count for a PDF
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_info",
    label: "PDF Info",
    description:
      "Get metadata and page count for a PDF file. Returns title, author, subject, creator, producer, page count, encryption status, and whether the PDF has fillable form fields.",
    promptSnippet: "Get PDF metadata, page count, encryption and form-field status",
    promptGuidelines: [
      "Use pdf_info as a first step when working with PDFs to understand what you're dealing with.",
      "Check the has_fillable_fields flag before deciding how to fill a PDF form.",
    ],
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));

      const script = `
import json, sys
from pypdf import PdfReader

try:
    reader = PdfReader(${JSON.stringify(pdfPath)})
    meta = reader.metadata or {}
    fields = reader.get_fields()
    info = {
        "path": ${JSON.stringify(pdfPath)},
        "pages": len(reader.pages),
        "encrypted": reader.is_encrypted,
        "has_fillable_fields": bool(fields),
        "fillable_field_count": len(fields) if fields else 0,
        "title": str(meta.get("/Title", "") or ""),
        "author": str(meta.get("/Author", "") or ""),
        "subject": str(meta.get("/Subject", "") or ""),
        "creator": str(meta.get("/Creator", "") or ""),
        "producer": str(meta.get("/Producer", "") or ""),
    }
    print(json.dumps(info))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 30_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to read PDF info: ${result.stderr || result.stdout}`
        );
      }

      const info = JSON.parse(result.stdout.trim());
      return {
        content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
        details: info,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_extract_text — Extract text from PDF pages
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_extract_text",
    label: "PDF Extract Text",
    description:
      "Extract text content from a PDF file. Can extract from all pages or specific page ranges. Uses pdfplumber for high-quality extraction with layout preservation.",
    promptSnippet: "Extract text from PDF pages with layout preservation",
    promptGuidelines: [
      "Use pdf_extract_text for reading PDF content. Specify page ranges to avoid extracting huge documents entirely.",
      "For table extraction, use pdf_extract_tables instead.",
    ],
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      pages: Type.Optional(
        Type.String({
          description:
            'Page range to extract, e.g. "1-5", "1,3,5", "2-" (from page 2 to end). Omit for all pages.',
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const pages = params.pages || "";

      const script = `
import json, sys
import pdfplumber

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

try:
    with pdfplumber.open(${JSON.stringify(pdfPath)}) as pdf:
        page_indices = parse_pages(${JSON.stringify(pages)}, len(pdf.pages))
        results = []
        for i in page_indices:
            page = pdf.pages[i]
            text = page.extract_text() or ""
            results.append({"page": i + 1, "text": text})
        print(json.dumps({"pages": results, "total_pages": len(pdf.pages)}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 60_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to extract text: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      let output = `Total pages: ${data.total_pages}\n`;
      for (const page of data.pages) {
        output += `\n--- Page ${page.page} ---\n${page.text}\n`;
      }

      return {
        content: [{ type: "text", text: output }],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_extract_tables — Extract tables from PDF
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_extract_tables",
    label: "PDF Extract Tables",
    description:
      "Extract tables from a PDF file. Returns structured table data from specified pages using pdfplumber. Outputs tables as arrays of rows.",
    promptSnippet: "Extract structured table data from PDF pages",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      pages: Type.Optional(
        Type.String({
          description:
            'Page range, e.g. "1-5", "1,3,5". Omit for all pages.',
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const pages = params.pages || "";

      const script = `
import json, sys
import pdfplumber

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

try:
    with pdfplumber.open(${JSON.stringify(pdfPath)}) as pdf:
        page_indices = parse_pages(${JSON.stringify(pages)}, len(pdf.pages))
        all_tables = []
        for i in page_indices:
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
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 60_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to extract tables: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      let output = `Found ${data.total_tables} table(s)\n`;
      for (const table of data.tables) {
        output += `\n--- Page ${table.page}, Table ${table.table_index + 1} (${table.row_count} rows × ${table.col_count} cols) ---\n`;
        for (const row of table.rows) {
          output += row.map((c: string | null) => c ?? "").join(" | ") + "\n";
        }
      }

      return {
        content: [{ type: "text", text: output }],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_merge — Merge multiple PDFs into one
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_merge",
    label: "PDF Merge",
    description:
      "Merge multiple PDF files into a single PDF. Files are combined in the order specified.",
    promptSnippet: "Merge multiple PDF files into one document",
    parameters: Type.Object({
      paths: Type.Array(Type.String(), {
        description: "Array of PDF file paths to merge, in order",
        minItems: 2,
      }),
      output: Type.String({ description: "Output file path for merged PDF" }),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const inputPaths = params.paths.map((p) =>
        resolve(ctx.cwd, p.replace(/^@/, ""))
      );
      const outputPath = resolve(ctx.cwd, params.output.replace(/^@/, ""));

      const script = `
import json, sys
from pypdf import PdfWriter, PdfReader

try:
    writer = PdfWriter()
    total_pages = 0
    for pdf_file in ${JSON.stringify(inputPaths)}:
        reader = PdfReader(pdf_file)
        for page in reader.pages:
            writer.add_page(page)
            total_pages += 1
    with open(${JSON.stringify(outputPath)}, "wb") as output:
        writer.write(output)
    print(json.dumps({"output": ${JSON.stringify(outputPath)}, "total_pages": total_pages, "files_merged": ${inputPaths.length}}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 120_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to merge PDFs: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      return {
        content: [
          {
            type: "text",
            text: `Merged ${data.files_merged} files (${data.total_pages} pages) into ${data.output}`,
          },
        ],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_split — Split a PDF into individual pages or ranges
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_split",
    label: "PDF Split",
    description:
      "Split a PDF into separate files. Can split into individual pages or page ranges.",
    promptSnippet: "Split a PDF into separate page files or ranges",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file to split" }),
      output_dir: Type.String({
        description: "Directory to write split files into",
      }),
      ranges: Type.Optional(
        Type.Array(Type.String(), {
          description:
            'Page ranges to extract, e.g. ["1-3", "4-6", "7"]. Omit to split into individual pages.',
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputDir = resolve(ctx.cwd, params.output_dir.replace(/^@/, ""));
      const ranges = params.ranges || null;

      const script = `
import json, sys, os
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

try:
    os.makedirs(${JSON.stringify(outputDir)}, exist_ok=True)
    reader = PdfReader(${JSON.stringify(pdfPath)})
    total = len(reader.pages)
    output_files = []
    ranges = ${JSON.stringify(ranges)}

    if ranges:
        for i, spec in enumerate(ranges):
            page_indices = parse_range(spec, total)
            if page_indices:
                writer = PdfWriter()
                for idx in page_indices:
                    writer.add_page(reader.pages[idx])
                fname = f"pages_{spec.replace('-', '_')}.pdf"
                fpath = os.path.join(${JSON.stringify(outputDir)}, fname)
                with open(fpath, "wb") as f:
                    writer.write(f)
                output_files.append({"path": fpath, "pages": len(page_indices), "range": spec})
    else:
        for i, page in enumerate(reader.pages):
            writer = PdfWriter()
            writer.add_page(page)
            fname = f"page_{i+1}.pdf"
            fpath = os.path.join(${JSON.stringify(outputDir)}, fname)
            with open(fpath, "wb") as f:
                writer.write(f)
            output_files.append({"path": fpath, "pages": 1, "range": str(i+1)})

    print(json.dumps({"output_files": output_files, "total_source_pages": total}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 120_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to split PDF: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      let output = `Split ${data.total_source_pages}-page PDF into ${data.output_files.length} file(s):\n`;
      for (const f of data.output_files) {
        output += `  ${f.path} (${f.pages} page(s), range: ${f.range})\n`;
      }

      return {
        content: [{ type: "text", text: output }],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_rotate — Rotate pages in a PDF
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_rotate",
    label: "PDF Rotate",
    description:
      "Rotate pages in a PDF by 90, 180, or 270 degrees clockwise. Can rotate all pages or specific pages.",
    promptSnippet: "Rotate PDF pages by 90/180/270 degrees",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      output: Type.String({ description: "Output file path" }),
      degrees: StringEnum(["90", "180", "270"] as const, {
        description: "Rotation degrees clockwise",
      }),
      pages: Type.Optional(
        Type.String({
          description:
            'Page range to rotate, e.g. "1,3,5" or "1-3". Omit to rotate all.',
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputPath = resolve(ctx.cwd, params.output.replace(/^@/, ""));
      const degrees = parseInt(params.degrees, 10);
      const pages = params.pages || "";

      const script = `
import json, sys
from pypdf import PdfReader, PdfWriter

def parse_pages(spec, total):
    if not spec:
        return set(range(total))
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
    return pages

try:
    reader = PdfReader(${JSON.stringify(pdfPath)})
    writer = PdfWriter()
    rotate_indices = parse_pages(${JSON.stringify(pages)}, len(reader.pages))
    rotated_count = 0

    for i, page in enumerate(reader.pages):
        if i in rotate_indices:
            page.rotate(${degrees})
            rotated_count += 1
        writer.add_page(page)

    with open(${JSON.stringify(outputPath)}, "wb") as f:
        writer.write(f)
    print(json.dumps({"output": ${JSON.stringify(outputPath)}, "rotated_pages": rotated_count, "total_pages": len(reader.pages), "degrees": ${degrees}}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 60_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to rotate PDF: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      return {
        content: [
          {
            type: "text",
            text: `Rotated ${data.rotated_pages} of ${data.total_pages} pages by ${data.degrees}° → ${data.output}`,
          },
        ],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_encrypt — Add password protection to a PDF
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_encrypt",
    label: "PDF Encrypt",
    description:
      "Add password protection to a PDF file. Sets both user password (to open) and owner password (for full access).",
    promptSnippet: "Password-protect a PDF file",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      output: Type.String({ description: "Output file path" }),
      user_password: Type.String({
        description: "Password required to open the PDF",
      }),
      owner_password: Type.Optional(
        Type.String({
          description:
            "Owner password for full access. Defaults to user_password if not provided.",
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputPath = resolve(ctx.cwd, params.output.replace(/^@/, ""));
      const userPass = params.user_password;
      const ownerPass = params.owner_password || userPass;

      const script = `
import json, sys
from pypdf import PdfReader, PdfWriter

try:
    reader = PdfReader(${JSON.stringify(pdfPath)})
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt(${JSON.stringify(userPass)}, ${JSON.stringify(ownerPass)})
    with open(${JSON.stringify(outputPath)}, "wb") as f:
        writer.write(f)
    print(json.dumps({"output": ${JSON.stringify(outputPath)}, "pages": len(reader.pages), "encrypted": True}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 60_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to encrypt PDF: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      return {
        content: [
          {
            type: "text",
            text: `Encrypted ${data.pages}-page PDF → ${data.output}`,
          },
        ],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_decrypt — Remove password from a PDF
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_decrypt",
    label: "PDF Decrypt",
    description:
      "Remove password protection from an encrypted PDF. Requires the correct password.",
    promptSnippet: "Remove password protection from a PDF",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the encrypted PDF file" }),
      output: Type.String({ description: "Output file path" }),
      password: Type.String({ description: "Password to decrypt the PDF" }),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputPath = resolve(ctx.cwd, params.output.replace(/^@/, ""));

      const script = `
import json, sys
from pypdf import PdfReader, PdfWriter

try:
    reader = PdfReader(${JSON.stringify(pdfPath)})
    if reader.is_encrypted:
        reader.decrypt(${JSON.stringify(params.password)})
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    with open(${JSON.stringify(outputPath)}, "wb") as f:
        writer.write(f)
    print(json.dumps({"output": ${JSON.stringify(outputPath)}, "pages": len(reader.pages), "decrypted": True}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 60_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to decrypt PDF: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      return {
        content: [
          {
            type: "text",
            text: `Decrypted ${data.pages}-page PDF → ${data.output}`,
          },
        ],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_watermark — Add watermark to PDF pages
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_watermark",
    label: "PDF Watermark",
    description:
      "Add a text watermark to all pages of a PDF. Creates a semi-transparent diagonal watermark overlay.",
    promptSnippet: "Add a text watermark overlay to PDF pages",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      output: Type.String({ description: "Output file path" }),
      text: Type.String({ description: "Watermark text" }),
      font_size: Type.Optional(
        Type.Number({
          description: "Font size for watermark text. Default: 60",
          default: 60,
        })
      ),
      opacity: Type.Optional(
        Type.Number({
          description: "Opacity from 0.0 to 1.0. Default: 0.15",
          default: 0.15,
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputPath = resolve(ctx.cwd, params.output.replace(/^@/, ""));
      const fontSize = params.font_size ?? 60;
      const opacity = params.opacity ?? 0.15;

      const script = `
import json, sys, io, math
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import letter

try:
    reader = PdfReader(${JSON.stringify(pdfPath)})
    writer = PdfWriter()

    # Create watermark PDF in memory
    page0 = reader.pages[0]
    page_width = float(page0.mediabox.width)
    page_height = float(page0.mediabox.height)

    watermark_buffer = io.BytesIO()
    c = canvas.Canvas(watermark_buffer, pagesize=(page_width, page_height))
    c.saveState()
    c.setFillColorRGB(0.5, 0.5, 0.5, ${opacity})
    c.setFont("Helvetica", ${fontSize})
    c.translate(page_width / 2, page_height / 2)
    c.rotate(45)
    c.drawCentredString(0, 0, ${JSON.stringify(params.text)})
    c.restoreState()
    c.save()
    watermark_buffer.seek(0)

    watermark_reader = PdfReader(watermark_buffer)
    watermark_page = watermark_reader.pages[0]

    for page in reader.pages:
        page.merge_page(watermark_page)
        writer.add_page(page)

    with open(${JSON.stringify(outputPath)}, "wb") as f:
        writer.write(f)
    print(json.dumps({"output": ${JSON.stringify(outputPath)}, "pages": len(reader.pages), "watermark_text": ${JSON.stringify(params.text)}}))
except Exception as e:
    print(json.dumps({"error": str(e)}), file=sys.stderr)
    sys.exit(1)
`;

      const result = await pi.exec(python, ["-c", script], {
        signal,
        timeout: 120_000,
      });

      if (result.code !== 0) {
        throw new Error(
          `Failed to add watermark: ${result.stderr || result.stdout}`
        );
      }

      const data = JSON.parse(result.stdout.trim());
      return {
        content: [
          {
            type: "text",
            text: `Added watermark "${data.watermark_text}" to ${data.pages} pages → ${data.output}`,
          },
        ],
        details: data,
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_to_images — Convert PDF pages to images
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_to_images",
    label: "PDF to Images",
    description:
      "Convert PDF pages to PNG images. Useful for visual analysis, OCR preprocessing, or form inspection.",
    promptSnippet: "Convert PDF pages to PNG images for visual analysis",
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      output_dir: Type.String({
        description: "Directory to save images into",
      }),
      dpi: Type.Optional(
        Type.Number({ description: "Resolution in DPI. Default: 200" })
      ),
      pages: Type.Optional(
        Type.String({
          description: 'Page range, e.g. "1-3". Omit for all pages.',
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputDir = resolve(ctx.cwd, params.output_dir.replace(/^@/, ""));
      const dpi = params.dpi ?? 200;
      const pages = params.pages || "";

      const result = await pi.exec(
        python,
        [
          resolve(SCRIPTS_DIR, "convert_pdf_to_images.py"),
          pdfPath,
          outputDir,
        ],
        { signal, timeout: 120_000 }
      );

      if (result.code !== 0) {
        throw new Error(
          `Failed to convert PDF to images: ${result.stderr || result.stdout}`
        );
      }

      return {
        content: [{ type: "text", text: result.stdout.trim() }],
        details: { output_dir: outputDir, dpi },
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_form_fields — Check and extract form field info
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_form_fields",
    label: "PDF Form Fields",
    description:
      "Analyze a PDF form and extract all fillable field information. Returns field IDs, types (text, checkbox, radio, choice), page locations, and valid values for each field. Essential first step before filling a PDF form.",
    promptSnippet:
      "Extract fillable form field IDs, types, and valid values from a PDF",
    promptGuidelines: [
      "Always use pdf_form_fields before attempting to fill a PDF form.",
      "Use the field IDs returned by this tool in pdf_fill_form.",
    ],
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      output_json: Type.Optional(
        Type.String({
          description:
            "Path to save field info JSON. Default: <input>_fields.json",
        })
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputJson =
        params.output_json
          ? resolve(ctx.cwd, params.output_json.replace(/^@/, ""))
          : pdfPath.replace(/\.pdf$/i, "_fields.json");

      const result = await pi.exec(
        python,
        [
          resolve(SCRIPTS_DIR, "extract_form_field_info.py"),
          pdfPath,
          outputJson,
        ],
        { signal, timeout: 60_000 }
      );

      if (result.code !== 0) {
        throw new Error(
          `Failed to extract form fields: ${result.stderr || result.stdout}`
        );
      }

      // Read the generated JSON to include in response
      const readResult = await pi.exec("cat", [outputJson], { signal });
      const fields = JSON.parse(readResult.stdout.trim());

      let output = `${result.stdout.trim()}\n\nField details:\n`;
      for (const field of fields) {
        output += `\n- ${field.field_id} (${field.type}, page ${field.page})`;
        if (field.type === "checkbox") {
          output += ` checked="${field.checked_value}" unchecked="${field.unchecked_value}"`;
        }
        if (field.type === "radio_group" && field.radio_options) {
          output += ` options: ${field.radio_options.map((o: any) => o.value).join(", ")}`;
        }
        if (field.type === "choice" && field.choice_options) {
          output += ` options: ${field.choice_options.map((o: any) => `${o.value}="${o.text}"`).join(", ")}`;
        }
      }

      return {
        content: [{ type: "text", text: output }],
        details: { fields, output_json: outputJson },
      };
    },
  });

  // -------------------------------------------------------------------
  // Tool: pdf_fill_form — Fill in a PDF form
  // -------------------------------------------------------------------
  pi.registerTool({
    name: "pdf_fill_form",
    label: "PDF Fill Form",
    description:
      "Fill in a PDF form with specified values. For PDFs with fillable fields, provide field IDs and values. Run pdf_form_fields first to discover available fields.",
    promptSnippet:
      "Fill PDF form fields with values (use pdf_form_fields first to discover fields)",
    promptGuidelines: [
      "Always run pdf_form_fields first to discover field IDs and valid values.",
      "For checkboxes, use the checked_value/unchecked_value from pdf_form_fields.",
      "For radio groups, use one of the radio_options values.",
    ],
    parameters: Type.Object({
      path: Type.String({ description: "Path to the PDF file" }),
      output: Type.String({ description: "Output file path for filled PDF" }),
      fields: Type.Array(
        Type.Object({
          field_id: Type.String({ description: "Field ID from pdf_form_fields" }),
          value: Type.String({ description: "Value to set" }),
          page: Type.Number({ description: "Page number (1-based)" }),
          description: Type.Optional(
            Type.String({ description: "Human-readable description of field" })
          ),
        }),
        { description: "Array of field values to fill" }
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const pdfPath = resolve(ctx.cwd, params.path.replace(/^@/, ""));
      const outputPath = resolve(ctx.cwd, params.output.replace(/^@/, ""));

      // Write field values to a temp JSON file
      const tmpJson = resolve(ctx.cwd, `.pi-pdf-fill-${Date.now()}.json`);

      const writeScript = `
import json
fields = ${JSON.stringify(params.fields)}
with open(${JSON.stringify(tmpJson)}, "w") as f:
    json.dump(fields, f, indent=2)
print("OK")
`;

      await pi.exec(python, ["-c", writeScript], {
        signal,
        timeout: 10_000,
      });

      try {
        const result = await pi.exec(
          python,
          [
            resolve(SCRIPTS_DIR, "fill_fillable_fields.py"),
            pdfPath,
            tmpJson,
            outputPath,
          ],
          {
            signal,
            timeout: 60_000,
            cwd: SCRIPTS_DIR,
          }
        );

        if (result.code !== 0) {
          throw new Error(
            `Failed to fill form: ${result.stderr || result.stdout}`
          );
        }

        return {
          content: [
            {
              type: "text",
              text: `Filled ${params.fields.length} form field(s) → ${outputPath}\n${result.stdout.trim()}`,
            },
          ],
          details: {
            output: outputPath,
            fields_filled: params.fields.length,
          },
        };
      } finally {
        // Clean up temp file
        await pi.exec("rm", ["-f", tmpJson], { timeout: 5_000 });
      }
    },
  });
}
