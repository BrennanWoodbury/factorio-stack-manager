import fs from 'node:fs';
import { advanced } from './advancedSettings.js';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { getHostServersDir, serversDir } from '../config.js';
import { kvGet, kvSet, type DB } from '../db/index.js';
import type { ServerRow } from '../db/models.js';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import type { DockerService } from './dockerService.js';
import { runTag } from './factorioVersions.js';
import { validateModSet } from './modCompat.js';
import type { ModService } from './modService.js';
import type { PackModsService } from './packMods.js';
import { serverFiles } from './serverFiles.js';
import type { TempHandle } from './tempContainers.js';
import { getLogger } from '../lib/logger.js';
import { hasKey, msg, t } from '../lib/i18n.js';

const log = getLogger('draft-test');

/**
 * Delete a test's scratch folder. Files the game was still writing as its container went
 * can make the first attempt fail, so it retries, and never fails the test: whatever is
 * left is tried again a little later.
 */
export function removeScratch(dir: string, rm: (dir: string) => void = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }), later: (fn: () => void) => void = (fn) => void setTimeout(fn, 30_000).unref()): void {
  try {
    rm(dir);
  } catch (err) {
    log.warn(`could not delete ${path.basename(dir)} yet; trying again shortly`, { error: err });
    later(() => {
      try {
        rm(dir);
      } catch (again) {
        log.warn(`could not delete ${path.basename(dir)}`, { error: again });
      }
    });
  }
}

/** Long enough for quick crashes; after this it can be called good. */
const READY_SECONDS = 5;
/** Making the world, or reaching the game, longer than this means it's stuck. */
const LOAD_SECONDS = 300;
const LOG_BYTES = 60_000;

export interface TestProblem {
  /** The mod at fault, when Factorio says. */
  mod: string | null;
  text: string;
  serious: boolean;
  /** A mod that isn't in the draft but is needed. */
  missing?: string;
}

export interface DraftTest {
  state: 'running' | 'passed' | 'failed' | 'stopped';
  /** What it is doing, while running. */
  step: string;
  /** It ran long enough to be called good. */
  ready: boolean;
  /** Seconds left until `ready`; full while the server is still starting. */
  wait?: number;
  startedAt: string;
  finishedAt: string | null;
  factorioVersion: string | null;
  problems: TestProblem[];
  log: string;
  /** What was tested; a later change to the draft makes the result out of date. */
  revision: string;
}

/** Errors about a container with no network or keyboard, not about the mods. */
const NOISE = /Got EOF on stdin|UDPSocket|NetworkInput|HttpSharedState|MatchingServer|AuthServer|pingpong|ServerRouter|Couldn't (?:resolve|connect)/i;

/** Pick the problems out of a Factorio log. */
export function readProblems(log: string): TestProblem[] {
  const out: TestProblem[] = [];
  const seen = new Set<string>();
  const lines = log.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^\s*\d+\.\d+\s+/, '').trim();
    const error = /^Error\b|\bcaused a non-recoverable error/.test(line);
    const warning = /^Warning\b/.test(line);
    if ((!error && !warning) || NOISE.test(line)) continue;
    const parts = [line.replace(/^(?:Error|Warning)(?: [\w./-]+:\d+)?:?\s*/, '')];
    if (error) {
      // The lines after it say what went wrong, up to the next log line.
      for (let j = i + 1; j < lines.length && !/^\s*\d+\.\d+ /.test(lines[j]); j++) {
        if (lines[j].trim() && parts.length < 8) parts.push(lines[j].trim());
        i = j; // part of this problem, not another one
      }
    }
    const text = parts.join('\n');
    const mod = /[Tt]he mod (.+?) \(\d/.exec(text)?.[1] ?? /Failed to load mods?:? "([^"]+)"/.exec(text)?.[1] ?? /__([\w-]+)__/.exec(text)?.[1] ?? null;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ mod, text, serious: error });
    if (out.length >= 30) break;
  }
  return out.sort((a, b) => Number(b.serious) - Number(a.serious));
}

const UNANSWERED = 20;

/** Why a test failed, by the script's exit code (tests.failed.<code>). */
const FAILED_CODES = new Set([10, 11, 12, 13]);

interface Run {
  test: DraftTest;
  /** Its result isn't wanted any more. */
  dropped?: boolean;
  /** Someone looked at it and called it good. */
  approved?: boolean;
  stop: () => void;
  /** Settles once its result is kept. */
  done?: Promise<void>;
}

/** What is being tested, and where its result is kept. */
interface Subject {
  /** The template whose mods are used. */
  template: ModpackRow;
  /** Shown while it runs. */
  what: string;
  why: string;
  saved: string | null;
}

