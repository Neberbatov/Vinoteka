import base64
import io
import json
import unittest
from email.message import Message
from subprocess import CompletedProcess
from unittest.mock import patch
from urllib.error import HTTPError
from xml.sax.saxutils import escape

from scripts.wine_web import SEARCH_ENDPOINT, PrimarySource, enrich_wine


URL = 'https://tablascreek.com/wines/2021_example_blend'
LABEL = {'name': 'Example Blend', 'producer': 'Tablas Creek Vineyard', 'vintage': '2021', 'region': 'Label region'}
PAGE = '''<h1>2021 Example Blend</h1>
<section aria-label="Technical Details and Recipes and Pairings">
<div class="wines_page__details"><h3>Technical Details</h3>
<h4>Appellation</h4><ul><li>Page region</li></ul>
<h4>Technical Notes</h4><ul><li>13.5% Alcohol by Volume</li></ul>
</div></section>'''
TABLAS_PROTOTYPE = {'tablas creek vineyard': (PrimarySource('tablascreek.com', '/wines/', 'tablas'),)}


def enrich_prototype(label, api_key, folder_id, *, open_request):
    return enrich_wine(label, api_key, folder_id, open_request=open_request, trusted_sources=TABLAS_PROTOTYPE)

KUBAN_URL = 'https://kuban-vino.ru/catalog/chateau-tamagne/par-la-mer-zweigelt/'
KUBAN_LABEL = {'name': 'Цвайгельт', 'line': 'Пар Ла Мер', 'brand': 'Шато Тамань',
               'producer': 'ООО «Кубань-Вино»', 'style': 'красное сухое', 'vintage': '2024'}
KUBAN_HTML = '''<main><div class="catalog-detail">
<div class="catalog-detail-title">Вино с ЗГУ «Кубань. Таманский полуостров» Шато Тамань. Пар Ла Мер. Цвайгельт</div>
<div class="catalog-detail-description"><p>О линейке в целом.<br><br>
Аромат с нотами красной ягоды. Вкус мягкий. Сочетается с рыбой. Рейтинг урожая 2022 — 98 баллов.</p></div>
<div><div>Серия вина</div><div>Chateau Tamagne Par la Mer</div></div>
<div><div>Цвет вина</div><div>красное</div></div>
<div><div>Сахар</div><div>сухое</div></div>
<div><div>Тип вина</div><div>тихие</div></div>
<div><div>Год урожая</div><div>2022</div></div>
</div></main>'''
TSIMLA_URL = 'https://tsimlawines.ru/wine/merlo/'
TSIMLA_LABEL = {'name': 'Цимлянское. Мерло', 'producer': 'АО «Цимлянские вина»',
                'style': 'красное сухое тихое'}
TSIMLA_HTML = '''<div class="container wine"><span class="line-header"><a>Цимлянское</a></span>
<div class="wine-desc"><h4>Мерло</h4>
<div><b>Тип</b>: <a>тихое</a></div>
<div><b>Тип вина (сахар)</b>: <a>сухое</a></div>
<div><b>Тип вина (цвет)</b>: <a>красное</a></div>
<div><b>Урожай</b>: 2023г.</div>
<div><b>Аромат</b>: с нотами ягод</div>
<div><b>Гастрономия</b>: мясные блюда</div>
</div></div>'''
SHEET_PATH = '/upload/iblock/example/Листовка_2022.pdf'
SHEET_URL = 'https://kuban-vino.ru/upload/iblock/example/%D0%9B%D0%B8%D1%81%D1%82%D0%BE%D0%B2%D0%BA%D0%B0_2022.pdf'
SHEET_TEXT = '''Российское вино сухое красное «Шато Тамань. Пар Ла Мер. Цвайгельт»
Описание вина / Wine description:
Аромат вишни. Сочетается с рыбой. Вкус 97/100.
ЦЕЛЕВАЯ АУДИТОРИЯ / TARGET AUDIENCE:
Аромат не из описания.
\fДоступный объем / Available volume:
0,75 L / 1,57 kg
Штрих код на единицу продукции /
Barcode on unit of production:
4630037258202
Штрих код на групповую упаковку / Barcode for group packaging:
14630037258209
'''


