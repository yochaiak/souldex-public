"""One public, anonymous, read-only request. Embedded in the desktop binary."""
import base64
import calendar
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from html.parser import HTMLParser
import http.client
import ipaddress
import json
import re
import socket
import ssl
import sys
import time
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlsplit, urlunsplit
import zlib

LIMIT = 4 * 1024 * 1024
PRIVATE = re.compile(r"(?:^|\.)(?:localhost|internal|local|intranet|home|lan|invalid|test|onion|arpa|example|corp)$")
SECRET = re.compile(r"(?:^|[?&;])(?:key|password|secret|api[_-]?key|access[_-]?token|auth|bearer|token|x-amz-signature|signature|session(?:id)?|code|jwt|sig)=", re.I)
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
STRIP = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]")
HEADERS = {
    "User-Agent": "SOULDEX/0.8 (desktop web reader)",
    "Accept": "text/html,application/xhtml+xml,application/pdf,text/plain,application/json;q=0.8",
    "Accept-Encoding": "gzip",
    "Connection": "close",
}


def clean(s):
    return " ".join(STRIP.sub(" ", s).split())


def public_url(raw):
    if not 1 <= len(raw) <= 2048 or re.search(r"[\\\s\x00-\x1f\x7f]", raw) or STRIP.search(raw):
        raise ValueError()
    parts = urlsplit(raw)
    if parts.scheme != "https" or "@" in parts.netloc or parts.port not in (443, None):
        raise ValueError()
    host = (parts.hostname or "").encode("idna").decode("ascii").lower()
    if (len(host) > 253 or PRIVATE.search(host) or "." not in host
            or not all(LABEL.fullmatch(label) for label in host.split("."))
            or not re.fullmatch(r"[a-z][a-z0-9-]+", host.rsplit(".", 1)[1])
            or SECRET.search("?" + parts.query)):
        raise ValueError()
    path = quote(parts.path or "/", safe="/:@!$&'()*+,;=-._~%")
    query = quote(parts.query, safe="/:?@!$&'()*+,;=-._~%")
    result = urlunsplit(("https", host, path, query, ""))
    if len(result) > 2048:
        raise ValueError()
    return result


def addresses(host):
    # No search-domain expansion or second host lookup after validation.
    answers = socket.getaddrinfo(host + ".", 443, type=socket.SOCK_STREAM)
    if not answers:
        raise ValueError()
    for _, _, _, _, address in answers:
        ip = ipaddress.ip_address(address[0])
        if (not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback
                or ip.is_link_local or ip.version == 6 and (ip.ipv4_mapped or ip.sixtofour or ip.teredo)):
            raise ValueError()
    return answers


class PublicHTTPS(http.client.HTTPSConnection):
    def connect(self):
        for family, kind, proto, _, addr in addresses(self.host)[:4]:
            sock = socket.socket(family, kind, proto)
            try:
                sock.settimeout(self.timeout)
                sock.connect(addr)
                self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
                return
            except OSError:
                sock.close()
        raise OSError()


def fetch(url, timeout=5):
    context = ssl.create_default_context()
    for _ in range(5):
        url = public_url(url)
        parts = urlsplit(url)
        conn = PublicHTTPS(parts.hostname, context=context, timeout=timeout)
        try:
            conn.request("GET", parts.path + ("?" + parts.query if parts.query else ""), headers=HEADERS)
            with conn.getresponse() as response:
                if response.status in (301, 302, 303, 307, 308):
                    target = response.headers["Location"]
                    if not target:
                        raise ValueError()
                    url = urljoin(url, target)
                    continue
                mime = response.headers.get_content_type()
                if response.status != 200 or mime not in (
                    "text/html", "application/xhtml+xml", "text/plain", "text/markdown",
                    "application/pdf", "application/json", "application/octet-stream"
                ):
                    raise ValueError()
                if response.length is not None and response.length > LIMIT:
                    raise ValueError()
                data = response.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise ValueError()
                coding = response.headers.get("Content-Encoding", "identity").lower()
                if coding == "gzip":
                    codec = zlib.decompressobj(31)
                    data = codec.decompress(data, LIMIT + 1)
                    if not codec.eof or len(data) > LIMIT:
                        raise ValueError()
                elif coding != "identity":
                    raise ValueError()
                if data.startswith(b"%PDF-"):
                    return url, "application/pdf", data
                if mime in ("application/pdf", "application/octet-stream"):
                    raise ValueError()
                charset = response.headers.get_content_charset("utf-8").lower()
                if charset not in ("utf-8", "iso-8859-1", "windows-1252", "windows-1255", "iso-8859-8", "shift_jis", "gb18030"):
                    charset = "utf-8"
                return url, mime, data.decode(charset, "replace")
        finally:
            conn.close()
    raise ValueError()


