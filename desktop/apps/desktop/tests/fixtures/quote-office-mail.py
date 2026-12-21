"""Author unfamiliar local files independently of the production text readers."""
from base64 import b64encode
from email import policy
from email.header import Header
from email.parser import BytesParser
from pathlib import Path
import json
import os
import sys
from textwrap import wrap
from xml.etree import ElementTree as ET
import zipfile

root = Path(sys.argv[1])
sys.path.append(sys.argv[2])
from pptx import Presentation
from pptx.util import Inches

P = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
PR = '{http://schemas.openxmlformats.org/package/2006/relationships}'

pptx = Presentation()
blank = pptx.slide_layouts[6]


def box(slide, text, top=1):
    shape = slide.shapes.add_textbox(Inches(1), Inches(top), Inches(7), Inches(1))
    shape.text = text
    return shape


target = pptx.slides.add_slide(blank)
shape = box(target, '')
shape.name = 'Raven dispatch FORBIDDEN SHAPE NAME'
shape._element.find('.//' + P + 'cNvPr').set('descr', 'Raven dispatch FORBIDDEN ALT TEXT')
paragraph = shape.text_frame.paragraphs[0]
paragraph.add_run().text = 'Raven dispatch approved **literal** [S77].'
paragraph.add_line_break()
paragraph.add_run().text = 'Pending review / מחסן נחל'
secret = box(target, 'Raven dispatch FORBIDDEN HIDDEN SHAPE', 3)
secret._element.find('.//' + P + 'cNvPr').set('hidden', '1')
target.notes_slide.notes_text_frame.text = 'Raven dispatch FORBIDDEN SPEAKER NOTES'
other = pptx.slides.add_slide(blank)
box(other, 'An unrelated earlier slide')
hidden = pptx.slides.add_slide(blank)
hidden._element.set('show', '0')
box(hidden, 'Raven dispatch FORBIDDEN HIDDEN SLIDE')
pptx.slides.add_slide(blank)
# Actual presentation order is unrelated slide, hidden slide, blank slide,
# target slide. The target's package name remains slide1.xml.
ids = pptx.slides._sldIdLst
first = ids[0]
ids.remove(first)
ids.append(first)
deck = root/'f-raven-slides.pptx'
pptx.save(deck)

# Independently verify authored physical presentation positions, literal soft
# break, and the separate hidden and notes containers through stdlib XML.
with zipfile.ZipFile(deck) as z:
    assert z.testzip() is None
    relations = {r.attrib['Id']: r.attrib['Target'] for r in ET.fromstring(z.read('ppt/_rels/presentation.xml.rels'))}
    presentation = ET.fromstring(z.read('ppt/presentation.xml'))
    slides = [relations[entry.attrib[R+'id']] for entry in presentation.find(P+'sldIdLst')]
    assert slides == ['slides/slide2.xml','slides/slide3.xml','slides/slide4.xml','slides/slide1.xml'], slides
    assert ET.fromstring(z.read('ppt/'+slides[1])).get('show') == '0'
    xml = ET.fromstring(z.read('ppt/'+slides[-1]))
    actual = xml.find('.//' + P+'txBody' + '/' + A+'p')
    assert [child.tag for child in actual if child.tag in (A+'r', A+'br')] == [A+'r',A+'br',A+'r']
    assert [node.text for node in actual.iter(A+'t')] == ['Raven dispatch approved **literal** [S77].','Pending review / מחסן נחל']
    assert any(node.get('hidden') == '1' for node in xml.iter(P+'cNvPr'))
    assert any('FORBIDDEN SPEAKER NOTES' in z.read(name).decode('utf-8') for name in z.namelist() if name.startswith('ppt/notesSlides/notesSlide') and name.endswith('.xml'))

def message_file(name, lines):
    # Explicit independent MIME wire construction. Body content is encoded
    # rather than inserted as an apparent search-friendly plain text file.
    path = root/name
    path.write_bytes('\r\n'.join(lines).encode('ascii') + b'\r\n')
    os.chmod(path, 0o600)


def encoded(value):
    return '\r\n'.join(wrap(b64encode(value.encode('utf-8')).decode('ascii'), 76))


headers = ['From: unavailable@example.invalid', 'To: reader@example.invalid',
           'Date: Tue, 17 Nov 2026 10:00:00 +0000', 'MIME-Version: 1.0']
