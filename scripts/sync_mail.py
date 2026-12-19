#!/usr/bin/env python3
"""Reconcile a live e-Boks inventory and archive verified message exports."""
import argparse
from calendar import monthrange
from contextlib import closing
from datetime import date, datetime
import hashlib
import io
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import zipfile
from zoneinfo import ZoneInfo

from import_archive import ROOT, connect, create_schema, extract, rebuild_fts, store_document

PUBLIC = re.compile(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', re.I)
COMPANY = re.compile(r'DownloadDocumentsCopy\d{4}A\d{2}A\d{2}A\d{2}B\d{2}B\d{2}B\d+')
SECTIONS = {'posta-pubblica': PUBLIC, 'posta-aziende': COMPANY}
BODY_FORMATS = {'.pdf', '.html', '.htm', '.txt', '.plain', '.rtf'}
COPENHAGEN = ZoneInfo('Europe/Copenhagen')


def schema(connection):
    create_schema(connection)
    connection.execute('''CREATE TABLE IF NOT EXISTS messages (
        section TEXT NOT NULL, message_id TEXT NOT NULL, received_date TEXT NOT NULL,
        sender TEXT NOT NULL, subject TEXT NOT NULL, folder TEXT NOT NULL,
        expected_files INTEGER CHECK(expected_files > 0), summary TEXT,
        PRIMARY KEY(section, message_id))''')
    connection.execute('''CREATE TABLE IF NOT EXISTS message_documents (
        section TEXT NOT NULL, message_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal > 0),
        document_id INTEGER NOT NULL REFERENCES documents(id),
        PRIMARY KEY(section, message_id, ordinal), UNIQUE(section, message_id, document_id),
        FOREIGN KEY(section, message_id) REFERENCES messages(section, message_id))''')
    connection.execute('CREATE INDEX IF NOT EXISTS ix_messages_received ON messages(received_date)')


def validate_inventory(records):
    seen = set()
    for row in records:
        section, message_id = row['section'], row['id']
        if section not in SECTIONS or not SECTIONS[section].fullmatch(message_id):
            raise ValueError('Missing or invalid e-Boks message identity')
        key = section, message_id
        if key in seen:
            raise ValueError('Repeated message identity in inventory')
        seen.add(key)
        received = row['received_date']
        if date.fromisoformat(received).isoformat() != received:
            raise ValueError('Expected ISO receipt date')
        for field in ('sender', 'subject', 'folder'):
            if not isinstance(row[field], str) or not row[field].strip():
                raise ValueError(f'Missing message {field}')
    if not seen:
        raise ValueError('Empty inventory: verify the authenticated inbox')


def observe(connection, row):
    connection.execute('''INSERT INTO messages (section, message_id, received_date, sender, subject, folder)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(section, message_id) DO UPDATE SET
        received_date=excluded.received_date, sender=excluded.sender, subject=excluded.subject,
        folder=excluded.folder''', tuple(row[field] for field in
        ('section', 'id', 'received_date', 'sender', 'subject', 'folder')))


def inspect_message(connection, section, message_id):
    found = connection.execute('SELECT expected_files, summary FROM messages WHERE section=? AND message_id=?',
                               (section, message_id)).fetchone()
    if not found or found[0] is None:
        return 'export'
    files = connection.execute('''SELECT md.ordinal, d.format, d.extracted, d.sha256, p.data
        FROM message_documents AS md JOIN documents AS d ON d.id=md.document_id
        LEFT JOIN document_payloads AS p ON p.sha256=d.sha256
        WHERE md.section=? AND md.message_id=? ORDER BY md.ordinal''', (section, message_id)).fetchall()
    if [row[0] for row in files] != list(range(1, found[0] + 1)):
        return 'export'
    if files[0][1] not in BODY_FORMATS or any(
            data is None or hashlib.sha256(data).hexdigest() != digest
            for _, _, _, digest, data in files):
        return 'export'
    if any(not row[2] for row in files):
        return 'extract'
    return 'complete' if found[1] and found[1].strip() else 'summarize'


def plan(connection, records):
    validate_inventory(records)
    ordered = sorted(records, key=lambda row: (row['section'], row['id']))
    ordered.sort(key=lambda row: row['received_date'], reverse=True)
    return [dict(row, state=inspect_message(connection, row['section'], row['id'])) for row in ordered]


def link_documents(connection, row, ids):
    if not ids or len(ids) != len(set(ids)):
        raise ValueError('Expected a unique, ordered list of exported files')
    key = row['section'], row['id']
    for ordinal, document_id in enumerate(ids, 1):
        file = connection.execute('''SELECT d.section, d.received_date, d.format, p.data
            FROM documents AS d JOIN document_payloads AS p ON p.sha256=d.sha256 WHERE d.id=?''',
            (document_id,)).fetchone()
        if not file or file[0] != key[0]:
            raise ValueError('Missing source file or mismatched e-Boks section')
        if file[1] and abs((date.fromisoformat(file[1]) - date.fromisoformat(row['received_date'])).days) > 1:
            raise ValueError('Receipt date and export filename disagree')
        if ordinal == 1 and file[2] not in BODY_FORMATS:
            raise ValueError('The first exported file must be the message body')
        if file[2] == '.pdf' and b'%PDF-' not in file[3][:1024]:
            raise ValueError('Invalid PDF payload')
    observe(connection, row)
    previous_count = connection.execute('SELECT expected_files FROM messages WHERE section=? AND message_id=?',
                                        key).fetchone()[0]
    old = connection.execute('''SELECT ordinal, document_id FROM message_documents
        WHERE section=? AND message_id=?''', key).fetchall()
    if previous_count not in (None, len(ids)) or any(ordinal > len(ids) or ids[ordinal - 1] != doc
                                                     for ordinal, doc in old):
        raise ValueError('Existing message has a different file mapping')
    connection.executemany('INSERT OR IGNORE INTO message_documents VALUES (?, ?, ?, ?)',
                           ((*key, ordinal, doc) for ordinal, doc in enumerate(ids, 1)))
    connection.execute('UPDATE messages SET expected_files=? WHERE section=? AND message_id=?', (len(ids), *key))


def archive_export(connection, records, path, raw):
    validate_inventory(records)
    sections = {row['section'] for row in records}
    if len(sections) != 1:
        raise ValueError('An official export belongs to one e-Boks section')
    if path.suffix.lower() == '.zip':
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            names = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
            if len(names) != len(set(names)):
                raise ValueError('Duplicate filenames in the export')
            files = {name: archive.read(name) for name in names}
    else:
        files = {path.name: raw}
    assigned = [name for row in records for name in row['files']]
    if len(assigned) != len(set(assigned)) or set(assigned) != files.keys():
        raise ValueError('The verified message mappings must cover every exported file exactly once')
    export_hash = hashlib.sha256(raw).hexdigest()
    source = f'ui-export/{export_hash}/{path.name}'
    for row in records:
        indexed = {ordinal: (source_zip, entry) for ordinal, source_zip, entry in connection.execute(
            '''SELECT md.ordinal, d.source_zip, d.entry_name
            FROM message_documents AS md JOIN documents AS d ON d.id=md.document_id
            WHERE md.section=? AND md.message_id=?''', (row['section'], row['id']))}
        ids = []
        for ordinal, name in enumerate(row['files'], 1):
            file_source = indexed.get(ordinal, (source, name))
            ids.append(store_document(connection, row['section'], *file_source, files[name])[0])
        link_documents(connection, row, ids)
    rebuild_fts(connection)


def retry_extraction(connection, records):
    for row in plan(connection, records):
        if row['state'] != 'extract':
            continue
        files = connection.execute('''SELECT d.id, d.entry_name, p.data
            FROM message_documents AS md JOIN documents AS d ON d.id=md.document_id
            JOIN document_payloads AS p ON p.sha256=d.sha256
            WHERE md.section=? AND md.message_id=? AND d.extracted=0''',
            (row['section'], row['id'])).fetchall()
        for doc, name, data in files:
            body, extracted = extract(name, data)
            if extracted:
                connection.execute('UPDATE documents SET body=?, extracted=1 WHERE id=?', (body, doc))
    rebuild_fts(connection)


def six_months_before(today):
    year, month = divmod(today.year * 12 + today.month - 7, 12)
    month += 1
    return date(year, month, min(today.day, monthrange(year, month)[1]))


def browser_call(tab, settings, marker):
    script = Path(__file__).with_name('scan_mailbox.js').read_text(encoding='utf-8')
    params = {'code': f'const settings = {json.dumps(settings)};\n{script}', 'timeoutMs': 180000}
    result = subprocess.run(['browse', 'execute', '--tab', tab, '--json', json.dumps(params)],
                            capture_output=True, text=True, timeout=185, check=False)
    lines = [line[len(marker):] for line in result.stdout.splitlines() if line.startswith(marker)]
    if result.returncode or len(lines) != 1:
        raise RuntimeError('Live inbox action failed. Check the authenticated, lent tab and both inboxes.')
    return json.loads(lines[0])


def browser_inventory(tab, since, today):
    return browser_call(tab, {'since': since.isoformat(), 'today': today.isoformat()}, 'EBOKS_INVENTORY:')


def print_plan(connection, records):
    fields = ('section', 'id', 'received_date', 'state')
    print(json.dumps([{field: row[field] for field in fields} for row in plan(connection, records)]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', type=Path, default=ROOT / 'eboks.sqlite')
    commands = parser.add_subparsers(dest='command', required=True)
    sync = commands.add_parser('sync', help='Synchronize both authenticated inboxes')
    sync.add_argument('--tab')
    sync.add_argument('--since', type=date.fromisoformat)
    sync.add_argument('--download-dir', type=Path, default=Path.home() / 'Downloads')
    scan = commands.add_parser('scan', help='Read both authenticated inboxes and plan the exact messages to export')
    scan.add_argument('--tab', required=True, help='Existing, authenticated OpenCode Browse tab')
    scan.add_argument('--since', type=date.fromisoformat, help='Earliest date of this reconciliation')
    for name in ('plan', 'link-legacy', 'import', 'extract'):
        command = commands.add_parser(name)
        command.add_argument('inventory', type=Path, help='JSON inventory from the authenticated UI')
        if name == 'import':
            command.add_argument('download', type=Path)
            command.add_argument('--remove-download', action='store_true',
                                 help='Remove this exact file only after SQLite readback')
    args = parser.parse_args()
    if args.command == 'sync':
        from sync_live import run, SyncError
        try:
            report = run(args.db.expanduser().resolve(), args.tab,
                         args.since, args.download_dir.expanduser())
        except SyncError as exc:
            report = {'status': 'FAIL', 'reason': str(exc)}
        print(json.dumps(report, ensure_ascii=False))
        return 0 if report['status'] == 'PASS' else 1
    if args.command == 'scan':
        today = datetime.now(COPENHAGEN).date()
        since = args.since or six_months_before(today)
        if since > today:
            parser.error('--since must not be in the future')
        records = browser_inventory(args.tab, since, today)
    else:
        records = json.loads(args.inventory.read_text(encoding='utf-8'))
    validate_inventory(records)
    with closing(connect(args.db.expanduser())) as connection, connection:
        connection.execute('BEGIN IMMEDIATE')
        schema(connection)
        if args.command in ('plan', 'scan'):
            for record in records:
                observe(connection, record)
            print_plan(connection, records)
            return
        if args.command == 'link-legacy':
            for row in records:
                link_documents(connection, row, row['document_ids'])
        elif args.command == 'extract':
            retry_extraction(connection, records)
        elif args.command == 'import':
            path = args.download.expanduser()
            if path.is_symlink() or not path.is_file():
                raise ValueError('Expected a regular e-Boks download')
            raw = path.read_bytes()
            archive_export(connection, records, path, raw)
        if connection.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise RuntimeError('SQLite integrity check failed')
    with closing(sqlite3.connect(f'{args.db.expanduser().resolve().as_uri()}?mode=ro', uri=True)) as reader:
        results = plan(reader, records)
    if args.command != 'extract' and any(row['state'] == 'export' for row in results):
        raise RuntimeError('An imported message is missing verified originals')
    if args.command == 'import' and args.remove_download:
        if path.is_symlink() or path.read_bytes() != raw:
            raise RuntimeError('Download changed after import')
        path.unlink()
    print(f'messages={len(records)} extract_pending={sum(row["state"] == "extract" for row in results)} integrity=ok')


if __name__ == '__main__':
    raise SystemExit(main())
