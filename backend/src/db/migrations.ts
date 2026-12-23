import type { DB } from './index.js';
import { getLogger } from '../lib/logger.js';

const log = getLogger('db');

/**
 * Incremental schema migrations, gated by SQLite's `PRAGMA user_version`.
 *
 * `schema.ts` creates any missing table (idempotent CREATE IF NOT EXISTS) and is
 * applied first. Migrations here handle changes that CREATE-IF-NOT-EXISTS can't
 * express — chiefly `ALTER TABLE ... ADD COLUMN` — and run in order, each bumping
 * user_version so they apply exactly once per database.
 */
interface Migration {
  version: number;
  /**
   * Can a build that predates this migration still operate on the database
   * afterwards?
   *
   * True for purely additive changes — an older build simply ignores a column it
   * doesn't know about. False for anything that removes, renames or rewrites what
   * an older build reads, which makes the upgrade a one-way door until the
   * snapshot is restored.
   *
   * This is what keeps "schema changed" from meaning "breaking change": nearly
   * every migration here is an ADD COLUMN, and none of those should cost a user
   * the ability to roll back.
   */
  backwardCompatible: boolean;
  up: (db: DB) => void;
}

/** An archived autosave's revision (`dev:ino:size:mtimeNs`) as v37's slot key: `size:seconds`. */
function slotKey(revision: string): string {
  const [size, ns] = revision.split(':').slice(-2);
  try {
    return `${size}:${BigInt(ns) / 1_000_000_000n}`;
  } catch {
    return revision;
  }
}

/** kv key holding the oldest schema version still able to open this database. */
const FLOOR_KEY = 'schema_min_compatible';

/** v18 can write these legacy rows again if an operator rolls back and later upgrades. */
export function adoptLegacyImageUpdates(db: DB): void {
  db.transaction(() => db.exec(`
    -- A restore or image update issued by the older manager supersedes our
    -- unfinished operation. The older manager cannot write our pending table.
    DELETE FROM pending_image_updates WHERE server_id IN (SELECT server_id FROM history_boot_intents);
    INSERT INTO pending_image_updates (server_id, phase, container_id, target_json)
      SELECT server_id, 'booting', container_id, target_json FROM history_boot_intents
      WHERE json_valid(target_json) AND json_type(target_json, '$.imageId') = 'text';
    -- Older managers infer the active world from the selected save if this key is absent.
    -- A v18 replacement may have selected its shutdown copy without ever hosting it.
    INSERT OR IGNORE INTO kv (key, value)
      SELECT 'active-save:' || server_id, '' FROM history_boot_intents
      WHERE server_id IN (SELECT server_id FROM pending_image_updates);
    DELETE FROM history_boot_intents WHERE server_id IN (SELECT server_id FROM pending_image_updates);

    UPDATE server_update_schedules SET players = 'wait',
      phase = CASE WHEN phase = 'daily' THEN 'daily' ELSE 'wait' END,
      next_check = CASE WHEN phase = 'daily' THEN next_check ELSE unixepoch() * 1000 END,
      wait_notified = 0,
      last_result = CASE WHEN phase = 'daily' THEN last_result ELSE 'Countdown canceled. Waiting for an empty server.' END
      WHERE players = 'warn';
  `))();
}

/** What a server says when FSM finds an image update an older build didn't finish. */
export const INTERRUPTED_IMAGE_UPDATE =
  "FSM restarted during an image update and didn't finish it, so this server was left as it was. " +
  'Check that it runs the world you expect (a copy from before the update is in Saves), then start or restart it.';

/**
 * Per-server image updates are gone. One an older build left unfinished, or wrote again
 * after a rollback, isn't finished: the server stays stopped and gets a warning instead.
 * Runs each time the database opens.
 */
