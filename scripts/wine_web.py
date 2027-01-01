"""Read-only, source-linked wine enrichment. Search hits are discovery only."""

import base64
import binascii
import json
import re
import unicodedata
from dataclasses import dataclass, field
from decimal import Decimal
from html.parser import HTMLParser
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree

SEARCH_ENDPOINT = 'https://searchapi.api.cloud.yandex.net/v2/web/search'
MAX_SEARCH_BYTES = 500_000
MAX_PAGE_BYTES = 1_000_000
MAX_PAGES = 4
TIMEOUT = 4
YEAR = r'(?:18\d{2}|19\d{2}|20\d{2}|2100)'
FIELDS = ('country', 'region', 'grape', 'style', 'abv', 'volume')
ROW_KEYS = {
    'producer': ('producer', 'winery', 'производитель', 'винодельня'),
    'vintage': ('vintage', 'harvest year', 'год урожая'),
    'country': ('country of origin', 'страна происхождения'),
    'region': ('appellation', 'wine region', 'апелласьон', 'винодельческий регион'),
    'grape': ('grape varieties', 'grape variety', 'сорт винограда', 'сорта винограда'),
    'style': ('wine style', 'wine type', 'тип вина'),
    'abv': ('abv', 'alcohol by volume', 'крепость'),
    'volume': ('bottle size', 'volume', 'объём', 'объем'),
}
ROW_FIELDS = {label: key for key, labels in ROW_KEYS.items() for label in labels}


@dataclass(frozen=True)
class Enrichment:
    fields: dict[str, str] = field(default_factory=dict)
    sources: dict[str, str] = field(default_factory=dict)
    ambiguous: bool = False


@dataclass(frozen=True)
class PrimarySource:
    """An independently verified producer-to-domain association, not search data.

    Default layout expects explicit labeled rows inside the main wine article.
    Only add a producer page prefix, never a marketplace/search/category prefix.
    """
    host: str
    path_prefix: str
    layout: str = 'article'


TRUSTED_SOURCES = {
    'tablas creek vineyard': (PrimarySource('tablascreek.com', '/wines/', 'tablas'),),
    'tablas creek': (PrimarySource('tablascreek.com', '/wines/', 'tablas'),),
}


def _text(value):
    if not isinstance(value, str) or any(unicodedata.category(c) in ('Cc', 'Cf') and c not in '\t\r\n' for c in value):
        return ''
    text = ' '.join(value.split())
    return text if len(text) <= 180 else ''


