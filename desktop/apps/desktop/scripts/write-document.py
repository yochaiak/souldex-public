"""A small editable WordprocessingML package. No external parts or user markup."""
import io
import json
import re
import sys
import unicodedata
import zipfile
from xml.sax.saxutils import escape


def require(ok):
    if not ok:
        raise ValueError


def valid(s):
    return (type(s) is str and len(s.encode()) <= 65536 and
            not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]', s))


def read():
    raw = sys.stdin.buffer.read(524289)
    require(len(raw) <= 524288)
    doc = json.loads(raw.decode('utf-8'))
    require(type(doc) is dict and set(doc) == {'title', 'blocks'})
    title, blocks = doc['title'], doc['blocks']
    require(valid(title) and title.strip() and len(title.encode('utf-16-le')) <= 360)
    require(type(blocks) is list and 1 <= len(blocks) <= 512)
    for b in blocks:
        require(type(b) is dict and set(b) <= {'kind', 'text', 'runs', 'rows'})
        kind, text = b['kind'], b['text']
        require(kind in ('heading', 'subheading', 'paragraph', 'number', 'bullet', 'code', 'quote', 'table'))
        require(valid(text))
        runs, rows = b.get('runs', []), b.get('rows', [])
        require(type(runs) is list and type(rows) is list)
        if kind == 'table':
            require(not runs and 1 <= len(rows) <= 100 and 1 <= len(rows[0]) <= 12)
            require(all(type(row) is list and len(row) == len(rows[0]) and
                        all(map(valid, row)) for row in rows))
        else:
            require(not rows and len(runs) <= 512)
            for r in runs:
                require(type(r) is dict and set(r) <= {'text', 'bold', 'italic', 'code'})
                require(valid(r['text']) and all(type(r[k]) is bool for k in r if k != 'text'))
            require(not runs or ''.join(r['text'] for r in runs) == text)
    return title, blocks


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PAGE = 11906  # A4 in twips
WIDTH = PAGE - 2 * 1250
BOLD = '<w:b/><w:bCs/>'
FONTS = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>'
MONO = '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Arial"/>'
STYLES = {'heading': 'Heading1', 'subheading': 'Heading2', 'code': 'CodeBlock',
          'bullet': 'ListParagraph', 'number': 'ListParagraph', 'quote': 'Quote'}


def rtl(s, fallback=False):
    for c in s:
        direction = unicodedata.bidirectional(c)
        if direction in ('L', 'R', 'AL'):
            return direction != 'L'
    return fallback


def size(n):
    return f'<w:sz w:val="{n}"/><w:szCs w:val="{n}"/>'


def styles():
    out = [f'<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr>{FONTS}'
           '<w:lang w:val="en-US" w:bidi="he-IL"/></w:rPr></w:rPrDefault></w:docDefaults>']
    for name, label, pt, color, before, after, line in (
        ('Normal', 'Normal', 22, '242E28', 0, 160, 292),
        ('Title', 'Title', 52, '243829', 0, 300, 250),
        ('Heading1', 'heading 1', 32, '344C34', 300, 120, 256),
        ('Heading2', 'heading 2', 25, '4D633E', 220, 80, 264),
        ('ListParagraph', 'List Paragraph', 22, '242E28', 0, 70, 282),
        ('Quote', 'Quote', 22, '35482F', 180, 180, 292),
        ('CodeBlock', 'Code block', 19, '26332D', 140, 140, 264),
        ('TableHead', 'Table heading', 20, 'FFFFFF', 0, 0, 252),
        ('TableText', 'Table text', 20, '242E28', 0, 0, 252),
    ):
        heading = name in ('Title', 'Heading1', 'Heading2')
        default = ' w:default="1"' if name == 'Normal' else ''
        out.append(f'<w:style w:type="paragraph"{default} w:styleId="{name}"><w:name w:val="{label}"/>')
        if not default:
            out.append('<w:basedOn w:val="Normal"/>')
        out.append('<w:next w:val="Normal"/><w:qFormat/><w:pPr>')
        if heading:
            out.append('<w:keepNext/><w:keepLines/>')
        out.append('<w:widowControl/>')
        if name == 'Title':
            out.append('<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="10" w:color="768659"/></w:pBdr>')
        if name in ('Quote', 'CodeBlock'):
            fill = 'F4F6EF' if name == 'Quote' else 'F2F4F2'
            out.append(f'<w:shd w:val="clear" w:fill="{fill}"/>')
        out.append(f'<w:spacing w:before="{before}" w:after="{after}" w:line="{line}" w:lineRule="auto"/>')
        if name in ('Quote', 'CodeBlock'):
            out.append('<w:ind w:left="200" w:right="200"/>')
        if name.startswith('Heading'):
            out.append(f'<w:outlineLvl w:val="{int(name[-1])-1}"/>')
        out.append('</w:pPr><w:rPr>')
        if name == 'Title':
            out.append('<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Arial"/>')
        elif name == 'CodeBlock':
            out.append(MONO)
        if heading or name == 'TableHead':
            out.append(BOLD)
        out.append(f'<w:color w:val="{color}"/>{size(pt)}</w:rPr></w:style>')
    return ''.join(out) + '</w:styles>'


