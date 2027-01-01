import base64
import io
import json
import unittest
from email.message import Message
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
        return Response(self.pages[request.full_url].encode(), request.full_url, 'text/html; charset=utf-8')


class WineWebTest(unittest.TestCase):
    def test_exact_primary_page_fills_only_missing_and_cites_it(self):
        network = Network()
        result = enrich_wine(LABEL, 'test-key', 'test-folder', open_request=network)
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
        result = enrich_wine(LABEL, 'key', 'folder', open_request=network)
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
        result = enrich_wine(LABEL, 'key', 'folder', open_request=network)
        self.assertEqual((result.fields, result.sources), ({}, {}))
        self.assertEqual([request.full_url for request in network.requests[1:]], [wrong_year, other_cuvee, punctuation_variant])

    def test_unknown_vintage_or_producer_does_not_query_web(self):
        for label in (dict(LABEL, vintage=''), dict(LABEL, vintage='2021/22'), dict(LABEL, producer='Unvetted Producer')):
            with self.subTest(label=label):
                network = Network()
                result = enrich_wine(label, 'key', 'folder', open_request=network)
                self.assertEqual(result.fields, {})
                self.assertEqual(network.requests, [])

    def test_identical_cuvee_with_unverified_bottle_size_does_not_enrich(self):
        result = enrich_wine(dict(LABEL, volume='1.5 L'), 'key', 'folder', open_request=Network())
        self.assertTrue(result.ambiguous)
        self.assertEqual(result.fields, {})

    def test_unavailable_search_keeps_label_unchanged(self):
        def unavailable(request, timeout):
            raise TimeoutError()
        original = dict(LABEL)
        result = enrich_wine(LABEL, 'key', 'folder', open_request=unavailable)
        self.assertEqual(LABEL, original)
        self.assertEqual((result.fields, result.sources, result.ambiguous), ({}, {}, False))

    def test_ambiguous_alternatives_cannot_hide_past_fetch_limit(self):
        urls = [f'https://tablascreek.com/wines/example_blend_{i}' for i in range(5)]
        network = Network(urls, dict.fromkeys(urls, PAGE))
        result = enrich_wine(LABEL, 'key', 'folder', open_request=network)
        self.assertTrue(result.ambiguous)
        self.assertEqual(result.fields, {})
        self.assertLessEqual(len(network.requests), 5)

    def test_provenance_never_uses_hidden_fields_or_cross_page_redirects(self):
        for hidden in ('<li hidden>13.5% Alcohol by Volume</li>', '<li style="display: none">13.5% Alcohol by Volume</li>'):
            page = PAGE.replace('<li>13.5% Alcohol by Volume</li>', hidden)
            result = enrich_wine(LABEL, 'key', 'folder', open_request=Network(pages={URL: page}))
            self.assertEqual(result.fields, {})

        class Redirected(Network):
            def __call__(self, request, timeout):
                response = super().__call__(request, timeout)
                if request.full_url == URL:
                    response.url = 'https://example.com/wines/not-the-same-page'
                return response

        self.assertEqual(enrich_wine(LABEL, 'key', 'folder', open_request=Redirected()).fields, {})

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
