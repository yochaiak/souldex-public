"""Render the same typed blocks as the local document editor. No macros or remote relationships."""
import io
import json
import math
import re
import sys
from zipfile import ZipFile

sys.path.append(sys.argv[1])

INK, GREEN, MINT, PAPER, GREY = "183B36", "106B5B", "AEE6C9", "F6F8F4", "516861"


def rtl(text):
    return bool(re.match(r"^[^a-zA-Z\u0590-\u08ff]*[\u0590-\u08ff]", text))


def numeric(raw):
    # Leading zeros, identifiers, units and overprecision must survive as text.
    if not re.fullmatch(r"[+-]?(?:0|[1-9]\d{0,13})(?:\.\d+)?%?", raw):
        return None
    if sum(c.isdigit() for c in raw) > 15:
        return None
    return float(raw.rstrip("%")) / (100 if raw.endswith("%") else 1)


def workbook(out, title, blocks):
    import xlsxwriter
    from xlsxwriter.utility import xl_col_to_name
    book = xlsxwriter.Workbook(out, {"in_memory": True, "strings_to_formulas": False,
                                     "strings_to_urls": False, "strings_to_numbers": False})
    book.set_properties({"title": title, "author": "SOULDEX"})
    heading = book.add_format(dict(bold=True, font_color="#FFFFFF", bg_color="#" + INK, valign="vcenter",
                                   text_wrap=True, indent=1, font_size=12))
    note = book.add_format(dict(font_color="#" + GREEN, text_wrap=True, valign="top", font_size=12))
    styles = {}
    for n, fill in enumerate(("FFFFFF", PAPER, "DEF2E7")):
        for kind, mask in [("text", "@"), ("percentage", "0.00%"), ("number", "#,##0.00##########"), ("count", "#,##0")]:
            styles[n, kind] = book.add_format(dict(bg_color="#" + fill, font_color="#" + INK,
                bold=n == 2, num_format=mask, text_wrap=kind == "text", valign="vcenter", indent=1))
    he = rtl(title)
    table_no, section, annotations = 0, "", []
    for block in blocks:
        if block["kind"] != "table":
            if block["kind"] in ("heading", "subheading"):
                section = block["text"]
            annotations.append(block["text"])
            continue
        table_no += 1
        if table_no > 16:
            raise ValueError()
        rows = block["rows"]
        exact_text = block.get("exactText") is True
        tab = ("נתונים " if he else "Data ") + str(table_no)
        ws = book.add_worksheet(tab)
        if he:
            ws.right_to_left()
        ws.hide_gridlines(2)
        ws.set_tab_color("#" + GREEN)
        ws.freeze_panes(3, 1)
        width = len(rows[0])
        ws.set_row(0, 34)
        label = (section or title)[:200]
        if width > 1:
            # merge_range delegates to generic write(), which recognizes
            # array formulas even with strings_to_formulas disabled.
            ws.merge_range(0, 0, 0, width - 1, "", heading)
        ws.write_string(0, 0, label, heading)
        ws.set_row(2, 36)
        cols = {}
        for j, name in enumerate(rows[0]):
            ws.set_column(j, j, min(52, max(18, max(len(r[j]) for r in rows) + 6)))
            ws.write_string(2, j, name, heading)
        for i, row in enumerate(rows[1:], start=3):
            ws.set_row(i, min(360, 22 * math.ceil((max(map(len, row)) + 1) / 44)))
            for j, value in enumerate(row):
                if len(value) > 32767:
                    raise ValueError()
                n = None if exact_text else numeric(value)
                if n is None:
                    if value:
                        ws.write_string(i, j, value, styles[i % 2, "text"])
                    else:
                        ws.write_blank(i, j, None, styles[i % 2, "text"])
                else:
                    kind = "percentage" if value.endswith("%") else "number"
                    cols.setdefault(j, []).append((n, kind))
                    ws.write_number(i, j, n, styles[i % 2, kind])
        end = len(rows) + 1
        if len(rows) > 1:
            ws.autofilter(2, 0, end, width - 1)
        valid = []
        # Formula text is always application-authored. Cache initial results for
        # offline viewers and let Excel recalculate on subsequent cell edits.
        for j, cells in cols.items():
            if len({k for _, k in cells}) != 1 or any(row[j] and numeric(row[j]) is None for row in rows[1:]):
                continue
            if re.search(r"\b(?:id|year|code|zip|sku|phone)\b|מזהה|קוד|שנה|טלפון", rows[0][j], re.I):
                continue
            valid.append(j)
        if valid:
            start = end + 3
            summary = [("מדד", "סכום", "ממוצע", "מספר ערכים", "חסרים"),
                       ("Measure", "Sum", "Mean", "Count", "Missing")][not he]
            for j, name in enumerate(summary):
                ws.write_string(start, j, name, heading)
                if j >= width:
                    ws.set_column(j, j, 18)
            ws.set_row(start, 30)
            for i, j in enumerate(valid, start + 1):
                letter = xl_col_to_name(j)
                span = f"{letter}4:{letter}{end+1}"
                values = [n for n, _ in cols[j]]
                kind = cols[j][0][1]
                ws.set_row(i, 28)
                ws.write_string(i, 0, rows[0][j] or letter, styles[2, "text"])
                total = math.fsum(values)
                if kind != "percentage":
                    ws.write_formula(i, 1, f"=SUM({span})", styles[2, kind], total)
                ws.write_formula(i, 2, f'=IF(COUNT({span})=0,"",AVERAGE({span}))', styles[2, kind], total / len(values))
                ws.write_formula(i, 3, f"=COUNT({span})", styles[2, "count"], len(values))
                ws.write_formula(i, 4, f"=COUNTBLANK({span})", styles[2, "count"], len(rows)-1-len(values))
            metric = next((j for j in valid if j > 0 and len(cols[j]) >= 2), None)
            if metric is not None and len(rows) <= 61:
                graph = book.add_chart({"type": "column"})
                graph.add_series({"name": [tab, 2, metric], "categories": [tab, 3, 0, end, 0],
                                  "values": [tab, 3, metric, end, metric], "fill": {"color": "#" + GREEN}})
                # The title API treats reference-like strings as formulas.
                # Supply only our own cell reference to a literal header.
                graph.set_title({"name": [tab, 2, metric]})
                graph.set_legend({"none": True})
                if cols[metric][0][1] == "percentage":
                    graph.set_y_axis({"num_format": "0%"})
                graph.show_blanks_as("gap")
                ws.insert_chart(start + len(valid) + 2, 0, graph)
        section = ""
    if not table_no:
        raise ValueError()
    if annotations:
        notes = book.add_worksheet("הערות" if he else "Notes")
        if he:
            notes.right_to_left()
        notes.set_column(0, 0, 95)
        notes.hide_gridlines(2)
        for i, line in enumerate([title] + annotations):
            if len(line) > 32767:
                raise ValueError()
            notes.write_string(i, 0, line, note if i else heading)
            notes.set_row(i, min(400, max(34, 22 * math.ceil(len(line) / 75))))
    book.close()


