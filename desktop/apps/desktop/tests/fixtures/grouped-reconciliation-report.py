"""Read generated financial reports through independent stdlib OOXML parsing."""
import hashlib
import json
import pathlib
import sys
import xml.etree.ElementTree as ET
import zipfile


W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def paragraph_text(node):
    return ''.join(
        n.text or '' if n.tag == W + 't' else '\t' if n.tag == W + 'tab' else '\n'
        for n in node.iter() if n.tag in (W + 't', W + 'tab', W + 'br')
    )


def word(package):
    body = ET.fromstring(package.read('word/document.xml')).find(W + 'body')
    tables = []
    for table in body.findall(W + 'tbl'):
        tables.append([[
            '\n'.join(paragraph_text(paragraph) for paragraph in cell.findall(W + 'p'))
            for cell in row.findall(W + 'tc')
        ] for row in table.findall(W + 'tr')])
    return {'tables': tables, 'paragraphs': [paragraph_text(p) for p in body.findall(W + 'p')],
            'rtl_tables': sum(table.find(W + 'tblPr/' + W + 'bidiVisual') is not None for table in body.findall(W + 'tbl'))}


def excel(package):
    strings = [''.join(t.text or '' for t in item.iter(S + 't'))
               for item in ET.fromstring(package.read('xl/sharedStrings.xml')).findall(S + 'si')]
    names = [sheet.get('name') for sheet in ET.fromstring(package.read('xl/workbook.xml')).find(S + 'sheets')]
    assert sorted(name for name in package.namelist() if name.startswith('xl/worksheets/sheet') and name.endswith('.xml')) == [
        f'xl/worksheets/sheet{i}.xml' for i in range(1, len(names) + 1)
    ]
    sheets = []
    formula_count = hyperlink_count = 0
    for i, name in enumerate(names, 1):
        root = ET.fromstring(package.read(f'xl/worksheets/sheet{i}.xml'))
        formula_count += sum(1 for _ in root.iter(S + 'f'))
        hyperlink_count += sum(1 for _ in root.iter(S + 'hyperlink'))
        cells = {}
        for cell in root.iter(S + 'c'):
            raw = cell.findtext(S + 'v')
            if raw is None:
                continue
            kind = cell.get('t', 'n')
            cells[cell.get('r')] = {'kind': kind, 'value': strings[int(raw)] if kind == 's' else raw,
                                    'formula': cell.findtext(S + 'f')}
        sheets.append({'name': name, 'cells': cells,
                       'right_to_left': root.find(S + 'sheetViews/' + S + 'sheetView').get('rightToLeft') == '1'})
    external = [name for name in package.namelist() if name.endswith('.rels') and any(
        node.get('TargetMode') == 'External' for node in ET.fromstring(package.read(name)))]
    return {'sheets': sheets, 'formula_count': formula_count, 'hyperlink_count': hyperlink_count,
            'external_relationships': external,
            'charts': [name for name in package.namelist() if name.startswith('xl/charts/') and name.endswith('.xml')]}


path = pathlib.Path(sys.argv[1])
with zipfile.ZipFile(path) as package:
    result = word(package) if path.suffix == '.docx' else excel(package)
    result['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
    result['bytes'] = path.stat().st_size
    print(json.dumps(result, ensure_ascii=False))
