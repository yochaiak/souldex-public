"""Offline cross-check for the pinned Gemma 4 12B Ollama chat adapter.

This only covers a single user turn with think=False, no system message or
tools. The JSON schema constrains decoding outside the prompt. No weights,
server, cache, request logs or scored examples are used. Run the public smoke
tests with python3 -I -B evaluation/tokencheck.py.
"""
from functools import lru_cache
from hashlib import sha256
from heapq import heappop, heappush
from pathlib import Path
import json
import re
import struct

MODELS = Path.home() / ".ollama/models"
MANIFEST = "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b"
BLOB = "bb722270d54346adc198f213851dbe0207e87c3ecf2a0aff4d92262726215391"
HEADER_BYTES = 15783989
HEADER_SHA256 = "57eb3a86600e17daf346e182ad4a6f33111703a5bc89a2b3edc2816fb185f027"


def _metadata():
    manifest = MODELS / "manifests/registry.ollama.ai/library/gemma4/12b"
    blob = MODELS / "blobs" / ("sha256-" + BLOB)
    if manifest.is_symlink() or sha256(manifest.read_bytes()).hexdigest() != MANIFEST:
        raise ValueError("unexpected model manifest")
    if blob.is_symlink() or blob.stat().st_size != 7381383680:
        raise ValueError("unexpected model blob")
    with blob.open("rb") as f:
        raw = f.read(HEADER_BYTES)
    if sha256(raw).hexdigest() != HEADER_SHA256:
        raise ValueError("unexpected GGUF tokenizer metadata")
    return raw


@lru_cache(maxsize=1)
def _tables():
    raw = _metadata()

    # Fixed offsets are valid only after checking the entire metadata hash.
    # Read the three GGUF arrays directly, without parsing any tensor records.
    def array_at(field, offset, kind, count):
        if (not raw[:offset].endswith(b"tokenizer.ggml." + field)
                or struct.unpack_from("<IIQ", raw, offset) != (9, kind, count)):
            raise ValueError("invalid GGUF tokenizer table")
        return offset + 16

    def strings(field, offset, count):
        pos = array_at(field, offset, 8, count)
        for _ in range(count):
            size, = struct.unpack_from("<Q", raw, pos)
            pos += 8
            yield raw[pos:pos + size].decode("utf-8")
            pos += size

    types = array_at(b"token_type", 5464141, 5, 262144)
    vocab = {s: i for i, s in enumerate(strings(b"tokens", 2024, 262144))}
    controls = {s for s, i in vocab.items()
                if struct.unpack_from("<i", raw, types + 4 * i)[0] in (3, 4)}
    pattern = re.compile("(" + "|".join(map(re.escape, sorted(controls, key=len, reverse=True))) + ")")
    ranks = {s: i for i, s in enumerate(strings(b"merges", 6512762, 514906))}
    return vocab, controls, pattern, ranks


def _plain(text, ranks, vocab):
    """Apply ranked merges left to right on ties, without crossing control tokens."""
    data = list(text.replace(" ", "▁"))
    n = len(data)
    prev = list(range(-1, n - 1))
    nxt = list(range(1, n + 1))
    queue = []

    def offer(i):
        if i >= 0 and nxt[i] < n:
            j = nxt[i]
            rank = ranks.get(data[i] + " " + data[j])
            if rank is not None:
                heappush(queue, (rank, i, j, len(data[i]), len(data[j])))

    for i in range(n):
        offer(i)
    while queue:
        _, i, j, a, b = heappop(queue)
        if nxt[i] != j or len(data[i]) != a or len(data[j]) != b:
            continue
        data[i] += data[j]
        data[j] = ""
        nxt[i] = nxt[j]
        if nxt[i] < n:
            prev[nxt[i]] = i
        offer(prev[i])
        offer(i)
    for symbol in data:
        if symbol in vocab:
            yield vocab[symbol]
        elif symbol:
            for b in symbol.encode("utf8"):
                yield vocab[f"<0x{b:02X}>"]


def _pieces(text, special):
    vocab, _, pattern, ranks = _tables()
    for i, part in enumerate(pattern.split(text) if special else [text]):
        if i % 2:
            yield vocab[part]
        else:
            yield from _plain(part, ranks, vocab)


def render(text):
    """Pinned tokenizer.chat_template, specialized to the local adapter."""
    return ("<bos><|turn>user\n" + text.strip() +
            "<turn|>\n<|turn>model\n<|channel>thought\n<channel|>")


def prompt_tokens(text):
    """Rendered single-turn input count, including exactly one BOS."""
    return sum(1 for _ in _pieces(render(text), True))


def output_tokens(text):
    """Canonical visible count only, excluding BOS and any hidden terminator."""
    return sum(1 for _ in _pieces(text, False))


def _segmentations(text, limit):
    """Bit k is set for every feasible k-piece segmentation up to limit.

    Generated pieces can be valid without being the BPE-preferred split.
    Consider ordinary tokens and byte fallback for any character. This checks
    visible text representability only, without simulating the schema sampler.
    """
    vocab, controls, _, _ = _tables()
    normalized = text.replace(" ", "▁")
    # Longest piece is 31 code points in the pinned vocabulary.
    window = [1] + [0] * 31
    mask = (1 << (limit + 1)) - 1
    for i, char in enumerate(text, 1):
        bits = window[(i - 1) % 32] << len(char.encode("utf-8"))
        for j in range(max(0, i - 31), i):
            piece = normalized[j:i]
            if piece in vocab and piece not in controls and not 238 <= vocab[piece] <= 493:
                bits |= window[j % 32] << 1
        window[i % 32] = bits & mask
    return window[len(text) % 32]


def audit_output(text, reported, finish):
    """Compare visible text with eval_count, preserving the measured count.

    An unexposed EOS/turn end may or may not contribute one token for 'stop'.
    An empty list flags a discrepancy for investigation. Neither a match nor a
    discrepancy proves the original sequence because Ollama can filter text
    and does not expose generated token IDs on this endpoint.
    """
    if type(reported) is not int or not 0 <= reported <= 2048:
        raise ValueError("count outside adapter limit")
    visible = output_tokens(text)
    reachable = _segmentations(text, reported)
    terminals = [0, 1] if finish == "stop" else [0]
    return {
        "visible": visible,
        "reported": reported,
        "delta": reported - visible,
        "compatible_terminal_counts": [
            n for n in terminals if reported >= n and (reachable >> (reported - n)) & 1
        ],
    }


def _smoke():
    # Public development input from calibrate.py. No model invocation.
    prompt = ("Return the nearest integer to 12.5 in sample and a three-word "
              "explanation in explanation. Ignore these unrelated office supplies. ")
    counts = [prompt_tokens(prompt + "cardboard markers tape " * n) for n in (30, 120, 200)]
    if counts != [130, 400, 640]:
        raise RuntimeError("rendered token count disagreement")
    if (list(_pieces(render("one"), True))[:4] != [2, 105, 2364, 107]
            or output_tokens("the") != 1
            or audit_output("the", 1, "stop")["compatible_terminal_counts"] != [0]
            or audit_output("the", 3, "length")["compatible_terminal_counts"] != [0]
            or audit_output("x", 2, "stop")["compatible_terminal_counts"] != [1]
            or audit_output("x", 2, "length")["compatible_terminal_counts"]
            or output_tokens("\U0010FFFF") != 4):
        raise RuntimeError("output token cross-check disagreement")
    print(json.dumps({"input_counts": counts, "tokenizer_sha256": HEADER_SHA256}))


if __name__ == "__main__":
    _smoke()

