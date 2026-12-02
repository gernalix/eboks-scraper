# Architettura e-Boks: sorgenti, deploy e dati

Aggiornato dopo la migrazione della posta del 2 dicembre 2026. I dettagli sul keepalive del 14 novembre sono uno storico di deployment.

## Verifica successiva del 14 novembre 2026, ore 09:30 Copenhagen

Inbox Keepalive è stato caricato dall’utente nel Chrome corrente dal percorso canonico. `verify_runtime.py` rileva `keepalive_chrome_registered=True`; un osservatore diagnostico temporaneo ha registrato il clic automatico Inbox con stack `clickInboxInPage`, poi si è rimosso. Alla fine dell’acquisizione la tab autenticata è stata lasciata aperta. La tabella seguente riporta lo stato aggiornato. La sincronizzazione incrementale è completata per i nuovi messaggi dopo il 27 ottobre (dettagli in WORKFLOW); l’export storico resta incompleto.

## Source of truth

**Unico repository Git canonico:** `gernalix/eboks-scraper`, branch `main`. Checkout operativo storico: `~/projects/eboks-scraper-repo` (eventuali worktree Git di task sono temporanei).

| Componente | Sorgente versionata qui | Deployment/dati locali | Stato verificato |
|---|---|---|---|
| Chrome **e-Boks On-Demand UI Probe** | `extension/ui-probe/{manifest.json,worker.js,native_host.py}` | `~/Documents/ChatGPT/Chrome/.eboks-ondemand-probe/` | File presenti; Native Messaging Host registrato |
| Native Messaging Host della probe | `extension/ui-probe/native_host.py` | `~/.config/google-chrome/NativeMessagingHosts/com.gernalix.eboks_ui_probe.json` → percorso sopra | Registrazione presente per extension ID `imapkpjnpakmnapjgbfjoajdieahphco` |
| Chrome **Inbox Keepalive** (non downloader) | `extension/inbox-keepalive/{manifest.json,worker.js}` | `~/projects/eboks-scraper-repo/extension/inbox-keepalive/` | Registrato in Chrome; test locali e clic automatico Inbox verificati il 14/11/2026 |
| Gestore esportazioni | `scripts/manage_export.py` | `~/Documents/e-Boks/full-export-2026-09-22/manage_export.py` | Copia di runtime presente |
| Importazione ZIP/PDF → SQLite | `scripts/import_archive.py` | Eseguire dal repository canonico | Versionato; locale, idempotente |
| Preflight copertura | `scripts/check_coverage.py` | Eseguire dal repository canonico | Versionato; **non** certifica l'inbox online |
| Mappa runtime | `scripts/verify_runtime.py` | Eseguire dal repository canonico | Read-only; rileva componenti mancanti e drift, non autenticazione |
| Originali | **Mai in Git** | Tabella `document_payloads` in `eboks.sqlite` | BLOB associati ai documenti tramite SHA‑256 |
| Stato incrementale | **Mai in Git** | `.../progress.json` | File presente; flag `complete=false` in entrambe le sezioni alla verifica |
| Archivio personale | **Mai in Git** | `.../eboks.sqlite` | `messages`, `message_documents`, `documents`, `document_payloads`, `documents_fts` |
| Ultimo report tecnico della probe | **Mai in Git** | `.../.eboks-ondemand-probe/report.json` | Report 14/11/2026 ore 08:23: solo controlli UI; nessun testo delle lettere |

I percorsi deployed esistono separatamente **perché Chrome carica la sua estensione da quel percorso** e lo stato degli export risiede fuori dal repository. Il repository contiene una copia sorgente riproducibile, **non** una seconda istanza del database o un altro scheduler. `verify_runtime.py` controlla per SHA-256 che i file deployati corrispondano alle versioni Git; dopo modifiche deliberate, aggiornare i deployment soltanto dopo validazione e senza modificare il profilo Chrome in esecuzione.

Altri percorsi storici, **non canonici**: `~/projects/eboks-scraper/` (vecchia copia incompleta del keepalive; eliminabile dopo verifica che Chrome non la usa), `~/Documents/ChatGPT/eboks scraper/` (repository Git vuoto, non sorgente del sistema), `~/projects/codex-roadmap/` (storico esplorazione). Non eliminare dati personali, export o componenti ancora installati. Il seed storico `seeds/eboks-scraper.zip.b64` al commit `13c104c` contiene letteralmente `[... ELLIPSIZATION ...]`; il payload non è un archivio ZIP recuperabile e **non** costituisce un downloader installato.

## Cosa fanno davvero le estensioni

**On-Demand UI Probe**: solo quando si clicca sull'icona dell'estensione in una scheda e-Boks già autenticata, `worker.js` usa `activeTab` e `chrome.scripting.executeScript` per ispezionare checkbox e controlli visibili; invia un report limitato al Native Messaging Host, che lo scrive in `report.json`. La probe **non** seleziona automaticamente messaggi, non scarica ZIP/PDF e non legge corpi delle lettere. Il report è utile solo se acquisito nella scheda `https://digitalpost.e-boks.dk/mailbox` correttamente renderizzata, non su homepage/login. Non attivare la vecchia probe persistente `.eboks-ui-probe`, storicamente associata a pagina bianca dopo MitID.

**Inbox Keepalive**: unico responsabile del mantenimento sessione. `chrome.alarms` fa clic **ogni minuto** sul link «La mia panoramica» quando quella pagina è già aperta in `www.e-boks.dk/privat/`. Sulle altre origini e-Boks supportate il timer agisce nelle schede già aperte sulla Posta in arrivo. Salta selezioni attive, dialoghi visibili ed editing. Nella casella Digital Post, `session-prompt.js` osserva la comparsa dell’avviso ufficiale di sessione in scadenza e conferma con «OK». Non richiede Native Messaging, non esegue login MitID e non è una garanzia anti-logout (il server può scadere la sessione indipendentemente). **Test Node PASS_LOCAL; installazione in Chrome e clic automatico verificati il 14 novembre 2026**. Per ripristinare un’installazione mancante, caricare la directory unpacked canonica da `chrome://extensions`, senza riavviare il browser né alterare il profilo direttamente; poi verificare un clic del timer. Il tool browser può rifiutare le pagine interne Chrome: in quel caso il caricamento richiede l’utente, senza aggirare il limite con input desktop sintetico. Il keepalive non scarica o legge comunicazioni.

## Archivio SQLite e browser

`messages` usa `(section, message_id)` come chiave, con metadati di ricezione e riassunto. `message_documents` assegna un ordine agli originali, cominciando dal corpo. `documents` conserva provenienza e testo. `document_payloads` conserva i byte dei file, condivisi se l'hash coincide. Il nome di uno ZIP è una traccia di provenienza per i membri. L'import elimina il contenitore di transito su richiesta dopo il readback di tutti i membri.

`sync_mail.py scan` usa la scheda già autenticata di OpenCode Browse per leggere la posta pubblica e aziendale. `plan` applica la stessa riconciliazione a un inventario UI già raccolto. `import` scrive gli originali e il loro collegamento dopo la verifica del lotto. Vedere [WORKFLOW.md](WORKFLOW.md) per formati, stati e comandi di verifica.

Cookie, token, endpoint privati e dati personali restano fuori dal workflow Git. Gli export, SQLite e le ricevute private restano su Fedora. Le estensioni installate mantengono le rispettive funzioni di keepalive e diagnostica.
