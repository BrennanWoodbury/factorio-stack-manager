/**
 * FSM's website, the home of its user docs. Every link the app makes to it is listed here, so a
 * page or heading renamed there is easy to follow here. `<DocsLink>` shows one.
 */
export const WEBSITE = 'https://factorio-stack-manager.com';

export const DOCS = {
  bringASave: '/features/creating-servers/#bring-a-save',
  connect: '/get-started/connect/',
  apiKeys: '/reference/api/',
  consoleAndLogs: '/features/console-and-history/',
  creatingServers: '/features/creating-servers/',
  factorioAccount: '/features/managing-fsm/#factoriocom-account',
  fsmLogs: '/features/managing-fsm/#fsms-own-log',
  hostNetworking: '/reference/upgrading-to-2-4/#docker-compose-now-uses-host-networking',
  languageAndDates: '/features/managing-fsm/#language-and-dates',
  maps: '/features/maps/',
  mods: '/features/mods/',
  modSettings: '/features/mods/#mod-settings',
  nameFailsAtHome: '/reference/troubleshooting/#a-name-works-for-friends-but-not-for-you',
  notifications: '/features/managing-fsm/#notifications',
  saves: '/features/saves/',
  schedulesAndLimits: '/features/managing-fsm/#schedules',
  serverDashboard: '/features/server-dashboard/',
  serverHistory: '/features/console-and-history/#history',
  serverNames: '/features/networking/#server-names',
  serverSettings: '/features/server-settings/',
  serverTemplates: '/features/server-templates/',
  templateHistory: '/features/server-templates/#version-history',
  upgrading: '/reference/upgrading/',
  usageStatistics: '/reference/usage-statistics/',
  worldGenPresets: '/features/maps/#world-gen-presets',
  worldMap: '/features/world/',
} as const;

export type DocsPage = keyof typeof DOCS;

export const docsUrl = (page: DocsPage) => WEBSITE + DOCS[page];
