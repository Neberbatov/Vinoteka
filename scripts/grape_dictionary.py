"""Read-only dictionary adapters and conservative normalization of label blends."""
import json
import re
from urllib.request import Request

PERCENT = r'\d{1,3}(?:[.,]\d+)?\s*%'
PART = re.compile(rf'^(\s*(?:{PERCENT}\s*)?)(.*?)(\s*(?:\(?{PERCENT}\)?)?\s*)$')
# A decimal comma in a percentage is not a blend separator.
BLEND = re.compile(r'([;/+\n]|(?<!\d),|,(?!\d+\s*%))')


def normalize_grapes(value, lookup):
    if not isinstance(value, str) or not value.strip() or lookup is None:
        return value
    parts = BLEND.split(value)
    segments = [(i, m) for i in range(0, len(parts), 2)
                if (m := PART.fullmatch(parts[i])) and m[2]]
    if not 1 <= len(segments) <= 32:
        return value
    try:
        matches = lookup([m[2] for _, m in segments])
    except Exception:
        return value
    if not isinstance(matches, list) or len(matches) != len(segments):
        return value
    for (i, m), name in zip(segments, matches):
        if isinstance(name, str) and name.strip():
            parts[i] = m[1] + name + m[3]
    return ''.join(parts)


def normalize_grape_field(label, lookup):
    if 'grape' in label:
        return {**label, 'grape': normalize_grapes(label['grape'], lookup)}
    return label


def database_lookup(connect):
    def lookup(names):
        with connect() as db:
            row = db.execute('select vinoteka_pairing.grape_exact(%s::text[])', (names,)).fetchone()
            return row[0] if row else None
    return lookup


def rest_lookup(url, key, open_request):
    def lookup(names):
        req = Request(f'{url}/rest/v1/rpc/vinoteka_grape_exact',
                      data=json.dumps({'names': names}).encode(),
                      headers={'apikey': key, 'Content-Type': 'application/json'})
        with open_request(req, timeout=3) as response:
            return json.loads(response.read(32768))
    return lookup