/** Boots a throwaway Factorio server and reports what goes wrong. */
export abstract class BootTests {
  private readonly running = new Map<string, Run>();

  constructor(
    protected readonly packs: ModpacksRepo,
    protected readonly packMods: PackModsService,
    private readonly mods: ModService,
    private readonly docker: DockerService,
  ) {}

  /** Throws when there is nothing to test. */
  protected abstract subject(id: string): Subject;
  protected abstract exists(id: string): boolean;
  protected abstract keep(id: string, result: string | null): void;
  /** Changes whenever a passed test stops counting. */
  protected abstract revision(id: string): string;
  /** Put what the world is made from in the test's folder. */
  protected async prepare(_id: string, _dir: string): Promise<void> {}
  /** It was called good; its world is still in the folder. */
  protected passedWith(_id: string, _dir: string): void {}

  get(id: string): (DraftTest & { current: boolean }) | null {
    const { saved } = this.subject(id);
    const test = this.running.get(id)?.test ?? (saved ? (JSON.parse(saved) as DraftTest) : null);
    return test && { ...test, current: test.revision === this.revision(id) };
  }

  stop(id: string): void {
    const run = this.running.get(id);
    run?.stop();
  }

  /**
   * Call the test good: its server stops and it passes. Waits until the result and the tested
   * world are kept, so what comes next (creating, publishing) can rely on them.
   */
  async approve(id: string): Promise<void> {
    const run = this.running.get(id);
    if (!run && this.passed(id)) return; // it ended by itself just before
    if (!run?.test.ready) throw new ConflictError(t('tests.errors.not_long_enough'));
    run.approved = true;
    run.stop();
    await run.done;
    if (run.test.state !== 'passed') throw new ConflictError(run.test.problems[0]?.text ?? t('tests.errors.stopped'));
    if (!this.passed(id)) throw new ConflictError(t('tests.errors.changed'));
  }

  /** What was tested changed: stop its test server and drop the result and log. */
  clear(id: string): void {
    const run = this.running.get(id);
    if (run) {
      run.dropped = true;
      this.running.delete(id);
      run.stop();
    }
    this.keep(id, null);
  }

  passed(id: string): boolean {
    const test = this.get(id);
    return test?.state === 'passed' && test.current;
  }

  async start(id: string): Promise<DraftTest> {
    const subject = this.subject(id);
    if (this.running.has(id)) throw new ConflictError(t('tests.errors.running'));
    const test: DraftTest = {
      state: 'running', step: t('tests.step.container'), ready: false, wait: READY_SECONDS, startedAt: new Date().toISOString(), finishedAt: null,
      factorioVersion: null, problems: [], log: '', revision: '',
    };
    let early = false;
    const run: Run = { test, stop: () => void (early = true) };
    this.running.set(id, run);
    try {
      if (!(await this.packMods.status(subject.template.id)).ready) throw new ConflictError(t('tests.errors.mods_not_ready'));
      await this.packMods.ensure(subject.template.id);
      test.revision = this.revision(id);
    } catch (err) {
      this.running.delete(id);
      throw err;
    }
    if (early) {
      if (this.running.get(id) === run) this.running.delete(id);
      throw new ConflictError(t('tests.errors.stopped'));
    }
    run.done = this.run(id, run, subject)
      .catch((err: Error) => {
        test.state = 'failed';
        test.problems = [{ mod: null, text: t('tests.couldnt_run', { error: err.message }), serious: true }];
      })
      .finally(() => {
        test.finishedAt = new Date().toISOString();
        if (this.running.get(id) === run) this.running.delete(id);
        // It may be gone by now.
        if (!run.dropped && this.exists(id)) this.keep(id, JSON.stringify(test));
      });
    return test;
  }

