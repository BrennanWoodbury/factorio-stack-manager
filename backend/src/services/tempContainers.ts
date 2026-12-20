import { randomUUID } from 'node:crypto';
import { AppError, NotFoundError } from '../lib/errors.js';
import { msg, t } from '../lib/i18n.js';

export interface TempPurpose {
  /** What it is doing, e.g. "Creating a new save". */
  what: string;
  /** Who it is for, e.g. the server, modpack or template name. */
  why: string;
  /** What stopping it now throws away. Omit when nothing is lost. */
  loses?: string;
}

export interface TempContainerDto extends TempPurpose {
  id: string;
  startedAt: string;
  idle: boolean;
  /** When an idle container stops by itself. */
  stopsAt: string | null;
}

/** Someone stopped the work by hand: not a failure. */
export class StoppedByUserError extends AppError {
  constructor() {
    super(t('containers.stopped_by_you'), 409, 'STOPPED_BY_USER');
  }
}

export interface TempHandle {
  id: string;
  stopped: boolean;
  update(patch: Partial<Pick<TempContainerDto, 'what' | 'why' | 'loses' | 'idle' | 'stopsAt'>>): void;
  done(): void;
}

/** Every short-lived container this manager is running. Game servers are never in here. */
export class TempContainers {
  private readonly items = new Map<string, { dto: TempContainerDto; handle: TempHandle; stop: () => Promise<void> }>();

  add(purpose: TempPurpose, stop: () => Promise<void>): TempHandle {
    const id = randomUUID().slice(0, 8);
    const dto: TempContainerDto = { id, ...purpose, startedAt: new Date().toISOString(), idle: false, stopsAt: null };
    const handle: TempHandle = {
      id,
      stopped: false,
      update: (patch) => void Object.assign(dto, patch),
      done: () => void this.items.delete(id),
    };
    this.items.set(id, { dto, handle, stop });
    return handle;
  }

  list(): TempContainerDto[] {
    return [...this.items.values()].map(({ dto }) => ({ ...dto }));
  }

  async stop(id: string): Promise<void> {
    const item = this.items.get(id);
    if (!item) throw new NotFoundError(msg('things.temp_container'));
    item.handle.stopped = true;
    await item.stop();
  }

  async stopIdle(): Promise<number> {
    const idle = [...this.items.values()].filter((i) => i.dto.idle);
    await Promise.all(idle.map((i) => this.stop(i.dto.id).catch(() => {})));
    return idle.length;
  }
}
