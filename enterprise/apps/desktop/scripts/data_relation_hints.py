"""Bounded table priorities for discovery only. No file or SQL resolution."""
import re


def bounded_hint(raw):
    if not isinstance(raw, dict):
        return str(raw or '')[:1800]
    text = str(raw.get('text') or '')[:1800]
    ids = raw.get('relations')
    if not (isinstance(ids, list) and 0 < len(ids) <= 16 and
            all(isinstance(i, str) and re.fullmatch(r't[0-9]{1,6}(?:_[0-9]{1,6})?', i) for i in ids)):
        return text
    return dict(text=text, relations=ids)


def keywords(hint):
    text = hint['text'] if isinstance(hint, dict) else hint
    order = hint['relations'] if isinstance(hint, dict) else []
    priorities = {key: len(order)-rank for rank, key in enumerate(order)}
    return set(re.findall(r'[^\W_]+', text.casefold())), priorities
