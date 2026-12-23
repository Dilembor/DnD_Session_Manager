# DnD Session Manager

A local-first campaign and session manager for Dungeons & Dragons. The app is built for preparing and running tabletop sessions from one workspace: campaign notes, session scenes, characters, NPCs, locations, encounters, images, dice, reference material, and optional AI assistance through Gemini, Ollama or OpenAI-compatible servers.

All campaign data is stored locally as files. There is no external database.

## Features

### Campaign Workspace

- Create, rename, complete, reopen, delete, export, and import campaigns.
- Keep campaign story, reusable notes, player characters, NPCs, locations, and factions together.
- Auto-save campaign edits with undo and redo support.
- Collapse long campaign sections while keeping data available.
- Reorder sessions from the campaign sidebar.
- Switch between campaign notes list view and graph view.
- Use mentions like `[Character Name]` to connect notes, scenes, entities, and graph nodes.
- Rename entities with an option to update bracketed mentions across the campaign.

### Sessions

- Create sessions manually or with an automatic date-based name.
- Rename, complete, reopen, delete, and auto-save sessions.
- Plan session scenes with structured fields:
  - scene summary
  - player goal
  - location
  - risk and pressure
  - success or failure outcome
- Add, collapse, and delete scenes.
- Keep session-level notes and scene-level notes.
- Track preparation checklist progress.
- Open or create linked combat encounters from scenes.
- Undo and redo session edits with keyboard shortcuts.

### Notes and Rich Text Editing

- Editable notes support lightweight markdown-style formatting.
- Supported note shortcuts:
  - `Ctrl+K` - add a character, NPC, or location mention
  - `Ctrl+B` - bold
  - `Ctrl+I` - italic
  - `Ctrl+]` - list
  - `Ctrl+[` - remove list
  - `Ctrl+1` to `Ctrl+6` - headings
  - `Ctrl+Q` - quote
- Mentions are rendered as inline links.
- `Ctrl+click` a mention to open the related entity in a modal.
- Multiple consecutive line breaks are preserved in editable fields.
- Copy formatted text for Word from supported note areas.
- Optional simplified notes mode hides note titles and focuses on plain note text.

### Characters, NPCs, Locations, and Factions

- Create and edit player characters, NPCs, locations, and factions.
- Store names, levels, race, class, motivation, traits, descriptions, notes, and images.
- Move entities between player characters and NPCs.
- Attach portraits or images from the image gallery.
- Collapse cards and note sections to keep large campaigns manageable.
- Open linked entities from mentions without leaving the current view.

### Campaign Graph

- Visualize campaign relationships generated from bracketed mentions.
- See campaign, session, scene, note, character, NPC, location, and unresolved mention nodes.
- Inspect node details and edit notes from the graph.
- Search the graph and switch between list and graph views.

### Combat Encounters

- Create encounter records linked to session scenes.
- Add monsters from the bestiary.
- Duplicate or delete monsters.
- Roll monster HP from available formulas.
- Track hit points, initiative, and combat participants.
- View encounters as a grid or focused monster preview.
- Import and export encounter data.

### Bestiary

- Browse local bestiary data from `database/bestiary`.
- Search monsters by name, type, and tags.
- Filter by source and favorites.
- Sort by challenge rating.
- View full monster stat blocks with traits, actions, reactions, legendary content, spells, saves, skills, speed, AC, HP, and ability modifiers.
- Open monster token images when available.
- Add monsters directly to an encounter.

### Spells, Conditions, and Statuses

- Browse local spell data from `database/spells`.
- Search spells by name, level, school, and source.
- View spell cards with level, school, casting time, range, components, duration, source, and formatted entries.
- Resolve spell links inside monster and condition content.
- Browse conditions and statuses in a modal.
- Hover or click condition references from monster and spell text.

### Dice Tools

- Roll dice formulas from inline roll links and the dice calculator.
- Supports common dice expressions, modifiers, keep-highest syntax, averages, and critical indicators.

### Image Gallery

