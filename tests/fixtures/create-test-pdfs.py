"""
Create test PDF fixtures for the pi-pdf test suite.
Run this script to regenerate fixtures:
    python3 tests/fixtures/create-test-pdfs.py
"""

import os
import json
from pypdf import PdfWriter, PdfReader
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import letter
from reportlab.lib import colors
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph
from reportlab.lib.styles import getSampleStyleSheet


FIXTURES_DIR = os.path.dirname(os.path.abspath(__file__))


def create_simple_pdf():
    """Create a simple 1-page PDF with text."""
    path = os.path.join(FIXTURES_DIR, "simple.pdf")
    c = canvas.Canvas(path, pagesize=letter)
    width, height = letter
    c.drawString(100, height - 100, "Hello World")
    c.drawString(100, height - 120, "This is a test PDF created for pi-pdf testing.")
    c.drawString(100, height - 140, "Page 1 of 1")
    c.save()
    print(f"Created: {path}")


def create_multipage_pdf():
    """Create a 3-page PDF."""
    path = os.path.join(FIXTURES_DIR, "multipage.pdf")
    c = canvas.Canvas(path, pagesize=letter)
    width, height = letter

    for page_num in range(1, 4):
        c.drawString(100, height - 100, f"Page {page_num} of 3")
        c.drawString(100, height - 120, f"Content for page {page_num}")
        c.drawString(100, height - 140, "Lorem ipsum dolor sit amet, consectetur adipiscing elit.")
        if page_num < 3:
            c.showPage()
    c.save()
    print(f"Created: {path}")


def create_table_pdf():
    """Create a PDF with a table."""
    path = os.path.join(FIXTURES_DIR, "table.pdf")
    doc = SimpleDocTemplate(path, pagesize=letter)
    styles = getSampleStyleSheet()
    elements = []

    elements.append(Paragraph("Sales Report", styles["Title"]))

    data = [
        ["Product", "Q1", "Q2", "Q3", "Q4"],
        ["Widgets", "120", "135", "142", "158"],
        ["Gadgets", "85", "92", "98", "105"],
        ["Gizmos", "200", "210", "225", "240"],
    ]

    table = Table(data)
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.grey),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.whitesmoke),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("GRID", (0, 0), (-1, -1), 1, colors.black),
            ]
        )
    )
    elements.append(table)
    doc.build(elements)
    print(f"Created: {path}")


def create_encrypted_pdf():
    """Create a password-protected PDF."""
    # First create a simple PDF
    simple_path = os.path.join(FIXTURES_DIR, "simple.pdf")
    if not os.path.exists(simple_path):
        create_simple_pdf()

    path = os.path.join(FIXTURES_DIR, "encrypted.pdf")
    reader = PdfReader(simple_path)
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt("testpass", "ownerpass")
    with open(path, "wb") as f:
        writer.write(f)
    print(f"Created: {path} (password: testpass)")


def create_metadata_pdf():
    """Create a PDF with metadata."""
    path = os.path.join(FIXTURES_DIR, "metadata.pdf")
    c = canvas.Canvas(path, pagesize=letter)
    c.setTitle("Test Document Title")
    c.setAuthor("Test Author")
    c.setSubject("Test Subject")
    c.setCreator("pi-pdf test suite")
    width, height = letter
    c.drawString(100, height - 100, "Document with metadata")
    c.save()
    print(f"Created: {path}")


def create_merge_source_pdfs():
    """Create two small PDFs for merge testing."""
    for i, label in enumerate(["alpha", "beta"], 1):
        path = os.path.join(FIXTURES_DIR, f"merge_{label}.pdf")
        c = canvas.Canvas(path, pagesize=letter)
        width, height = letter
        c.drawString(100, height - 100, f"Merge source: {label}")
        c.drawString(100, height - 120, f"File {i} of 2")
        c.save()
        print(f"Created: {path}")


if __name__ == "__main__":
    create_simple_pdf()
    create_multipage_pdf()
    create_table_pdf()
    create_metadata_pdf()
    create_merge_source_pdfs()
    create_encrypted_pdf()
    print("\nAll test fixtures created.")
