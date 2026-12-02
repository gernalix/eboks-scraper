#!/usr/bin/env python3
"""Import original e-Boks files and their searchable text into one private SQLite DB."""
import argparse
from contextlib import closing
import hashlib
from html.parser import HTMLParser
import io
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path.home() / 'Documents/e-Boks/full-export-2026-09-22'
DATE_AT_START = re.compile(r'^(\d{4}-\d{2}-\d{2})_')
TEXT = {'.txt', '.plain', '.rtf'}
BLOCK = {'p', 'div', 'br', 'li', 'td', 'tr', 'h1', 'h2', 'h3', 'section'}


class LetterHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden = []

    def handle_starttag(self, tag, attrs):
        if tag in {'head', 'script', 'style'}:
            self.hidden.append(tag)
        if tag in BLOCK:
            self.parts.append('\n')

    def handle_endtag(self, tag):
        if self.hidden and self.hidden[-1] == tag:
            self.hidden.pop()
        if tag in BLOCK:
            self.parts.append('\n')

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def run_tool(command, data, timeout):
    try:
        result = subprocess.run(command, input=data, capture_output=True,
                                timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout if result.returncode == 0 else None


def has_text(text):
    return bool(text and any(character.isalnum() for character in text))


def ocr_command():
    configured = os.environ.get('EBOKS_TESSERACT')
    if configured:
        return [configured]
    runtime = Path.home() / '.local/share/eboks-ocr/usr'
    executable = runtime / 'bin/tesseract'
    if executable.is_file():
        return [str(executable), '--tessdata-dir', str(runtime / 'share/tesseract/tessdata')]
    executable = shutil.which('tesseract')
    return [executable] if executable else []


def pdf_text(data):
    raw = run_tool(['pdftotext', '-layout', '-', '-'], data, 30)
    if raw is None:
        page_count = run_tool(['pdfinfo', '-'], data, 30) or b''
        match = re.search(rb'^Pages:\s+(\d+)', page_count, re.M)
        if not match:
            return None, 0
        pages = [''] * int(match[1])
    else:
        pages = raw.decode('utf-8', errors='replace').removesuffix('\f').split('\f')
    command = ocr_command()
    if not command:
        return ('\f'.join(pages), int(all(map(has_text, pages))))
    language = os.environ.get('EBOKS_OCR_LANG', 'dan+eng')
    readable = True
    for ordinal, page in enumerate(pages, 1):
        if has_text(page):
            continue
        # PGM supports streaming a single grayscale page without creating a file.
        image = run_tool(['pdftoppm', '-f', str(ordinal), '-l', str(ordinal),
                          '-r', '240', '-gray', '-singlefile', '-'], data, 35)
        recognized = run_tool([*command, 'stdin', 'stdout', '-l', language], image, 75) if image else None
        if recognized is None:
            readable = False
        else:
            pages[ordinal - 1] = recognized.decode('utf-8', errors='replace')
    return '\f'.join(pages), int(readable and any(map(has_text, pages)))


def extract(name: str, data: bytes) -> tuple[str | None, int]:
    extension = Path(name).suffix.lower()
    if extension == '.pdf':
        return pdf_text(data)
    if extension in {'.document', '.docx'}:
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                root = ET.fromstring(archive.read('word/document.xml'))
            text = '\n'.join(''.join(n.text or '' for n in p.findall('.//{*}t'))
                             for p in root.findall('.//{*}p'))
        except (zipfile.BadZipFile, KeyError, ET.ParseError):
            return None, 0
        return text, int(has_text(text))
    if extension in {'.png', '.jpeg', '.jpg', '.tiff'}:
        command = ocr_command()
        if not command:
            return None, 0
        raw = run_tool([*command, 'stdin', 'stdout', '-l', os.environ.get('EBOKS_OCR_LANG', 'dan+eng')], data, 75)
        text = raw.decode('utf-8', errors='replace') if raw else None
        return text, int(has_text(text))
    if extension in TEXT | {'.html', '.htm', '.xml'}:
        try:
            text = data.decode('utf-8-sig')
        except UnicodeDecodeError:
            text = data.decode('cp1252', errors='replace')
        if extension not in TEXT:
            parser = LetterHTML()
            parser.feed(text)
            text = re.sub(r'\n[\s\n]*\n', '\n\n', ''.join(parser.parts)).strip()
        return text, int(has_text(text))
    return None, 0


def connect(db: Path):
    db.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(db, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    os.chmod(db, 0o600)
    connection = sqlite3.connect(db, timeout=30)
    connection.execute('PRAGMA foreign_keys=ON')
    connection.execute('PRAGMA journal_mode=WAL')
    return connection


def create_schema(connection):
    connection.execute('''CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY, section TEXT NOT NULL, source_zip TEXT NOT NULL,
        entry_name TEXT NOT NULL, received_date TEXT, format TEXT NOT NULL,
        body TEXT, sha256 TEXT NOT NULL, extracted INTEGER NOT NULL DEFAULT 0,
        UNIQUE(source_zip, entry_name))''')
    connection.execute('CREATE INDEX IF NOT EXISTS ix_eboks_received ON documents(received_date)')
    connection.execute('''CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts
        USING fts5(entry_name, body, content='documents', content_rowid='id')''')
    connection.execute('''CREATE TABLE IF NOT EXISTS document_payloads (
        sha256 TEXT PRIMARY KEY, data BLOB NOT NULL CHECK(length(data) > 0))''')


def store_document(connection, section, source, name, data, ocr_since=None):
    digest = hashlib.sha256(data).hexdigest()
    existing = connection.execute('''SELECT id, sha256, body, extracted
        FROM documents WHERE source_zip=? AND entry_name=?''', (source, name)).fetchone()
    if existing and existing[1] != digest:
        kind = 'ZIP member' if source.lower().endswith('.zip') else 'PDF'
        raise ValueError(f'Source {kind} changed: {source}: {name}')
    # Store every ZIP member, including attachments with no text representation.
    if data:
        connection.execute('''INSERT INTO document_payloads VALUES (?, ?)
            ON CONFLICT(sha256) DO UPDATE SET data=excluded.data WHERE data!=excluded.data''',
            (digest, data))
    match = DATE_AT_START.match(Path(name).name)
    received = match.group(1) if match else None
    if existing:
        needs_text = not existing[3] or not has_text(existing[2])
        if Path(name).suffix.lower() == '.pdf' and existing[2]:
            needs_text |= any(not has_text(page) for page in existing[2].removesuffix('\f').split('\f'))
        if needs_text and (not ocr_since or received and received >= ocr_since):
            body, extracted = extract(name, data)
            if extracted or not existing[3] or not has_text(existing[2]):
                connection.execute('UPDATE documents SET body=?, extracted=? WHERE id=?',
                                   (body, extracted, existing[0]))
        return existing[0], False, False
    body, extracted = extract(name, data)
    row = connection.execute('''INSERT INTO documents
        (section, source_zip, entry_name, received_date, format, body, sha256, extracted)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
        (section, source, name, received, Path(name).suffix.lower(), body, digest, extracted))
    return row.lastrowid, True, not extracted


def rebuild_fts(connection):
    connection.execute("INSERT INTO documents_fts(documents_fts) VALUES ('rebuild')")


def sync(root: Path, db: Path, ocr_since=None) -> tuple[int, int, int]:
    if not (root / 'posta-pubblica').is_dir():
        raise SystemExit(f"Missing e-Boks archive: {root / 'posta-pubblica'}")
    added = skipped = unavailable = 0
    with closing(connect(db)) as connection, connection:
        connection.execute('BEGIN IMMEDIATE')
        create_schema(connection)
        paths = sorted([*root.glob('posta-*/batch-*/*.zip'), *root.glob('posta-*/batch-*/*.pdf')])
        for path in paths:
            source = path.relative_to(root)
            if path.suffix.lower() == '.zip':
                with zipfile.ZipFile(path) as archive:
                    members = [(info.filename, archive.read(info)) for info in archive.infolist() if not info.is_dir()]
            else:
                members = [(path.name, path.read_bytes())]
            for name, data in members:
                _, inserted, no_text = store_document(connection, source.parts[0], str(source), name, data, ocr_since)
                added += inserted
                skipped += not inserted
                unavailable += no_text
        rebuild_fts(connection)
        integrity = connection.execute('PRAGMA integrity_check').fetchone()[0]
        if integrity != 'ok':
            raise RuntimeError(f'SQLite integrity check failed: {integrity}')
    return added, skipped, unavailable


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--db', type=Path, help='SQLite output (defaults to ROOT/eboks.sqlite)')
    parser.add_argument('--ocr-since', help='Retry legacy text extraction from this document date')
    args = parser.parse_args()
    root = args.root.expanduser().resolve()
    db = (args.db or root / 'eboks.sqlite').expanduser().resolve()
    added, skipped, unavailable = sync(root, db, args.ocr_since)
    print(f'sqlite={db} added={added} unchanged={skipped} no_text={unavailable} integrity=ok')


if __name__ == '__main__':
    main()
