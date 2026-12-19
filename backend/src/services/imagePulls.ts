import { DockerError } from '../lib/errors.js';
import { t } from '../lib/i18n.js';

/** How far an image's download is. */
export interface ImageDownload {
  /** Docker unpacks an image's layers after downloading them, which takes a while for a large one. */
  state: 'downloading' | 'unpacking';
  /** 0 to 100, of the download. Never goes backwards. */
  percent: number;
  received: number;
  /** Null until Docker has said the size of every layer. */
  total: number | null;
}

/** A line of Docker's answer to a pull. */
export interface PullEvent {
  id?: string;
  status?: string;
  progressDetail?: { current?: number; total?: number };
  error?: string;
}

/**
 * Turns Docker's events, one layer at a time, into one steady figure. Layers already here aren't
 * counted. Docker gives a layer's size only once it starts downloading, so until then it counts
 * as an average one, and the percentage holds still while a larger one corrects that.
 */
export class PullProgress {
  private readonly layers = new Map<string, { received: number; total: number | null; downloaded: boolean }>();
  private received = 0;
  private percent = 0;

  add({ id, status, progressDetail }: PullEvent): void {
    if (!id) return;
    if (status === 'Already exists') this.layers.delete(id);
    else if (status === 'Pulling fs layer' || status === 'Waiting') this.layer(id);
    else if (status === 'Downloading') {
      const layer = this.layer(id);
      if (progressDetail?.total) layer.total = progressDetail.total;
      // A layer that is tried again starts over; what was counted stays counted.
      layer.received = Math.max(layer.received, progressDetail?.current ?? 0);
    } else if (status === 'Verifying Checksum' || status === 'Download complete' || status === 'Extracting' || status === 'Pull complete') {
      const layer = this.layer(id);
      layer.downloaded = true;
      layer.total ??= layer.received;
      layer.received = layer.total;
    } else return;
    this.count();
  }

  get(): ImageDownload {
    const layers = [...this.layers.values()];
    const sized = layers.length > 0 && layers.every((l) => l.total !== null);
    return {
      state: this.unpacking() ? 'unpacking' : 'downloading',
      percent: this.percent,
      received: this.received,
      total: sized ? Math.max(this.received, layers.reduce((n, l) => n + l.total!, 0)) : null,
    };
  }

  private layer(id: string) {
    let layer = this.layers.get(id);
    if (!layer) this.layers.set(id, (layer = { received: 0, total: null, downloaded: false }));
    return layer;
  }

  private unpacking(): boolean {
    return this.layers.size > 0 && [...this.layers.values()].every((l) => l.downloaded);
  }

  private count(): void {
    const layers = [...this.layers.values()];
    const received = layers.reduce((n, l) => n + l.received, 0);
    this.received = Math.max(this.received, received);
    const sized = layers.filter((l) => l.total !== null);
    const known = sized.reduce((n, l) => n + l.total!, 0);
    const size = sized.length > 0 ? (known / sized.length) * layers.length : 0;
    const now = this.unpacking() ? 100 : size > 0 ? Math.min(99, Math.floor((received / size) * 100)) : 0;
    this.percent = Math.max(this.percent, now);
  }
}

interface Pull {
  done: Promise<void>;
  stop: AbortController;
  /** Callers that still want it. */
  waiting: number;
  progress: PullProgress;
}

/**
 * Image downloads, one at a time per image: whoever asks for one that is downloading joins it,
 * and its progress is read here. A caller giving up leaves the download to the others; it stops
 * when the last one has.
 */
export class ImagePulls {
  private readonly active = new Map<string, Pull>();
  /** Why an image's last download failed, until it's tried again. */
  private readonly failed = new Map<string, string>();

  constructor(private readonly start: (image: string, signal: AbortSignal, onEvent: (event: PullEvent) => void) => Promise<void>) {}

  pull(image: string, signal?: AbortSignal): Promise<void> {
    const canceled = () => new DockerError(t('docker.pull_failed', { image, error: t('docker.canceled') }));
    if (signal?.aborted) return Promise.reject(canceled());
    const pull = this.active.get(image) ?? this.begin(image);
    pull.waiting++;
    return new Promise<void>((resolve, reject) => {
      const leave = () => {
        reject(canceled());
        if (--pull.waiting > 0) return;
        // Nobody wants it any more. The next to ask starts a new one rather than joining this.
        if (this.active.get(image) === pull) this.active.delete(image);
        pull.stop.abort();
      };
      signal?.addEventListener('abort', leave, { once: true });
      void pull.done.then(resolve, reject).finally(() => signal?.removeEventListener('abort', leave));
    });
  }

  /** How far an image's download is, or null when it isn't downloading. */
  progress(image: string): ImageDownload | null {
    return this.active.get(image)?.progress.get() ?? null;
  }

  /** Why its last download failed, or null. */
  error(image: string): string | null {
    return this.failed.get(image) ?? null;
  }

  private begin(image: string): Pull {
    const progress = new PullProgress();
    const stop = new AbortController();
    this.failed.delete(image);
    const pull: Pull = { done: Promise.resolve(), stop, waiting: 0, progress };
    this.active.set(image, pull);
    pull.done = this.start(image, stop.signal, (event) => progress.add(event))
      .catch((err: Error) => {
        if (!stop.signal.aborted) this.failed.set(image, err.message);
        throw err;
      })
      .finally(() => {
        if (this.active.get(image) === pull) this.active.delete(image);
      });
    return pull;
  }
}