def checked_photos(media):
    from PIL import Image
    from base64 import b64decode
    photos = []
    if len(media.get("photos", [])) > 4:
        raise ValueError()
    for photo in media.get("photos", []):
        if (not photo["source"].startswith("https://commons.wikimedia.org/wiki/File:")
                or not photo["licenseUrl"].startswith("https://creativecommons.org/")
                or not photo["license"] or not photo["title"] or len(photo["data"]) > 1048576):
            raise ValueError()
        raw = b64decode(photo["data"], validate=True)
        with Image.open(io.BytesIO(raw), formats=["JPEG"]) as img:
            if (img.size != (photo["width"], photo["height"]) or max(img.size) > 1920
                    or min(img.size) < 120 or img.width * img.height > 1800000):
                raise ValueError()
            img.verify()
        photos.append(dict(photo, raw=raw))
    return photos


def add_graph(slide, spec):
    from pptx.chart.data import CategoryChartData
    from pptx.dml.color import RGBColor
    from pptx.enum.chart import XL_CHART_TYPE, XL_DATA_LABEL_POSITION, XL_TICK_LABEL_POSITION
    from pptx.util import Inches, Pt
    import xlsxwriter

    labels, values = spec["labels"], spec["values"]
    if (not 1 <= len(labels) <= 12 or len(labels) != len(values)
            or any(not isinstance(s, str) or not s.strip() or len(s) > 180 for s in labels)
            or any(type(n) not in (int, float) or not math.isfinite(n) for n in values)):
        raise ValueError()
    unit = spec["unit"] or spec["title"]

    class LiteralCategories(CategoryChartData):
        # The default chart writer guesses formulas and hyperlinks in labels.
        # Write text explicitly, using the same ranges as the chart XML.
        @property
        def xlsx_blob(self):
            source = io.BytesIO()
            book = xlsxwriter.Workbook(source, {"in_memory": True, "strings_to_formulas": False,
                                               "strings_to_urls": False})
            ws = book.add_worksheet("Sheet1")
            ws.set_column(0, 0, 48)
            ws.set_column(1, 1, 20)
            ws.write_string(0, 1, unit)
            for i, (label, number) in enumerate(zip(labels, values), 1):
                ws.write_string(i, 0, label)
                ws.write_number(i, 1, number)
            book.close()
            return source.getvalue()

    data = LiteralCategories()
    data.categories = labels
    data.add_series(unit, values)
    chart = slide.shapes.add_chart(XL_CHART_TYPE.BAR_CLUSTERED, Inches(.84), Inches(2),
                                   Inches(11.52), Inches(4.44), data).chart
    chart.has_legend = False
    chart.has_title = False
    chart.category_axis.reverse_order = True
    chart.category_axis.tick_label_position = XL_TICK_LABEL_POSITION.LOW
    chart.value_axis.has_major_gridlines = True
    chart.value_axis.tick_label_position = XL_TICK_LABEL_POSITION.NONE
    chart.value_axis.major_gridlines.format.line.color.rgb = RGBColor.from_string("DDE8DE")
    fill = chart.series[0].format.fill
    fill.solid()
    fill.fore_color.rgb = RGBColor.from_string(GREEN)
    plot = chart.plots[0]
    plot.gap_width = 62
    plot.has_data_labels = True
    plot.data_labels.position = XL_DATA_LABEL_POSITION.OUTSIDE_END
    for font in [chart.category_axis.tick_labels.font, plot.data_labels.font]:
        font.name = "Arial"
        font.size = Pt(12 if len(labels) > 7 or max(map(len, labels)) > 44 else 15)
        font.color.rgb = RGBColor.from_string(INK)