- Store campaign and general image assets locally.
- Supported categories include maps, scenes, tokens, characters, props, notes, and attachments.
- Upload images by selecting files or dragging them into the app.
- Create, rename, move, and delete subfolders.
- Rename, move, and delete images.
- Move selected files and folders between image categories or campaigns.
- Use protected `npc` and `players` folders for token and character categories.
- Attach gallery images to campaigns, characters, NPCs, locations, and scenes.

### AI Assistance

Open **Settings → AI assistant** on localhost. The manager runs inside Settings and uses an external inference server. PRM does not install or start a model runtime.

1. In **AI connections**, enable Gemini or Ollama, or choose **Add connection**. The LM Studio template uses `http://127.0.0.1:1234/v1`. Enter the API base including the server's path prefix. OpenAI-compatible servers use `/models` and `/chat/completions` relative to this base. Ollama uses its native API at `http://127.0.0.1:11434/api` by default. Start the chosen server separately.
2. Save, then test the connection. If the server has no model listing, add the exact model ID manually. **My models → Configure → Test generation** sends a short test prompt to the selected compatible server. Check the server address before entering an optional API key. Changing the address clears a saved key.
3. Select a default under **My models**. Each browser remembers its choice. Existing chats keep their own selection. The model picker groups local and cloud entries and displays the connection name. A missing selection requires an explicit replacement. Local text generation works without Gemini credentials. Image generation still requires Gemini.
4. Use **Configure** for a per-model label, context limit and supported options. Ollama accepts a context size per request and starts from the legacy setting or 8192 tokens. The OpenAI-compatible context limit guides PRM's token budget. Configure the actual window on the server. Disable JSON mode if the endpoint rejects structured output options. PRM still validates changes proposed by the assistant.

#### GGUF files and Hugging Face

Downloads default to `data/ai/models/`. If the data directory is a symlink or junction, new downloads default to `ai-models/` beside the link to avoid syncing large weights. The catalog shows the resolved destination and its disk space.

