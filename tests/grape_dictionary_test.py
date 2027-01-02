import unittest
from scripts.grape_dictionary import normalize_grapes, database_lookup, rest_lookup


class GrapeDictionaryTest(unittest.TestCase):
    def test_blend_normalizes_matches_only_and_keeps_percentages_and_delimiters(self):
        def lookup(parts):
            self.assertEqual(parts, ['Merlot', 'пино', 'неизВестный', 'Chardonnay'])
            return ['Мерло', None, None, 'Шардоне']
        self.assertEqual(normalize_grapes('Merlot 60% / пино; неизВестный + 40% Chardonnay', lookup),
                         'Мерло 60% / пино; неизВестный + 40% Шардоне')

    def test_unavailable_or_malformed_lookup_is_safe(self):
        for lookup in (lambda parts: [], lambda parts: [42], lambda parts: 1 / 0):
            self.assertEqual(normalize_grapes('Merlot', lookup), 'Merlot')
        self.assertEqual(normalize_grapes('', lambda _: self.fail('empty lookup')), '')

    def test_blend_comma_is_distinct_from_decimal_comma(self):
        def exact(parts):
            self.assertEqual(parts, ['Merlot','Chardonnay'])
            return ['Мерло','Шардоне']
        self.assertEqual(normalize_grapes('Merlot,45,5% Chardonnay', exact),'Мерло,45,5% Шардоне')
        self.assertEqual(normalize_grapes('Merlot,45% Chardonnay', exact),'Мерло,45% Шардоне')

    def test_bot_uses_only_exact_rpc_with_parameters(self):
        from unittest.mock import MagicMock
        connect = MagicMock()
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchone.return_value = (['Мерло', None],)
        lookup = database_lookup(connect)
        self.assertEqual(lookup(['Merlot', "x'); --"]), ['Мерло', None])
        db.execute.assert_called_once_with('select vinoteka_pairing.grape_exact(%s::text[])', (['Merlot', "x'); --"],))

    def test_app_worker_sends_only_extracted_parts_to_exact_rpc(self):
        import io, json
        def open_request(req, timeout):
            self.assertEqual(req.full_url, 'https://test.supabase.co/rest/v1/rpc/vinoteka_grape_exact')
            self.assertEqual(req.get_method(), 'POST')
            self.assertEqual(json.loads(req.data), {'names': ['Merlot']})
            self.assertEqual(req.get_header('Apikey'), 'test-key')
            self.assertLessEqual(timeout, 3)
            return io.BytesIO('["Мерло"]'.encode())
        lookup = rest_lookup('https://test.supabase.co', 'test-key', open_request)
        self.assertEqual(lookup(['Merlot']), ['Мерло'])