# The reader uses the same row budget in officePreview.ts. Estimate wraps
# without injecting whitespace into URLs, identifiers or unbroken words.
def fragments(line, width):
    row, count, words = 0, 1, []
    for word in line.split():
        if row and row + 1 + len(word) > width:
            row = 0
            count += 1
        extra = (len(word)-1) // width
        if words and count + extra > 8:
            yield " ".join(words), count - 1
            words, row, count = [], 0, 1
        words.append(word)
        row = row + 1 + len(word) if row else len(word) - extra * width
        count += extra
    if words:
        yield " ".join(words), min(count, 8)


def slide_pages(title, blocks, photos, chart):
    he = rtl(title)
    body, sources = [], []
    current, section = None, title
    used = int(bool(photos))
    for block in blocks:
        kind = block["kind"]
        if kind in ("heading", "subheading"):
            section, current = block["text"], None
            if len(section) > 180:
                raise ValueError()
            continue
        reference = bool(re.match(r"^(?:sources?|references|bibliography|מקורות|ביבליוגרפיה|הפניות)(?:\s|$)", section, re.I))
        target = sources if reference else body
        lines = [" · ".join(row) for row in block["rows"]] if kind == "table" else [block["text"]]
        for line in lines:
            if not line.strip():
                continue
            if current is None:
                current = {"title": section, "items": [], "reference": reference}
                if not reference and used < len(photos):
                    current["photo"] = photos[used]
                    used += 1
                target.append(current)
                occupied = 0
            width = 88 if reference else 36 if "photo" in current else 60
            for value, count in fragments(line, width):
                if occupied + count > 8:
                    current = {"title": section, "items": [], "reference": reference}
                    target.append(current)
                    occupied = 0
                current["items"].append((value, count, kind in ("bullet", "number", "table")))
                occupied += count
    for extra in photos[used:]:
        body.append({"photo": extra, "title": re.sub(r"\.jpe?g$", "", extra["title"], flags=re.I)})
    if chart:
        body.append({"title": chart["title"], "chart": chart})
    body.extend(sources)
    for i in range(0, len(photos), 2):
        body.append({"title": "מקורות התמונות" if he else "Image credits", "credits": photos[i:i+2]})
    return body