export function dropInterruptedImageUpdates(db: DB): string[] {
  const ids = db.prepare<{ server_id: string }>(`
    SELECT server_id FROM pending_image_updates
    UNION SELECT server_id FROM history_boot_intents
      WHERE json_valid(target_json) AND json_type(target_json, '$.imageId') = 'text'`).all().map((r) => r.server_id);
  const at = new Date().toISOString();
  db.transaction(() => {
    for (const id of ids) {
      db.prepare('DELETE FROM pending_image_updates WHERE server_id = ?').run(id);
      db.prepare('DELETE FROM history_boot_intents WHERE server_id = ?').run(id);
      db.prepare("UPDATE servers SET desired_state = 'stopped' WHERE id = ?").run(id);
      db.prepare("INSERT INTO restart_events (server_id, at, kind, message) VALUES (?, ?, 'warning', ?)").run(id, at, INTERRUPTED_IMAGE_UPDATE);
    }
    db.prepare("DELETE FROM kv WHERE key LIKE 'pending-stopped-image:%' OR key LIKE 'image-update-recovery:%'").run();
  })();
  return ids;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    backwardCompatible: true,
    // Full editable server-settings.json body (advanced fields only; name /
    // description / max_players stay on the row and are overlaid at write time).
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN settings_json TEXT'),
  },
  {
    version: 2,
    backwardCompatible: true,
    // Which modpack a server was last given (for display + "re-apply"). Not a FK
    // (SQLite can't ADD COLUMN with a FK); referential cleanup is done in code.
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN applied_modpack_id TEXT'),
  },
  {
    version: 3,
    backwardCompatible: false,
    // Rename the factorio.com account credential columns: the same username/token
    // is used both for mod-portal downloads AND public-server listing, so the
    // mod-centric name was misleading. Guarded so it's a no-op on fresh DBs (where
    // schema.ts already creates the new names).
    up: (db) => {
      const cols = db.prepare<{ name: string }>('PRAGMA table_info(servers)').all();
      const has = (n: string) => cols.some((c) => c.name === n);
      if (has('mod_portal_username') && !has('factorio_username')) {
        db.exec('ALTER TABLE servers RENAME COLUMN mod_portal_username TO factorio_username');
      }
      if (has('mod_portal_token') && !has('factorio_token')) {
        db.exec('ALTER TABLE servers RENAME COLUMN mod_portal_token TO factorio_token');
      }
    },
  },
  {
    version: 4,
    backwardCompatible: true,
    // Per-server player whitelist (JSON array of Factorio usernames). The global
    // whitelist lives in the kv table; the effective whitelist written to
    // server-whitelist.json on start is the union of the two.
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN whitelist_json TEXT'),
  },
  {
    version: 5,
    backwardCompatible: true,
    // Per-server Factorio image tag (e.g. 'stable', 'latest', '2.0.55'). Empty =>
    // use the global FACTORIO_IMAGE. Applied to the base repo of FACTORIO_IMAGE.
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN factorio_tag TEXT'),
  },
  {
    version: 6,
    backwardCompatible: true,
    // When 1, a restart-requiring config change made while the server is running
    // triggers an automatic restart to apply it.
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN auto_restart INTEGER NOT NULL DEFAULT 0'),
  },
  {
    version: 7,
    backwardCompatible: true,
    // Per-server admin list (JSON array of Factorio usernames). Global admin list
    // lives in kv; the effective admin list written to server-adminlist.json on
    // start is the union of the two (mirrors the whitelist).
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN adminlist_json TEXT'),
  },
  {
    version: 8,
    backwardCompatible: true,
    // The user's intended run state ('running' | 'stopped'), set by start/stop and
    // NOT overwritten by observed-status updates. On manager startup, servers whose
    // desired_state is 'running' but whose container isn't are resumed.
    up: (db) => db.exec("ALTER TABLE servers ADD COLUMN desired_state TEXT NOT NULL DEFAULT 'stopped'"),
  },
  {
    version: 9,
    backwardCompatible: true,
    // Scheduled backup config per server.
    up: (db) => {
      db.exec('ALTER TABLE servers ADD COLUMN auto_backup INTEGER NOT NULL DEFAULT 0');
      db.exec('ALTER TABLE servers ADD COLUMN backup_interval_minutes INTEGER NOT NULL DEFAULT 60');
      db.exec('ALTER TABLE servers ADD COLUMN backup_keep INTEGER NOT NULL DEFAULT 10');
    },
  },
  {
    version: 10,
    backwardCompatible: true,
    // New-map generation settings (the in-game "map generation" screen): resource
    // frequency/size/richness, water, cliffs, starting area, peaceful mode, seed
    // (map-gen-settings.json) and enemy/pollution controls (map-settings.json).
    // Nullable => use the image's example defaults; written to config/ before a new
    // save is generated.
    up: (db) => {
      db.exec('ALTER TABLE servers ADD COLUMN map_gen_settings_json TEXT');
      db.exec('ALTER TABLE servers ADD COLUMN map_settings_json TEXT');
    },
  },
  {
    version: 11,
    backwardCompatible: true,
    // Separate retention for manual vs automatic backups: `backup_keep` now applies
    // to auto backups only, and this new column caps manual backups independently.
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN backup_keep_manual INTEGER NOT NULL DEFAULT 10'),
  },
  {
    version: 12,
    backwardCompatible: true,
    // Global-default + per-server override: an `<col>_overridden` flag per cascading
    // setting (auto_restart + backup config). 0 = inherits the global (and is pushed
    // to on a global change); 1 = the server's own value, frozen until reset.
    up: (db) => {
      for (const col of [
        'auto_restart',
        'auto_backup',
        'backup_interval_minutes',
        'backup_keep',
        'backup_keep_manual',
      ]) {
        db.exec(`ALTER TABLE servers ADD COLUMN ${col}_overridden INTEGER NOT NULL DEFAULT 0`);
      }
    },
  },
  {
    version: 13,
    backwardCompatible: true,
    // Game mode: 'vanilla' | 'space_age' | 'modded'. Drives the map-gen slider set
    // (which planets show) and the bundled Space Age mods' enablement on start.
    up: (db) => db.exec("ALTER TABLE servers ADD COLUMN game_mode TEXT NOT NULL DEFAULT 'space_age'"),
  },
  {
    version: 14,
    backwardCompatible: true,
    // Draft lifecycle. A row is created up front while the new-server wizard is in
    // progress (lifecycle='draft') and only becomes a real server on finalize
    // (lifecycle='active'). Drafts hold no ports and no DNS, are excluded from every
    // operational listing, survive restarts (so the wizard is resumable), and are
    // pruned once `expires_at` passes. `draft_state_json` stores the wizard's
    // in-progress state (intended subdomain, mode, mapgen, mods, …) for resume.
    // Existing rows are real servers => 'active'.
    up: (db) => {
      db.exec("ALTER TABLE servers ADD COLUMN lifecycle TEXT NOT NULL DEFAULT 'active'");
      db.exec('ALTER TABLE servers ADD COLUMN expires_at TEXT');
      db.exec('ALTER TABLE servers ADD COLUMN draft_state_json TEXT');
    },
  },
  {
    version: 15,
    backwardCompatible: true,
    // Per-server DNS opt-out. A server can be excluded from Cloudflare entirely
    // (players connect by IP:port) while DNS stays on globally — useful for a
    // private or throwaway server that shouldn't appear in public DNS. Existing
    // servers all had records, so they default to 1.
    up: (db) => db.exec('ALTER TABLE servers ADD COLUMN dns_enabled INTEGER NOT NULL DEFAULT 1'),
  },
  {
    version: 16,
    backwardCompatible: true,
    up: (db) => db.exec(`
      -- Checkpoint serials are monotonic within a server. Run ids also identify a
      -- restore's hold on a checkpoint, so several restores can retain the same copy.
      CREATE TABLE IF NOT EXISTS save_runs (
        id              INTEGER PRIMARY KEY,
        server_id       TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        started_at      TEXT NOT NULL,
        source          TEXT NOT NULL,
        source_serial   INTEGER,
        previous_serial INTEGER,
        UNIQUE (server_id, id)
      );

      CREATE TABLE IF NOT EXISTS save_checkpoints (
        server_id  TEXT NOT NULL,
        serial     INTEGER NOT NULL,
        run_id     INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        slot       TEXT NOT NULL,
        revision   TEXT NOT NULL,
        available  INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (server_id, serial),
        FOREIGN KEY (server_id, run_id) REFERENCES save_runs(server_id, id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_checkpoint_slot ON save_checkpoints(server_id, slot, serial);
      CREATE INDEX IF NOT EXISTS idx_checkpoint_run ON save_checkpoints(server_id, run_id, serial);
      CREATE INDEX IF NOT EXISTS idx_checkpoint_available ON save_checkpoints(server_id, serial) WHERE available = 1;

      CREATE TABLE IF NOT EXISTS save_holds (
        server_id TEXT NOT NULL,
        serial    INTEGER NOT NULL,
        run_id    INTEGER NOT NULL,
        PRIMARY KEY (server_id, serial, run_id),
        FOREIGN KEY (server_id, serial) REFERENCES save_checkpoints(server_id, serial) ON DELETE CASCADE,
        FOREIGN KEY (server_id, run_id) REFERENCES save_runs(server_id, id) ON DELETE CASCADE
      );

      -- A restore can outlive the manager process while Docker boots Factorio.
      CREATE TABLE IF NOT EXISTS history_boot_intents (
        server_id     TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
        container_id  TEXT NOT NULL,
        target_json   TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_history_restores (
        server_id     TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
        save_name     TEXT NOT NULL,
        source        TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS history_working_saves (
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        save_name TEXT NOT NULL,
        PRIMARY KEY (server_id, save_name)
      );
    `),
  },
  {
    version: 17,
    backwardCompatible: true,
    up: (db) => db.exec(`
      ALTER TABLE save_runs ADD COLUMN pre_restore_save_name TEXT;
      ALTER TABLE save_runs ADD COLUMN pre_restore_save_revision TEXT;
    `),
  },
  {
    version: 18,
    backwardCompatible: true,
    up: (db) => db.exec(`
      -- A row is created only when an operator configures a server. A pending image
      -- is immutable, so waiting for players never silently picks up a different tag.
      CREATE TABLE IF NOT EXISTS server_update_schedules (
        server_id       TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
        enabled         INTEGER NOT NULL,
        time            TEXT NOT NULL,
        time_zone       TEXT NOT NULL,
        players         TEXT NOT NULL CHECK (players IN ('wait','warn','skip')),
        next_check      INTEGER,
        phase           TEXT NOT NULL DEFAULT 'daily' CHECK (phase IN ('daily','wait','warn-one','warn-apply')),
        target_id       TEXT,
        image_ref       TEXT,
        wait_notified   INTEGER NOT NULL DEFAULT 0,
        last_result     TEXT
      );
    `),
  },
  {
    version: 19,
    backwardCompatible: true,
    up: (db) => {
      db.exec(`
        CREATE TABLE pending_image_updates (
          server_id     TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
          phase         TEXT NOT NULL CHECK (phase IN ('stopping','prepared','booting')),
          container_id  TEXT NOT NULL,
          target_json   TEXT NOT NULL
        );
        -- A rolled-back manager signals an explicit start or stop through desired_state.
        -- Even setting it to stopped again supersedes our plan to resume the game.
        CREATE TRIGGER cancel_image_update_on_desired_state AFTER UPDATE OF desired_state ON servers
        BEGIN
          DELETE FROM pending_image_updates WHERE server_id = NEW.id;
        END;
        CREATE TRIGGER cancel_image_update_on_tag_change AFTER UPDATE OF factorio_tag ON servers
        WHEN NEW.factorio_tag IS NOT OLD.factorio_tag
        BEGIN
          DELETE FROM pending_image_updates WHERE server_id = NEW.id;
        END;
      `);
      adoptLegacyImageUpdates(db);
    },
  },
  {
    version: 20,
    backwardCompatible: true,
    up: (db) => db.exec(`
      CREATE TABLE api_keys (
        id         TEXT PRIMARY KEY NOT NULL,
        name       TEXT NOT NULL,
        access     TEXT NOT NULL CHECK (access IN ('read', 'write')),
        created_at TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE
      );
    `),
  },
  {
    version: 21,
    backwardCompatible: true,
    up: (db) => {
      // World-generation templates belong to a modpack, and the pack says what it runs
      // on. No foreign key: an older build may delete packs without knowing about
      // templates, so startup re-homes any template whose pack is gone.
      const add = (table: string, column: string, type: string) => {
        const have = db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all();
        if (have.length === 0 || have.some((c) => c.name === column)) return;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      add('map_gen_templates', 'modpack_id', 'TEXT');
      add('modpacks', 'base_game', "TEXT NOT NULL DEFAULT 'space_age'");
      add('modpacks', 'factorio_tag', "TEXT NOT NULL DEFAULT 'stable'");
    },
  },
  {
    version: 22,
    backwardCompatible: true,
    // An older build ignores the link and uses the server's own mods folder, where
    // serverFiles.writeFallbackList keeps the list it needs to download from.
    up: (db) => {
      const add = (table: string, column: string, type: string) => {
        const have = db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all();
        if (have.length === 0 || have.some((c) => c.name === column)) return;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      add('servers', 'modpack_mounted', 'INTEGER NOT NULL DEFAULT 0');
      add('map_gen_templates', 'seed_context', 'TEXT');
    },
  },
  {
    version: 23,
    backwardCompatible: true,
    up: (db) => db.exec(`
      CREATE TABLE IF NOT EXISTS mod_downloads (
        id          INTEGER PRIMARY KEY,
        modpack_id  TEXT NOT NULL,
        mod         TEXT NOT NULL,
        version     TEXT,
        started_at  TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        bytes       INTEGER NOT NULL,
        attempts    INTEGER NOT NULL,
        result      TEXT NOT NULL,
        error       TEXT
      );
      CREATE INDEX IF NOT EXISTS mod_downloads_pack ON mod_downloads (modpack_id, id);
    `),
  },
  {
    version: 24,
    backwardCompatible: true,
    // Server Templates: drafts, published versions with their own mod folder, history.
    up: (db) => {
      const columns = (table: string) => db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all();
      const add = (table: string, column: string, type: string) => {
        const have = columns(table);
        if (have.length === 0 || have.some((c) => c.name === column)) return;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      add('modpacks', 'draft_of', 'TEXT');
      add('modpacks', 'draft_name', 'TEXT');
      add('modpacks', 'published', 'INTEGER NOT NULL DEFAULT 1');
      add('modpacks', 'folder', 'TEXT');
      add('servers', 'mods_folder', 'TEXT');
      add('map_gen_templates', 'origin_id', 'TEXT');
      if (columns('servers').some((c) => c.name === 'applied_modpack_id')) {
        db.exec('UPDATE servers SET mods_folder = applied_modpack_id WHERE modpack_mounted = 1 AND mods_folder IS NULL');
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS template_events (
          id          INTEGER PRIMARY KEY,
          template_id TEXT NOT NULL,
          at          TEXT NOT NULL,
          kind        TEXT NOT NULL,
          actor       TEXT NOT NULL,
          note        TEXT NOT NULL,
          changes     TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS template_events_template ON template_events (template_id, id);`);
      // Preset names only have to differ within one template. SQLite can't drop the
      // old rule, so the table is rebuilt.
      const sql = db.prepare<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'map_gen_templates'").get()?.sql ?? '';
      if (/name\s+TEXT NOT NULL UNIQUE/i.test(sql)) {
        const names = columns('map_gen_templates').map((c) => c.name).join(', ');
        // Same table minus the rule, so columns from other builds survive. Not renamed:
        // SQLite then re-checks every trigger, and those can name columns not added yet.
        db.exec(`
          CREATE TEMP TABLE keep_templates AS SELECT * FROM map_gen_templates;
          DROP TABLE map_gen_templates;`);
        db.exec(sql.replace(/(name\s+TEXT NOT NULL) UNIQUE/i, '$1'));
        db.exec(`
          INSERT INTO map_gen_templates (${names}) SELECT ${names} FROM keep_templates;
          DROP TABLE keep_templates;`);
      }
    },
  },
  {
    version: 25,
    backwardCompatible: true,
    // Built-in templates, and the exact Factorio version each template runs.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpacks)').all().map((c) => c.name);
      if (have.length === 0) return;
      for (const c of ['builtin', 'resolved_tag', 'held_json']) {
        if (!have.includes(c)) db.exec(`ALTER TABLE modpacks ADD COLUMN ${c} TEXT`);
      }
    },
  },
  {
    version: 26,
    backwardCompatible: true,
    // The last test of a draft's mods.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpacks)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'test_json')) db.exec('ALTER TABLE modpacks ADD COLUMN test_json TEXT');
    },
  },
  {
    version: 27,
    backwardCompatible: true,
    // Enemy, pollution and research settings a preset changes.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(map_gen_templates)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'map_settings_json')) {
        db.exec('ALTER TABLE map_gen_templates ADD COLUMN map_settings_json TEXT');
      }
    },
  },
  {
    version: 28,
    backwardCompatible: true,
    // Pre-made presets, which can be cloned but not edited.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(map_gen_templates)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'builtin')) {
        db.exec('ALTER TABLE map_gen_templates ADD COLUMN builtin INTEGER NOT NULL DEFAULT 0');
      }
    },
  },
  {
    version: 29,
    backwardCompatible: true,
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpack_mods)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'uploaded')) {
        db.exec('ALTER TABLE modpack_mods ADD COLUMN uploaded TEXT');
      }
    },
  },
  {
    version: 30,
    backwardCompatible: true,
    up: (db) => {
      const add = (table: string, column: string, type: string) => {
        const have = db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all();
        if (have.length === 0 || have.some((c) => c.name === column)) return false;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
        return true;
      };
      add('modpacks', 'config_json', 'TEXT');
      add('servers', 'template_config_json', 'TEXT');
      // A limit someone set stays that server's own.
      const servers = db.prepare<{ name: string }>('PRAGMA table_info(servers)').all().map((c) => c.name);
      if (add('servers', 'max_players_overridden', 'INTEGER NOT NULL DEFAULT 0') && servers.includes('max_players')) {
        db.exec('UPDATE servers SET max_players_overridden = 1 WHERE max_players > 0');
      }
    },
  },
  {
    version: 31,
    backwardCompatible: true,
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(servers)').all().map((c) => c.name);
      if (have.length > 0) {
        const add = (column: string, type: string) => {
          if (!have.includes(column)) db.exec(`ALTER TABLE servers ADD COLUMN ${column} ${type}`);
        };
        add('applied_json', 'TEXT');
        for (const c of ['auto_restart_templates', 'auto_restart_updates']) {
          add(c, 'INTEGER NOT NULL DEFAULT 0');
          add(`${c}_overridden`, 'INTEGER NOT NULL DEFAULT 0');
        }
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS server_restarts (
          server_id  TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
          state      TEXT NOT NULL CHECK (state IN ('counting','canceled','failed')),
          -- The change this is about, so a new change starts over.
          change     TEXT NOT NULL,
          at         INTEGER,
          announced  INTEGER NOT NULL DEFAULT 0,
          delayed    INTEGER NOT NULL DEFAULT 0,
          error      TEXT
        );
        CREATE TABLE IF NOT EXISTS restart_events (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id  TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
          at         TEXT NOT NULL,
          kind       TEXT NOT NULL,
          message    TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 32,
    backwardCompatible: true,
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(servers)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'world_warning_json')) {
        db.exec('ALTER TABLE servers ADD COLUMN world_warning_json TEXT');
      }
    },
  },
  {
    version: 33,
    backwardCompatible: true,
    // Mod updates found for a template, whether it ignores them, and a draft's prefilled publish note.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpacks)').all().map((c) => c.name);
      if (have.length === 0) return;
      if (!have.includes('ignore_mod_updates')) db.exec('ALTER TABLE modpacks ADD COLUMN ignore_mod_updates INTEGER NOT NULL DEFAULT 0');
      for (const c of ['mod_updates_json', 'draft_note']) {
        if (!have.includes(c)) db.exec(`ALTER TABLE modpacks ADD COLUMN ${c} TEXT`);
      }
    },
  },
  {
    version: 34,
    backwardCompatible: true,
    // World Gen Presets belong to a Server Template now, and each template has its own default.
    // Custom presets shared by every template are removed; built-in ones stay. A template
    // starts with the old global default when it can still use it.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpacks)').all().map((c) => c.name);
      if (have.length === 0) return;
      if (!have.includes('default_preset_id')) db.exec('ALTER TABLE modpacks ADD COLUMN default_preset_id TEXT');
      const presets = db.prepare<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='map_gen_templates'").get();
      if (!presets) return;
      db.exec('DELETE FROM map_gen_templates WHERE modpack_id IS NULL AND builtin = 0');
      const kv = db.prepare<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='kv'").get();
      const old = kv ? db.prepare<{ value: string }>("SELECT value FROM kv WHERE key = 'default_map_template_id'").get()?.value : undefined;
      const preset = old ? db.prepare<{ modpack_id: string | null }>('SELECT modpack_id FROM map_gen_templates WHERE id = ?').get(old) : undefined;
      if (old && preset) {
        if (preset.modpack_id === null) db.prepare('UPDATE modpacks SET default_preset_id = ?').run(old);
        else db.prepare('UPDATE modpacks SET default_preset_id = ? WHERE id = ?').run(old, preset.modpack_id);
      }
      if (kv) db.exec("DELETE FROM kv WHERE key = 'default_map_template_id'");
    },
  },
  {
    version: 35,
    backwardCompatible: true,
    // Each server's History: starts, stops, updates, changes and restores, and who did them.
    // Restart countdowns say who delayed or canceled them too.
    up: (db) => {
      const servers = db.prepare<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='servers'").get();
      if (!servers) return;
      db.exec(`
        CREATE TABLE IF NOT EXISTS server_events (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          server_id  TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
          at         TEXT NOT NULL,
          kind       TEXT NOT NULL,
          message    TEXT NOT NULL,
          actor      TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS server_events_server ON server_events(server_id, id);
      `);
      const restarts = db.prepare<{ name: string }>('PRAGMA table_info(restart_events)').all();
      if (restarts.length > 0 && !restarts.some((c) => c.name === 'actor')) {
        db.exec("ALTER TABLE restart_events ADD COLUMN actor TEXT NOT NULL DEFAULT 'FSM'");
      }
    },
  },
  {
    version: 36,
    backwardCompatible: true,
    // Scheduled backups were removed: autosaves and their history cover them. Their global
    // defaults and timers go; the server columns stay unused so an older build still runs,
    // and backup files already made stay where they are.
    up: (db) => {
      const kv = db.prepare<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='kv'").get();
      if (!kv) return;
      db.exec(`DELETE FROM kv WHERE key IN ('default_auto_backup', 'default_backup_interval_minutes', 'default_backup_keep')
        OR key LIKE 'backup\\_last\\_%' ESCAPE '\\' OR key LIKE 'backup\\_mark\\_%' ESCAPE '\\'`);
    },
  },
  {
    version: 37,
    backwardCompatible: true,
    // Restore points: every server's saves form trees (its original world, then one per upload
    // or new world), and runs belong to a tree. Labels move to a name-keyed list, and archived
    // autosaves get a slot key that doesn't use the file's inode. Purely additive: the old
    // columns, tables and kv keys stay, so an older build still runs.
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS save_trees (
          id         INTEGER PRIMARY KEY,
          server_id  TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
          name       TEXT NOT NULL,
          origin     TEXT NOT NULL,
          note       TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_save_trees_server ON save_trees(server_id, id);`);
      const columns = (table: string) => db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      // Tables an old or partial database doesn't have are left to the build that makes them.
      const add = (table: string, column: string, type: string) => {
        const have = columns(table);
        if (have.length && !have.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      add('save_runs', 'tree_id', 'INTEGER');
      add('save_runs', 'note', "TEXT NOT NULL DEFAULT ''");
      add('servers', 'current_tree_id', 'INTEGER');
      add('save_checkpoints', 'slot_key', 'TEXT');
      const serverColumns = columns('servers');
      if (!serverColumns.includes('current_tree_id')) return;
      const hasRuns = columns('save_runs').includes('tree_id');
      const hasCheckpoints = columns('save_checkpoints').includes('slot_key');

      // Every server's history so far is its original world.
      const servers = db.prepare<{ id: string; created_at: string }>(
        `SELECT id, ${serverColumns.includes('created_at') ? 'created_at' : "datetime('now') AS created_at"} FROM servers WHERE current_tree_id IS NULL`,
      ).all();
      const tree = db.prepare("INSERT INTO save_trees (server_id, name, origin, created_at) VALUES (?, 'Original world', 'created', ?)");
      for (const server of servers) {
        const at = new Date(server.created_at.includes('T') ? server.created_at : server.created_at.replace(' ', 'T') + 'Z');
        const treeId = Number(tree.run(server.id, Number.isNaN(at.getTime()) ? new Date().toISOString() : at.toISOString()).lastInsertRowid);
        if (hasRuns) db.prepare('UPDATE save_runs SET tree_id = ? WHERE server_id = ? AND tree_id IS NULL').run(treeId, server.id);
        db.prepare('UPDATE servers SET current_tree_id = ? WHERE id = ?').run(treeId, server.id);
      }

      // The slot key is the revision's size and time to the second: no device or inode, which
      // change when the data folder is moved or restored from a backup.
      for (const row of !hasCheckpoints ? [] : db.prepare<{ server_id: string; serial: number; revision: string }>(
        'SELECT server_id, serial, revision FROM save_checkpoints WHERE slot_key IS NULL',
      ).all()) {
        db.prepare('UPDATE save_checkpoints SET slot_key = ? WHERE server_id = ? AND serial = ?')
          .run(slotKey(row.revision), row.server_id, row.serial);
      }

      // Labels by name: save-origins:<id> becomes save-points:<id>. A label whose file has
      // changed since is still taken; nothing here looks at files.
      const kinds: Record<string, string> = { uploaded: 'uploaded', manual: 'saved', generated: 'starting' };
      const kv = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kv'").get();
      for (const { key, value } of !kv ? [] : db.prepare<{ key: string; value: string }>("SELECT key, value FROM kv WHERE key LIKE 'save-origins:%'").all()) {
        const id = key.slice('save-origins:'.length);
        const treeId = db.prepare<{ current_tree_id: number | null }>('SELECT current_tree_id FROM servers WHERE id = ?').get(id)?.current_tree_id ?? null;
        let origins: Record<string, { origin?: string }> = {};
        try {
          origins = JSON.parse(value) ?? {};
        } catch {
          continue;
        }
        const points: Record<string, unknown> = {};
        for (const [name, entry] of Object.entries(origins)) {
          const kind = kinds[entry?.origin ?? ''] ?? 'saved';
          points[name] = { kind, tree: treeId, run: null, after: null, note: '', at: null };
        }
        db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('save-points:' + id, JSON.stringify(points));
      }
    },
  },
  {
    version: 38,
    backwardCompatible: true,
    // Branches (runs) can be named on the Saves tab. Additive: an older build ignores it.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(save_runs)').all().map((c) => c.name);
      if (have.length && !have.includes('name')) db.exec("ALTER TABLE save_runs ADD COLUMN name TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 39,
    backwardCompatible: true,
    // A server's first timeline is named after the server rather than "Original world". Only
    // ones still called that are renamed; a timeline someone renamed keeps its name.
    up: (db) => {
      const trees = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='save_trees'").get();
      const named = db.prepare<{ name: string }>('PRAGMA table_info(servers)').all().some((c) => c.name === 'name');
      if (!trees || !named) return;
      db.exec(`UPDATE save_trees SET name = (SELECT s.name FROM servers s WHERE s.id = save_trees.server_id)
        WHERE name = 'Original world' AND origin = 'created'
          AND EXISTS (SELECT 1 FROM servers s WHERE s.id = save_trees.server_id AND s.name <> '')`);
    },
  },
  {
    version: 40,
    backwardCompatible: true,
    // A pinned autosave never ages out. Additive: an older build ignores it.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(save_checkpoints)').all().map((c) => c.name);
      if (have.length && !have.includes('pinned')) db.exec('ALTER TABLE save_checkpoints ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    },
  },  {
    version: 41,
    backwardCompatible: true,
    // History lines keep their message key and values, so they're shown in FSM's language. The
    // text stays in `message` too, which older lines (and an older build) use.
    up: (db) => {
      for (const table of ['server_events', 'restart_events']) {
        const have = db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!have.length) continue;
        if (!have.includes('message_key')) db.exec(`ALTER TABLE ${table} ADD COLUMN message_key TEXT`);
        if (!have.includes('message_params')) db.exec(`ALTER TABLE ${table} ADD COLUMN message_params TEXT`);
      }
    },
  },
  {
    version: 42,
    backwardCompatible: true,
    // Notification History: everything that shows up under the bell. Additive: an older build ignores it.
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS notifications (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          at             TEXT NOT NULL,
          kind           TEXT NOT NULL,
          message        TEXT NOT NULL,
          message_key    TEXT,
          message_params TEXT,
          actor          TEXT NOT NULL
        )
      `);
    },
  },
  {
    version: 43,
    backwardCompatible: true,
    // How the account's bookmarks differ from the Bookmarked Mods template.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpacks)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'bookmark_changes_json')) {
        db.exec('ALTER TABLE modpacks ADD COLUMN bookmark_changes_json TEXT');
      }
    },
  },
  {
    version: 44,
    backwardCompatible: true,
    // Allow automated updates: the setting (off), why the last try wasn't published, and which drafts are FSM's own.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(modpacks)').all().map((c) => c.name);
      if (have.length === 0) return;
      for (const [c, type] of [['automated_updates', 'INTEGER NOT NULL DEFAULT 0'], ['auto_failed_json', 'TEXT'], ['auto_draft', 'INTEGER NOT NULL DEFAULT 0']]) {
        if (!have.includes(c)) db.exec(`ALTER TABLE modpacks ADD COLUMN ${c} ${type}`);
      }
    },
  },
  {
    version: 45,
    backwardCompatible: true,
    // Bans from Global Config and templates: a template's own, kept apart from config_json, whose
    // unknown keys an older build refuses, and which bans FSM put on each server because of them.
    // Every ban a server has already is its own.
    up: (db) => {
      for (const [table, column] of [['modpacks', 'bans_json'], ['servers', 'inherited_bans_json']]) {
        const have = db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all();
        if (have.length > 0 && !have.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
    },
  },
  {
    version: 46,
    backwardCompatible: true,
    // Mods' startup settings: a template's own, null while its mod-settings.dat decides as before,
    // and the ones each server last started with, to keep its world before they change.
    up: (db) => {
      for (const [table, column] of [['modpacks', 'mod_settings_json'], ['servers', 'template_mod_settings_json']]) {
        const have = db.prepare<{ name: string }>(`PRAGMA table_info(${table})`).all();
        if (have.length > 0 && !have.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
    },
  },
  {
    version: 47,
    backwardCompatible: true,
    // The player lists (whitelist, adminlist, banlist) a server doesn't inherit; null inherits all.
    up: (db) => {
      const have = db.prepare<{ name: string }>('PRAGMA table_info(servers)').all();
      if (have.length > 0 && !have.some((c) => c.name === 'not_inherited_json')) db.exec('ALTER TABLE servers ADD COLUMN not_inherited_json TEXT');
    },
  },
];

/** Highest migration this build knows how to apply. */
export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

/** The schema version recorded in the database (0 for a fresh one). */
export function schemaVersion(db: DB): number {
  return db.prepare<{ user_version: number }>('PRAGMA user_version').get()?.user_version ?? 0;
}

/**
 * Thrown when the database has had a change applied that this build cannot work
 * with — not merely a newer one.
 *
 * Migrations only run forward, so an older binary skips everything newer and then
 * uses whatever schema it finds. For an additive migration that is completely
 * fine: it just never touches the new column. For one that renames or removes
 * something it reads (v3 renames columns) the reads fail, scattered and
 * unexplained. Refusing to open is the kinder failure — but only in the second
 * case, which is why the floor exists rather than a blanket "is it newer".
 */
export class SchemaTooNewError extends Error {
  constructor(
    readonly found: number,
    readonly supported: number,
    readonly floor: number,
  ) {
    super(
      `This database is at schema v${found} and requires a build that understands at least ` +
        `v${floor}; this one only understands up to v${supported}. A release newer than this ` +
        `one made a change that cannot be read backwards. Roll forward to that release (or ` +
        `newer) to start. If you meant to go back, restore the snapshot taken before the ` +
        `upgrade from the db-backups directory.`,
    );
    this.name = 'SchemaTooNewError';
  }
}

/**
 * Oldest schema version still able to open this database, or null if unrecorded.
 *
 * Kept in `kv` so it's visible to anyone inspecting the file. Read defensively:
 * on a database whose schema predates the kv table there is nothing to find.
 */
function readCompatibilityFloor(db: DB): number | null {
  try {
    const row = db.prepare<{ value: string }>('SELECT value FROM kv WHERE key = ?').get(FLOOR_KEY);
    if (row === undefined) return null;
    const n = Number.parseInt(row.value, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null; // no kv table yet
  }
}

function writeCompatibilityFloor(db: DB, floor: number): void {
  try {
    db.prepare(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(FLOOR_KEY, String(floor));
  } catch {
    /* no kv table (bare test database) — the floor is recomputable anyway */
  }
}

/**
 * The floor for a database that has never recorded one: the newest incompatible
 * migration already applied, which this build can work out from its own list.
 */
function backfillFloor(db: DB, current: number): number {
  const floor = MIGRATIONS.filter((m) => !m.backwardCompatible && m.version <= current).reduce(
    (max, m) => Math.max(max, m.version),
    0,
  );
  writeCompatibilityFloor(db, floor);
  return floor;
}

/**
 * Apply every migration newer than the database's recorded version.
 *
 * `onBeforeMigrate` fires once, only when there is actually work to do, so a
 * snapshot can be taken while the schema is still readable by the build that
 * wrote it — the thing that makes a downgrade recoverable rather than terminal.
 */
export function runMigrations(
  db: DB,
  opts: { onBeforeMigrate?: (fromVersion: number) => void } = {},
): void {
  const current = schemaVersion(db);

  if (current > LATEST_SCHEMA_VERSION) {
    // Newer database. Whether that matters depends on *what* changed, so consult
    // the floor the newer build left behind rather than assuming the worst.
    const floor = readCompatibilityFloor(db);
    if (floor === null) {
      // Written by a build from before the floor existed: nothing recorded, and
      // we can't inspect migrations we don't have. Refuse rather than guess.
      throw new SchemaTooNewError(current, LATEST_SCHEMA_VERSION, current);
    }
    if (floor > LATEST_SCHEMA_VERSION) {
      throw new SchemaTooNewError(current, LATEST_SCHEMA_VERSION, floor);
    }
    log.warn(
      `database is at schema v${current}, newer than this build's v${LATEST_SCHEMA_VERSION}, ` +
        'but every change since is backward compatible — continuing.',
    );
    return;
  }

  if (readCompatibilityFloor(db) === null) backfillFloor(db, current);

  const pending = MIGRATIONS.filter((m) => m.version > current);
  if (pending.length === 0) return;

  opts.onBeforeMigrate?.(current);

  for (const m of pending) {
    db.transaction(() => {
      m.up(db);
      // user_version can't be parameterised; version is an integer literal we control.
      db.exec(`PRAGMA user_version = ${m.version}`);
      if (!m.backwardCompatible) writeCompatibilityFloor(db, m.version);
    })();
    log.info(`applied migration v${m.version}${m.backwardCompatible ? '' : ' (one-way)'}`);
  }
}
