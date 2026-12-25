# PRM data structures

`data/` is the local runtime store. It is ignored by Git and holds a single SQLite database (`data/prm.sqlite`, WAL mode) for all structured application data plus image assets under `data/images/` and optional model weights under `data/ai/models/`. This reference describes the storage layout and JSON record schemas carried in SQLite columns and interchange archives, not the contents of a particular installation. The bundled D&D reference catalog lives in `database/`, outside this store.

## Directory and SQLite map

```text
data/
  prm.sqlite                    (primary SQLite WAL database + FTS5 search index)
  prm.sqlite-wal / -shm         (transient SQLite WAL sidecar files)
  ai/models/                    (optional GGUF download root)
    .<uuid>.part/               (partial files at their repository paths)
    <uuid>/                     (verified files after the directory rename)
  images/
    <campaignSlug or shared source>/<category>/[<subcategory>/]<file>
  _migration-backups/           (one-time legacy JSON backups archived on first SQLite boot)
```

### AI connections and GGUF library

| SQLite table | Persisted data |
| --- | --- |
| `ai_connections` | ID, JSON configuration (name, adapter, category, base URL, enabled) and a separate server-only secret column. This column contains the API key in plaintext. Protect the database and WAL files. Gemini and Hub tokens use the server environment. |
| `ai_provider_models` | Stable ID, connection ID, exact remote ID, manual flag and JSON model options. The unique key is the connection and remote ID together. Standard Gemini and Ollama connections retain the original names used by chats and browser preferences. |
| `ai_model_directories` | Canonical server paths registered for scanning or downloads. |
| `ai_model_files` | UUID, first file location and JSON manifest with all parts, sizes, SHA-256 values, ownership, optional Hub ID and commit. External files remain in place. |
| `ai_model_downloads` | UUID and JSON job containing the pinned manifest, destination, state, progress and last error. A finished job leaves the queue after publication. |
| `ai_model_links` | File and model IDs, method and time. Foreign keys cascade on removal of either side. |

The `ai_connections_initialized` marker in `schema_meta` prevents repeat seeding. The existing `ollamaModel` and `ollamaContext` settings provide legacy defaults. `prm:ai-model` and `prm:ai-model:local` remain browser preferences. New connections use server-generated IDs.

Standard campaign and application archives omit these machine-specific tables, credentials, weights and partial files. Restoring campaign data does not restore connections or create inference processes. Reconnect the providers and rescan directories on a new installation. A raw SQLite copy contains credentials and is distinct from a PRM export.

Structured records live in `data/prm.sqlite` managed via Node's built-in `node:sqlite`:
- `schema_meta`: schema version (currently `4`) and one-time legacy migration receipt (`json_to_sqlite_v1`, using two-phase `stage: "pending_backup"` crash recovery).
- `campaigns`: campaign rows (`slug`, `id`, `name`, `sort_order`, `completed`, `completed_at`, `created_at`, `data_json`).
- `campaign_entities`: PCs, NPCs, and locations (`campaign_slug`, `type`, `slug`, `id`, `sort_order`, `display_name`, `data_json`, `ON DELETE CASCADE`).
- `sessions`: session records (`campaign_slug`, `file_name`, `id`, `name`, `sort_order`, `created_at`, `data_json`, `ON DELETE CASCADE`).
- `custom_monsters`: normalized custom Bestiary creatures (`id`, `name`, `name_normalized`, `data_json`).
- `favorites`: Bestiary favorites (`source`, `name`).
- `encounter_templates`: reusable encounter catalog templates (`id`, `name`, `sort_order`, `created_at`, `updated_at`, `data_json` containing `description`, `tags`, `monsters`, and optional `dmBoard`).
- `settings`: application settings (`key`, `value_json`).
- `ai_responses`, `ai_chats`, `ai_chats_meta`, `ai_plan_journals`: scoped AI response history, chat sessions, migration flags, and recovery journals.
- `history_journals`, `history_pending`, `history_tombstones`: durable undo/redo stacks, pending operation records, and lifecycle snapshots.
- `search_fts`, `search_fts_docs`: FTS5 virtual full-text search index over Ukrainian/English campaign, entity, and session text plus its O(log N) rowid lookup table.

