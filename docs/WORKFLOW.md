# Acquisizione e verifica della posta e-Boks

[ARCHITECTURE.md](ARCHITECTURE.md) descrive i componenti installati su Fedora. Usare la scheda Chrome già autenticata e i comandi ufficiali della UI. MitID si svolge nel browser. In Git entrano soltanto codice, documentazione e fixture sintetiche.

In Digital Post, `Inbox Keepalive` conferma con «OK» l’avviso ufficiale di sessione in scadenza. Dopo un ricaricamento dell’estensione, aggiornare le schede Digital Post aperte per attivare il controllo.

## Sincronizzazione standard

```sh
python3 scripts/sync_mail.py sync
```

Il comando individua una sola scheda e-Boks concessa a Browse. Aprire e-Boks in Chrome, completare MitID se necessario e consentire il salvataggio automatico in Downloads. Il report JSON contiene conteggi aggregati e stato; `--tab` risolve più schede, `--download-dir` indica una diversa destinazione Chrome. `--since` estende la ricerca. La data predefinita è quella dell’ultima lettera archiviata in SQLite, inclusi gli ID nuovi dello stesso giorno e gli eventuali record pendenti. Se l'archivio è nuovo, si usano sei mesi.

Ogni salvataggio usa un singolo messaggio e confronta i membri scaricati con l’anteprima, inclusi tipo e dimensione degli originali pubblici. I titoli visualizzati possono differire dai nomi dei file; una associazione univoca per formato, dimensione e data consente di preservare l’ordine corpo/allegati; lotti incompleti o ambigui vengono conservati. Il manifesto privato resta accanto al DB fino al readback. Se il download non è verificabile, completare la finestra di Chrome e riprovare. Se Chrome non ha creato alcun nuovo file, la ripresa ricontrolla l’anteprima e consente un solo nuovo tentativo; se un download parziale è presente, conserva i file per il recupero. Se Chrome trattiene richieste multiple, consentire esplicitamente i download automatici del sito nelle impostazioni del browser. Copie di transito con byte identici, prodotte dallo stesso manifesto, sono rimosse insieme dopo la verifica SQLite; copie diverse restano in attesa di diagnosi. Il lock impedisce due sincronizzazioni simultanee. Il report privato `eboks.sync-report.json` non contiene testo, ID delle lettere o credenziali.

Nella Mini App, cercare «Sincronizza e-Boks» e toccare il comando. Il catalogo MegaVault gestisce autorizzazione, esecuzione Fedora, ricevuta e polling durante i comandi più lunghi. La ricevuta del comando espone solo conteggi, stato e istruzioni di ripresa. I riassunti rimangono un'attività semantica successiva.

## Ripresa dell’esportazione

Da un checkout del progetto, con la scheda e-Boks già concessa a OpenCode Browse:

```sh
python3 scripts/sync_mail.py scan --tab ID_SCHEDA
```

Il comando legge le due inbox in ordine di ricezione e confronta ogni ID con `eboks.sqlite`. La finestra predefinita è di sei mesi di calendario in `Europe/Copenhagen`. Usare `--since YYYY-MM-DD` per un intervallo più ampio. Sono coperti i messaggi nella Posta in arrivo. Se l'utente usa cartelle personalizzate o vuole includere altre cartelle, inventariarle separatamente e incorporarle nel confronto. Per il controllo del 2 dicembre sono stati verificati anche i due cestini.

L’ID pubblico si legge dalla riga. L’ID aziendale viene dall’anteprima «Gem en lokal kopi» e identifica il primo originale di ciascun messaggio. La posizione del checkbox aziendale serve soltanto per selezionare la riga corrente. La scansione dell’anteprima non avvia il download. Quando Chrome blocca la navigazione o la sessione è scaduta, la scansione termina senza convertire l’errore in una lista vuota.

L’output indica `section`, `id`, `received_date` e `state`, ordinati per data di ricezione decrescente e, a parità di data, per sezione e ID. Esportare tutte e sole le righe `export` nell'ordine indicato. Un PDF assente o con hash non valido rimette il messaggio in coda. La sola data dell'ultimo import non è un confine sufficiente. Gli stati `extract` e `summarize` indicano lavoro locale su originali già presenti. Un secondo avvio con lo stesso inventario e tutti gli originali integri non propone altri download.

Se l'inventario è già stato rilevato dalla UI, `python3 scripts/sync_mail.py plan INVENTARIO.json` usa lo stesso confronto. Ogni oggetto JSON contiene `section` (`posta-pubblica` o `posta-aziende`), `id`, `received_date` in ISO, `sender`, `subject` e `folder`. Usare solo file di transito privati e rimuoverli appena terminata l'acquisizione.

## Import degli originali

