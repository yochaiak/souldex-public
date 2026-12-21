"""Wikimedia Commons lookup embedded with the desktop's public HTTPS reader.
Only the user's public subject crosses the boundary. A fixed Wikimedia API
selects metadata, and a second fixed Wikimedia host serves a bounded JPEG.
"""
from html import unescape


def _wiki_pages(host, **query):
    endpoint = "https://" + host + "/w/api.php?"
    url, mime, body = fetch(endpoint + urlencode(dict(action="query", format="json", formatversion=2, **query)), 3)
    if urlsplit(url).hostname != host or mime != "application/json":
        return []
    pages = json.loads(body).get("query", {}).get("pages", [])
    return sorted(pages, key=lambda page: page.get("index", 999))


def _titles(topic, language):
    variants = [topic]
    if language == "he":
        words = topic.split()
        # Hebrew definiteness can appear on every word of a noun phrase.
        # Test the full phrase before progressively shorter title suffixes.
        for n in (len(words), 2, 3):
            if n > len(words):
                continue
            phrase = words[-n:]
            variants.extend([" ".join(phrase), " ".join(
                w[1:] if len(w) > 3 and w.startswith("ה") else w for w in phrase)])
        variants = list(dict.fromkeys(variants))
        # Alternate spellings of an internal yod or vav can lead to a
        # disambiguation page. Try full and reduced spellings as redirects,
        # without sending any context beyond the current public subject.
        if topic.startswith("ה") and len(topic) > 3 and topic[1:] not in variants:
            variants.append(topic[1:])
        for _ in range(2):
            for base in variants.copy():
                for match in re.finditer(r"(?<=[א-ת])([יו])\1?(?=[א-ת])", base):
                    replacement = match[1] * (3 - len(match[0]))
                    value = base[:match.start()] + replacement + base[match.end():]
                    if value not in variants and len(variants) < 8:
                        variants.append(value)
    while len(variants) > 1 and len(quote("|".join(variants))) > 1390:
        variants.pop()
    return "|".join(variants)


def _images(names, opts):
    titles = []
    for name in names:
        if "|" in name or not re.search(r"\.jpe?g$", name, re.I):
            continue
        key = "File:" + name.replace("_", " ")
        if key not in titles and len(quote("|".join(titles + [key]))) < 1450:
            titles.append(key)
        if len(titles) == 8:
            break
    if titles:
        pages = _wiki_pages("commons.wikimedia.org", titles="|".join(titles), **opts)
        by_title = {p["title"]: p for p in pages}
        for title in titles:
            if title in by_title:
                yield by_title[title]


def _article_photos(topic, names, translated_names, opts):
    # Article images can include tangential illustrations. Prefer a picture
    # used across languages, or a camera image whose title matches the
    # subject. Never emit EXIF or the names of unrelated article links.
    shared = set(names).intersection(translated_names)
    parts = re.findall(r"[^\W_]+", topic.casefold())
    terms = set(parts)
    if 2 <= len(parts) <= 5:
        terms.add("".join(word[0] for word in parts))

    def affinity(name):
        words = set(re.findall(r"[^\W_]+", name.casefold()))
        return 4 * (name in shared) + 2 * len(terms.intersection(words))

    def quality(page):
        info = (page.get("imageinfo") or [{}])[0]
        camera = any(field.get("name") in ("ExposureTime", "FocalLength") for field in info.get("metadata", []))
        width, height = info.get("width", 0), info.get("height", 0)
        label = info.get("extmetadata", {}).get("ImageDescription", {}).get("value", "")
        caption = clean(re.sub("<[^>]*>", " ", label))
        concise = 3 <= len(caption.split()) <= 15 and len(caption) <= 180
        return (affinity(page["title"][5:]) + int(camera) + int(width >= 1400)
                + int(1 < width / max(height, 1) < 2) + int(concise)
                + int(concise and min(width, height) >= 1600)
                - 2 * (len(caption) > 180))

    files = sorted(dict.fromkeys(names + translated_names), key=affinity, reverse=True)
    options = {**opts, "iiprop": opts["iiprop"]+"|metadata",
               "iiextmetadatafilter": opts["iiextmetadatafilter"]+"|ImageDescription"}
    for page in sorted(_images(files, options), key=quality, reverse=True):
        if quality(page) >= 3:
            yield page


