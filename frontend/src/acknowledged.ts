const KEY = 'fsm.acknowledged';

/** What a notice said when it was acknowledged, such as `{ ports: '34197–34296' }`. */
export type About = Record<string, string | null>;

/** Kept in this browser, not on the server: each notice's id and what it was about. */
function all(): Record<string, About> {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return kept && typeof kept === 'object' ? (kept as Record<string, About>) : {};
  } catch {
    return {};
  }
}

function keep(notices: Record<string, About>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(notices));
  } catch {
    /* no storage: it shows again next time */
  }
}

/** What this notice was about when it was acknowledged, or undefined if it wasn't. */
export const acknowledged = (id: string): About | undefined => all()[id];
export const acknowledge = (id: string, about: About): void => keep({ ...all(), [id]: about });
export const anyAcknowledged = (): boolean => Object.keys(all()).length > 0;
/** Every notice shows again where it applies. */
export const clearAcknowledged = (): void => keep({});