1. Selezionare per ID soltanto i messaggi `export` e controllare mittenti, oggetti e allegati nella finestra «Salva una copia locale». In Digital Post usare l’azione diretta o il menu «Di più». In posta aziendale usare «Di più». La UI può limitare il lotto in funzione del numero totale di file. Suddividerlo e verificare ogni selezione.
2. Confermare il salvataggio e identificare il file effettivamente creato dalla UI. Chrome può aprire «Salva» se è attiva la richiesta della destinazione per ogni download. Un export multiplo può consegnare uno ZIP con PDF, HTML, testo e altri allegati. Conservare il formato nativo della lettera.
3. Per l’import, aggiungere `files` al manifesto: per ogni messaggio, i nomi esatti delle voci nell’ordine dell’anteprima e dell’export, con il corpo al primo posto. Se il collegamento è ambiguo, esportare il singolo messaggio. In Digital Post il nome ZIP può basarsi su UTC e differire di un giorno dalla data mostrata in casella. Comandare l'import del solo file identificato:

   ```sh
   python3 scripts/sync_mail.py import LOTTO.json PERCORSO_DOWNLOAD --remove-download
   ```

4. L'import confronta la corrispondenza tra file e messaggi, archivia gli originali come BLOB SHA‑256, estrae il testo e aggiorna FTS5. Con `--remove-download` rilegge SQLite dopo il commit prima di eliminare lo ZIP o il singolo file di transito. `python3 scripts/sync_mail.py extract INVENTARIO.json` riprova eventuali estrazioni usando gli originali nel database. Dipendenze locali: Poppler (`pdftotext`, `pdfinfo`, `pdftoppm`) e Tesseract con `dan` e `eng`. È possibile indicare il binario con `EBOKS_TESSERACT` e le lingue con `EBOKS_OCR_LANG`. Per il runtime utente Fedora, l'import riconosce `~/.local/share/eboks-ocr/usr/`.
5. Leggere il corpo e gli allegati pertinenti e scrivere un breve riassunto nella colonna `messages.summary`, usando la chiave `(section, message_id)`. Per impegni futuri, distinguere appuntamenti, scadenze e date di ricezione. Verificare revoche e variazioni in tutto il periodo. Confrontare data, ora e luogo con Google Calendar prima di scrivere e rileggere gli eventi modificati.

```sql
SELECT m.received_date, m.sender, m.subject, m.summary, d.body, length(p.data) AS original_bytes
FROM messages AS m
JOIN message_documents AS md USING (section, message_id)
JOIN documents AS d ON d.id = md.document_id
JOIN document_payloads AS p ON p.sha256 = d.sha256
WHERE md.ordinal = 1
ORDER BY m.received_date DESC, m.section, m.message_id;
```

`PRAGMA integrity_check` e il conteggio dei file nel database sono controlli locali. La copertura della casella richiede il confronto con l’inventario appena osservato. `verify_runtime.py` legge la data dai nomi dei file in `documents` e l’ultimo checkpoint storico da `progress.json`. Per la data di ricezione osservata in casella usare `messages.received_date`. `check_coverage.py` usa le ricevute dei lotti storici.

## Migrazione dello storico

`import_archive.py` importa e verifica i contenuti dei vecchi `posta-*/batch-*/`. `link-legacy` associa ID e file dopo la verifica delle ricevute, dell’ordine e degli allegati. I file storici possono essere rimossi dopo il confronto integrale degli hash con i BLOB letti dal database. `manage_export.py` e `progress.json` sono riferimenti del vecchio procedimento. Le ricevute non provano che tutto sia stato esportato. Un conteggio di `documents` conta file e allegati, mentre `messages` conta le singole lettere.

## Procedura per agenti

1. **Prepara.** Apri `AGENTS.md` e `project-capsule.yaml` nella radice; verifica con `git status --short --branch` e `git rev-parse HEAD` quale sorgente stai leggendo.
2. **Esegui.** Prima della sincronizzazione usa la scheda e-Boks già autenticata e conta gli ID stabili visibili. Su una copia confronta i corrispondenti record e allegati SQLite. Riprendi dagli ID mancanti e verifica che due esecuzioni sulla stessa fixture producano gli stessi record e gli stessi originali. Controlla copertura della posta e keepalive separatamente.
3. **Valida.** Per una modifica esegui `mv-workflow plan --base origin/<ramo-canonico>` e `mv-workflow check --mapped --base origin/<ramo-canonico>` da quel worktree. Sostituisci `<ramo-canonico>` con il ramo indicato dal progetto. Se il piano segnala un percorso senza verifica, esegui il controllo pertinente definito nella capsula e registra il motivo della scelta. Per una regressione generale usa `mv-workflow check --select test_full`.
4. **Registra.** Registra SHA, comando, exit code e prova osservata. Usa `PASS_LOCAL` per i controlli riusciti su Fedora. Riporta a parte il riscontro operativo eventualmente richiesto e il punto esatto da cui riprendere in caso di blocco.

Riferimenti locali: [`README.md`](../README.md), [`docs/ARCHITECTURE.md`](ARCHITECTURE.md).
