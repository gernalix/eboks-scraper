# Architettura e-Boks: sorgenti, deploy e dati

Aggiornato dopo la migrazione della posta del 2 dicembre 2026. I dettagli sul keepalive del 14 novembre sono uno storico di deployment.

## Sorgenti e componenti

**Unico repository Git canonico:** `gernalix/eboks-scraper`, branch `main`. Checkout operativo: `~/projects/eboks-scraper-repo` (eventuali worktree Git di task sono temporanei).

| Componente | Sorgente versionata qui | Deployment/dati locali | Stato verificato |
|---|---|---|---|
| Chrome **e-Boks On-Demand UI Probe** | `extension/ui-probe/{manifest.json,worker.js,native_host.py}` | `~/Documents/ChatGPT/Chrome/.eboks-ondemand-probe/` | File presenti; Native Messaging Host registrato |
| Native Messaging Host della probe | `extension/ui-probe/native_host.py` | `~/.config/google-chrome/NativeMessagingHosts/com.gernalix.eboks_ui_probe.json` → percorso sopra | Registrazione presente per extension ID `imapkpjnpakmnapjgbfjoajdieahphco` |
| Chrome **Inbox Keepalive** (non downloader) | `extension/inbox-keepalive/{manifest.json,worker.js,session-prompt.js}` | `~/projects/eboks-scraper-repo/extension/inbox-keepalive/` | Registrato in Chrome; test locali e clic automatico Inbox verificati il 14/11/2026 |
| Riconciliazione e import | `scripts/sync_mail.py`, `scripts/scan_mailbox.js` | Checkout canonico | Inventario delle inbox, verifica per ID e import in SQLite |
| Gestore export storico | `scripts/manage_export.py` | `~/Documents/e-Boks/full-export-2026-09-22/manage_export.py` | Copia locale per i lotti storici |
| Importazione ZIP/PDF → SQLite | `scripts/import_archive.py` | Eseguire dal repository canonico | Versionato; locale, idempotente |
| Preflight storico | `scripts/check_coverage.py` | Checkout canonico | Controlla ricevute dei vecchi lotti e indice locale |
| Mappa runtime | `scripts/verify_runtime.py` | Eseguire dal repository canonico | Read-only; rileva componenti mancanti e drift, non autenticazione |
| Originali | **Mai in Git** | Tabella `document_payloads` in `eboks.sqlite` | BLOB associati ai documenti tramite SHA‑256 |
| Ricevute di export storico | **Mai in Git** | `.../progress.json` | Identificativi, lotti e stato della migrazione precedente |
| Archivio personale | **Mai in Git** | `.../eboks.sqlite` | `messages`, `message_documents`, `documents`, `document_payloads`, `documents_fts` |
| Ultimo report tecnico della probe | **Mai in Git** | `.../.eboks-ondemand-probe/report.json` | Report 14/11/2026 ore 08:23: solo controlli UI; nessun testo delle lettere |

I percorsi deployed esistono separatamente **perché Chrome carica la sua estensione da quel percorso** e lo stato degli export risiede fuori dal repository. La sorgente versionata permette di riprodurre le verifiche con fixture locali. `verify_runtime.py` controlla per SHA-256 che i file deployati corrispondano alle versioni Git; dopo modifiche deliberate, aggiornare i deployment soltanto dopo validazione e senza modificare il profilo Chrome in esecuzione.

Altri percorsi storici, **non canonici**: `~/projects/eboks-scraper/` (vecchia copia incompleta del keepalive; eliminabile dopo verifica che Chrome non la usa), `~/Documents/ChatGPT/eboks scraper/` (repository Git vuoto, non sorgente del sistema), `~/projects/codex-roadmap/` (storico esplorazione). Non eliminare dati personali, export o componenti ancora installati. Il seed storico `seeds/eboks-scraper.zip.b64` al commit `13c104c` contiene letteralmente `[... ELLIPSIZATION ...]`; il payload non è un archivio ZIP recuperabile e **non** costituisce un downloader installato.

## Estensioni Chrome

**On-Demand UI Probe**: solo quando si clicca sull'icona dell'estensione in una scheda e-Boks già autenticata, `worker.js` usa `activeTab` e `chrome.scripting.executeScript` per ispezionare checkbox e controlli visibili; invia un report limitato al Native Messaging Host, che lo scrive in `report.json`. La probe **non** seleziona automaticamente messaggi, non scarica ZIP/PDF e non legge corpi delle lettere. Il report è utile solo se acquisito nella scheda `https://digitalpost.e-boks.dk/mailbox` correttamente renderizzata, non su homepage/login. Non attivare la vecchia probe persistente `.eboks-ui-probe`, storicamente associata a pagina bianca dopo MitID.