def _candidates(topic):
    common = "commons.wikimedia.org"
    opts = dict(prop="imageinfo", iiprop="url|mime|size|extmetadata", iiurlwidth=960, iiurlheight=960,
                iiextmetadatafilter="LicenseShortName|LicenseUrl|Artist|Attribution|Restrictions")
    # Localized article titles can identify the right Commons file even
    # when the filename and its English description use a different script.
    language = next((lang for pattern, lang in (
        ("[א-ת]", "he"), ("[ء-ي]", "ar"), ("[а-яА-Я]", "ru"), ("[ぁ-ヿ]", "ja"),
        ("[가-힣]", "ko"), ("[一-龥]", "zh")) if re.search(pattern, topic)), "en")
    related, other, translated = [], [], ""
    if language != "en" or len(topic.split()) <= 5:
        try:
            titles = _titles(topic, language)
            hits = _wiki_pages(language + ".wikipedia.org", titles=titles, redirects=1,
                               prop="pageimages|pageprops|langlinks|images", piprop="name", imlimit=50,
                               ppprop="disambiguation", lllang="en")
            order = {name.casefold(): i for i, name in enumerate(titles.split("|"))}
            relevant = [p for p in hits if p.get("ns") == 0 and "missing" not in p and
                        "disambiguation" not in p.get("pageprops", {})]
            relevant.sort(key=lambda p: order.get(p["title"].casefold(), 99))
            if relevant:
                article = relevant[0]
                # Follow a verified interlanguage link. No generated terms
                # or local context are sent to an external translation API.
                translated = next((item["title"] for item in article.get("langlinks", [])
                                   if item["lang"] == "en" and re.fullmatch(r"[\w .,'’-]{2,120}", item["title"])), "")
                related = [item["title"].split(":", 1)[-1] for item in article.get("images", [])
                           if item.get("ns") == 6]
                yield from _images([article.get("pageimage", "")], opts)
                if translated and language != "en":
                    linked = _wiki_pages("en.wikipedia.org", titles=translated, redirects=1,
                                         prop="images|pageimages", imlimit=50, piprop="name")
                    other = [item["title"].split(":", 1)[-1] for p in linked for item in p.get("images", [])
                             if item.get("ns") == 6]
                    yield from _images([p.get("pageimage", "") for p in linked], opts)
        except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
            pass
    subject = translated or topic
    try:
        yield from _article_photos(subject, related, other, opts)
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        pass
    try:
        results = _wiki_pages(common, generator="search", gsrsearch='filemime:image/jpeg intitle:"' + subject + '"',
                              gsrnamespace=6, gsrlimit=10, **opts)
        # A subject-centered title is preferable to a tangential mention.
        results.sort(key=lambda p: (not p["title"][5:].casefold().startswith(subject.casefold()), p["index"]))
        yield from results
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        yield from _images(related, opts)


def _jpeg_size(data):
    if not data.startswith(b"\xff\xd8\xff") or not data.endswith(b"\xff\xd9"):
        raise ValueError()
    offset = 2
    for _ in range(80):
        if offset + 9 > len(data) or data[offset] != 255:
            break
        code = data[offset+1]
        count = int.from_bytes(data[offset+2:offset+4], "big")
        if count < 2 or offset + 2 + count > len(data):
            break
        if code in (0xc0, 0xc1, 0xc2):
            h = int.from_bytes(data[offset+5:offset+7], "big")
            w = int.from_bytes(data[offset+7:offset+9], "big")
            if min(w, h) >= 120 and max(w, h) <= 1920 and w*h <= 1800000:
                return w, h
            break
        offset += count + 2
    raise ValueError()


def _photo(item, skip=False):
    if item.get("ns") != 6 or item.get("imagerepository") != "local":
        return
    info = item["imageinfo"][0]
    if info["mime"] != "image/jpeg":
        return
    source = public_url(info["descriptionurl"])
    if not source.startswith("https://commons.wikimedia.org/wiki/File:"):
        return
    meta = info["extmetadata"]
    def label(key):
        return clean(unescape(re.sub(r"<[^>]*>", " ", meta.get(key, {}).get("value", ""))))
    name = label("LicenseShortName")
    credit = label("Attribution") or label("Artist")
    title = clean(item["title"][5:])
    if not title or len(title) > 320 or len(credit) > 500 or label("Restrictions"):
        return
    if re.search(r"\b(?:nudity|nudes?|naked|topless|sex|sexual|porn|erotic|nsfw|genitals?)\b",
                 title.replace("_", " "), re.I):
        return
    if name in ("Public domain", "CC0"):
        license_url = "https://creativecommons.org/publicdomain/" + ("zero" if name == "CC0" else "mark") + "/1.0/"
    elif re.fullmatch(r"CC BY(?:-SA)? [1234]\.[05]", name) and credit:
        license_url = label("LicenseUrl").replace("http://", "https://").rstrip("/") + "/"
        if not re.fullmatch(r"https://creativecommons.org/licenses/by(?:-sa)?/[1234]\.[05]/(?:[a-z-]+/)?", license_url):
            return
    else:
        return
    # Do not accept arbitrary origins or follow redirects when loading bytes.
    link = urlsplit(public_url(info["thumburl"].split("?")[0]))
    if link.hostname not in ("upload.wikimedia.org", "thumb.wikimedia.org") or not re.fullmatch(
            r"/wikipedia/commons/thumb/[a-f0-9]/[a-f0-9]{2}/[^/]+/\d+px-[^/]+\.jpe?g", link.path, re.I):
        return
    if skip:
        return True
    conn = PublicHTTPS(link.hostname, context=ssl.create_default_context(), timeout=4)
    try:
        conn.request("GET", link.path, headers={"User-Agent": HEADERS["User-Agent"], "Accept": "image/jpeg"})
        with conn.getresponse() as response:
            if response.status != 200 or response.headers.get_content_type() != "image/jpeg":
                return
            data = response.read(768*1024 + 1)
            if len(data) > 768*1024:
                return
            width, height = _jpeg_size(data)
            return dict(title=title, source=source, credit=credit, license=name, licenseUrl=license_url,
                        data=base64.b64encode(data).decode(), width=width, height=height)
    finally:
        conn.close()


def commons(topic, index=0):
    if (len(topic) > 160 or not topic or clean(topic) != topic or not any(c.isalpha() for c in topic)
            or any(not (c.isalnum() or c in " -'’.,״׳") for c in topic)
            or re.search(r"\d{6}|\S{40}|\b(?:private|secret|token|bearer|password|localhost)\b", topic, re.I)):
        raise ValueError()
    seen = set()
    for page in _candidates(topic):
        if page.get("pageid") in seen:
            continue
        seen.add(page.get("pageid"))
        try:
            photo = _photo(page, skip=index > 0)
            if photo:
                if index:
                    index -= 1
                    continue
                return photo
        except (OSError, ValueError, KeyError, TypeError, IndexError, http.client.HTTPException):
            continue
    raise ValueError()