class Response(io.BytesIO):
    def __init__(self, data, url, content_type):
        super().__init__(data)
        self.url = url
        self.headers = Message()
        self.headers['Content-Type'] = content_type

    def geturl(self):
        return self.url


class Network:
    def __init__(self, results=None, pages=None):
        self.results = [URL] if results is None else results
        self.pages = {URL: PAGE} if pages is None else pages
        self.requests = []

    def __call__(self, request, timeout):
        self.requests.append(request)
        if request.full_url == SEARCH_ENDPOINT:
            docs = ''.join(f'<group><doc><url>{escape(url)}</url><passages><passage>Wrong ABV 99%</passage></passages></doc></group>' for url in self.results)
            xml = f'<yandexsearch><response><results><grouping>{docs}</grouping></results></response></yandexsearch>'
            body = json.dumps({'rawData': base64.b64encode(xml.encode()).decode()}).encode()
            return Response(body, request.full_url, 'application/json')
        value = self.pages[request.full_url]
        if isinstance(value, bytes):
            return Response(value, request.full_url, 'application/pdf')
        return Response(value.encode(), request.full_url, 'text/html; charset=utf-8')


class WineWebTest(unittest.TestCase):
    def test_exact_manufacturer_description_is_separate_even_with_different_or_missing_vintage(self):
        for year in ('2024', ''):
            with self.subTest(year=year):
                label = dict(KUBAN_LABEL, vintage=year)
                network = Network([KUBAN_URL], {KUBAN_URL: KUBAN_HTML})
                result = enrich_wine(label, 'key', 'folder', trusted_sources={}, open_request=network)
                self.assertEqual(result.producer_description, 'Аромат с нотами красной ягоды. Вкус мягкий. Сочетается с рыбой.')
                self.assertEqual(result.producer_sources, (KUBAN_URL,))
                self.assertEqual((result.fields, result.sources), ({}, {}))
                self.assertEqual(label['vintage'], year)
                self.assertIn('site:kuban-vino.ru', json.loads(network.requests[0].data)['query']['queryText'])

    def test_same_producer_route_extracts_labeled_description_on_another_site(self):
        result = enrich_wine(TSIMLA_LABEL, 'key', 'folder', trusted_sources={},
                             open_request=Network([TSIMLA_URL], {TSIMLA_URL: TSIMLA_HTML}))
        self.assertIn('с нотами ягод', result.producer_description)
        self.assertIn('мясные блюда', result.producer_description)
        self.assertNotIn('2023', result.producer_description)
        self.assertEqual(result.producer_sources, (TSIMLA_URL,))

    def test_exact_linked_pdf_can_verify_size_and_unit_barcode_without_vintage(self):
        page = KUBAN_HTML.replace('</div></main>', f'<a href="{SHEET_PATH}">Технический лист</a></div></main>')
        network = Network([KUBAN_URL], {KUBAN_URL: page, SHEET_URL: b'%PDF-test'})
        with patch('subprocess.run', return_value=CompletedProcess([], 0, stdout=SHEET_TEXT.encode())) as process:
            result = enrich_wine(dict(KUBAN_LABEL, volume='750 мл', barcode='4630037258202'),
                                 'key', 'folder', trusted_sources={}, open_request=network)
        self.assertTrue(result.producer_description)
        self.assertEqual(result.producer_sources, (KUBAN_URL, SHEET_URL))
        self.assertEqual(result.fields, {})
        self.assertEqual(process.call_args.kwargs['input'], b'%PDF-test')
        self.assertEqual(network.requests[-1].full_url, SHEET_URL)
        self.assertIsNone(network.requests[-1].get_header('Authorization'))

    def test_description_can_come_from_the_exact_linked_sheet(self):
        no_prose = KUBAN_HTML.replace('catalog-detail-description', 'unrelated')
        page = no_prose.replace('</div></main>', f'<a href="{SHEET_PATH}">Технический лист</a></div></main>')
        network = Network([KUBAN_URL], {KUBAN_URL: page, SHEET_URL: b'%PDF-test'})
        with patch('subprocess.run', return_value=CompletedProcess([], 0, stdout=SHEET_TEXT.encode())):
            result = enrich_wine(KUBAN_LABEL, 'key', 'folder', trusted_sources={}, open_request=network)
        self.assertEqual(result.producer_description, 'Аромат вишни. Сочетается с рыбой.')
        self.assertEqual(result.producer_sources, (KUBAN_URL, SHEET_URL))

    def test_missing_pdf_parser_does_not_claim_a_match(self):
        page = KUBAN_HTML.replace('</div></main>', f'<a href="{SHEET_PATH}">Технический лист</a></div></main>')
        network = Network([KUBAN_URL], {KUBAN_URL: page, SHEET_URL: b'%PDF-test'})
        with patch('subprocess.run', side_effect=FileNotFoundError):
            result = enrich_wine(dict(KUBAN_LABEL, volume='750 мл'),
                                 'key', 'folder', trusted_sources={}, open_request=network)
        self.assertEqual(result.producer_status, 'unavailable')
        self.assertFalse(result.producer_description)

    def test_unverified_primary_route_is_not_used_by_default(self):
        network = Network()
        result = enrich_wine(LABEL, 'key', 'folder', open_request=network)
        self.assertFalse(result.fields)
        self.assertEqual(network.requests, [])

    def test_sheet_from_other_product_or_case_barcode_is_not_sku_evidence(self):
        page = KUBAN_HTML.replace('</div></main>', f'<a href="{SHEET_PATH}">Технический лист</a></div></main>')
        for text, barcode, status in ((SHEET_TEXT.replace('Цвайгельт»', 'Цвайгельт Резерв»'), '4630037258202', 'ambiguous'),
                                      (SHEET_TEXT, '14630037258209', 'no_match')):
            with self.subTest(barcode=barcode):
                network = Network([KUBAN_URL], {KUBAN_URL: page, SHEET_URL: b'%PDF-test'})
                with patch('subprocess.run', return_value=CompletedProcess([], 0, stdout=text.encode())):
                    result = enrich_wine(dict(KUBAN_LABEL, volume='750 мл', barcode=barcode),
                                         'key', 'folder', trusted_sources={}, open_request=network)
                self.assertEqual(result.producer_status, status)
                self.assertFalse(result.producer_description)

    def test_untrusted_or_unlinked_pdf_is_not_fetched(self):
        for href in ('https://other.example' + SHEET_PATH, '/upload/iblock/../other.pdf',
                     '/upload/iblock/example/%2e%2e/other.pdf'):
            with self.subTest(href=href):
                page = KUBAN_HTML.replace('</div></main>', f'<a href="{href}">Технический лист</a></div></main>')
                network = Network([KUBAN_URL, SHEET_URL], {KUBAN_URL: page})
                result = enrich_wine(dict(KUBAN_LABEL, volume='750 мл'),
                                     'key', 'folder', trusted_sources={}, open_request=network)
                self.assertFalse(result.producer_description)
                self.assertEqual([r.full_url for r in network.requests], [SEARCH_ENDPOINT, KUBAN_URL])

    def test_manufacturer_rate_limit_stops_without_retrying_or_changing_label(self):
        attempts = []
        def limited(request, timeout):
            attempts.append(request.full_url)
            raise HTTPError(request.full_url, 429, 'rate limited', Message(), io.BytesIO())

        label = dict(KUBAN_LABEL)
        result = enrich_wine(label, 'key', 'folder', trusted_sources={}, open_request=limited)
        self.assertEqual(attempts, [SEARCH_ENDPOINT])
        self.assertEqual(label, KUBAN_LABEL)
        self.assertEqual(result.producer_status, 'unavailable')
        self.assertFalse(result.producer_description)

    def test_empty_manufacturer_search_is_no_match_and_does_not_use_snippets(self):
        result = enrich_wine(KUBAN_LABEL, 'key', 'folder', trusted_sources={}, open_request=Network([]))
        self.assertEqual(result.producer_status, 'no_match')
        self.assertEqual(result.producer_description, '')

    def test_distinct_matching_manufacturer_pages_require_clarification(self):
        other = KUBAN_URL.rstrip('/') + '-2/'
        result = enrich_wine(KUBAN_LABEL, 'key', 'folder', trusted_sources={},
                             open_request=Network([KUBAN_URL, other], dict.fromkeys((KUBAN_URL, other), KUBAN_HTML)))
        self.assertEqual(result.producer_status, 'ambiguous')
        self.assertFalse(result.producer_description)

    def test_manufacturer_lookalikes_are_not_evidence(self):
        variants = [
            (KUBAN_LABEL, KUBAN_HTML.replace('Цвайгельт</div>', 'Цвайгельт Резерв</div>')),
            (KUBAN_LABEL, KUBAN_HTML.replace('Пар Ла Мер', 'Коллекция').replace('Par la Mer', 'Collection')),
            (KUBAN_LABEL, KUBAN_HTML.replace('красное</div>', 'розовое</div>')),
            (KUBAN_LABEL, KUBAN_HTML.replace('сухое</div>', 'полусухое</div>')),
            (dict(KUBAN_LABEL, producer='Другая винодельня'), KUBAN_HTML),
            (dict(KUBAN_LABEL, brand='Другая марка'), KUBAN_HTML),
            (dict(KUBAN_LABEL, volume='1.5 L'), KUBAN_HTML + '<div>Объем: 1.5 L</div>'),
            (dict(KUBAN_LABEL, barcode='4630037258202'), KUBAN_HTML),
        ]
        for label, page in variants:
            with self.subTest(label=label, page=page):
                result = enrich_wine(label, 'key', 'folder', trusted_sources={},
                                     open_request=Network([KUBAN_URL], {KUBAN_URL: page}))
                self.assertFalse(result.producer_description)
                self.assertFalse(result.producer_sources)

    def test_exact_primary_page_fills_only_missing_and_cites_it(self):
        network = Network()
        result = enrich_prototype(LABEL, 'test-key', 'test-folder', open_request=network)
        self.assertEqual(result.fields, {'abv': '13.5%'})
        self.assertEqual(result.sources, {'abv': URL})
        self.assertFalse(result.ambiguous)
        query = network.requests[0]
        self.assertEqual(query.get_method(), 'POST')
        self.assertEqual(query.get_header('Authorization'), 'Api-Key test-key')
        body = json.loads(query.data)
        self.assertEqual(body['folderId'], 'test-folder')
        self.assertEqual(body['responseFormat'], 'FORMAT_XML')
        self.assertIn('site:tablascreek.com', body['query']['queryText'])
        self.assertNotIn('Label region', body['query']['queryText'])
        self.assertIsNone(network.requests[1].get_header('Authorization'))

    def test_conflicting_verified_pages_require_clarification(self):
        second = 'https://tablascreek.com/wines/2021_example_blend_second'
        network = Network([URL, second], {URL: PAGE, second: PAGE.replace('13.5%', '14.5%')})
        result = enrich_prototype(LABEL, 'key', 'folder', open_request=network)
        self.assertTrue(result.ambiguous)
        self.assertEqual((result.fields, result.sources), ({}, {}))

    def test_lookalike_cuvees_vintages_and_untrusted_sites_are_not_evidence(self):
        wrong_year = 'https://tablascreek.com/wines/2022_example_blend'
        other_cuvee = 'https://tablascreek.com/wines/2021_example_blend_reserve'
        punctuation_variant = 'https://tablascreek.com/wines/2021_different_punctuation'
        network = Network([wrong_year, other_cuvee, punctuation_variant, 'https://tablascreek.com.store/wines/2021_example_blend'], {
            wrong_year: PAGE.replace('2021 Example', '2022 Example'),
            other_cuvee: PAGE.replace('Example Blend', 'Example Blend Reserve'),
            punctuation_variant: PAGE.replace('Example Blend', 'Example+Blend'),
        })
        result = enrich_prototype(LABEL, 'key', 'folder', open_request=network)
        self.assertEqual((result.fields, result.sources), ({}, {}))
        self.assertEqual([request.full_url for request in network.requests[1:]], [wrong_year, other_cuvee, punctuation_variant])

    def test_unknown_vintage_or_producer_does_not_query_web(self):
        for label in (dict(LABEL, vintage=''), dict(LABEL, vintage='2021/22'), dict(LABEL, producer='Unvetted Producer')):
            with self.subTest(label=label):
                network = Network()
                result = enrich_prototype(label, 'key', 'folder', open_request=network)
                self.assertEqual(result.fields, {})
                self.assertEqual(network.requests, [])

    def test_identical_cuvee_with_unverified_bottle_size_does_not_enrich(self):
        result = enrich_prototype(dict(LABEL, volume='1.5 L'), 'key', 'folder', open_request=Network())
        self.assertTrue(result.ambiguous)
        self.assertEqual(result.fields, {})

    def test_unavailable_search_keeps_label_unchanged(self):
        def unavailable(request, timeout):
            raise TimeoutError()
        original = dict(LABEL)
        result = enrich_prototype(LABEL, 'key', 'folder', open_request=unavailable)
        self.assertEqual(LABEL, original)
        self.assertEqual((result.fields, result.sources, result.ambiguous), ({}, {}, False))

    def test_ambiguous_alternatives_cannot_hide_past_fetch_limit(self):
        urls = [f'https://tablascreek.com/wines/example_blend_{i}' for i in range(5)]
        network = Network(urls, dict.fromkeys(urls, PAGE))
        result = enrich_prototype(LABEL, 'key', 'folder', open_request=network)
        self.assertTrue(result.ambiguous)
        self.assertEqual(result.fields, {})
        self.assertLessEqual(len(network.requests), 5)

    def test_provenance_never_uses_hidden_fields_or_cross_page_redirects(self):
        for hidden in ('<li hidden>13.5% Alcohol by Volume</li>', '<li style="display: none">13.5% Alcohol by Volume</li>'):
            page = PAGE.replace('<li>13.5% Alcohol by Volume</li>', hidden)
            result = enrich_prototype(LABEL, 'key', 'folder', open_request=Network(pages={URL: page}))
            self.assertEqual(result.fields, {})

        class Redirected(Network):
            def __call__(self, request, timeout):
                response = super().__call__(request, timeout)
                if request.full_url == URL:
                    response.url = 'https://example.com/wines/not-the-same-page'
                return response

        self.assertEqual(enrich_prototype(LABEL, 'key', 'folder', open_request=Redirected()).fields, {})

    def test_vetted_technical_articles_keep_each_field_linked_to_its_own_page(self):
        winery_url = 'https://winery.example/wine/blend'
        importer_url = 'https://importer.example/tech/blend'
        pages = {
            winery_url: '''<article><h1>Example Blend</h1><table>
            <tr><th>Producer</th><td>Example Cellar</td></tr>
            <tr><th>Vintage</th><td>2021</td></tr>
            <tr><th>Bottle size</th><td>750 mL</td></tr>
            <tr><th>Grape varieties</th><td>Cabernet Franc</td></tr>
            <tr><th>Price</th><td>$50</td></tr></table></article>''',
            importer_url: '''<article><h1>Example Blend</h1><dl>
            <dt>Winery</dt><dd>Example Cellar</dd>
            <dt>Vintage</dt><dd>2021</dd><dt>Volume</dt><dd>0.75 L</dd>
            <dt>ABV</dt><dd>13.5%</dd></dl></article>''',
        }
        sources = {'example cellar': (PrimarySource('winery.example', '/wine/'),
                                      PrimarySource('importer.example', '/tech/'))}
        label = dict(LABEL, producer='Example Cellar', volume='750 мл')
        result = enrich_wine(label, 'key', 'folder', trusted_sources=sources,
                             open_request=Network(list(pages), pages))
        self.assertEqual(result.fields, {'grape': 'Cabernet Franc', 'abv': '13.5%'})
        self.assertEqual(result.sources, {'grape': winery_url, 'abv': importer_url})
        self.assertFalse(result.ambiguous)

    def test_title_year_and_explicit_vintage_disagreement_is_rejected(self):
        url = 'https://winery.example/wine/blend'
        page = '<article><h1>2021 Example Blend</h1><dl><dt>Producer</dt><dd>Example Cellar</dd><dt>Vintage</dt><dd>2022</dd><dt>ABV</dt><dd>13.5%</dd></dl></article>'
        result = enrich_wine(dict(LABEL, producer='Example Cellar'), 'key', 'folder',
                             trusted_sources={'example cellar': (PrimarySource('winery.example', '/wine/'),)},
                             open_request=Network([url], {url: page}))
        self.assertFalse(result.fields)
