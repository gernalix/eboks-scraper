# e-Boks scraper

**Repository canonico per il codice e la documentazione.** Le lettere personali e il database SQLite restano **fuori da Git** su Fedora.

## Indice per attività

| Devo… | Leggo la sezione completa |
|---|---|
| Trovare soltanto la nuova posta o gli originali mancanti | [Ripresa dell’esportazione](docs/WORKFLOW.md#ripresa-dellesportazione) |
| Importare originali verificati, riprovare l’OCR o controllare appuntamenti | [Import degli originali](docs/WORKFLOW.md#import-degli-originali) |
| Capire quale estensione tiene aperta la sessione e quale fa diagnosi | [Estensioni Chrome](docs/ARCHITECTURE.md#estensioni-chrome) |
| Verificare chiavi SQLite, BLOB e cosa resta fuori da Git | [Archivio SQLite e browser](docs/ARCHITECTURE.md#archivio-sqlite-e-browser) |
| Recuperare un lotto preesistente, non la nuova posta | [Migrazione dello storico](docs/WORKFLOW.md#migrazione-dello-storico) |
| Distinguere test su fixture, inventario del deployment e prova reale | [Controlli locali su Fedora](#controlli-locali-su-fedora) e [procedura per agenti](docs/WORKFLOW.md#procedura-per-agenti) |

Il database personale `eboks.sqlite` contiene i messaggi, i singoli originali, il testo cercabile e la colonna `messages.summary`. Il comando standard completa la sincronizzazione deterministica dalla scheda autenticata già concessa a OpenCode Browse:

```sh
python3 scripts/sync_mail.py sync
```

Il comando parte dalla data dell’ultima lettera archiviata, include gli ID nuovi dello stesso giorno e riprende le lettere pendenti. `--tab ID_SCHEDA` risolve ambiguità; `--since YYYY-MM-DD` permette un controllo più ampio. In Telegram Mini App, «Sincronizza e-Boks» usa lo stesso comando registrato nel manifest `.megavault/commands-v1.json`.

La decisione di esportare dipende dall'ID stabile e dagli originali verificati in SQLite. L'import può eliminare il download di transito dopo la verifica. Il [workflow operativo](docs/WORKFLOW.md) descrive la selezione, i formati originali, il fallback OCR e l'aggiornamento degli appuntamenti.

- `extension/inbox-keepalive/` mantiene la sessione e-Boks e riconosce le letture consecutive su MinSP. Per attivazione, scadenze e verifica consulta [Estensioni Chrome](docs/ARCHITECTURE.md#estensioni-chrome).
- `extension/ui-probe/`: diagnosi della UI su richiesta.
- `scripts/sync_mail.py`: inventario, piano di ripresa, import e associazione dei file alle lettere.
- `scripts/import_archive.py`: importazione degli originali e testo tramite Poppler o Tesseract.
- `scripts/manage_export.py` e `scripts/check_coverage.py`: gestione e verifica dei lotti storici.
- `scripts/verify_runtime.py`: inventario e controllo della configurazione locale.

## Controlli locali su Fedora

Il workflow [Offline fixtures](.github/workflows/ci.yml) esegue `sh scripts/test-local.sh` al push su `main` o su richiesta. Verificare lo SHA e l'esito del job `fixtures`. I test usano dati sintetici e non richiedono un profilo Chrome o un archivio personale.

La [capsula del progetto](project-capsule.yaml) dichiara gli entrypoint, gli artefatti e le verifiche FAST e FULL. Dal worktree di lavoro pianificare i controlli con `mv-workflow plan --base origin/main`. Per i controlli non eseguibili sul runner standard usare Fedora.

Se il workflow non è disponibile, usare `mv-workflow check --mapped --base origin/main` e conservare la ricevuta con SHA, argv ed exit code. Per l’inventario dell’installazione locale usare `python3 -B scripts/verify_runtime.py`.
