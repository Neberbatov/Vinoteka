import unittest
from scripts.telegram_pairing import pairing_request, handle_message

TICKET = '11111111-1111-4111-8111-111111111111'
CODE = '22222222-2222-4222-8222-222222222222'

def message(chat_type='private', user=123, chat=123, text=None):
    return {'chat': {'type': chat_type, 'id': chat}, 'from': {'id': user}, 'text': text or '/start '+TICKET}

class PairingTests(unittest.TestCase):
    def test_extract_from_private_message(self):
        self.assertEqual(pairing_request(message()), (TICKET, 123))
        self.assertEqual(pairing_request(message(text='/start@Vinoteka_byDK_bot '+TICKET)), (TICKET, 123))
    def test_reject_groups_mismatches_and_wrong_commands(self):
        for bad in (message(chat_type='group'), message(user=124), message(text='/start@another_bot '+TICKET), message(text='/start bad'), {**message(), 'forward_origin': {}}):
            self.assertIsNone(pairing_request(bad))
    def test_code_goes_only_to_the_claiming_chat_and_errors_do_not_report_success(self):
        replies = []
        send = lambda chat, text: replies.append((chat, text))
        def claim(ticket, chat):
            self.assertEqual((ticket, chat), (TICKET, 123))
            return CODE
        handle_message(message(), claim, send)
        self.assertEqual(len(replies), 2)
        self.assertEqual(replies[0][0], 123)
        self.assertNotIn(CODE, replies[0][1])
        self.assertEqual(replies[1], (123, CODE))
        handle_message(message(), lambda *_: None, send)
        self.assertNotIn(CODE, replies[-1][1])
        handle_message(message(chat_type='group'), claim, send)
        self.assertEqual(len(replies), 3)
