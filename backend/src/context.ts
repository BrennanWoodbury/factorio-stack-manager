import { displayPrefs } from './services/displayPrefs.js';
import type { AppConfig } from './config.js';
import { seedImageRepo, useAdvancedSettingsDb } from './services/advancedSettings.js';
import { kvJson, openDb, setKvJson, type DB } from './db/index.js';
import { ServersRepo } from './db/serversRepo.js';
import { ModpacksRepo } from './db/modpacksRepo.js';
import { MapGenTemplatesRepo } from './db/mapGenTemplatesRepo.js';
import { PortAllocator } from './services/portAllocator.js';
import { ModpackService } from './services/modpackService.js';
import { MapGenTemplateService } from './services/mapGenTemplateService.js';
import { DownloadLog } from './db/downloadLog.js';
import { TemplateUpdateJob } from './jobs/templateUpdates.js';
import { ImageCleanup, tagsInUse } from './services/imageCleanup.js';
import { DraftTestService, NewServerTestService } from './services/draftTest.js';
import { TemplateDraftService } from './services/templateDrafts.js';
import { PackModsService } from './services/packMods.js';
import { PreviewPool } from './services/previewPool.js';
import { serverFiles } from './services/serverFiles.js';
import { KNOWN_BUNDLED_MODS } from './services/imageProfile.js';
import { WorldMapService } from './services/worldMap.js';
import { TemplateModSettingsService } from './services/templateModSettings.js';
import { PackWorldGenService } from './services/packWorldGen.js';
import { DockerService } from './services/dockerService.js';
import { DnsService } from './services/dnsService.js';
import { RconService } from './services/rconService.js';
import { LanAnnouncer } from './services/lanAnnouncer.js';
import { ServerManager } from './services/serverManager.js';
import { ModService } from './services/modService.js';
import { ImageProfileService } from './services/imageProfile.js';
import { DdnsJob } from './jobs/ddns.js';
import { PlayTimeJob } from './jobs/playTime.js';
import { BansService } from './services/bans.js';
import { PlayersService } from './services/players.js';
import { UpdateCheckJob } from './jobs/updateCheck.js';
import { TelemetryJob } from './jobs/telemetry.js';
import { refreshInherited } from './services/globalDefaults.js';
import { RestartJob } from './jobs/restarts.js';
import { AutoUpdates } from './jobs/autoUpdates.js';
import { BookmarksJob } from './jobs/bookmarks.js';
import { fetchBookmarks, getFactorioAccount, factorioAccountConfigured } from './services/factorioAccount.js';
import type { TemplateChange } from './services/serverManager.js';
import { runTag } from './services/factorioVersions.js';
import { t } from './lib/i18n.js';

/** Wires up all singletons from config. Built once at startup. */
export interface AppContext {
  config: AppConfig;
  db: DB;
  repo: ServersRepo;
  allocator: PortAllocator;
  docker: DockerService;
  dns: DnsService;
  rcon: RconService;
  mods: ModService;
  modpacks: ModpackService;
  mapGenTemplates: MapGenTemplateService;
  packMods: PackModsService;
  drafts: TemplateDraftService;
  draftTests: DraftTestService;
  newServerTests: NewServerTestService;
  modpacksRepo: ModpacksRepo;
  templateUpdates: TemplateUpdateJob;
  images: ImageCleanup;
  previews: PreviewPool;
  packWorldGen: PackWorldGenService;
  worldMaps: WorldMapService;
  modSettings: TemplateModSettingsService;
  manager: ServerManager;
  ddns: DdnsJob;
  playTime: PlayTimeJob;
  players: PlayersService;
  bans: BansService;
  restarts: RestartJob;
  templateChange: (serverId: string, templateId: string) => Promise<TemplateChange>;
  updateCheck: UpdateCheckJob;
  telemetry: TelemetryJob;
  bookmarks: BookmarksJob;
  autoUpdates: AutoUpdates;
  /** Announces servers on the LAN when FSM is on the host's network; started by index.ts. */
  lanAnnouncer: LanAnnouncer;
}