Logical record paths below (e.g. `_campaign.json`, `sessions/<fileName>`, `characters/<slug>/info.json`) correspond to virtual resource keys used by exports, archives, and AI history snapshots. Existing legacy JSON files under `data/` are imported once into `prm.sqlite` on startup and moved under `_migration-backups/`. In code and API calls, `fileName` means the session key including `.json`. Empty collections may have zero rows.

## Authoring content outside Gemini

1. Confirm the intended campaign and scope. Inspect only the relevant local records. For a new campaign, choose a unique directory slug and set `_campaign.json.slug` to match. Slugs and filenames can contain Ukrainian characters. Keep each path segment free of separators and traversal components.
2. Prefer app commands or their API endpoints where they support the requested change. If the user asks for direct file authoring, create or update only the requested content. Keep existing IDs, slugs, timestamps, and unrelated fields. Use a fresh UUID for each new record or instance, and ISO 8601 timestamps where the record calls for them. Existing record IDs may be numeric, including zero, or strings.
3. Write valid UTF-8 JSON. In editable campaign text, use bracketed display names such as `[Ілара Вельн]` for entity mentions. Use the actual display name from the intended scope. Brackets are not entity IDs and should not be used for PRM entity mentions in custom Bestiary fields.
4. Keep internal links consistent. A scene links to an encounter in the same session by ID. Image references are URLs, and need the corresponding file. Use the app's rename, move, delete, and import commands when references or history must follow the change.
5. Verify new or changed records with the relevant storage reader or API. Check UTF-8 decoding, filename and slug consistency, encounter targets, and HTTP image responses when applicable. Leave settings, generated history, recovery files, and unrelated campaigns alone.

## Campaigns, entities, and sessions

### Campaign metadata

`campaigns/<slug>/_campaign.json` stores campaign metadata: `id`, `slug`, `name`, `createdAt`, `order`, `completed`, and `completedAt` (null when active). Add `description` for the campaign overview and `notes` for structured notes. Optional UI preferences include section collapse flags, `simplifiedNotes`, and `ignoreSourcesList`. Sessions and campaign entities are stored separately. A detailed campaign read may include derived collections or counts.

The note shape in the campaign, session, scene, and entity collections is `{ id, title, text, collapsed }` with an optional `images` array of relative image URLs (omitted when empty). `title` and `text` are strings and may be empty. `collapsed` controls presentation. Preserve authored line breaks in text and let the JSON serializer escape them. Preserve existing `_aiIgnored` flags on notes and entities. Omit editor placeholders such as `__virtual_note__:*`, `_isVirtual`, and `_renderKey` from authored records.

### Characters, NPCs, and locations

| Scope | Storage | Content |
| --- | --- | --- |
| Campaign player character | `characters/<slug>/info.json` | `firstName`, `lastName`, optional `race`, `class`, `level`, and character details |
| Campaign NPC | `npc/<slug>/info.json` | Same person fields, with `motivation`, `trait`, and other NPC details as applicable |
| Campaign location or faction | `locations/<slug>/info.json` | `name`, `description`, and notes. The location collection also holds factions |
| Session NPC or location | Session `data.npcs[]` or `data.locations[]` | Inline entity with its own `id` and the corresponding person or location fields |

Campaign entity records include `id`, `slug`, and `order`. The directory name is authoritative for the returned slug. Both scopes can have `notes`, `imageUrl` (string or null), `collapsed`, and `isNotesCollapsed`. Person display names use first and last name, with a legacy `name` or `title` fallback. Locations use `name` with a `title` fallback. An empty string is supported for a person whose level is unspecified.

### Session and scene records

A session lives at `campaigns/<slug>/sessions/<fileName>`. Its outer record has `id`, `name`, `order`, `createdAt`, and `data`. If a `fileName` field is present, it must match the actual filename. A new empty session can start with `data: {}`. A prepared session can use:

