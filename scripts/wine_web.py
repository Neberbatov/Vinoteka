"""Read-only, source-linked wine enrichment. Search hits are discovery only."""

import base64
import binascii
import json
import os
import re
import subprocess
import unicodedata
from dataclasses import dataclass, field, replace
from decimal import Decimal
from html.parser import HTMLParser
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree

if __package__:
    from .wine_product import MANUFACTURERS, canonical, match_product, producer_key, sheet_details, style_facts, title_key, words
else:
    from wine_product import MANUFACTURERS, canonical, match_product, producer_key, sheet_details, style_facts, title_key, words

SEARCH_ENDPOINT = 'https://searchapi.api.cloud.yandex.net/v2/web/search'
MAX_SEARCH_BYTES = 500_000
MAX_PAGE_BYTES = 1_000_000
MAX_PDF_BYTES = 500_000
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
    producer_description: str = ''
    producer_sources: tuple[str, ...] = ()
    producer_status: str = ''


@dataclass(frozen=True)
class PrimarySource:
    """An independently verified producer-to-domain association, not search data.

    Default layout expects explicit labeled rows inside the main wine article.
    Only add a producer page prefix, never a marketplace/search/category prefix.
    """
    host: str
    path_prefix: str
    layout: str = 'article'


def _text(value):
    if not isinstance(value, str) or any(unicodedata.category(c) in ('Cc', 'Cf') and c not in '\t\r\n' for c in value):
        return ''
    text = ' '.join(value.split())
    return text if len(text) <= 180 else ''