export function buildContext(config: AppConfig): AppContext {
  const db = openDb(config.dbPath);
  useAdvancedSettingsDb(db);
  seedImageRepo(db, config.factorioImage);
  displayPrefs(db); // speaks FSM's language from the start
  const repo = new ServersRepo(db);
  /** A server of this install, as opposed to another FSM's on the same Docker host. */
  const isOurServer = (id: string) => !!repo.getById(id);
  const allocator = new PortAllocator(db, config.gamePortRange, config.rconPortRange);
  const docker = new DockerService(config);
  const dns = new DnsService(db);
  const rcon = new RconService(config);
  // Shared so mod downloads and the lifecycle agree on what the image ships.
  const imageProfiles = new ImageProfileService(docker);
  const mods = new ModService(db, imageProfiles);
  const modpacksRepo = new ModpacksRepo(db);
  const mapGenTemplatesRepo = new MapGenTemplatesRepo(db);
  const packMods = new PackModsService(modpacksRepo, mods, imageProfiles, new DownloadLog(db));
  // A server using a modpack reads, writes and mounts the pack's folder, everywhere.
  serverFiles.linkedPack = (id) => repo.linkedPack(id);
  serverFiles.packFolder = (id) => modpacksRepo.getById(id)?.folder ?? id;
  serverFiles.serverFolder = (id) => repo.modsFolder(id);
  docker.modsMount = (id) => {
    const pack = serverFiles.linkedPack(id);
    return pack && serverFiles.hostServerModsDir(id, pack);
  };
  docker.packExpansions = (id) =>
    serverFiles.linkedPack(id)
      ? serverFiles.readModList(id).filter((m) => m.enabled && m.name !== 'base' && KNOWN_BUNDLED_MODS.has(m.name)).map((m) => m.name)
      : null;
  const previews = new PreviewPool(docker);
  packMods.onChange = (id) => void previews.stop(id);
  const modpacks = new ModpackService(modpacksRepo, repo, mods, mapGenTemplatesRepo, packMods);
  const mapGenTemplates = new MapGenTemplateService(mapGenTemplatesRepo, repo, modpacksRepo, (id) => packMods.describe(id));
  const packWorldGen = new PackWorldGenService(docker, mods, modpacksRepo, packMods, previews);
  const manager = new ServerManager(db, repo, allocator, docker, dns, rcon, mods, imageProfiles);
  const worldMaps = new WorldMapService(manager, docker);
  const drafts = new TemplateDraftService(db, modpacksRepo, mapGenTemplatesRepo, repo, packMods);
  const modSettings = new TemplateModSettingsService(modpacksRepo, packMods, drafts, packWorldGen);
  manager.packMods = packMods;
  manager.worldGen = (id) => packWorldGen.schema(id, { once: true });
  manager.templates = drafts;
  // The template a server follows may have changed, and its bans with it.
  modpacks.refreshConfig = (id) => {
    refreshInherited(db, id);
    void bans.sync(id);
  };
  packMods.nameImage = (tag, version) => docker.nameImage(docker.imageFor({ factorio_tag: tag }), version);
  packMods.imageDownload = (tag) => docker.imageDownload(docker.imageFor({ factorio_tag: tag }));
  const templateUpdates = new TemplateUpdateJob(modpacksRepo, repo, drafts.events, {
    image: (tag) => docker.imageFor({ factorio_tag: tag }),
    pull: (image) => docker.pullImage(image),
    peek: (image) => imageProfiles.peekImage(image),
    nameImage: (image, version) => docker.nameImage(image, version),
    mods: (id) => ({ list: serverFiles.readModList(packMods.storageId(id)), installed: packMods.installed(id) }),
    testLoad: (id, image) => packWorldGen.testLoad(id, image),
    modUpdates: (id) => packMods.modUpdates(id),
  });
  const images = new ImageCleanup({
    images: () => docker.factorioImages(),
    imagesInContainers: () => docker.imagesInContainers(),
    wanted: () => new Set(tagsInUse(db).map((tag) => docker.imageFor({ factorio_tag: tag }))),
    remove: (image) => docker.removeImage(image),
    unusedVolumes: () => docker.unusedVolumes(),
    removeVolume: (name) => docker.removeVolume(name),
    anonymousUnusedVolumeCount: () => docker.anonymousUnusedVolumeCount(),
    otherInstallHere: () => docker.otherInstallHere(isOurServer),
    imagesInOwnContainers: () => docker.imagesInOwnContainers(isOurServer),
    remembered: () => kvJson<string[]>(db, 'own-images', []),
    remember: (ids) => setKvJson(db, 'own-images', ids),
  });
  const autoUpdates = new AutoUpdates(modpacksRepo, drafts, {
    latest: async (name, id) => {
      const series = await packMods.seriesOf(runTag(modpacksRepo.getById(id)!));
      return (await mods.latestRelease(name, series ?? undefined)).version;
    },
    download: (id) => packMods.ensure(id),
    testLoad: (id) => packWorldGen.testLoad(id),
    revision: async (id) => {
      await packMods.learnVersion(id);
      return packMods.revision(id);
    },
  });
  templateUpdates.afterRun = () => {
    void autoUpdates.run();
    return images.cleanUp();
  };
  manager.recordVersion = (id) => templateUpdates.recordFirstVersion(id);
  const draftTests = new DraftTestService(modpacksRepo, packMods, mods, docker);
  const newServerTests = new NewServerTestService(db, manager, modpacksRepo, packMods, mods, docker);
  drafts.testPassed = (id) => draftTests.passed(id);
  drafts.onClosing = (id) => draftTests.stop(id);
  drafts.onPublished = () => {
    // Restart switches follow a published template straight away.
    refreshInherited(db);
    void bans.syncAll();
    void templateUpdates.run();
    void restarts.check();
  };
  const ddns = new DdnsJob(dns);
  const running = async (id: string) => (await docker.status(id)).running;
  const bans = new BansService(db, repo, modpacksRepo, rcon, {
    running,
    busy: (id) => manager.isBusy(id),
    event: (id, message) => manager.event(id, 'players', message),
  });
  manager.placeBans = (id) => bans.syncForStart(id);
  const players = new PlayersService(db, manager, rcon, bans, {
    running,
    templateName: (server) => (server.applied_modpack_id ? (modpacksRepo.getById(server.applied_modpack_id)?.name ?? null) : null),
  });
  const playTime = new PlayTimeJob(db, {
    servers: () => manager.list(),
    running,
    players: (server) => players.readQuietly(server),
    time: (server) => rcon.gameTime(server),
    world: (id) => manager.currentWorld(id),
  });
  manager.onStarted = (id) => playTime.readSoon(id);
  const restarts = new RestartJob(db, manager, {
    players: (id) => rcon.onlineCount(manager.get(id)),
    announce: (id, message) => rcon.announce(manager.get(id), message),
  });
  manager.onRestartNeeded = () => void restarts.check();
  const templateChange = async (serverId: string, templateId: string): Promise<TemplateChange> => {
    const to = modpacks.requirePublished(templateId);
    await packMods.ensure(to.id);
    await packMods.learnVersion(to.id);
    const tag = runTag(to);
    const version = /^\d+\.\d+\.\d+$/.test(tag) ? tag : packMods.describe(to.id).factorioVersion;
    const server = manager.get(serverId);
    const now = server.modpack_mounted === 1 && server.applied_modpack_id ? modpacksRepo.getById(server.applied_modpack_id) : undefined;
    const change = await manager.templateChange(serverId, { id: to.id, name: to.name, config_json: to.config_json, version }, now?.name ?? null);
    return { ...change, bansLost: bans.lostWith(serverId, to.id) };
  };
  const bookmarks = new BookmarksJob(db, modpacksRepo, {
    bookmarks: async () => {
      const account = getFactorioAccount(db);
      if (!factorioAccountConfigured(account)) return { ok: false, error: t('bookmarks.needs_account') };
      return fetchBookmarks(account);
    },
    needs: async (name, have, tag) => {
      // A mod with no release for the template's Factorio can't go in it.
      const series = await packMods.seriesOf(tag);
      if (series) await mods.latestRelease(name, series);
      return (await mods.resolveDependencies(name, have)).required.map((d) => d.name);
    },
  });
  bookmarks.afterRun = () => void autoUpdates.run();
  const updateCheck = new UpdateCheckJob(config);
  const telemetry = new TelemetryJob(config, db, repo, {
    templates: () => modpacksRepo.list(),
    network: () => docker.networkKind(),
    dnsEnabled: () => dns.enabled,
  });
  const lanAnnouncer = new LanAnnouncer({
    running: () => manager.runningGames(),
    lanVisible: (id) => serverFiles.startedLanVisible(id),
    gamePorts: config.gamePortRange,
  });
  return { config, db, repo, allocator, docker, dns, rcon, mods, modpacks, modpacksRepo, templateUpdates, images, draftTests, newServerTests, drafts, mapGenTemplates, packMods, previews, packWorldGen, worldMaps, modSettings, manager, ddns, playTime, players, bans, restarts, templateChange, updateCheck, telemetry, bookmarks, autoUpdates, lanAnnouncer };
}