def slides(out, title, blocks, media):
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt
    from pptx.enum.text import PP_ALIGN, MSO_ANCHOR, MSO_AUTO_SIZE
    from pptx.enum.shapes import MSO_SHAPE
    deck = Presentation()
    deck.slide_width = Inches(13.333)
    deck.slide_height = Inches(7.5)
    deck.core_properties.title = title
    deck.core_properties.author = "SOULDEX"
    photos = checked_photos(media)
    he = rtl(title)

    def box(slide, value, x, y, w, h, size, color, bold=False, top=False):
        frame = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)).text_frame
        frame.word_wrap = True
        frame.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
        frame.vertical_anchor = MSO_ANCHOR.TOP if top else MSO_ANCHOR.MIDDLE
        para = frame.paragraphs[0]
        para.alignment = PP_ALIGN.RIGHT if rtl(value) else PP_ALIGN.LEFT
        if rtl(value):
            para._p.get_or_add_pPr().set("rtl", "1")
        run = para.add_run()
        run.text = value
        run.font.name, run.font.size, run.font.bold = "Arial", Pt(size), bold
        run.font.color.rgb = RGBColor.from_string(color)

    def picture(slide, photo, x, y, w, h, cover=False):
        ratio = photo["width"] / photo["height"]
        if not cover:
            fitted = min(w / ratio, h)
            x, y = x + (w - fitted * ratio) / 2, y + (h - fitted) / 2
            w, h = fitted * ratio, fitted
        pic = slide.shapes.add_picture(io.BytesIO(photo["raw"]), Inches(x), Inches(y), Inches(w), Inches(h))
        pic.name = photo["title"][:200]
        if cover:
            if ratio > w / h:
                pic.crop_left = pic.crop_right = (1 - w / h / ratio) / 2
            else:
                pic.crop_top = pic.crop_bottom = (1 - ratio * h / w) / 2

    def page(label=None):
        if len(deck.slides) >= 48:
            raise ValueError()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        cover = label is None
        slide.background.fill.solid()
        slide.background.fill.fore_color.rgb = RGBColor.from_string(INK if cover else PAPER)
        accent_x = 11.15 if he else .85
        strip = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(accent_x), Inches(.56), Inches(1.32), Inches(.075))
        strip.fill.solid()
        strip.fill.fore_color.rgb = RGBColor.from_string(MINT if cover else GREEN)
        strip.line.fill.background()
        strip.shadow.inherit = False
        if cover and photos:
            ratio = photos[0]["width"] / photos[0]["height"]
            if .68 <= ratio <= .96:
                picture(slide, photos[0], 0 if he else 7.333, 0, 6, 7.5, True)
            else:
                picture(slide, photos[0], .48 if he else 7.33, .48, 5.52, 6.54)
        if not cover or not photos:
            box(slide, f"{len(deck.slides):02d}", .85 if he else 11.99, .38, .6, .4, 14, MINT if cover else GREY, True)
        if cover:
            size = (42 if len(title) < 48 else 32 if len(title) < 90 else 23) if photos else (46 if len(title) < 70 else 31)
            box(slide, title, 6.85 if he and photos else .85, .99, 5.62 if photos else 11.62, 5.5, size, "FFFFFF", True)
        else:
            box(slide, label, .85, .78, 11.62, 1.14, 30 if len(label) < 85 else 21 if len(label) < 150 else 17, INK, True)
        return slide

    page()
    for part in slide_pages(title, blocks, photos, media.get("chart")):
        slide = page(part["title"])
        if "chart" in part:
            spec = part["chart"]
            add_graph(slide, spec)
            footer = "   ·   ".join(filter(None, [spec["unit"], spec.get("source")]))
            if footer:
                box(slide, footer, .85, 6.61, 11.62, .55, 13, GREY, True)
        if "credits" in part:
            for i, photo in enumerate(part["credits"]):
                y = 2.1 + 2.37*i
                caption = "  ·  ".join(filter(None, [photo["title"], photo["credit"], photo["license"]]))
                address = photo["source"] + "\n" + photo["licenseUrl"]
                box(slide, caption, .85, y, 11.62, .92, 17 if len(caption) <= 125 else 12, INK, True)
                box(slide, address, .85, y+.97, 11.62, 1.25, 12 if len(address) <= 330 else 9, GREEN)
        photo = part.get("photo")
        if photo:
            if part.get("items"):
                picture(slide, photo, .85 if he else 8.13, 2.2, 4.34, 4.52)
            else:
                picture(slide, photo, .85, 2, 11.62, 5.05)
        y = 2.18
        for value, count, bullet in part.get("items", []):
            h = count * .585
            x, width = (5.62 if he else .85, 6.85) if photo else (.85, 11.62)
            size = 14 if "https://" in value or part.get("reference") else 19
            if bullet:
                box(slide, "•", x+width-.29 if rtl(value) else x, y, .29, .58, size, GREEN, True, True)
            box(slide, value, x if rtl(value) or not bullet else x+.4, y, width-(.4 if bullet else 0),
                h, size, INK, top=True)
            y += h
    deck.save(out)


data = json.load(sys.stdin)
out = io.BytesIO()
fmt = sys.argv[2]
if fmt == "pptx":
    slides(out, data["title"], data["blocks"], data.get("media") or {})
else:
    workbook(out, data["title"], data["blocks"])
with ZipFile(out) as archive:
    if archive.testzip() or any(b'TargetMode="External"' in archive.read(p)
                                for p in archive.namelist() if p.endswith(".rels")):
        raise ValueError()
sys.stdout.buffer.write(out.getvalue())