def run(text, bold=False, italic=False, code=False, *, dense=False):
    fmt = MONO if code else ''
    if bold:
        fmt += BOLD
    if italic:
        fmt += '<w:i/><w:iCs/>'
    if code:
        fmt += '<w:noProof/>' + size(19) + '<w:shd w:val="clear" w:fill="EEF1EB"/>'
    elif dense:
        fmt += size(17)
    # w:bidi sets paragraph direction. Leave mixed-script runs to Unicode bidi.
    if rtl(text) and not any(unicodedata.bidirectional(c) == 'L' for c in text):
        fmt += '<w:rtl/>'
    parts = ['<w:r>', '<w:rPr>'+fmt+'</w:rPr>' if fmt else '']
    for piece in re.split(r'(\r\n|\r|\n|\t)', text):
        if piece:
            parts.append('<w:tab/>' if piece == '\t' else '<w:br/>' if piece[0] in '\r\n'
                         else '<w:t xml:space="preserve">'+escape(piece)+'</w:t>')
    return ''.join(parts) + '</w:r>'


def paragraph(style, body, right, num=None, align=None):
    props = f'<w:pStyle w:val="{style}"/>'
    if num:
        props += f'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="{num}"/></w:numPr>'
    if style in ('Quote', 'CodeBlock'):
        accent = 'right' if right else 'left'
        paper = 'F4F6EF' if style == 'Quote' else 'F2F4F2'
        props += '<w:pBdr>'
        for edge in ('top', 'left', 'bottom', 'right'):
            width, color = (20, '81965E') if style == 'Quote' and edge == accent else (4, paper)
            props += f'<w:{edge} w:val="single" w:sz="{width}" w:space="8" w:color="{color}"/>'
        props += '</w:pBdr>'
    props += '<w:bidi/>' if right else '<w:bidi w:val="0"/>'
    # In transitional WordprocessingML w:bidi mirrors left and right.
    justification = 'left' if align is None or align == right else 'right'
    props += f'<w:jc w:val="{justification}"/>'
    return f'<w:p><w:pPr>{props}</w:pPr>{body}</w:p>'


def table(rows, fallback):
    right = rtl(' '.join(rows[0]), fallback)
    dense = len(rows[0]) > 6
    weights = [min(64, max(6, max(map(len, col)))) ** .5 for col in zip(*rows)]
    widths = [round(WIDTH * v / sum(weights)) for v in weights]
    widths[-1] += WIDTH - sum(widths)
    out = ['<w:tbl><w:tblPr>', '<w:bidiVisual/>' if right else '',
           f'<w:tblW w:w="{WIDTH}" w:type="dxa"/>',
           '<w:tblBorders><w:bottom w:val="single" w:sz="4" w:color="D8DFD4"/>'
           '<w:insideH w:val="single" w:sz="4" w:color="D8DFD4"/></w:tblBorders>'
           '<w:tblLayout w:type="fixed"/><w:tblCellMar>']
    for edge in ('top', 'left', 'bottom', 'right'):
        out.append(f'<w:{edge} w:w="{60 if dense else 120}" w:type="dxa"/>')
    out.append('</w:tblCellMar></w:tblPr><w:tblGrid>')
    out.extend(f'<w:gridCol w:w="{width}"/>' for width in widths)
    out.append('</w:tblGrid>')
    for i, row in enumerate(rows):
        out.append('<w:tr><w:trPr><w:cantSplit/>')
        if not i:
            out.append('<w:tblHeader/>')
        out.append('</w:trPr>')
        for j, cell in enumerate(row):
            fill = '3E563F' if not i else ('F3F6F0' if i % 2 == 0 else 'FFFFFF')
            out.append(f'<w:tc><w:tcPr><w:tcW w:w="{widths[j]}" w:type="dxa"/>'
                       f'<w:shd w:val="clear" w:fill="{fill}"/></w:tcPr>')
            style = 'TableHead' if not i else 'TableText'
            out.append(paragraph(style, run(cell, dense=dense), rtl(cell, right), align=rtl(rows[0][j], right)))
            out.append('</w:tc>')
        out.append('</w:tr>')
    return ''.join(out) + '</w:tbl>'


