# e-Boks scraper

**Repository canonico per il codice e la documentazione.** Le lettere personali e il database SQLite restano **fuori da Git** su Fedora.

Prima di intervenire sul progetto, leggere:

1. **[Mappa di architettura e deployment](docs/ARCHITECTURE.md)** — percorso canonico, estensioni Chrome esistenti, Native Messaging Host, archivio, componenti verificati e limiti.
2. **[Workflow operativo per scaricare, importare e analizzare la posta](docs/WORKFLOW.md)** — istruzioni ripetibili per ogni richiesta di nuova posta, appuntamenti, scadenze o lettere.

Il database personale `eboks.sqlite` contiene i messaggi, i singoli originali, il testo cercabile e la colonna `messages.summary`. Il comando di ripresa legge la scheda autenticata già concessa a OpenCode Browse:

```sh
python3 scripts/sync_mail.py scan --tab ID_SCHEDA
```

La decisione di esportare dipende dall'ID stabile e dagli originali verificati in SQLite. L'import può eliminare il download di transito dopo la verifica. Il [workflow operativo](docs/WORKFLOW.md) descrive la selezione, i formati originali, il fallback OCR e l'aggiornamento degli appuntamenti.

- `extension/inbox-keepalive/`: keepalive Chrome con guardia per selezioni e dialoghi e conferma dell’avviso ufficiale di sessione in scadenza in Digital Post.
- `extension/ui-probe/`: diagnosi della UI su richiesta.
- `scripts/sync_mail.py`: inventario, piano di ripresa, import e associazione dei file alle lettere.
- `scripts/import_archive.py`: importazione degli originali e testo tramite Poppler o Tesseract.
- `scripts/manage_export.py` e `scripts/check_coverage.py`: gestione e verifica dei lotti storici.
- `scripts/verify_runtime.py`: inventario e controllo della configurazione locale.

## Controlli locali su Fedora

La [capsula del progetto](project-capsule.yaml) dichiara gli entrypoint, gli artefatti e le verifiche FAST e FULL. Dal worktree di lavoro:

```sh
mv-workflow plan --base origin/main
mv-workflow check --mapped --base origin/main
```

Il controllo completo si può selezionare con `mv-workflow check --select test_full`. La ricevuta include SHA, argv ed exit code. Il comando diretto equivalente è `sh scripts/test-local.sh`. Per l’inventario dell’installazione locale usare `python3 -B scripts/verify_runtime.py`.