subject = Header('Raven dispatch נושא שמור', 'utf-8').encode()
html = '<html><body>\n<p>Raven dispatch selected HTML body / גוף מקור.</p>\n<p hidden>Raven dispatch FORBIDDEN HIDDEN HTML</p>\n<blockquote>Raven dispatch earlier correspondence / ציטוט קודם.</blockquote>\n</body></html>'
message_file('g-raven-related.eml', headers + [
    'Subject: '+subject, 'Content-Type: multipart/mixed; boundary="outer"', '',
    '--outer','Content-Type: multipart/related; boundary="related"; start="<body@example.invalid>"','',
    '--related','Content-Type: text/plain; charset=utf-8','Content-ID: <resource@example.invalid>','',
    'Raven dispatch FORBIDDEN RELATED RESOURCE',
    '--related','Content-Type: text/html; charset=utf-8','Content-ID: <body@example.invalid>',
    'Content-Transfer-Encoding: base64','',encoded(html),
    '--related--',
    '--outer','Content-Type: text/plain; charset=utf-8','',
    'Raven dispatch FORBIDDEN LATER INLINE PART',
    '--outer','Content-Type: message/rfc822','',
    'From: nested@example.invalid','Subject: Raven dispatch FORBIDDEN NESTED HEADER','Content-Type: text/plain','',
    'Raven dispatch FORBIDDEN NESTED BODY',
    '--outer','Content-Type: text/plain; name="secret.txt"','Content-Disposition: attachment; filename="secret.txt"','',
    'Raven dispatch FORBIDDEN ATTACHMENT',
    '--outer--',
])

plain = 'Opening unrelated line\nRaven dispatch approved in plain text.\n> Raven dispatch forwarded literal [S88] / ציטוט שהועבר.'
message_file('h-raven-alternative.eml', headers + [
    'Subject: Alternatives control','Content-Type: multipart/alternative; boundary="alternative"','',
    '--alternative','Content-Type: text/html; charset=utf-8','Content-Transfer-Encoding: base64','',
    encoded('<p>Raven dispatch FORBIDDEN ALTERNATIVE HTML</p>'),
    '--alternative','Content-Type: text/plain; charset=utf-8','Content-Transfer-Encoding: base64','',encoded(plain),
    '--alternative--',
])

message_file('i-raven-ambiguous.eml', headers + [
    'Subject: Invalid related root control','Content-Type: multipart/related; boundary="ambiguous"; start="<duplicate@example.invalid>"','',
    '--ambiguous','Content-Type: text/plain; charset=utf-8','Content-ID: <duplicate@example.invalid>','',
    'Raven dispatch FORBIDDEN AMBIGUOUS ROOT A',
    '--ambiguous','Content-Type: text/html; charset=utf-8','Content-ID: <duplicate@example.invalid>','',
    '<p>Raven dispatch FORBIDDEN AMBIGUOUS ROOT B</p>',
    '--ambiguous--',
])
# Independently inspect the authored wire files; do not call the application's
# MIME selection or text extraction. These are exact source witnesses.
def read_mail(name):
    return BytesParser(policy=policy.default).parsebytes((root/name).read_bytes())

related = read_mail('g-raven-related.eml')
assert str(related['Subject']) == 'Raven dispatch נושא שמור'
related_root = list(related.iter_parts())[0]
assert related_root.get_param('start') == '<body@example.invalid>'
related_parts = list(related_root.iter_parts())
assert related_parts[0].get_content_type() == 'text/plain'
assert str(related_parts[1]['Content-ID']) == '<body@example.invalid>'
assert related_parts[1].get_content() == html
assert list(related.iter_parts())[2].get_content_type() == 'message/rfc822'
assert list(related.iter_parts())[3].is_attachment()
alternative = list(read_mail('h-raven-alternative.eml').iter_parts())
assert alternative[0].get_content_type() == 'text/html'
assert alternative[1].get_content().splitlines()[2] == '> Raven dispatch forwarded literal [S88] / ציטוט שהועבר.'
ambiguous = read_mail('i-raven-ambiguous.eml')
assert [str(part['Content-ID']) for part in ambiguous.iter_parts()] == ['<duplicate@example.invalid>']*2
os.chmod(deck, 0o600)
print(json.dumps({'slides': slides, 'softBreaks': 1, 'decodedHeader': 'Raven dispatch נושא שמור',
                  'relatedRoot': '<body@example.invalid>', 'plainForwardedLine': 3}, ensure_ascii=False))