  private async run(id: string, run: Run, subject: Subject): Promise<void> {
    const { test } = run;
    let stopped = false;
    run.stop = () => void (stopped = true);
    const row = subject.template;
    const storage = this.packMods.storageId(row.id);
    const profile = await this.packMods.profile(row);
    test.factorioVersion = profile.gameVersion;
    if (run.dropped) return;
    const wrong = validateModSet(serverFiles.readModList(storage), this.mods.installedMods(storage), profile);
    if (wrong.length > 0) {
      test.state = 'failed';
      test.problems = wrong.map((p) => ({ mod: p.mod, text: p.detail, serious: true, missing: p.missing }));
      return;
    }

    const scratch = `preview-${id}-test-${randomUUID().slice(0, 8)}`;
    const dir = path.join(serversDir, scratch);
    let remove = async () => {};
    let temp: TempHandle | undefined;
    const read = (name: string) => {
      try {
        return fs.readFileSync(path.join(dir, name), 'utf8');
      } catch {
        return '';
      }
    };
    const halt = async () => {
      stopped = true;
      await remove();
    };
    run.stop = () => void halt();
    const watch = setInterval(() => {
      // The script writes a step's code; its words come from src/i18n.
      const step = read('step').trim();
      if (step) test.step = hasKey(`tests.step.${step}`) ? t(`tests.step.${step}`) : step;
      const text = read('log');
      test.log = text.slice(-LOG_BYTES);
      test.problems = readProblems(text);
      test.ready = fs.existsSync(path.join(dir, 'ready'));
      test.wait = Math.max(0, READY_SECONDS - (Number(read('up')) || 0));
    }, 1000);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'server-settings.json'), JSON.stringify({
        ...serverFiles.defaultAdvancedSettings(),
        name: 'test', description: '', max_players: 0, visibility: { public: false, lan: false }, require_user_verification: false,
        auto_pause: false, // the mods have to run with nobody online
      }));
      await this.prepare(id, dir);
      const container = await this.docker.startIdle(this.docker.imageFor({ factorio_tag: runTag(row) }), [
        `${serverFiles.hostPackModsDir(row.id)}:/packmods:ro`,
        `${path.join(getHostServersDir(), scratch)}:/work`,
      ]);
      remove = container.remove;
      if (stopped) await remove();
      temp = this.docker.temp.add({ what: subject.what, why: subject.why, loses: t('containers.test_loses') }, halt);
      const { exitCode } = stopped ? { exitCode: -1 } : await this.docker.execIn(container.id, script(advanced().testRunMinutes * 60)).catch((err: unknown) => {
        if (stopped) return { exitCode: -1 };
        throw err;
      });
      test.log = read('log').slice(-LOG_BYTES);
      test.problems = readProblems(read('log'));
      // Nobody answered, but it ran the whole time without an error, so it's good.
      const clean = !stopped && exitCode === UNANSWERED && !test.problems.some((p) => p.serious);
      if (run.approved || clean) {
        // What is kept has to be what was tested.
        if (!run.dropped && this.exists(id) && test.revision === this.revision(id)) this.passedWith(id, dir);
        test.state = 'passed';
      } else if (stopped || exitCode === UNANSWERED) test.state = 'stopped';
      else {
        test.state = 'failed';
        test.problems.unshift({ mod: null, text: FAILED_CODES.has(exitCode) ? t(`tests.failed.${exitCode}`) : t('tests.failed.other', { code: exitCode }), serious: true });
      }
    } finally {
      clearInterval(watch);
      temp?.done();
      await remove().catch((err: unknown) => log.warn(`could not remove the test container for ${id}`, { error: err }));
      removeScratch(dir);
    }
  }
}

/** Tests a template draft's mods, with a throwaway world. */
export class DraftTestService extends BootTests {
  protected subject(id: string): Subject {
    const template = this.packs.getById(id);
    if (!template) throw new NotFoundError(msg('things.template'));
    return { template, what: t('containers.testing_draft'), why: t('containers.why_template', { name: template.name }), saved: template.test_json ?? null };
  }

  protected exists(id: string): boolean {
    return !!this.packs.getById(id);
  }

  protected keep(id: string, result: string | null): void {
    this.packs.setTest(id, result);
  }

  protected revision(id: string): string {
    return this.packMods.revision(id);
  }

  override async start(id: string): Promise<DraftTest> {
    const { template } = this.subject(id);
    if (template.published && !template.draft_of) throw new ConflictError(t('tests.errors.live_template'));
    return super.start(id);
  }
}

interface NewServers {
  getDraft(id: string): ServerRow;
  fullMapSettings(row: ServerRow): Promise<Record<string, unknown> | null>;
  newWorldMapGen(row: ServerRow, packId: string | null): Promise<Record<string, unknown>>;
  keepTestedWorld(id: string, file: string): void;
}

const key = (id: string) => `new-server-test:${id}`;

/** Tests a new server: its template's mods with the world it will really have. */
export class NewServerTestService extends BootTests {
  constructor(
    private readonly db: DB,
    private readonly servers: NewServers,
    ...rest: ConstructorParameters<typeof DraftTestService>
  ) {
    super(...rest);
  }

