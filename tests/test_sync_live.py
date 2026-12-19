from contextlib import closing
from datetime import date
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from test_sync_mail import message
import sync_live
import sync_mail


class LiveSyncTests(unittest.TestCase):
    def test_partial_and_unrelated_exports_are_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'letter.zip'
            day = '2026-12-01'
            row = message(1, day)
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr(day + '_Body.html', '<p>text</p>')
            with self.assertRaisesRegex(ValueError, 'partial copy'):
                sync_live.manifest_files(path, row, ['Body', 'Attachment.txt'])
            with self.assertRaisesRegex(ValueError, 'ambiguous'):
                sync_live.manifest_files(path, row, ['Another letter'])

    def test_recover_verified_zip_and_preserve_unrelated_file(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            db, journal = root / 'archive.sqlite', root / 'pending.json'
            row = message(1, '2026-12-01')
            path = root / 'letter.zip'
            unrelated = root / 'unrelated.txt'
            unrelated.write_text('Unrelated')
            data = dict(row=row, preview=['Body', 'Appendix.txt'], before=[])
            sync_live.atomic_json(journal, data)
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('2026-12-01_Body.html', '<p>text</p>')
                archive.writestr('Appendix.txt', 'Attachment')
            self.assertEqual(sync_live.archive_pending(db, root, journal, data, timeout=0), 2)
            self.assertFalse(path.exists())
            self.assertFalse(journal.exists())
            self.assertTrue(unrelated.exists())
            with closing(sync_mail.connect(db)) as reader:
                self.assertEqual(sync_mail.inspect_message(reader, row['section'], row['id']), 'summarize')

    def test_lock_excludes_a_second_writer(self):
        with tempfile.TemporaryDirectory() as root:
            db = Path(root) / 'archive.sqlite'
            with sync_live.archive_lock(db):
                with self.assertRaisesRegex(sync_live.SyncError, 'sync_in_progress'):
                    with sync_live.archive_lock(db):
                        self.fail('unexpected concurrent writer')

    def test_incremental_boundary_keeps_pending_and_same_day(self):
        with tempfile.TemporaryDirectory() as root:
            db = Path(root) / 'archive.sqlite'
            with closing(sync_mail.connect(db)) as reader, reader:
                sync_mail.schema(reader)
                sync_mail.observe(reader, message(1, '2026-12-01'))
                sync_mail.observe(reader, message(2, '2026-12-02'))
                reader.execute('UPDATE messages SET expected_files=1 WHERE received_date=?', ('2026-12-02',))
            self.assertEqual(sync_live.incremental_since(db, date(2026, 12, 19)), date(2026, 12, 1))

    def test_pdf_alternate_title_requires_exact_date_and_sender(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / '2026-12-01_Substantialword-alternate.pdf'
            path.write_bytes(b'%PDF-test')
            row = message(1, '2026-12-01')
            with patch.object(sync_live.mail, 'extract', return_value=('Text from Sender', 1)):
                self.assertTrue(sync_live.corroborate_single_pdf(path, row, ['Substantialword other']))
                self.assertFalse(sync_live.corroborate_single_pdf(path, row, ['Unrelatedword']))
                self.assertFalse(sync_live.corroborate_single_pdf(path, dict(row, received_date='2026-12-02'), ['Substantialword']))
            with patch.object(sync_live.mail, 'extract', return_value=('Text from another organisation', 1)):
                self.assertFalse(sync_live.corroborate_single_pdf(path, row, ['Substantialword']))

    def test_preview_size_distinguishes_body_and_attachment_with_different_names(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'letter.zip'
            body = b'%PDF-' + b'a' * 63314
            attachment = b'%PDF-' + b'b' * 458071
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('2026-12-01_attachment-original.pdf', attachment)
                archive.writestr('2026-12-01_body-original.pdf', body)
            row = message(1, '2026-12-01')
            preview = [{'title': 'Different body title', 'details': '(PDF,61.83 KB)'},
                       {'title': 'Different attachment title', 'details': '(PDF,447.34 KB)'}]
            self.assertEqual(sync_live.manifest_files(path, row, preview),
                             ['2026-12-01_body-original.pdf', '2026-12-01_attachment-original.pdf'])
            with self.assertRaisesRegex(ValueError, 'ambiguous'):
                sync_live.manifest_files(path, row, [dict(preview[0], details='(PDF,62.00 KB)'), preview[1]])

    def test_pending_retry_only_when_no_new_file_and_same_preview(self):
        from datetime import date
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            db = root / 'archive.sqlite'
            downloads = root / 'downloads'
            downloads.mkdir()
            journal_path = root / 'pending.json'
            row = message(1, '2026-12-01')
            data = {'row': row, 'preview': ['Body'], 'before': []}
            error = sync_live.SyncError('download_missing_or_association_unverified')
            with patch.object(sync_live, 'archive_pending', side_effect=[error, 1]), patch.object(sync_live.mail, 'browser_call', side_effect=[['Body'], True]) as browser:
                self.assertEqual(sync_live.recover_pending(db, downloads, journal_path, data, 'tab', date(2026, 12, 19)), 1)
                self.assertEqual(browser.call_count, 2)
                self.assertEqual(data['retry_count'], 1)
            data.pop('retry_count')
            (downloads / 'partial.crdownload').write_bytes(b'partial')
            with patch.object(sync_live, 'archive_pending', side_effect=error), patch.object(sync_live.mail, 'browser_call') as browser:
                with self.assertRaises(sync_live.SyncError):
                    sync_live.recover_pending(db, downloads, journal_path, data, 'tab', date(2026, 12, 19))
                browser.assert_not_called()

    def test_identical_queued_downloads_are_imported_once(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            db = root / 'archive.sqlite'
            journal_path = root / 'pending.json'
            downloads = root / 'downloads'
            downloads.mkdir()
            row = message(1, '2026-12-01')
            raw = b'%PDF-' + b'a' * 63314
            for name in ('2026-12-01_Body.pdf', '2026-12-01_Body (1).pdf'):
                (downloads / name).write_bytes(raw)
            preview = [{'title': 'Body', 'details': '(PDF,61.83 KB)'}]
            journal = {'row': row, 'preview': preview, 'before': []}
            sync_live.atomic_json(journal_path, journal)
            with patch.object(sync_live.mail, 'extract', return_value=('Text', 1)):
                self.assertEqual(sync_live.archive_pending(db, downloads, journal_path, journal, timeout=0), 1)
            self.assertEqual([], list(downloads.iterdir()))
            with closing(sync_mail.connect(db)) as reader:
                self.assertEqual(reader.execute('SELECT count(*) FROM message_documents').fetchone()[0], 1)