def _key(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def _volume(value):
    match = re.fullmatch(r'([0-9]{1,4}(?:[.,][0-9]{1,3})?)\s*(ml|cl|l|мл|сл|л)\.?', _key(value))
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
    try:
        response = opener(request, timeout=TIMEOUT)
    except HTTPError as error:
        error.close()
        raise
    with response:
        if response.geturl() != request.full_url or response.headers.get_content_type() not in content_types:
            raise ValueError('Unexpected response URL or content type')
        payload = response.read(size + 1)
        encoding = response.headers.get_content_charset() or 'utf-8'
    if len(payload) > size:
        raise ValueError('Response too large')
    return payload, encoding


def _search(opener, identity, sources, api_key, folder_id, *, manufacturer_terms=None):
    expression = ' | '.join('site:' + host for host in sorted({s.host for s in sources}))
    name, producer, year = identity
    name, producer = (re.sub(r'[^\w]+', ' ', value).strip() for value in (name, producer))
    search_type = 'SEARCH_TYPE_RU' if re.search(r'[а-яё]', name + producer, re.I) else 'SEARCH_TYPE_COM'
    query = (f'"{name}" "{producer}" {year} ({expression})' if manufacturer_terms is None else
             f'{expression} {manufacturer_terms}')
    params = {
        'folderId': folder_id,
        'query': {'searchType': search_type, 'queryText': query},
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


def _enrich_verified_fields(label, api_key, folder_id, opener, trusted_sources):
    """Return missing web fields and corresponding URLs; never mutate the label.

    No network without an exact label producer, cuvée name, and explicit vintage.
    Only configured official producer domains are searched; only fetched pages
    with an exact title and vintage are evidence, not search snippets.
    """
    name, producer, year = (_text(label.get(key)) for key in ('name', 'producer', 'vintage'))
    if (not _key(name) or not _key(producer) or not re.fullmatch(YEAR, year, re.ASCII)
            or not api_key or not folder_id or all(_text(label.get(k)) for k in FIELDS)):
        return Enrichment()
    sources = (trusted_sources or {}).get(_key(producer), ())
    if not sources:
        return Enrichment()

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


def _manufacturer_query(label, source):
    name = canonical(title_key(label['name']), source)
    facet = canonical(words(label['line'] or label['brand']), source)
    # Exact phrases avoid near-neighbour cuvées. A harvest must not narrow
    # discovery of descriptions, and only the fetched page proves identity.
    if not facet or f' {facet} ' in f' {name} ':
        return f'"{name}"'
    return f'"{facet}" "{name}"'


def _linked_sheet_url(link, source):
    if not source.sheet_prefix or len(link) > 500 or any(ord(char) < 32 for char in link):
        return None
    try:
        url = urlsplit(link)
        path = unquote(url.path, errors='strict')
    except ValueError:
        return None
    if ((url.scheme or url.netloc) and (url.scheme, url.netloc) != ('https', source.host)
            or url.query or url.fragment or not path.startswith(source.sheet_prefix)
            or not path.lower().endswith('.pdf') or not re.fullmatch(r'[/\w. -]+', path)
            or any(part in ('', '.', '..') for part in path.split('/')[1:])
            or re.search(r'%2f|%5c', url.path, re.I)):
        return None
    url = f'https://{source.host}{quote(path)}'
    return url if len(url) <= 500 else None


def _pdf_text(opener, url):
    pdf, _ = _read(opener, Request(url), MAX_PDF_BYTES, {'application/pdf'})
    if not pdf.startswith(b'%PDF-'):
        raise ValueError('Not a PDF')
    # Restrict the input, duration and inherited environment of the parser.
    result = subprocess.run(['pdftotext', '-raw', '-enc', 'UTF-8', '-', '-'], input=pdf,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=3,
                            env={'PATH': os.pathsep.join(os.get_exec_path())})
    if len(result.stdout) > MAX_PDF_BYTES:
        raise ValueError('Extracted text too large')
    return result.stdout.decode('utf-8')


def _sku_result(label, volumes, barcodes):
    criteria = []
    if label['volume']:
        criteria.append((_volume(label['volume']), {_volume(v) for v in volumes}))
    if label['barcode']:
        gtin = label['barcode'] if re.fullmatch(r'(?:[0-9]{8}|[0-9]{12,14})', label['barcode']) else None
        criteria.append((gtin, set(barcodes)))
    if any(wanted is None or (actual and actual != {wanted}) for wanted, actual in criteria):
        return 'mismatch'
    return 'missing' if any(not actual for _, actual in criteria) else 'verified'


def _manufacturer_lookup(label, api_key, folder_id, opener, result):
    clean = {key: _text(label.get(key)) for key in ('name', 'producer', 'brand', 'line', 'style', 'volume', 'barcode')}
    if any(label.get(k) and not clean[k] for k in clean):
        return result
    label = clean
    if not label['name'] or not all(len(part) == 1 for part in style_facts(label['style'])[:2]):
        return result
    producer, brand = producer_key(label['producer']), words(label['brand'])
    sources = [source for source in MANUFACTURERS if
               (producer in {producer_key(v) for v in source.producers} if producer else
                bool(brand) and brand in {words(v) for v in source.brand_aliases})]
    if len(sources) != 1:
        return result
    source = sources[0]
    if not api_key or not folder_id:
        return replace(result, producer_status='unavailable')
    try:
        identity = label['name'], label['producer'] or label['brand'], ''
        urls = _search(opener, identity, (source,), api_key, folder_id,
                       manufacturer_terms=_manufacturer_query(label, source))
    except (OSError, ValueError, TypeError, KeyError, binascii.Error, ElementTree.ParseError):
        return replace(result, producer_status='unavailable')
    urls = [url for url in dict.fromkeys(urls) if _trusted(url, source)
            and '/' not in urlsplit(url).path.removeprefix(source.path_prefix).rstrip('/')]
    if len(urls) > MAX_PAGES:
        return replace(result, producer_status='ambiguous')
    verified = []
    unavailable = False
    sheet_failed = False
    sku_unverified = False
    for url in urls:
        try:
            body, encoding = _read(opener, Request(url), MAX_PAGE_BYTES, {'text/html'})
            product = match_product(body.decode(encoding), source, label)
        except (OSError, ValueError, LookupError):
            unavailable = True
            continue
        if not product:
            continue
        sku = _sku_result(label, product.volumes, product.barcodes)
        if sku == 'mismatch':
            continue
        evidence = (url,)
        description = product.description
        if sku == 'missing' or not description:
            sheets = {sheet for link in product.links if (sheet := _linked_sheet_url(link, source))}
            if len(sheets) == 1:
                sheet = next(iter(sheets))
                try:
                    volumes, barcodes, fallback = sheet_details(_pdf_text(opener, sheet), source, product, label['style'])
                except (OSError, ValueError, subprocess.SubprocessError):
                    sheet_failed = True
                    continue
                else:
                    used_sheet = sku == 'missing' or bool(not description and fallback)
                    sku = _sku_result(label, product.volumes | volumes, product.barcodes | barcodes)
                    description = description or fallback
                    if used_sheet:
                        evidence += (sheet,)
        if sku == 'verified' and description:
            verified.append((description, evidence))
        else:
            sku_unverified |= sku == 'missing'
    if len(verified) > 1 or sku_unverified:
        return replace(result, producer_status='ambiguous')
    if sheet_failed:
        return replace(result, producer_status='unavailable')
    if verified:
        description, evidence = verified[0]
        return replace(result, producer_description=description, producer_sources=evidence, producer_status='matched')
    return replace(result, producer_status='unavailable' if unavailable else 'no_match')


def enrich_wine(label, api_key, folder_id, *, open_request=None, trusted_sources=None):
    """Use configured vintage-matched sources first, then official descriptions.

    Producer descriptions are separate from draft fields and never validate a
    vintage. No primary registry is enabled until a catalog route is vetted.
    """
    opener = open_request if open_request is not None else build_opener(_NoRedirect()).open
    primary = _enrich_verified_fields(label, api_key, folder_id, opener, trusted_sources)
    return _manufacturer_lookup(label, api_key, folder_id, opener, primary)
