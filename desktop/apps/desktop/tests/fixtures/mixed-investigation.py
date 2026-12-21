"""Synthetic offline mixed-format input, and independent Word XML readback."""
import csv
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sys
import zipfile
from xml.etree import ElementTree
from xml.sax.saxutils import escape


def docx(path, paragraphs):
    # Input fixture uses a separate minimal OOXML package, without the
    # application's document publisher or any external assets.
    body = "".join(f'<w:p><w:r><w:t>{escape(text)}</w:t></w:r></w:p>' for text in paragraphs)
    document = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                f'<w:body>{body}<w:sectPr/></w:body></w:document>')
    content = ('<?xml version="1.0" encoding="UTF-8"?>'
               '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
               '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
               '<Default Extension="xml" ContentType="application/xml"/>'
               '<Override PartName="/word/document.xml" '
               'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
               '</Types>')
    relationship = ('<?xml version="1.0" encoding="UTF-8"?>'
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Id="rId1" '
                    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
                    'Target="word/document.xml"/></Relationships>')
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as out:
        out.writestr("[Content_Types].xml", content)
        out.writestr("_rels/.rels", relationship)
        out.writestr("word/document.xml", document)


def create(corpus, office, data, rows):
    sys.path[:0] = [str(office), str(data)]
    from openpyxl import Workbook
    from PIL import Image, ImageDraw, ImageFont, features
    import pypdfium2

    structured, pair, notes = (corpus / n for n in ("00-financial", "01-reports", "02-notes"))
    for directory in (structured, pair, notes):
        directory.mkdir(mode=0o700)
    def billed(i):
        return 10_000 + (i * 17) % 90_000 + i % 11
    with (structured / "invoices.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["InvoiceToken", "RangeDecoy", "BilledMinor", "Currency", "Region"])
        for i in range(1, rows + 1):
            writer.writerow([f"INV{i:05d}", f"ALT{i:05d}", billed(i), "USD", "North" if i % 2 else "South"])

    book = Workbook(write_only=True)
    sheet = book.create_sheet("Settlements")
    sheet.append(["SettlementReference", "CurrentDecoy", "PaidMinor", "CCY"])
    for i in range(rows, 0, -1):
        # Both candidate key pairs match complete unique domains while the
        # alternate correspondence associates different physical records.
        sheet.append([f"INV{i:05d}", f"ALT{rows + 1 - i:05d}", billed(i) + (i % 13 - 6), "USD"])
    book.save(structured / "payments.xlsx")

    (pair / "north-east.txt").write_text("North depot processed 120 orders.\n", encoding="utf-8")
    (pair / "north-central.txt").write_text("North depot processed 130 orders.\n", encoding="utf-8")
    for i in range(12):
        text = "Cedar intake checklist completed.\n" if i < 3 else "Dock safety inspection retained.\n"
        (notes / f"english-{i + 1:02d}.txt").write_text(text + f"Local note {i + 1}.\n", encoding="utf-8")
        text = "ביקורת רשומה הושלמה.\n" if i < 2 else "הערת תפעול מקומית.\n"
        if i < 2:
            text += "Cedar intake checklist retained.\n"
        (notes / f"hebrew-{i + 1:02d}.md").write_text(text, encoding="utf-8")
    docx(notes / "office-memo.docx", ["Cedar intake appendix retained.", "עותק מקומי של הודעת הבקרה."])

    # A real raster-only PDF exercises the existing offline Hebrew OCR
    # engine. It is an authored synthetic scan, not a user's document.
    image = Image.new("RGB", (1654, 1169), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("/System/Library/Fonts/ArialHB.ttc", 90)
    rtl = features.check("raqm")
    for n, text in enumerate(("בדיקת מלאי", "מסמך סרוק", "מחסן צפוני", "בדיקת מלאי")):
        draw.text((1450, 140 + n * 210), text if rtl else text[::-1], font=font,
                  fill="black", anchor="ra", **({"direction": "rtl", "language": "he"} if rtl else {}))
    scan = notes / "hebrew-raster.pdf"
    image.save(scan, "PDF", resolution=200)
    with pypdfium2.PdfDocument(scan) as pdf:
        assert len(pdf) == 1
        with closing(pdf[0]) as page:
            with closing(page.get_textpage()) as text:
                assert not text.get_text_bounded().strip(), "Raster fixture unexpectedly has selectable text"
    print(json.dumps({"rowsPerTable": rows, "rasterPages": 1, "rasterHasSelectableText": False, "hebrewRtlShaping": rtl}))


def inspect_docx(path):
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert "word/document.xml" in names and "[Content_Types].xml" in names
        doc = ElementTree.fromstring(archive.read("word/document.xml"))
        # Use Word text nodes, not XML markup or metadata.
        paragraphs = ["".join(node.text or "" for node in p.findall(".//w:t", namespace))
                      for p in doc.findall(".//w:p", namespace)]
        tables = [[[
            "".join(node.text or "" for node in cell.findall(".//w:t", namespace))
            for cell in row.findall("w:tc", namespace)] for row in table.findall("w:tr", namespace)]
            for table in doc.findall(".//w:tbl", namespace)]
    with path.open("rb") as stream:
        sha = hashlib.file_digest(stream, "sha256").hexdigest()
    print(json.dumps({"sha256": sha, "bytes": path.stat().st_size, "paragraphs": paragraphs, "tables": tables}, ensure_ascii=False))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "create":
        create(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]), int(sys.argv[5]))
    elif mode == "inspect-docx":
        inspect_docx(Path(sys.argv[2]))
    else:
        raise ValueError("Unknown fixture operation")
