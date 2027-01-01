"""Shared, conservative matching for official wine product cards.

Sources configure scope/field selectors and verified aliases, not parser code.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from html.parser import HTMLParser


@dataclass(frozen=True)
class Manufacturer:
    host: str
    path_prefix: str
    producers: tuple[str, ...]
    scope: str
    title: str
    brand_aliases: tuple[str, ...] = ()
    aliases: tuple[tuple[str, ...], ...] = ()
    line: str = ''
    prose: str = ''
    sheet_prefix: str = ''


MANUFACTURERS = (
    Manufacturer('kuban-vino.ru', '/catalog/chateau-tamagne/', ('Кубань-Вино', 'Kuban-Vino'),
                 '.catalog-detail', '.catalog-detail-title', ('Шато Тамань', 'Chateau Tamagne'),
                 (('Пар Ла Мер', 'Par la Mer'), ('Цвайгельт', 'Zweigelt')),
                 prose='.catalog-detail-description', sheet_prefix='/upload/iblock/'),
    Manufacturer('tsimlawines.ru', '/wine/', ('Цимлянские вина',),
                 '.wine', 'h4', ('Цимлянское',), line='.line-header'),
)


def words(text):
    return ' '.join(re.findall(r'[^\W_]+', unicodedata.normalize('NFKC', text).casefold().replace('ё', 'е')))


def producer_key(text):
    return re.sub(r'^(?:ооо|ао|пао|зао|оао) ', '', words(text))


def title_key(text):
    # Strip a legal category/appellation preamble, never arbitrary leading words.
    preamble = r'^(?:российское\s+)?вино\s+с\s+(?:згу|знмп|защищ[её]нным\s+географическим\s+указанием)\s+«[^»]+»\s*'
    text = re.sub(preamble, '', text, flags=re.I)
    quoted = re.fullmatch(r'(?:вино\s+)?(?:(?:сухое|красное|белое|розовое|тихое|игристое|полусухое|полусладкое|сладкое)\s+)*«([^»]+)»', text, re.I)
    return words(quoted[1] if quoted else re.sub(r'^вино\s+', '', text, flags=re.I))


def canonical(text, source):
    key = f' {text} '
    for group in (source.brand_aliases, *source.aliases):
        if group:
            for alias in group[1:]:
                key = re.sub(rf'(?<= ){re.escape(words(alias))}(?= )', words(group[0]), key)
    return key.strip()


def contains(text, phrase):
    return bool(phrase) and f' {phrase} ' in f' {text} '


STYLE_TERMS = (
    {'red': 'красн|red', 'white': 'бел|white', 'rose': 'розов|rose|rosé', 'orange': 'оранжев|orange'},
    {'dry': 'сух|dry', 'semi-dry': 'полусух|semi dry', 'semi-sweet': 'полусладк|semi sweet',
     'sweet': 'сладк|sweet', 'brut': 'брют|brut'},
    {'still': 'тих|still', 'sparkling': 'игрист|sparkling', 'fortified': 'креплен|fortified'},
)


def style_facts(text):
    text = f' {words(text)} '
    text = text.replace(' semi dry ', ' полусухое ').replace(' semi sweet ', ' полусладкое ')
    return tuple({key for key, pattern in dimension.items()
                  if re.search(rf'(?<= )(?:{pattern})(?:ое|ая|ый|ие|ые|ий|ого|ой)?(?= )', text)}
                 for dimension in STYLE_TERMS)


ROW_KEYS = {
    'style': ('тип', 'тип вина', 'цвет вина', 'тип вина сахар', 'тип вина цвет', 'сахар',
              'wine type', 'wine style', 'wine color', 'sweetness'),
    'line': ('серия вина', 'линейка', 'кюве', 'wine line', 'cuvée'),
    'producer': ('производитель', 'изготовитель', 'винодельня', 'producer', 'winery'),
    'brand': ('бренд', 'brand'),
    'volume': ('объем', 'объем бутылки', 'volume', 'bottle volume', 'bottle size'),
    'barcode': ('штрихкод', 'штрих код', 'штрих код на единицу продукции', 'barcode', 'ean', 'gtin'),
    'aroma': ('аромат', 'aroma', 'bouquet'),
    'taste': ('вкус', 'taste', 'palate'),
    'color': ('цвет', 'color', 'colour'),
    'pairings': ('сочетания', 'гастрономия', 'гастрономические сочетания', 'food pairing', 'food pairings'),
}
ROWS = {label: key for key, labels in ROW_KEYS.items() for label in labels}
SENSORY = {'color': 'Цвет', 'aroma': 'Аромат', 'taste': 'Вкус', 'pairings': 'Сочетания'}
BLOCKED_PROSE = re.compile(r'https?://|\bwww\.|\d|[★☆]|\b(?:урожа\w*|винтаж\w*|'
                           r'рейтинг\w*|оценк\w*|балл\w*|медал\w*|наград\w*|'
                           r'vintage\w*|ratings?|scores?|points?|medals?|awards?)\b', re.I)
SENSORY_PROSE = re.compile(r'^(?:цвет\b|аромат\b|вкус(?:ов\w*)?\b|сочета\w*\b|'
                           r'(?:наиболее )?выгодное сочетание\b|(?:color|colour|aroma|taste|palate|pairs?)\b)', re.I)


@dataclass
class _Node:
    tag: str
    attrs: dict = field(default_factory=dict)
    parts: list = field(default_factory=list)
    hidden: bool = False

    def nodes(self):
        return [part for part in self.parts if isinstance(part, _Node) and not part.hidden]

    def text(self, *, paragraphs=False):
        chunks = []
        stack = list(reversed(self.parts))
        while stack:
            part = stack.pop()
            if isinstance(part, str):
                chunks.append(part)
            elif not part.hidden:
                if part.tag == 'br':
                    chunks.append('\n' if paragraphs else ' ')
                else:
                    boundary = part.tag in ('div', 'p', 'li', 'dt', 'dd', 'td', 'th')
                    if boundary:
                        chunks.append('\n' if paragraphs else ' ')
                        stack.append('\n' if paragraphs else ' ')
                    stack.extend(reversed(part.parts))
        text = ''.join(chunks)
        return '\n'.join(' '.join(line.split()) for line in text.splitlines()) if paragraphs else ' '.join(text.split())

    def walk(self):
        stack = [self]
        while stack:
            node = stack.pop()
            yield node
            stack.extend(reversed(node.nodes()))

    def select(self, selector):
        if not selector:
            return []
        if selector.startswith('.'):
            return [node for node in self.walk() if selector[1:] in (node.attrs.get('class') or '').split()]
        return [node for node in self.walk() if node.tag == selector]


class _Page(HTMLParser):
    VOID = frozenset('area base br col embed hr img input link meta param source track wbr'.split())
    HIDDEN = frozenset('script style template noscript svg iframe nav header footer aside'.split())

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _Node('document')
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        if len(self.stack) > 128:
            raise ValueError('HTML nesting too deep')
        attrs = dict(attrs)
        parent = self.stack[-1]
        hidden = (parent.hidden or tag in self.HIDDEN or 'hidden' in attrs or attrs.get('aria-hidden') == 'true'
                  or bool(re.search(r'(?:display\s*:\s*none|visibility\s*:\s*hidden)', attrs.get('style') or '', re.I)))
        node = _Node(tag, attrs, hidden=hidden)
        if not hidden:
            parent.parts.append(node)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_data(self, data):
        if not self.stack[-1].hidden:
            self.stack[-1].parts.append(data)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self.VOID:
            self.handle_endtag(tag)


def _rows(scope):
    for node in scope.walk():
        children = node.nodes()
        if not children:
            continue
        # A visible <b>Label</b>: value, a pair of sibling cells (div/table),
        # or alternating definition-list entries. No page-wide text inference.
        first = children[0]
        if first.tag in ('b', 'strong'):
            label = first.text()
            text = node.text()
            if text.startswith(label) and text[len(label):].lstrip().startswith(':'):
                yield label, text[len(label):].lstrip(' :')
        elif node.tag == 'dl':
            for a, b in zip(children, children[1:]):
                if (a.tag, b.tag) == ('dt', 'dd'):
                    yield a.text(), b.text()
        elif len(children) == 2 and node.tag in ('div', 'tr', 'li'):
            label = first.text()
            if words(label) in ROWS:
                yield label, children[1].text()


def _prose(text):
    return [sentence for sentence in re.split(r'(?<=[.!?])\s+|\n+', text)
            if len(sentence) <= 320 and SENSORY_PROSE.match(sentence) and not BLOCKED_PROSE.search(sentence)]


def _bounded_description(chunks):
    chosen = []
    for chunk in dict.fromkeys(chunks):
        if (len(' '.join([*chosen, chunk])) <= 700
                and not any(unicodedata.category(c) in ('Cc', 'Cf') for c in chunk)):
            chosen.append(chunk)
    return ' '.join(chosen)


def _description(facts, scope, selector):
    chunks = [f'{caption}: {value.rstrip(".")}.' for key, caption in SENSORY.items()
              if len(values := facts.get(key, ())) == 1 for value in values
              if not BLOCKED_PROSE.search(value)]
    for node in scope.select(selector):
        chunks.extend(_prose(node.text(paragraphs=True)))
    return _bounded_description(chunks)


@dataclass(frozen=True)
class Product:
    name: str
    description: str
    volumes: frozenset[str]
    barcodes: frozenset[str]
    links: tuple[str, ...]


def match_product(html, source, label):
    parser = _Page()
    parser.feed(html)
    parser.close()
    roots = parser.root.select(source.scope)
    if len(roots) != 1:
        return None
    root = roots[0]
    titles = root.select(source.title)
    if len(titles) != 1:
        return None
    clean = lambda text: canonical(words(text), source)
    headline = canonical(title_key(titles[0].text()), source)
    name = canonical(title_key(label['name']), source)
    # A title may explicitly carry a year; vintage is not part of this match.
    headline = re.sub(r'^(?:18|19|20)[0-9]{2} | (?:18|19|20)[0-9]{2}$', '', headline)
    facts = {}
    for field, value in _rows(root):
        if (key := ROWS.get(words(field))) and 0 < len(value) <= 250:
            facts.setdefault(key, set()).add(value)
    if facts.get('producer') and not {producer_key(v) for v in facts['producer']} <= {producer_key(v) for v in source.producers}:
        return None
    brands = {clean(v) for v in facts.get('brand', ())}
    scoped_brand = clean(source.brand_aliases[0]) if source.brand_aliases else ''
    if contains(headline, scoped_brand):
        brands.add(scoped_brand)
    if len(brands) > 1:
        return None
    brand = next(iter(brands), '')
    line_values = {clean(v) for v in (*facts.get('line', ()), *(n.text() for n in root.select(source.line)))}
    if brand:
        line_values = {v.removeprefix(brand + ' ') for v in line_values}
    if len(line_values) > 1:
        return None
    line = next(iter(line_values), '')
    label_brand = clean(label['brand'])
    label_line = clean(label['line'])
    if label_brand and label_brand not in {brand, line}:
        return None
    if label_line and label_line not in {line, f'{brand} {line}'.strip()}:
        return None
    # Compare complete identities, not grape substrings. Compose only from
    # product evidence that is also visible in the label's name/brand/line.
    def remove_prefix(value, prefix):
        return value.removeprefix(prefix + ' ') if prefix else value

    if line and not source.line and not remove_prefix(headline, brand).startswith(line + ' '):
        return None  # The title and labeled series must agree when both carry the series.
    core = remove_prefix(remove_prefix(headline, brand), line)
    without_brand = ' '.join(filter(None, (line, core)))
    headline = ' '.join(filter(None, (brand, without_brand)))
    allowed_names = {headline}
    if not brand or label_brand or label['producer']:
        allowed_names.add(without_brand)
    if label_line or (line and label_brand == line):
        allowed_names.update((core, ' '.join(filter(None, (brand, core)))))
    if not name or name not in allowed_names:
        return None
    source_style = style_facts(' '.join(facts.get('style', ())))
    wanted_style = style_facts(label['style'])
    if (not all(len(part) == 1 for part in wanted_style[:2])
            or any(len(actual) > 1 or (wanted and wanted != actual) for wanted, actual in zip(wanted_style, source_style))):
        return None
    return Product(headline, _description(facts, root, source.prose), frozenset(facts.get('volume', ())),
                   frozenset(facts.get('barcode', ())),
                   tuple(n.attrs.get('href') or '' for n in root.select('a')))


def sheet_details(text, source, product, style):
    """Use description and SKU fields only after verifying the document heading."""
    sections = re.split(r'((?:описание\s+вина(?:\s*/\s*wine\s+description)?|wine\s+description)\s*:?|\f)',
                        text, maxsplit=1, flags=re.I)
    heading = ' '.join(sections[0].split())
    quotes = list(re.finditer(r'«([^»]+)»|“([^”]+)”|"([^"]+)"', heading))
    if not quotes or len(heading) > 400:
        return set(), set(), ''
    title = quotes[-1]
    name = canonical(title_key(next(part for part in title.groups() if part)), source)
    doc_style = style_facts(heading[:title.start()])
    if name != product.name or any(wanted != found for wanted, found in zip(style_facts(style)[:2], doc_style[:2])):
        return set(), set(), ''
    volumes = re.findall(r'(?:доступный\s+об[ъь][её]м\s*/\s*|доступный\s+об[ъь][её]м|'
                         r'available\s+volume)+(?:\s*:\s*)'
                         r'([0-9]{1,4}(?:[.,][0-9]{1,3})?\s*(?:ml|cl|l|мл|сл|л))\b', text, re.I)
    codes = re.findall(r'(?:штрих\s*код\s+на\s+единицу\s+продукции\s*/\s*|'
                       r'штрих\s*код\s+на\s+единицу\s+продукции|barcode\s+on\s+unit\s+of\s+production)+'
                       r'\s*:\s*([0-9]{8,14})\b', text, re.I)
    description = ''
    if len(sections) == 3 and sections[1] != '\f':
        prose = re.split(r'\f|\n[А-ЯЁA-Z][А-ЯЁA-Z\t /-]{6,}:?(?:\n|$)', sections[2], maxsplit=1)[0]
        description = _bounded_description(_prose(' '.join(prose.split())))
    return set(volumes), set(codes), description