def numbering(lists):
    # A fresh instance restarts each list. The marker stays editable.
    specs = list(dict.fromkeys(lists))
    out = [f'<w:numbering xmlns:w="{W}">']
    for idx, kind in enumerate(specs):
        fmt, mark = ('bullet', '•') if kind == 'bullet' else ('decimal', '%1.')
        out.append(f'<w:abstractNum w:abstractNumId="{idx}"><w:multiLevelType w:val="singleLevel"/>'
                   f'<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/>'
                   f'<w:lvlText w:val="{mark}"/><w:lvlJc w:val="left"/>'
                   '<w:pPr><w:ind w:left="420" w:hanging="360"/></w:pPr><w:rPr>'
                   f'{FONTS}{BOLD}<w:color w:val="596E46"/></w:rPr></w:lvl></w:abstractNum>')
    for idx, spec in enumerate(lists, 1):
        out.append(f'<w:num w:numId="{idx}"><w:abstractNumId w:val="{specs.index(spec)}"/>'
                   '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>')
    return ''.join(out) + '</w:numbering>'


def document(title, blocks):
    direction = rtl(title)
    out = [f'<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>', paragraph('Title', run(title), direction)]
    lists, previous = [], None
    for block in blocks:
        kind, text = block['kind'], block['text']
        if kind == 'table':
            if previous == 'table':
                out.append('<w:p/>')
            out.append(table(block['rows'], direction))
        else:
            right = kind != 'code' and rtl(text, direction)
            num = None
            if kind in ('bullet', 'number'):
                if kind != previous:
                    lists.append(kind)
                num = len(lists)
            body = ''.join(run(**r) for r in block.get('runs', [])) or run(text)
            out.append(paragraph(STYLES.get(kind, 'Normal'), body, right, num))
        previous = kind
    out.append('<w:sectPr><w:footerReference w:type="default" r:id="rId3"/>'
               f'<w:pgSz w:w="{PAGE}" w:h="16838"/>'
               '<w:pgMar w:top="1134" w:right="1250" w:bottom="1250" w:left="1250" '
               'w:header="560" w:footer="560" w:gutter="0"/></w:sectPr></w:body></w:document>')
    return ''.join(out), numbering(lists)


def package(title, blocks):
    body, nums = document(title, blocks)
    footer = (f'<w:ftr xmlns:w="{W}"><w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" '
              'w:space="7" w:color="D4DBCC"/></w:pBdr><w:jc w:val="center"/></w:pPr>'
              '<w:fldSimple w:instr="PAGE"><w:r><w:rPr><w:color w:val="67715A"/>'
              '<w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>')
    rels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    types = ('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
             '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
             '<Default Extension="xml" ContentType="application/xml"/>')
    refs = []
    for i, (path, kind) in enumerate((('word/document', 'document.main'), ('word/styles', 'styles'),
                                      ('word/numbering', 'numbering'), ('word/footer1', 'footer'))):
        types += (f'<Override PartName="/{path}.xml" ContentType="application/vnd.openxmlformats-'
                  f'officedocument.wordprocessingml.{kind}+xml"/>')
        target = path.split('/')[-1] if i else path
        role = kind if i else 'officeDocument'
        refs.append(f'<Relationship Id="rId{i}" Type="{R}/{role}" Target="{target}.xml"/>')
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        for name, xml in (
            ('[Content_Types].xml', types + '</Types>'),
            ('_rels/.rels', rels + refs[0] + '</Relationships>'),
            ('word/_rels/document.xml.rels', rels + ''.join(refs[1:]) + '</Relationships>'),
            ('word/document.xml', body), ('word/styles.xml', styles()),
            ('word/numbering.xml', nums), ('word/footer1.xml', footer),
        ):
            z.writestr(name, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml)
    result = stream.getvalue()
    require(len(result) <= 16777216)
    return result


if __name__ == '__main__':
    try:
        payload = package(*read())
    except Exception:
        sys.exit(1)
    sys.stdout.buffer.write(payload)
