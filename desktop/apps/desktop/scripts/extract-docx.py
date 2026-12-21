"""Word-specific logic. Embedded after read-office.py by the native reader."""
OFFICE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'


def document(raw):
    with archive(raw, 'docx') as package:
        items = package.infolist()
        declared = related = False
        body = styles = None
        for item in items:
            name = item.filename
            if not name.lower().endswith(('.xml', '.rels')):
                continue  # Never decode images or other binary resources.
            part = member(package, name)
            if name == '[Content_Types].xml':
                require(part.tag == CONTENT + 'Types')
                for node in part:
                    kind = node.get('ContentType', '')
                    require(not any(x in kind.lower() for x in ('macroenabled', 'vbaproject', 'activex', 'oleobject')))
                    if node.get('PartName') == '/word/document.xml':
                        require(not declared and node.tag == CONTENT + 'Override' and kind == OFFICE)
                        declared = True
            elif name.lower().endswith('.rels'):
                require(part.tag == RELS + 'Relationships')
                for node in part:
                    kind = node.get('Type', '').rsplit('/', 1)[-1]
                    require(node.tag == RELS + 'Relationship' and kind not in ('vbaProject', 'oleObject', 'aFChunk'))
                    if node.get('TargetMode', 'Internal') != 'Internal':
                        # Only visible w:t content will be read. Never copy a URL.
                        require(kind == 'hyperlink' and node.get('TargetMode') == 'External')
                    if name == '_rels/.rels' and kind == 'officeDocument':
                        require(not related and node.get('Target') in ('word/document.xml', '/word/document.xml'))
                        related = True
            elif name == 'word/styles.xml':
                styles = part
            elif name == 'word/document.xml':
                require(part.tag in (W + 'document', STRICT + 'document'))
                prefix = part.tag[:-len('document')]
                bodies = [node for node in part if node.tag == prefix + 'body']
                require(len(bodies) == 1)
                body = bodies[0]
        require(declared and related and body is not None)
        return sections(body, prefix, styles)


def visibility(styles, prefix):
    """Resolve ordinary Word paragraph and character styles, without layout."""
    def child(node, name):
        if node is not None:
            return next((c for c in node if c.tag == prefix + name), None)

    def value(node, name):
        prop = child(node, name)
        return prop.get(prefix + 'val') if prop is not None else None

    def hidden(props, inherited):
        prop = child(props, 'vanish')
        if prop is None:
            return inherited
        flag = prop.get(prefix + 'val', 'true').lower()
        require(flag in ('1', 'true', 'on', '0', 'false', 'off'))
        return flag in ('1', 'true', 'on')

    defaults = child(child(styles, 'docDefaults'), 'rPrDefault')
    base = hidden(child(defaults, 'rPr'), False)
    default, parents, resolved = {}, {}, {}
    if styles is not None:
        require(styles.tag == prefix + 'styles')
        for node in styles:
            key = node.get(prefix + 'styleId')
            kind = node.get(prefix + 'type', 'paragraph')
            if node.tag != prefix + 'style' or not key or kind not in ('paragraph', 'character'):
                continue
            require(key not in parents)
            parents[key] = (value(node, 'basedOn'), hidden(child(node, 'rPr'), False))
            if node.get(prefix + 'default') in ('1', 'true', 'on'):
                default[kind] = key

    # In styles vanish is a toggle. Direct formatting overrides the result.
    def toggle(key):
        if key not in resolved:
            seen = set()
            current, flag = key, False
            while current in parents:
                require(current not in seen)
                require(len(seen) < 64, LIMIT)
                seen.add(current)
                current, flip = parents[current]
                flag ^= flip
            resolved[key] = flag
        return resolved[key]

    def apply(node, inherited):
        if node.tag == prefix + 'p':
            props = child(node, 'pPr')
            key = value(props, 'pStyle') or default.get('paragraph')
            return hidden(child(props, 'rPr'), base ^ toggle(key))
        props = child(node, 'rPr')
        key = value(props, 'rStyle') or default.get('character')
        return hidden(props, inherited ^ toggle(key))

    return apply


def sections(body, prefix, styles):
    hidden = visibility(styles, prefix)
    special = {prefix + k: v for k, v in (('tab', '\t'), ('br', '\n'), ('cr', '\n'),
               ('noBreakHyphen', '\u2011'), ('softHyphen', '\u00ad'))}

    def paragraph(node, suppressed=False):
        if node.tag in (prefix + 'p', prefix + 'r'):
            suppressed = hidden(node, suppressed)
        if node.tag == prefix + 't':
            if not suppressed:
                yield node.text or ''
        elif node.tag in special:
            if not suppressed:
                yield special[node.tag]
        elif node.tag not in (prefix + 'del', prefix + 'moveFrom', prefix + 'drawing', prefix + 'pict',
                              prefix + 'pPr', prefix + 'rPr'):
            for child in node:
                yield from paragraph(child, suppressed)

    def blocks(node):
        for child in node:
            if child.tag == prefix + 'p':
                yield ''.join(paragraph(child))
            elif child.tag == prefix + 'tbl':
                rows = []
                for row in child:
                    if row.tag != prefix + 'tr':
                        continue
                    cells = [' '.join(blocks(cell)) for cell in row if cell.tag == prefix + 'tc']
                    rows.append('\t'.join(cells))
                yield '\n'.join(rows)
            elif child.tag in (prefix + 'sdt', prefix + 'sdtContent', prefix + 'customXml', prefix + 'ins'):
                yield from blocks(child)

    output = []
    count = 0
    for section in blocks(body):
        if not section.strip():
            continue
        encoded = section.encode('utf-8')
        count += len(encoded)
        require(len(output) < 16384 and count + len(output) <= MIB, LIMIT)
        output.append(encoded)
    return b'\0'.join(output)


if __name__ == "__main__" and len(sys.argv) == 1:
    run(document)