def _key(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def _volume(value):
    match = re.fullmatch(r'([0-9]{1,4}(?:[.,][0-9]{1,3})?)\s*(ml|cl|l|мл|сл|л)', _key(value))
    if match:
        factor = {'ml': 1, 'мл': 1, 'cl': 10, 'сл': 10, 'l': 1000, 'л': 1000}
        amount = Decimal(match[1].replace(',', '.')) * factor[match[2]]
        if amount > 0:
            return amount
    return None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _trusted(url, source):
    try:
        parsed = urlsplit(url)
    except ValueError:
        return False
    return (parsed.scheme == 'https' and parsed.netloc == source.host
            and parsed.path.startswith(source.path_prefix) and parsed.path != source.path_prefix
            and not parsed.query and not parsed.fragment
            and bool(re.fullmatch(r'(?:/[A-Za-z0-9_-]+)+/?', parsed.path))
            and not any(c.isspace() for c in url))


def _read(opener, request, size, content_types):
    with opener(request, timeout=TIMEOUT) as response:
        if response.geturl() != request.full_url or response.headers.get_content_type() not in content_types:
            raise ValueError('Unexpected response URL or content type')
        payload = response.read(size + 1)
        encoding = response.headers.get_content_charset() or 'utf-8'
    if len(payload) > size:
        raise ValueError('Response too large')
    return payload, encoding


def _search(opener, identity, sources, api_key, folder_id):
    expression = ' | '.join('site:' + host for host in sorted({s.host for s in sources}))
    name, producer, year = identity
    name, producer = (re.sub(r'[^\w]+', ' ', value).strip() for value in (name, producer))
    search_type = 'SEARCH_TYPE_RU' if re.search(r'[а-яё]', name + producer, re.I) else 'SEARCH_TYPE_COM'
    params = {
        'folderId': folder_id,
        'query': {'searchType': search_type, 'queryText': f'"{name}" "{producer}" {year} ({expression})'},
        'responseFormat': 'FORMAT_XML',
        'groupSpec': {'groupMode': 'GROUP_MODE_FLAT', 'groupsOnPage': '12', 'docsInGroup': '1'},
    }
    req = Request(SEARCH_ENDPOINT, data=json.dumps(params).encode(), headers={
        'Authorization': f'Api-Key {api_key}', 'Content-Type': 'application/json',
    })
    body, _ = _read(opener, req, MAX_SEARCH_BYTES, {'application/json'})
    xml = base64.b64decode(json.loads(body)['rawData'], validate=True)
    # No DTD/entity declarations or alternate encodings that obscure them.
    xml = xml.decode('utf-8')
    if '<!' in xml:
        raise ValueError('Unexpected XML declaration')
    root = ElementTree.fromstring(xml)
    return [doc.findtext('url', '') for doc in root.findall('./response/results/grouping/group/doc')]


class _WinePage(HTMLParser):
    """Collect visible leaf blocks from the wine details, never page metadata."""
    LEAVES = frozenset({'h1', 'h3', 'h4', 'li', 'dt', 'dd', 'th', 'td'})
    GROUPS = {'tr': ('th', 'td'), 'dl': ('dt', 'dd')}
    IGNORE = frozenset({'script', 'style', 'template', 'noscript', 'svg', 'iframe', 'nav', 'footer', 'aside'})
    VOID = frozenset({'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'})

    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.blocks = []
        self.headlines = []
        self.articles = 0
        self.article_headlines = []
        self.rows = []
        self.layout = source.layout

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        parent = self.stack[-1] if self.stack else None
        hidden = (tag in self.IGNORE or 'hidden' in attrs or attrs.get('aria-hidden') == 'true'
                  or bool(re.search(r'(?:display\s*:\s*none|visibility\s*:\s*hidden)', attrs.get('style') or '', re.I))
                  or (parent is not None and parent[1]))
        area = (parent is not None and parent[2]) or (
            tag == 'div' and 'wines_page__details' in (attrs.get('class') or '').split()
            if self.layout == 'tablas' else tag == 'article')
        if tag == 'article' and not hidden:
            self.articles += 1
        if tag not in self.VOID:
            capture = tag in self.LEAVES or (area and tag in self.GROUPS)
            self.stack.append((tag, hidden, area, [] if capture else None))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self.VOID:
            self.handle_endtag(tag)

    def handle_data(self, data):
        if self.stack and not self.stack[-1][1]:
            for tag, _, _, parts in reversed(self.stack):
                if tag in self.LEAVES and parts is not None:
                    parts.append(data)
                    break

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] != tag:
                continue
            _, hidden, area, parts = self.stack[i]
            del self.stack[i:]
            if parts is not None and not hidden:
                if tag in self.GROUPS:
                    pair = self.GROUPS[tag]
                    if len(parts) % 2 == 0 and all(tuple(item[0] for item in parts[j:j + 2]) == pair for j in range(0, len(parts), 2)):
                        if tag != 'tr' or len(parts) == 2:
                            self.rows.extend((parts[j][1], parts[j + 1][1]) for j in range(0, len(parts), 2))
                    break
                value = _text(''.join(parts))
                if tag == 'h1':
                    self.headlines.append(value)
                    if area:
                        self.article_headlines.append(value)
                if area:
                    self.blocks.append((tag, value))
                    if self.stack:
                        parent_tag, _, _, siblings = self.stack[-1]
                        if parent_tag in self.GROUPS and siblings is not None:
                            siblings.append((tag, value))
            break


