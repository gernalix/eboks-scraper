"""The restart plan must find older holes and never duplicate a verified import."""
from datetime import date
import io
from pathlib import Path
import sqlite3
import sys
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import sync_mail


def export(members):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as archive:
        for name, body in members.items():
            archive.writestr(name, body)
    return buffer.getvalue()


def message(number, day, *files):
    return dict(section='posta-pubblica', id=f'00000000-0000-0000-0000-{number:012d}',
                received_date=day, sender='Sender', subject='Same subject', folder='Inbox', files=list(files))


class SyncMailTests(unittest.TestCase):
    def setUp(self):
        self.connection = sqlite3.connect(':memory:')
        self.addCleanup(self.connection.close)
        sync_mail.schema(self.connection)

    def test_repairs_missing_payload_and_keeps_same_day_ids_distinct(self):
        name = '2026-11-20_body.html'
        file = b'<p>A newer letter</p>'
        latest = message(2, '2026-11-20', name)
        original = export({name: file})
        sync_mail.archive_export(self.connection, [latest], Path('first.zip'), original)
        self.connection.execute('UPDATE messages SET summary=?', ('A verified summary',))
        same_day = message(1, '2026-11-20', name)
        older = message(3, '2026-10-19', '2026-10-19_body.html')
        snapshot = [older, latest, same_day]
        self.assertEqual([(row['id'], row['state']) for row in sync_mail.plan(self.connection, snapshot)],
                         [(same_day['id'], 'export'), (latest['id'], 'complete'), (older['id'], 'export')])

        self.connection.execute('UPDATE document_payloads SET data=?', (b'bad',))
        self.assertEqual(sync_mail.inspect_message(self.connection, latest['section'], latest['id']), 'export')
        sync_mail.archive_export(self.connection, [latest], Path('retry.zip'), original)
        self.assertEqual(sync_mail.inspect_message(self.connection, latest['section'], latest['id']), 'complete')
        self.assertEqual(self.connection.execute('SELECT count(*) FROM documents').fetchone(), (1,))
        self.assertEqual(self.connection.execute('SELECT data FROM document_payloads').fetchone(), (file,))

    def test_assignment_must_account_for_every_downloaded_file(self):
        name = '2026-11-20_body.html'
        data = export({name: b'<p>Body</p>', 'attachment.txt': b'Attachment'})
        with self.assertRaisesRegex(ValueError, 'every exported file'):
            sync_mail.archive_export(self.connection, [message(1, '2026-11-20', name)], Path('test.zip'), data)
        self.assertEqual(self.connection.execute('SELECT count(*) FROM messages').fetchone(), (0,))

    def test_six_calendar_months(self):
        self.assertEqual(sync_mail.six_months_before(date(2026, 12, 2)), date(2026, 6, 2))
        self.assertEqual(sync_mail.six_months_before(date(2027, 8, 31)), date(2027, 2, 28))
