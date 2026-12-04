import type { AppConfig } from '../config.js';
import { compareVersions } from '../services/modCompat.js';
import { getLogger } from '../lib/logger.js';
import { advanced } from '../services/advancedSettings.js';

const log = getLogger('update-check');

interface GithubRelease {
  tag_name: string;
  html_url: string;
}

/**
 * Whether `latest` should be flagged as an update over `current`. "dev" (an
 * untagged local build) has nothing meaningful to compare against.
 */
export function isUpdateAvailable(current: string, latest: string | undefined): boolean {
  return current !== 'dev' && !!latest && compareVersions(latest, current) > 0;
}

/**
 * Update-check job. Asks GitHub for the latest release once at startup and again on
 * the update check interval (Advanced settings), along with Factorio and mod updates,
 * so a long-running instance notices a new tag without needing a restart. Read-only: it never
 * pulls an image or touches a container, just informs the dashboard.
 */
export class UpdateCheckJob {
  private timer?: NodeJS.Timeout;
  private latestVersion?: string;
  private releaseUrl?: string;
  private lastChecked?: string;
  private lastError?: string;

  constructor(private readonly config: AppConfig) {}

  async runOnce(): Promise<void> {
    this.lastChecked = new Date().toISOString();
    try {
      const res = await fetch(
        `https://api.github.com/repos/${this.config.updateCheckRepo}/releases/latest`,
        {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'factorio-stack-manager' },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);
      const release = (await res.json()) as GithubRelease;
      this.latestVersion = release.tag_name.replace(/^v/, '');
      this.releaseUrl = release.html_url;
      this.lastError = undefined;
    } catch (err) {
      this.lastError = (err as Error).message;
      log.warn('check failed', { error: err });
    }
  }

  start(): void {
    if (!this.config.updateCheckEnabled) {
      log.info('disabled (UPDATE_CHECK_ENABLED=false)');
      return;
    }
    if (this.timer) return;
    void this.runOnce();
    this.scheduleNext();
    log.info(`started (every ${advanced().updateCheckMinutes} minutes)`);
  }

  private scheduleNext(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.runOnce();
      this.scheduleNext();
    }, advanced().updateCheckMinutes * 60_000);
    this.timer.unref?.();
  }

  /** Wait the current interval again, as after it changes. */
  reschedule(): void {
    if (this.timer) this.scheduleNext();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  status() {
    return {
      enabled: this.config.updateCheckEnabled,
      latestVersion: this.latestVersion,
      url: this.releaseUrl,
      updateAvailable: isUpdateAvailable(this.config.appVersion, this.latestVersion),
      lastChecked: this.lastChecked,
      lastError: this.lastError,
    };
  }
}