**Inbox Keepalive**: unico responsabile del mantenimento sessione. `chrome.alarms` fa clic **ogni minuto** sul link «La mia panoramica» quando quella pagina è già aperta in `www.e-boks.dk/privat/`. Sulle altre origini e-Boks supportate il timer agisce nelle schede già aperte sulla Posta in arrivo. Salta selezioni attive, dialoghi visibili ed editing. Nella casella Digital Post, `session-prompt.js` osserva la comparsa dell’avviso ufficiale di sessione in scadenza e conferma con «OK». Non richiede Native Messaging, non esegue login MitID e non è una garanzia anti-logout (il server può scadere la sessione indipendentemente). **Test Node PASS_LOCAL; installazione in Chrome e clic automatico verificati il 14 novembre 2026**. Per ripristinare un’installazione mancante, caricare la directory unpacked canonica da `chrome://extensions`, senza riavviare il browser né alterare il profilo direttamente; poi verificare un clic del timer. Il tool browser può rifiutare le pagine interne Chrome: in quel caso il caricamento richiede l’utente, senza aggirare il limite con input desktop sintetico. Il keepalive non scarica o legge comunicazioni.

### MinSP durante un’esportazione

Dalla versione 1.2.0, ricarica **e-Boks Inbox Keepalive + MinSP** con il
comando **Ricarica** in `chrome://extensions`. Autorizza il sito MinSP se
Chrome lo chiede. Apri una nuova scheda di lavoro o ricarica quella già
aperta fra due letture. Chrome inietta `minsp.js` nel documento principale.
Il pulsante dell’estensione continua a comandare il timer e-Boks.

- Il segnale di lavoro è una sequenza di tre aperture di risultati, visite,
  misurazioni o invii specialistici, oppure letture completate tra quelle
  elencate in `minsp.js`. Tra due segnali nella stessa scheda devono passare
  meno di 90 secondi. Anche la navigazione manuale rapida può soddisfare
  questa condizione. Lasciare la scheda inattiva per 90 secondi disarma
  la conferma degli avvisi. Chiudere la scheda elimina i contatori.
- Durante la sequenza, al massimo una volta ogni tre minuti per scheda,
  lo script richiede in background la home ordinaria sullo stesso sito.
  Scarta il corpo della risposta e omette il referrer. Salta il controllo
  se si sta scrivendo o se un dialogo è aperto. Per rimanere connessi
  riconosce solo un avviso di scadenza con un unico pulsante esplicito
  in danese o inglese. Non conferma pulsanti generici come OK.
- Il worker conserva in `chrome.storage.session` solo orari, conteggi e
  lo stato di arresto per scheda. Nessun URL, dato clinico o identificativo
  del paziente viene inviato al worker da MinSP. Il timer e-Boks mantiene
  la propria lista di domini.
- In caso di errore o reindirizzamento della richiesta di mantenimento,
  oppure di un errore HTTP nelle letture osservate, il supporto si ferma.
  Ripartire da una nuova scheda con sessione valida. Se il portale richiede
  MitID, l’accesso resta manuale. Un limite assoluto imposto dal server
  può interrompere anche un’esportazione attiva.

Per una verifica offline esegui `node tests/test_minsp.js`. Per il riscontro
reale usa soltanto una lettura autorizzata. Verifica che il lavoro prosegua
oltre il consueto intervallo di inattività e che alla fine la sessione possa
scadere. Conserva solo l’esito e i tempi aggregati. Evita esportazioni HAR
e screenshot delle pagine sanitarie.

## Archivio SQLite e browser

`messages` usa `(section, message_id)` come chiave, con metadati di ricezione e riassunto. `message_documents` assegna un ordine agli originali, cominciando dal corpo. `documents` conserva provenienza e testo. `document_payloads` conserva i byte dei file, condivisi se l'hash coincide. Il nome di uno ZIP è una traccia di provenienza per i membri. L'import elimina il contenitore di transito su richiesta dopo il readback di tutti i membri.

`sync_mail.py sync` orchestra inventario, ripresa per ID, download ufficiale, import, OCR e verifica finale. La Mini App usa il manifest privato di transito e il report aggregato tramite il comando canonico registrato in MegaVault. Il manifest di catalogo versionato dichiara soltanto l’argv e le autorizzazioni richieste.

`sync_mail.py scan` usa la scheda già autenticata di OpenCode Browse per leggere la posta pubblica e aziendale. `plan` applica la stessa riconciliazione a un inventario UI già raccolto. `import` scrive gli originali e il loro collegamento dopo la verifica del lotto. Vedere [WORKFLOW.md](WORKFLOW.md) per formati, stati e comandi di verifica.

Cookie, token, endpoint privati e dati personali restano fuori dal workflow Git. Gli export, SQLite e le ricevute private restano su Fedora. Le estensioni installate mantengono le rispettive funzioni di keepalive e diagnostica.