class Results(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.heading = False
        self.capture = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = (attrs.get("class") or "").split()
        if tag == "h2":
            self.heading = True
        if tag == "a" and (self.heading or "result-link" in classes):
            self.capture = None
            try:
                target = urljoin("https://lite.duckduckgo.com/", attrs.get("href") or "")
                parts = urlsplit(target)
                query = parse_qs(parts.query, max_num_fields=96)
                if parts.hostname in ("duckduckgo.com", "lite.duckduckgo.com"):
                    target = query["uddg"][0]
                elif parts.hostname in ("www.bing.com", "bing.com"):
                    encoded = query["u"][0]
                    if not encoded.startswith("a1"):
                        return
                    target = base64.urlsafe_b64decode(encoded[2:] + "===").decode()
                url = public_url(target)
            except (ValueError, KeyError, UnicodeError):
                return
            if len(self.rows) < 16 and not any(row["url"] == url for row in self.rows):
                self.rows.append(dict(url=url, title="", snippet=""))
                self.capture = "title"
        elif self.rows and ("result-snippet" in classes or tag == "p"):
            self.capture = "snippet"

    def handle_endtag(self, tag):
        if tag == "h2":
            self.heading = False
        if tag in ("a", "p", "td", "h2"):
            self.capture = None

    def handle_data(self, data):
        if self.capture:
            row = self.rows[-1]
            row[self.capture] = (row[self.capture] + data)[:600]


def web_results(query):
    params = urlencode({"q": query})
    for base in ("https://lite.duckduckgo.com/lite/?", "https://www.bing.com/search?"):
        try:
            _, _, html = fetch(base + params, 3)
            parser = Results()
            parser.feed(html)
            hits = [dict(url=row["url"], title=clean(row["title"])[:220], snippet=clean(row["snippet"])[:450])
                    for row in parser.rows if clean(row["title"])]
            if hits:
                return hits[:12]
        except (ValueError, OSError, http.client.HTTPException, TypeError):
            continue
    return []


def wiki_results(query):
    lang = next((code for script, code in (("[א-ת]", "he"), ("[ء-ي]", "ar"), ("[а-яА-Я]", "ru"),
                                           ("[ぁ-ヿ]", "ja"), ("[가-힣]", "ko"), ("[一-龥]", "zh"))
                 if re.search(script, query)), "en")
    wiki = "https://" + lang + ".wikipedia.org"
    args = dict(action="query", generator="search", gsrsearch=query, gsrlimit=5, format="json",
                prop="langlinks", lllang="en", llprop="url")
    _, _, raw = fetch(wiki + "/w/api.php?" + urlencode(args), 3)
    pages = sorted(json.loads(raw)["query"]["pages"].values(), key=lambda p: p.get("index", 100))
    results = []
    for item in pages:
        title = clean(item["title"])
        url = public_url(wiki + "/wiki/" + quote(title.replace(" ", "_")))
        results.append(dict(title=title[:220], url=url, snippet=""))
        for link in item.get("langlinks", [])[:1]:
            # The linked title is useful for local ranking. It never
            # becomes an outbound query to another search provider.
            if link["lang"] == "en" and urlsplit(link["url"]).hostname == "en.wikipedia.org":
                results.append(dict(title=clean(link["*"])[:220], url=public_url(link["url"]),
                                    snippet=title[:220], alias=title[:220]))
    return results


def iso_date(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    match = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[Tt ])", value)
    if match:
        try:
            return date(*map(int, match.groups())).isoformat()
        except ValueError:
            pass
    # Keep partial publication dates at their original precision.
    if re.fullmatch(r"(19|20)\d{2}(?:-(?:0[1-9]|1[0-2]))?", value):
        return value
    match = re.match(r"^(?:(\d\d?)\s+)?([a-z]{3,9})\.?\s+(?:(\d\d?),?\s+)?((?:19|20)\d\d)\b", value, re.I)
    if match:
        before, name, after, year = match.groups()
        for month in range(1, 13):
            if name.title() in (calendar.month_name[month], calendar.month_abbr[month]):
                if before and after:
                    return None
                if not before and not after:
                    return f"{year}-{month:02}"
                try:
                    return date(int(year), month, int(before or after)).isoformat()
                except ValueError:
                    return None
    return None


def papers(query, recent):
    # Public metadata is used only to locate originals. A DOI or index hit
    # is never a substitute for successfully reading the paper or abstract.
    today = date.today()
    filters = ["is_retracted:false", "to_publication_date:" + today.isoformat()]
    if recent:
        filters.append("from_publication_date:" + (today - timedelta(days=365)).isoformat())
    params = dict(search=query, per_page=6, filter=",".join(filters),
                  select="title,publication_date,doi,primary_location,best_oa_location")
    url, mime, raw = fetch("https://api.openalex.org/works?" + urlencode(params), 3)
    if urlsplit(url).hostname != "api.openalex.org" or mime != "application/json":
        return []
    results = []
    for row in json.loads(raw)["results"][:6]:
        title = clean(row.get("title") or "")[:220]
        published = iso_date(row.get("publication_date"))
        if not title or not published or published > today.isoformat():
            continue
        free = row.get("best_oa_location") or {}
        primary = row.get("primary_location") or {}
        for raw_url in (free.get("landing_page_url"), free.get("pdf_url"),
                        primary.get("landing_page_url"), row.get("doi")):
            if not raw_url:
                continue
            try:
                target = public_url(raw_url)
            except (ValueError, UnicodeError):
                continue
            results.append(dict(title=title, url=target, snippet="", publishedAt=published,
                                index="openalex"))
            break
    return results


def optional(work, *args):
    try:
        return work(*args)
    except (ValueError, KeyError, OSError, http.client.HTTPException, TypeError, AttributeError):
        return []


def search(query):
    if (not query.strip() or len(query) > 240 or clean(query) != query
            or re.search(r"(?:@|://|[/\\]Users[/\\]|-----BEGIN|\b(?:password|bearer|token|api_?key)\s*[:=]|\S{64})", query, re.I)):
        raise ValueError()
    now = str(date.today().year)
    recent = now in query or re.search(r"\b(?:recent|latest|newest|current)\b|עדכני|אחרונ", query, re.I)
    scholarly = re.search(r"\b(?:academic|studies|papers?|peer.reviewed|journals?|scientific|research|doi|arxiv)\b|מחקר|מאמרים", query, re.I)
    # The caller has already restricted this to a public search topic.
    # A date added by the planner is a filter, not part of a paper title.
    subject = query.removesuffix(" " + now).strip()
    with ThreadPoolExecutor(max_workers=2) as pool:
        indexed = None
        if scholarly or (recent and re.search("[A-Za-z]{3}", subject)):
            indexed = pool.submit(optional, papers, subject, recent)
        hits = web_results(query)
        if indexed is not None:
            hits.extend(indexed.result())
    if len(hits) < 3:
        hits.extend(optional(wiki_results, subject))
    return hits[:20]


class Article(HTMLParser):
    skip = set("script style noscript svg template nav footer form button iframe object canvas dialog aside select video audio".split())
    block = set("p div section header main article br li tr h1 h2 h3 h4 h5 h6 pre blockquote dt dd figure figcaption".split())
    void = set("area base br col embed hr img input link meta param source track wbr".split())

    def __init__(self, url):
        super().__init__()
        self.url = url
        self.title = []
        self.in_title = False
        self.skipping = []
        self.content = []
        self.article = []
        self.main = 0
        self.links = {}
        self.link = None
        self.dates = {}
        self.structured = None
        self.paper_title = ""

    def date_field(self, key, value):
        parsed = iso_date(value)
        if parsed and parsed <= (date.today() + timedelta(days=1)).isoformat():
            self.dates.setdefault(key, parsed)

    def metadata(self, data):
        key = (data.get("property") or data.get("name") or data.get("itemprop") or "").lower()
        value = data.get("content") or data.get("datetime") or ""
        if key in ("article:published_time", "citation_date", "citation_publication_date",
                   "datepublished", "dc.date.issued", "dcterms.issued", "pubdate"):
            self.date_field("publishedAt", value)
        elif key in ("article:modified_time", "datemodified", "dcterms.modified", "og:updated_time"):
            self.date_field("updatedAt", value)
        elif key == "citation_title":
            self.paper_title = clean(value)[:220]
        elif key == "citation_pdf_url" and value and len(self.links) < 160:
            try:
                self.links[public_url(urljoin(self.url, value))] = self.paper_title or "Full text PDF"
            except (ValueError, UnicodeError):
                pass

    def structured_dates(self):
        # Only date fields from a single article schema. Never evaluate code
        # or import unrelated JSON-LD nodes such as recommendations.
        if not self.structured:
            return
        try:
            node = json.loads("".join(self.structured))
            values = node.get("@graph", [node]) if isinstance(node, dict) else node
            if not isinstance(values, list) or len(values) > 80:
                return
            articles = [obj for obj in values if isinstance(obj, dict) and obj.get("@type") in
                        ("Article", "ScholarlyArticle", "TechArticle", "NewsArticle", "BlogPosting", "Report")]
            if len(articles) == 1:
                self.date_field("publishedAt", articles[0].get("datePublished"))
                self.date_field("updatedAt", articles[0].get("dateModified"))
        except (ValueError, RecursionError):
            pass

    def add(self, value):
        self.content.append(value)
        if self.main:
            self.article.append(value)

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if not self.skipping:
            if tag == "script" and data.get("type") == "application/ld+json":
                self.structured = []
            if tag in ("meta", "time"):
                self.metadata(data)
        if tag not in self.void and (tag in self.skip or "hidden" in data or data.get("aria-hidden") == "true"
                                    or data.get("role") in ("navigation", "banner", "contentinfo", "dialog")
                                    or self.skipping and tag == self.skipping[-1]):
            self.skipping.append(tag)
        if self.skipping:
            return
        if tag == "title":
            self.in_title = True
        elif tag in ("main", "article"):
            self.main += 1
        elif tag == "a":
            self.link = None
            href = (data.get("href") or "").strip()
            if href and not href.startswith("#") and len(self.links) < 160 and len(href) <= 2048:
                try:
                    url = public_url(urljoin(self.url, href))
                    if url != self.url and url not in self.links:
                        self.link = url
                        self.links[url] = ""
                except (ValueError, UnicodeError):
                    pass
        if tag in self.block:
            self.add("\n")
        elif tag in ("td", "th"):
            self.add(" | ")

    def handle_endtag(self, tag):
        if tag == "script" and self.structured is not None:
            self.structured_dates()
            self.structured = None
        if self.skipping:
            if self.skipping[-1] == tag:
                self.skipping.pop()
            return
        if tag == "title":
            self.in_title = False
        elif tag in ("main", "article"):
            self.main = max(0, self.main - 1)
        elif tag == "a":
            self.link = None
        if tag in self.block:
            self.add("\n")

    def handle_data(self, data):
        if self.structured is not None and len(data) <= 131072 and len(self.structured) < 2:
            self.structured.append(data)
        if self.skipping:
            return
        if self.in_title:
            self.title.append(data)
            return
        self.add(re.sub(r"\s+", " ", data))
        if self.link:
            self.links[self.link] = (self.links[self.link] + data)[:180]

    def result(self):
        selected = "".join(self.article)
        if len(clean(selected)) < 350:
            selected = "".join(self.content)
        text = "\n".join(line for line in map(clean, selected.splitlines()) if line)
        for match in re.finditer(
                r"(?:^|\n|[|·] )((?:first )?published(?: date)?|(?:last )?updated|פורסם|עודכן)"
                r"(?: on| ב)?\s*[:־-]?\s*([^\n|·]{4,45})", text[:1500], re.I):
            label, value = match.groups()
            key = "updatedAt" if ("updated" in label.lower() or "עודכן" in label) else "publishedAt"
            self.date_field(key, value)
        title = self.paper_title or clean("".join(self.title))[:240]
        if re.match(r"^(?:just a moment|access denied|captcha|security check|checking your browser|verify you are human|robot check)", title, re.I):
            raise ValueError()
        return title, text, [dict(url=url, title=clean(label)) for url, label in self.links.items() if clean(label)]


def read(url):
    url, mime, body = fetch(url)
    title = urlsplit(url).hostname
    links = []
    dates = {}
    retrieved = int(time.time() * 1000)
    if mime == "application/pdf":
        return dict(url=url, title=title + " · PDF", pdf=base64.b64encode(body).decode(), links=[], retrievedAt=retrieved)
    if mime in ("text/html", "application/xhtml+xml"):
        article = Article(url)
        article.feed(body)
        article.close()
        name, body, links = article.result()
        title = name or title
        dates = article.dates
    else:
        body = "\n".join(map(clean, body[:120000].splitlines()))
    if len(body.strip()) < 45:
        raise ValueError()
    return dict(url=url, title=title, text=body[:100000], links=links, retrievedAt=retrieved, **dates)


def main(request):
    value = request["value"]
    match request["op"]:
        case "web_search":
            return search(value)
        case "web_photo":
            return commons(value)
        case "web_photo_2":
            return commons(value, 1)
        case "web_read":
            return read(value)
        case "web_open":
            url = public_url(value)
            addresses(urlsplit(url).hostname)
            return url
        case _:
            raise ValueError()


if __name__ == "__main__":
    try:
        print(json.dumps(main(json.load(sys.stdin)), ensure_ascii=False))
    except Exception:
        sys.exit(1)