  protected subject(id: string): Subject {
    const row = this.servers.getDraft(id);
    const template = row.applied_modpack_id ? this.packs.getById(row.applied_modpack_id) : undefined;
    if (!template || template.draft_of || !template.published) throw new ValidationError(t('templates.errors.choose_published'));
    return { template, what: t('containers.testing_server'), why: row.name || t('servers.not_named'), saved: kvGet(this.db, key(id)) ?? null };
  }

  protected exists(id: string): boolean {
    try {
      return !!this.servers.getDraft(id);
    } catch {
      return false;
    }
  }

  protected keep(id: string, result: string | null): void {
    if (result === null) this.db.prepare('DELETE FROM kv WHERE key = ?').run(key(id));
    else kvSet(this.db, key(id), result);
  }

  /** An uploaded save is the world itself; otherwise the settings make it. */
  private upload(row: ServerRow): string | null {
    const { source } = JSON.parse(row.draft_state_json ?? '{}') as { source?: string };
    return source === 'save' && serverFiles.saveExists(row.id, row.save_name) ? serverFiles.savePath(row.id, row.save_name) : null;
  }

  protected revision(id: string): string {
    const row = this.servers.getDraft(id);
    const upload = this.upload(row);
    const stat = upload ? fs.statSync(upload) : null;
    return createHash('sha1')
      .update(JSON.stringify([
        row.applied_modpack_id, row.applied_modpack_id ? this.packMods.revision(row.applied_modpack_id) : '',
        upload ? [row.save_name, stat!.size, stat!.mtimeMs] : [row.map_gen_settings_json, row.map_settings_json],
      ]))
      .digest('hex')
      .slice(0, 16);
  }

  protected override async prepare(id: string, dir: string): Promise<void> {
    const row = this.servers.getDraft(id);
    const upload = this.upload(row);
    if (upload) return void fs.copyFileSync(upload, path.join(dir, 'given.zip'));
    if (row.map_gen_settings_json) {
      // The same file the server would make its world with.
      const mapGen = await this.servers.newWorldMapGen(row, row.applied_modpack_id);
      fs.writeFileSync(path.join(dir, 'map-gen-settings.json'), JSON.stringify(mapGen));
    }
    const mapSettings = await this.servers.fullMapSettings(row);
    if (mapSettings) fs.writeFileSync(path.join(dir, 'map-settings.json'), JSON.stringify(mapSettings));
  }

  protected override passedWith(id: string, dir: string): void {
    const made = path.join(dir, 'made.zip');
    if (fs.existsSync(made)) this.servers.keepTestedWorld(id, made);
  }
}

/** A test nobody answers stops by itself after `runSeconds` (Advanced settings), and passes if its log has no errors. */
const script = (runSeconds: number) => `
d=/tmp/test; mkdir -p $d/mods $d/data; log=/work/log; : > $log
for f in /packmods/*.zip; do [ -e "$f" ] && ln -s "$f" $d/mods/; done
cp /packmods/mod-list.json /packmods/mod-settings.dat $d/mods/ 2>/dev/null
printf '[path]\\nread-data=/opt/factorio/data\\nwrite-data=%s\\n' $d/data > $d/config.ini
fac="/opt/factorio/bin/x64/factorio -c $d/config.ini --mod-directory $d/mods"
if [ -f /work/given.zip ]; then
  cp /work/given.zip $d/world.zip || exit 10
else
  echo making > /work/step
  set --
  [ -f /work/map-gen-settings.json ] && set -- "$@" --map-gen-settings /work/map-gen-settings.json
  [ -f /work/map-settings.json ] && set -- "$@" --map-settings /work/map-settings.json
  timeout ${LOAD_SECONDS} $fac --create $d/world.zip "$@" >> $log 2>&1
  code=$?
  [ $code -eq 124 ] && exit 12
  [ $code -eq 0 ] && [ -f $d/world.zip ] || exit 10
  cp $d/world.zip /work/made.zip && chmod a+r /work/made.zip
fi
echo starting > /work/step
start=$(wc -c < $log)
$fac --start-server $d/world.zip --server-settings /work/server-settings.json >> $log 2>&1 &
pid=$!
n=0
until tail -c +$((start + 1)) $log | grep -q 'to(InGame)'; do
  kill -0 $pid 2>/dev/null || exit 11
  n=$((n + 1)); [ $n -ge ${LOAD_SECONDS} ] && exit 12
  sleep 1
done
echo running > /work/step
n=0
while [ $n -lt ${runSeconds} ]; do
  sleep 1
  kill -0 $pid 2>/dev/null || exit 13
  n=$((n + 1))
  [ $n -le ${READY_SECONDS} ] && echo $n > /work/up
  [ $n -eq ${READY_SECONDS} ] && touch /work/ready
done
exit ${UNANSWERED}
`;