def _details(page, source):
    facts = {}
    def put(key, value):
        if value:
            facts.setdefault(key, set()).add(value)

    if source.layout == 'tablas':
        technical = False
        heading = ''
        blend = []
        for tag, value in page.blocks:
            if tag == 'h3':
                technical, heading = value == 'Technical Details', ''
            elif technical and tag == 'h4':
                heading = value
            elif technical and tag == 'li':
                if heading == 'Appellation':
                    put('region', value)
                if heading == 'Technical Notes':
                    match = re.fullmatch(r'(\d{1,2}(?:[.,]\d{1,2})?)\s*% Alcohol by Volume', value, re.I)
                    if match:
                        put('abv', match[1] + '%')
                    bottle = re.fullmatch(r'Bottle size:\s*(.+)', value, re.I)
                    if bottle and _volume(bottle[1]) is not None:
                        put('volume', bottle[1])
                if heading == 'Blend' and re.fullmatch(r'\d{1,3}(?:[.,]\d+)?% [^%]+', value):
                    blend.append(value)
        if blend:
            put('grape', _text(', '.join(blend)))
    elif source.layout == 'article' and page.articles == 1 and page.article_headlines == page.headlines:
        for label, value in page.rows:
            key = ROW_FIELDS.get(_key(label).removesuffix(':'))
            if key is not None:
                put(key, value)
    return facts


def enrich_wine(label, api_key, folder_id, *, open_request=None, trusted_sources=None):
    """Return missing web fields and corresponding URLs; never mutate the label.

    No network without an exact label producer, cuvée name, and explicit vintage.
    Only configured official producer domains are searched; only fetched pages
    with an exact title and vintage are evidence, not search snippets.
    """
    name, producer, year = (_text(label.get(key)) for key in ('name', 'producer', 'vintage'))
    if (not _key(name) or not _key(producer) or not re.fullmatch(YEAR, year, re.ASCII)
            or not api_key or not folder_id or all(_text(label.get(k)) for k in FIELDS)):
        return Enrichment()
    registry = TRUSTED_SOURCES if trusted_sources is None else trusted_sources
    sources = registry.get(_key(producer), ())
    if not sources:
        return Enrichment()
    opener = open_request if open_request is not None else build_opener(_NoRedirect()).open
    try:
        urls = _search(opener, (name, producer, year), sources, api_key, folder_id)
    except (OSError, ValueError, TypeError, KeyError, binascii.Error, ElementTree.ParseError):
        return Enrichment()
    candidates = {url: source for url in dict.fromkeys(urls) for source in sources if _trusted(url, source)}
    if len(candidates) > MAX_PAGES:
        return Enrichment(ambiguous=True)
    facts = {}
    volume_unverified = False
    for url, source in candidates.items():
        try:
            body, encoding = _read(opener, Request(url), MAX_PAGE_BYTES, {'text/html'})
            page = _WinePage(source)
            page.feed(body.decode(encoding))
            page.close()
        except (OSError, ValueError, LookupError):
            continue
        if len(page.headlines) != 1:
            continue
        details = _details(page, source)
        headline = _key(page.headlines[0])
        if source.layout == 'article':
            if (headline not in {_key(name), f'{year} {_key(name)}'} or details.get('vintage') != {year}
                    or {_key(v) for v in details.get('producer', ())} != {_key(producer)}):
                continue
        elif headline != f'{year} {_key(name)}':
            continue
        if _text(label.get('volume')):
            volume = _volume(label['volume'])
            if volume is None or {_volume(v) for v in details.get('volume', ())} != {volume}:
                volume_unverified = True
                continue
        for key, values in details.items():
            if key in FIELDS and not _text(label.get(key)):
                for value in values:
                    if key == 'volume' and _volume(value) is None:
                        continue
                    facts.setdefault(key, {}).setdefault(value, url)
    if (volume_unverified and not facts) or any(len(values) != 1 for values in facts.values()):
        return Enrichment(ambiguous=True)
    return Enrichment({key: next(iter(values)) for key, values in facts.items()},
                      {key: next(iter(values.values())) for key, values in facts.items()})
