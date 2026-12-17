// Fixed windows keep blocked attempts from extending a peer's cooldown. Behind a
// reverse proxy all clients sharing its socket address also share this budget.
export class LoginAttempts {
  private readonly failures = new Map<string, { count: number; expires: number }>();

  retryAfter(peer: string, now: number): number {
    const window = this.failures.get(peer);
    if (!window || window.count < 5 || window.expires <= now) return 0;
    return Math.ceil((window.expires - now) / 1000);
  }

  failed(peer: string, now: number): void {
    const window = this.failures.get(peer);
    if (window && window.expires > now) {
      window.count++;
      return;
    }
    this.failures.delete(peer);
    if (this.failures.size >= 4096) {
      // Map insertion order is also window expiry order.
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
    this.failures.set(peer, { count: 1, expires: now + 60_000 });
  }

  succeeded(peer: string): void {
    this.failures.delete(peer);
  }
}
