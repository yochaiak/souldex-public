"""Small independently authored PDF text-layer fixtures; no renderer dependency."""


def make_pdf(pages):
    """Create a conventional xref PDF with explicit Unicode glyph mapping.

    Latin text is stored as hexadecimal WinAnsi glyph strings. The five
    Hebrew letters used in the fixtures have an explicit ToUnicode map; the
    glyph order is the visual right-to-left order found in PDF content streams.
    """
    chars = {char: i + 0x80 for i, char in enumerate("תקציב")}
    mapping = (b"/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
               b"/CIDSystemInfo << /Registry (Fixture) /Ordering (Unicode) /Supplement 0 >> def\n"
               b"/CMapName /FixtureHebrew def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n5 beginbfchar\n" +
               b"".join(f"<{value:02X}> <{ord(char):04X}>\n".encode() for char, value in chars.items()) +
               b"endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n")

    def stream(data):
        return f"<< /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream"

    kids = " ".join(f"{6 + index*2} 0 R" for index in range(len(pages)))
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
               f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode(),
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
               stream(mapping),
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 4 0 R >>"]
    for index, lines in enumerate(pages):
        content = []
        for line_index, line in enumerate(lines):
            if any(char in chars for char in line):
                glyphs = bytes(chars.get(char, ord(char)) for char in reversed(line))
                font = "F2"
            else:
                glyphs = line.encode("latin-1")
                font = "F1"
            content.append(f"BT /{font} 12 Tf 40 {750-18*line_index} Td <{glyphs.hex()}> Tj ET\n".encode())
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 5 0 R >> >> /Contents {7+index*2} 0 R >>".encode())
        objects.append(stream(b"".join(content)))
    raw = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for number, body in enumerate(objects, 1):
        offsets.append(len(raw))
        raw.extend(f"{number} 0 obj\n".encode()+body+b"\nendobj\n")
    cross_reference = len(raw)
    raw.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]: raw.extend(f"{offset:010d} 00000 n \n".encode())
    raw.extend(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{cross_reference}\n%%EOF\n".encode())
    return bytes(raw)