```json
{
  "notes": [],
  "scenes": [
    {
      "id": "scene-bridge",
      "texts": {
        "summary": "Перехоплення біля мосту",
        "goal": "Наздогнати потяг",
        "stakes": "Затримка скорочує час до прибуття",
        "location": "Кам’яний міст"
      },
      "notes": [],
      "collapsed": false,
      "isNotesCollapsed": false,
      "imageUrl": null,
      "encounterId": null
    }
  ],
  "encounters": [],
  "npcs": [],
  "locations": [],
  "result_text": ""
}
```

`texts.location` is display text, not a foreign key. Put the scene heading in `texts.summary` or a note title so it appears in the session UI. Optional `scene.npcs[]` can hold lightweight `{ name, description }` context for the scene. Use `data.npcs[]` for full session NPC cards. `result_text` stores session outcome text. Session `data` can also contain section collapse state and goal, conflict, social, exploration, and combat checklist flags. Preserve optional or legacy fields already present when editing a session.

### Encounters and participants

`data.encounters[]` contains `{ id, name, monsters: [] }`. The `monsters` list includes all participant types, including player characters and NPCs. Every combatant has a unique `instanceId`. Linked monsters store a `bestiaryRef` (`source`, last known `name`, and `id` for CUSTOM) alongside their display name, optional local `nameOverride`, and combat state. The application reads their stat block from the current Bestiary. The first encounter-only stat change stores an independent inline stat block. Older inline participants are read as local creatures.

For an authored monster participant, include `name`, `source`, `ac`, `hp`, and any stat block fields needed to run it. Track the initial/current combat state with `armor_class`, `hit_points` (maximum), and `currentHp`. Bestiary-derived snapshots can retain `originalBestiaryName` for source matching. Character snapshots use `participantType: "character"` and can reference `originalCharacterId` and `originalCharacterSlug`. Keep existing source/link metadata, `_localOverride`, and instance state when making targeted edits. `scene.encounterId` is null or the ID of an encounter in that session. Give each linked encounter one owning scene because deleting a scene also deletes its linked encounter.

Relevant contracts: [storage](server/storage.ts), [campaign entity commands](server/modules/campaign/application/campaignEntityCommands.ts), [session view model](src/entities/session/model/SessionViewModel.ts), [scene encounter creation](server/modules/session/application/createSceneEncounter.ts), and [participant synchronization](src/features/encounter-editor/model/participantSynchronization.ts).

## Images

Image files are stored under `images/<source>/<category>/[<subcategory>/]<filename>`. The source is normally the campaign slug or `general` for shared assets. Bundled Bestiary tokens live outside `data/` and are served separately at `/api/bestiary/tokens/…`.

| Used for | Standard path relative to the source |
| --- | --- |
| Player character portrait | `characters/players/<file>` |
| NPC portrait | `characters/npc/<file>` |
| Location or scene illustration | `scenes/<file>` |
| Attachment | `attachments/<file>` |
| Map | `maps/<file>` |
| Token | `tokens/[<subcategory>/]<file>` |
| Prop or note image | `props/<file>` or `notes/<file>` |

Save a relative HTTP URL in the record, for example `/api/images/example/characters/npc/guide.png`. Percent-encode each path segment separately, including Ukrainian filenames or spaces. Keep raw names on disk. The gallery recognizes JPG, JPEG, PNG, WebP, GIF, and SVG. The image routes and repository own upload naming, collisions, moves, and reference propagation. See [image routes](server/routes/images.ts) and [image gallery presets](src/features/images/model/imageAssetField.ts).

## Application data

### Custom Bestiary and favorites

`custom-bestiary.json` uses a Bestiary envelope with `_meta.sources[]` and `monster[]`. The source metadata is `{ "json": "CUSTOM", "abbreviation": "CUSTOM", "full": "Custom" }`. A custom monster has a stable `id`, a nonempty `name`, and `source: "CUSTOM"`. Typical stat blocks include `size`, `type`, `ac`, `hp: { average, formula }`, `speed`, `str`, `dex`, `con`, `int`, `wis`, `cha`, `cr`, and action or trait families. For structured actions and traits, use `{ name, entries: ["…"] }`. The writer normalizes supported families, strips app mention brackets, and derives the HP average from a valid formula when one is supplied. Keep one-off encounter stat blocks inline when they are meant to belong only to that encounter.