- **Catalog → Hugging Face** accepts a search term, `owner/repo` or a Hugging Face repository URL. Check the license, choose the quantization and files, and confirm the destination and available space. Memory estimates use the target machine's supplied free RAM, VRAM and KV cache costs. For restricted repositories, set `HF_TOKEN` in the server environment after obtaining access on Hugging Face.
- Downloads run on the backend and continue with Settings closed. The queue supports pause, resume, retry and cancel. On restart, pending downloads use the saved commit and actual partial file length. Completed entries show SHA-256 and whether Hub supplied a matching digest.
- **Catalog → GGUF library** accepts absolute server paths to existing files or directories. Scanning indexes files in place. Registered directories also appear in the download destination list. Removing entries keeps the files. Explicit disk deletion applies only to managed downloads.
- Select **Import into Ollama** to send the GGUF to an enabled Ollama server under a new tag. Ollama may use additional disk space. Downloading by Ollama tag is also available in **AI connections**. Keep that tab open during a native Ollama pull.
- For LM Studio, [import the GGUF](https://lmstudio.ai/docs/app/advanced/import-model) and enable its local server. For another compatible endpoint, deploy the file there and make it available via its chat API. Refresh PRM and link the matching model ID. Linking records the association without transferring data. A GGUF on disk alone cannot answer chat messages.
- Only configure trusted endpoints. Category labels affect grouping and do not enforce where a server processes prompts. PRM's server can also be reachable from the LAN. Keep it on a trusted network. Connection and file administration requires a same-origin browser session through localhost or the loopback IP.

- Save a Gemini API key from the app. It is written to the local `.env` file.
- Generate campaign story updates, notes, plot branches, scenes, outcomes, characters, NPCs, locations, and encounter suggestions.
- Configure which context is sent to AI.
- Choose whether AI responses should be parsed back into app fields.
- Keep AI response history in the local SQLite database.
- Generate visual prompts for scenes.

Gemini requires a `GEMINI_API_KEY`.

### Import, Export, and Backups

- Export a single campaign as a JSON bundle.
- Export a single campaign archive with image assets.
- Export a full local backup archive.
- Import campaign bundles or archives.
- Choose import strategies when importing full data.
- Campaign image assets can be moved to General or deleted when campaigns are removed, depending on settings.

### Google Drive Sync

Keep campaigns, sessions, custom monsters, images, and supported settings in sync across computers. The app saves changes locally so you can keep working offline.

1. Enable Google Drive API in your Google Cloud project. Create a **Web application** OAuth client and add `http://localhost:5000/api/drive/callback` under **Authorized redirect URIs**.
2. Open **Sync data** next to **Export data** and **Import data**. Enter the Client ID and Client Secret on each computer, then sign in with the same Google account. Keep the secret out of Git.
3. On the computer with your current data, click **Sync now** first. Then sync the second computer. On first connection, choose the authoritative library if the copies differ. After a common baseline is established, sync merges independent changes and asks about conflicts. Image paths and deletions are included.

With **Automatic sync** enabled, the app tries to sync once when the server starts and eight seconds after the last tab closes when using the Windows launcher. Reloading or reconnecting does not trigger sync. The sidebar shows local changes and sync failures. If shutdown sync fails, the next launch shows the error. You can also click **Sync now** before switching computers and check the last successful sync time.

This SQLite version uses a separate sync-sqlite.json index. Upgrade both computers before switching between them. Drive stores each unique image separately, transfers the remaining library as one snapshot, and keeps a daily backup-sqlite.prma.gz in the visible **DnD Session Manager** folder. Google authorization stays local to each computer. If your OAuth project is in **Testing**, Google may ask you to reconnect after seven days.


### Settings

- Light and dark theme switching.
- Language selection.
- Simplified notes mode.
- Encounter view preferences.
- Persistent settings stored in `data/prm.sqlite` (`settings` table).

By default the API listens on 127.0.0.1. For a trusted LAN, set PRM_HOST to the intended interface address in .env. The campaign API has no user accounts. Keep it off public networks.

## Requirements

- Node.js 22.18+ (verified on 25.7.0)
- npm

## Running the App

The easiest way on Windows is:

```bat
run_project.bat
```

You can also run:

```bash
npm install
npm run project
```

The project script starts the local server and the Vite client for development use.

## Useful Commands

```bash
npm test
npm run lint
npm run check:uk
```

`npm test` runs the Node-based regression suite in `tests/run-tests.mjs`.

`npm run lint` runs ESLint and the Ukrainian encoding check.

`npm run check:uk` verifies that UTF-8 files with Ukrainian text were not damaged by replacement characters.

## Data Storage

Local data is stored under:

```text
data/
```

Important paths:

```text
data/prm.sqlite          SQLite WAL database (campaigns, sessions, entities, settings, favorites, AI history/chats, FTS5 search, undo/redo history)
data/images/             General and campaign image assets
data/_migration-backups/ One-time archived legacy JSON files after SQLite migration
```

On first open, the app starts `database:update`. Once the Bestiary bundle is ready, it starts `database:download-tokens` alongside the remaining downloads. When using the CLI directly, run both commands separately. Internet access is required. The workspace opens after both steps succeed. If a step fails, use **Update database** to retry. The local `database/.initialized` marker records successful setup. Existing installations without this marker also run setup once.

Reference databases are stored under:

```text
database/bestiary/
database/spells/
```

Use built-in `.prma.gz` backup archives from the app UI/API, or back up the whole `data/` directory cleanly when the server is stopped (including `prm.sqlite-wal` / `prm.sqlite-shm` if present) along with any customized `database/` files.

## Project Structure

```text
server/      Express API (ESM TypeScript), SQLite storage layer, imports, exports, AI routes
src/         React application (Feature-Sliced Design: app, pages, widgets, features, entities, shared)
tests/       Node-based regression tests
scripts/     Local helper scripts
database/    Local D&D reference data
data/        Local user data (SQLite DB + images)
```

## Technology

- React
- Vite
- Node.js 22.18+ (native TypeScript type-stripping + `node:sqlite`)
- Express
- SQLite (`node:sqlite` + FTS5)
- Local filesystem image assets
- Gemini API integration through `@google/generative-ai`

## Notes

This is a local workspace tool. It is designed to be customized for a DM's own campaign workflow, local reference data, and table-prep style.
