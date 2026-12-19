"""Private, resumable transit for the official e-Boks copy action."""
from contextlib import contextmanager, closing
from datetime import date, datetime, timedelta
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time
import unicodedata
import zipfile

import sync_mail as mail


class SyncError(RuntimeError):
    pass


@contextmanager
def archive_lock(db):
    db.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(db.with_suffix('.sync.lock'), os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SyncError('sync_in_progress') from None
        yield


def atomic_json(path, value):
    temp = path.with_suffix('.tmp')
    fd = os.open(temp, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as stream:
        json.dump(value, stream, ensure_ascii=False)
        stream.flush()
        os.fsync(stream.fileno())
    temp.replace(path)


def browser_tab(requested):
    try:
        result = subprocess.run(['browse', 'tabs', '--json', '{"action":"list"}'],
                                capture_output=True, text=True, timeout=15, check=True)
        tabs = json.loads(result.stdout)['tabs']
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise SyncError('browser_unavailable') from None
    eligible = [t for t in tabs if t.get('lent') and re.match(
        r'^https://(?:www\.e-boks\.dk/privat/|digitalpost\.e-boks\.dk/mailbox)', t.get('url', ''))]
    if requested:
        eligible = [t for t in eligible if str(t['tab']) == str(requested) or t.get('id') == requested]
    if len(eligible) != 1:
        raise SyncError('share_authenticated_eboks_tab' if not eligible else 'ambiguous_eboks_tab_use_tab')
    if eligible[0].get('busy'):
        raise SyncError('eboks_tab_busy')
    return str(eligible[0]['tab'])


def norm(value):
    return ''.join(c for c in unicodedata.normalize('NFKC', value).casefold() if c.isalnum())


def match_name(name, title, day, *, body):
    base = Path(name).name
    stem = Path(base).stem
    if body or re.match(r'^\d{4}-\d{2}-\d{2}_', stem):
        dates = [(date.fromisoformat(day) + timedelta(days=offset)).isoformat() for offset in (-1, 0, 1)]
        prefix = next((value for value in dates if stem.startswith(value + '_')), None)
        if not prefix:
            return False
        stem = stem[len(prefix) + 1:]
    return norm(stem) == norm(Path(title).stem if Path(title).suffix.lower() in {
        '.pdf', '.html', '.htm', '.txt', '.plain', '.rtf', '.docx', '.png', '.jpg', '.jpeg'} else title)


def size_matches(size, details):
    match = re.fullmatch(r'\(\s*([^,]+),\s*(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)\s*\)', details, re.I)
    if not match:
        return False
    unit = {'B':1,'KB':1024,'MB':1024**2,'GB':1024**3}[match[3].upper()]
    shown = match[2].replace(',', '.')
    precision = len(shown.partition('.')[2])
    return abs(size / unit - float(shown)) <= 0.5 * 10**(-precision) + 1e-8


def preview_title(value):
    return value['title'] if isinstance(value, dict) else value


def manifest_files(path, row, preview):
    if path.suffix.lower() == '.zip':
        with zipfile.ZipFile(path) as archive:
            entries = [entry for entry in archive.infolist() if not entry.is_dir()]
            names = [entry.filename for entry in entries]
            sizes = {entry.filename: entry.file_size for entry in entries}
            if len(names) != len(set(names)) or archive.testzip() is not None:
                raise ValueError('invalid ZIP')
    else:
        names = [path.name]
        sizes = {path.name: path.stat().st_size}
    if len(names) != len(preview):
        raise ValueError('partial copy')
    ordered = []
    for ordinal, item in enumerate(preview):
        title = preview_title(item)
        available = [name for name in names if name not in ordered]
        if isinstance(item, dict):
            details = item['details']
            available = [name for name in available if size_matches(sizes[name], details)]
        matches = [name for name in available if match_name(name, title, row['received_date'], body=ordinal == 0)]
        if len(matches) != 1 and isinstance(item, dict):
            # The official dialog exposes the original file size and type even
            # when the actual filename differs from its displayed title.
            format_name = item['details'].partition(',')[0].lstrip('(').strip().lower()
            day = date.fromisoformat(row['received_date'])
            allowed_days = {(day + timedelta(days=offset)).isoformat() for offset in (-1, 0, 1)}
            matches = [name for name in available if Path(name).suffix.lower() == '.' + format_name
                       and (ordinal != 0 or Path(name).name[:10] in allowed_days)]
        if len(matches) != 1:
            raise ValueError('ambiguous copy association')
        ordered.append(matches[0])
    return ordered


def corroborate_single_pdf(path, row, preview):
    """Some official PDF filenames describe the document differently from the subject.

    Use a shared substantial title token, exact receipt day, and the sender in
    extracted text. This fallback is only for a single newly created PDF.
    """
    if len(preview) != 1 or path.suffix.lower() != '.pdf' or not path.name.startswith(row['received_date'] + '_'):
        return False
    words = [norm(word) for word in preview_title(preview[0]).split() if len(norm(word)) >= 10]
    if not any(word in norm(path.stem[11:]) for word in words):
        return False
    sender = norm(row['sender'])
    if len(sender) < 6:
        return False
    try:
        raw = path.read_bytes()
        if b'%PDF-' not in raw[:1024]:
            return False
        text, extracted = mail.extract(path.name, raw)
        return bool(extracted and text and sender in norm(text))
    except (OSError, ValueError):
        return False


def wait_download(directory, journal, timeout=50):
    end = time.monotonic() + timeout
    while True:
        candidates = []
        new_files = []
        for path in directory.iterdir():
            if path.name in journal['before'] or path.is_symlink() or not path.is_file():
                continue
            if path.suffix in {'.crdownload', '.tmp', '.part'}:
                continue
            new_files.append(path)
            try:
                names = manifest_files(path, journal['row'], journal['preview'])
            except (OSError, ValueError, zipfile.BadZipFile, RuntimeError):
                continue
            candidates.append((path, names))
        if not candidates and len(new_files) == 1 and isinstance(journal['preview'][0], str) and corroborate_single_pdf(new_files[0], journal['row'], journal['preview']):
            candidates.append((new_files[0], [new_files[0].name]))
        if len(candidates) > 1:
            hashes = {hashlib.sha256(path.read_bytes()).digest() for path, _ in candidates}
            if len(hashes) != 1:
                raise SyncError('ambiguous_download_preserved')
        if candidates:
            candidates.sort(key=lambda pair: pair[0].name)
            path, files = candidates[0]
            return path, files, [copy for copy, _ in candidates[1:]]
        if time.monotonic() >= end:
            raise SyncError('download_missing_or_association_unverified')
        time.sleep(1)


def archive_pending(db, directory, journal_path, journal, timeout=50):
    path, files, copies = wait_download(directory, journal, timeout)
    row = dict(journal['row'], files=files)
    raw = path.read_bytes()
    with closing(mail.connect(db)) as connection, connection:
        connection.execute('BEGIN IMMEDIATE')
        mail.schema(connection)
        mail.archive_export(connection, [row], path, raw)
        verify_database(connection)
    with closing(sqlite3.connect(f'{db.resolve().as_uri()}?mode=ro', uri=True)) as reader:
        if mail.inspect_message(reader, row['section'], row['id']) == 'export':
            raise SyncError('sqlite_readback_failed')
    for transit in [path, *copies]:
        if transit.is_symlink() or transit.read_bytes() != raw:
            raise SyncError('download_changed_after_import')
    for transit in [path, *copies]:
        transit.unlink()
    journal_path.unlink()
    return len(files)


def recover_pending(db, directory, journal_path, journal, tab, today):
    try:
        return archive_pending(db, directory, journal_path, journal, timeout=5)
    except SyncError as exc:
        if str(exc) != 'download_missing_or_association_unverified' or journal.get('retry_count', 0) >= 1:
            raise
        if any(path.name not in journal['before'] for path in directory.iterdir()):
            # Preserve all new files, including partial downloads; they may still
            # be produced by the previous official copy action.
            raise
    row = journal['row']
    settings = {'since': row['received_date'], 'today': today.isoformat(), 'item': row}
    preview = mail.browser_call(tab, dict(settings, action='prepare'), 'EBOKS_PREVIEW:')
    if preview != journal['preview']:
        raise SyncError('pending_preview_changed')
    journal['retry_count'] = 1
    atomic_json(journal_path, journal)
    mail.browser_call(tab, dict(settings, action='save', preview=preview), 'EBOKS_SAVED:')
    return archive_pending(db, directory, journal_path, journal)


def pending_counts(connection, report):
    report['extract_pending'] = connection.execute('''SELECT count(*) FROM messages m WHERE EXISTS (
        SELECT 1 FROM message_documents md JOIN documents d ON d.id=md.document_id
        WHERE md.section=m.section AND md.message_id=m.message_id AND d.extracted=0)''').fetchone()[0]
    report['summary_pending'] = connection.execute('''SELECT count(*) FROM messages
        WHERE expected_files IS NOT NULL AND coalesce(trim(summary),'')='' ''').fetchone()[0]


def verify_database(connection):
    if connection.execute('PRAGMA integrity_check').fetchone()[0] != 'ok' or connection.execute('PRAGMA foreign_key_check').fetchone():
        raise SyncError('sqlite_integrity_failed')


def incremental_since(db, today):
    with closing(mail.connect(db)) as connection, connection:
        mail.schema(connection)
        last, = connection.execute('SELECT max(received_date) FROM messages WHERE expected_files IS NOT NULL').fetchone()
        pending, = connection.execute('SELECT min(received_date) FROM messages WHERE expected_files IS NULL').fetchone()
    if not last:
        return mail.six_months_before(today)
    return date.fromisoformat(min(last, pending) if pending else last)


def run(db, requested_tab, since, directory):
    report = dict(status='FAIL', letters=0, attachments=0, original_files=0,
                  inbox_public=0, inbox_company=0, extract_pending=0, summary_pending=0)
    reference = os.environ.get('MEGAVAULT_COMMAND_REFERENCE', '')
    if re.fullmatch(r'CR[1-9][0-9]*', reference):
        report['reference'] = reference
    report_path = db.with_suffix('.sync-report.json')
    journal_path = db.with_suffix('.sync-pending.json')
    with archive_lock(db):
        try:
            if not directory.is_dir():
                raise SyncError('download_directory_unavailable')
            tab = browser_tab(requested_tab)
            today = datetime.now(mail.COPENHAGEN).date()
            since = since or incremental_since(db, today)
            report['since'] = since.isoformat()
            if since > today:
                raise SyncError('invalid_since_date')
            # Complete a previously identified export before clicking another copy action.
            if journal_path.exists():
                journal = json.loads(journal_path.read_text())
                with closing(mail.connect(db)) as reader:
                    state = mail.inspect_message(reader, journal['row']['section'], journal['row']['id'])
                if state != 'export':
                    # If the interrupted run committed but did not delete the file, verify it again.
                    try:
                        archive_pending(db, directory, journal_path, journal, timeout=0)
                    except SyncError as exc:
                        if str(exc) != 'download_missing_or_association_unverified':
                            raise
                        journal_path.unlink()
                else:
                    count = recover_pending(db, directory, journal_path, journal, tab, today)
                    report['letters'] += 1
                    report['original_files'] += count
                    report['attachments'] += count - 1
            try:
                inventory = mail.browser_inventory(tab, since, today)
            except RuntimeError:
                raise SyncError('check_eboks_session_reauthenticate_mitid_if_expired') from None
            mail.validate_inventory(inventory)
            report['inbox_public'] = sum(row['section'] == 'posta-pubblica' for row in inventory)
            report['inbox_company'] = sum(row['section'] == 'posta-aziende' for row in inventory)
            with closing(mail.connect(db)) as connection, connection:
                mail.schema(connection)
                for row in inventory:
                    mail.observe(connection, row)
                work = mail.plan(connection, inventory)
            for row in work:
                if row['state'] != 'export':
                    continue
                settings = {'since': row['received_date'], 'today': today.isoformat(), 'item': row}
                preview = mail.browser_call(tab, dict(settings, action='prepare'), 'EBOKS_PREVIEW:')
                if not isinstance(preview, list) or not preview or not all(
                        isinstance(value, str) and value or isinstance(value, dict) and
                        isinstance(value.get('title'), str) and isinstance(value.get('details'), str)
                        for value in preview):
                    raise SyncError('invalid_export_preview')
                journal = dict(row=row, preview=preview, before=[p.name for p in directory.iterdir()])
                atomic_json(journal_path, journal)
                mail.browser_call(tab, dict(settings, action='save', preview=preview), 'EBOKS_SAVED:')
                count = archive_pending(db, directory, journal_path, journal)
                report['letters'] += 1
                report['original_files'] += count
                report['attachments'] += count - 1
            inventory = mail.browser_inventory(tab, since, today)
            with closing(mail.connect(db)) as connection, connection:
                extraction_rows = [dict(zip(('section', 'id', 'received_date', 'sender', 'subject', 'folder'), row))
                    for row in connection.execute('''SELECT DISTINCT m.section, m.message_id, m.received_date, m.sender, m.subject, m.folder
                        FROM messages m JOIN message_documents md USING(section, message_id) JOIN documents d ON d.id=md.document_id
                        WHERE d.extracted=0 AND m.expected_files IS NOT NULL''')]
                if extraction_rows:
                    mail.retry_extraction(connection, extraction_rows)
                verify_database(connection)
                checked = mail.plan(connection, inventory)
                report['inbox_public'] = sum(row['section'] == 'posta-pubblica' for row in checked)
                report['inbox_company'] = sum(row['section'] == 'posta-aziende' for row in checked)
                pending_counts(connection, report)
                if any(row['state'] == 'export' for row in checked):
                    raise SyncError('inbox_changed_or_incomplete_repeat_sync')
            report['status'] = 'PASS'
        except (SyncError, OSError, RuntimeError, sqlite3.Error, ValueError, KeyError, subprocess.SubprocessError) as exc:
            report['reason'] = str(exc) if isinstance(exc, SyncError) else 'sync_failed_check_session_or_private_transit'
        if db.exists():
            with closing(mail.connect(db)) as reader:
                pending_counts(reader, report)
        report['finished_at'] = datetime.now(mail.COPENHAGEN).isoformat()
        atomic_json(report_path, report)
    return report