`favorites` stores `{ name, source }` references in SQLite (`favorites` table). The source distinguishes monsters with the same name. Use the custom Bestiary rename command to keep favorites synchronized. See [Bestiary commands](server/modules/bestiary/application/bestiaryCommands.ts) and [storage](server/storage.ts).

### Settings

`settings.json` is one normalized object:

| Keys | Values |
| --- | --- |
| `language`, `theme` | `uk` or `en`; `dark` or `light` |
| `encounterViewMode`, `encounterGridColumns` | `grid` or `single`; integer 1–4 with fallback 2 for an invalid column value |
| `simplifiedNotes`, `autoApplyAiChanges`, `useSearchDebounce` | Booleans. The last two remain enabled unless explicitly set to false |
| `aiBasePrompt`, `imagePromptBasePrompt` | Strings. An undefined image prompt receives the built-in default |
| `campaignAiBasePrompts`, `campaignImagePromptBasePrompts` | Objects mapping campaign slug to prompt string |
| `ignoreSourcesList` | Normalized array of unique uppercase source codes |

Settings storage owns defaults, recovery, and normalization. Individual campaign settings overrides live with the campaign or in the appropriate campaign prompt map.

## History, recovery, and archives

| Location | Purpose and structure |
| --- | --- |
| `campaigns/<slug>/_aiResponses.json`, `_aiResponses-bestiary.json` | Newest-first AI response arrays. The reader also accepts legacy `{ responses: [...] }`. Records include `id`, `text`, `status` (`pending`, `completed`, or `failed`), `createdAt`, target `path`, generation metadata, request context, optional `error` and `retryPayload`, and change/apply state. `changes.resources[]` holds typed resource identities and before/after snapshots for campaign, session, entity, custom Bestiary, and custom monster changes. The root Bestiary history is canonical. The old `campaigns/bestiary/_aiResponses.json` location is supported by migration. |
| `_applicationChangeHistory.json`, `campaigns/<slug>/_changeHistory.json` | Undo/redo journals separate from AI response history. Version 1 journals have `version`, `revision`, `limit` (100), `past`, `future`, `pending`, and `restoring`. Transactions capture identity, operation, affected resources, and changes. |
| `_history-pending/<scope>/` | Temporary transaction recovery snapshots. Gzip JSON files are keyed by transaction, with optional directory snapshots in `<transaction>.trees/`. |
| `_ai-plan-pending/<responseId>.json` | Recovery journal for applying or undoing a typed AI plan. It records source and destination snapshots until AI history confirms the operation. Recovery retains a journal if a resource has a conflicting external edit. |
| `_history-tombstones/<transaction>/` | Gzip JSON snapshots for lifecycle undo/redo. A tree archive stores version, location, existence, fingerprint, and typed relative entries, with base64 file bytes or a symlink target where applicable. |
| `_schema.json`, `_migration-backups/` | Legacy file-based migration metadata and archived JSON backups moved during the one-time SQLite migration (`schema_meta.json_to_sqlite_v1`). |

These records are maintained in SQLite by storage and recovery code (`schema_meta`, `ai_responses`, `ai_chats`, `ai_plan_journals`, `history_journals`, `history_pending`, `history_tombstones`). Leave them out of generated campaign content. See the [history repository](server/modules/history/infrastructure/sqliteHistoryRepository.ts), [journal normalization](server/modules/history/application/historyStack.ts), and [Bestiary AI history migration](server/modules/ai/infrastructure/bestiaryAiHistoryMigration.ts).

Downloaded `.prma.gz` backups are gzip UTF-8 JSON interchange files, separate from the live SQLite layout. Full and campaign archives use a versioned envelope containing campaign bundles and image records. Full archives can also include application settings, custom Bestiary, favorites, encounter catalog templates (`applicationData.encounterTemplates`), Bestiary AI history, and shared images. Partial archives record the source campaign, selected sections, a bundle, and images. Archive image entries contain `relativePath` and `base64`. Use the [backup commands](server/modules/backups/application/backupCommands.ts) for import and export.
