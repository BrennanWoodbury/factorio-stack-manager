import { maxLineBytes } from './managerLogFiles.js';

interface Entry { line: string; bytes: number }
const queueBytes = 1024 * 1024;
const queueEntries = 4096;

// Two insertion-ordered queues allow eviction of debug detail without searching
// through ordinary messages. Sequence numbers restore the original write order.
export class ManagerLogQueue {
  private readonly detail = new Map<number, Entry>();
  private readonly ordinary = new Map<number, Entry>();
  private sequence = 0;
  private bytes = 0;
  private omitted = 0;

  get empty() { return !(this.bytes || this.omitted); }

  append(line: string, level: string) {
    // The logger normally supplies one line. Keep each retained entry one
    // physical line so snapshots and live delivery have identical boundaries.
    if (line.length > maxLineBytes) {
      this.omitted++;
      return;
    }
    line = line.replace(/[\r\n]/g, ' ');
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes > maxLineBytes) {
      this.omitted++;
      return;
    }
    const full = () => this.bytes + bytes > queueBytes || this.detail.size + this.ordinary.size >= queueEntries;
    while (full()) {
      this.omitted++;
      const first = this.detail.entries().next().value;
      if (level === 'debug' || !first) return;
      this.detail.delete(first[0]);
      this.bytes -= first[1].bytes;
    }
    (level === 'debug' ? this.detail : this.ordinary).set(++this.sequence, { line, bytes });
    this.bytes += bytes;
  }

  take(limit: number) {
    const lines: string[] = [];
    let bytes = 0;
    if (this.omitted) {
      const notice = new Date().toISOString() + ' warn: [manager logs] Omitted ' + this.omitted + ' log lines under load';
      bytes = Buffer.byteLength(notice) + 1;
      if (bytes > limit) return lines;
      lines.push(notice);
      this.omitted = 0;
    }
    while (bytes < limit) {
      const debug = this.detail.keys().next().value;
      const info = this.ordinary.keys().next().value;
      if (debug === undefined && info === undefined) break;
      const queue = debug !== undefined && (info === undefined || debug < info) ? this.detail : this.ordinary;
      const [key, entry] = queue.entries().next().value!;
      if (bytes + entry.bytes > limit) break;
      queue.delete(key);
      this.bytes -= entry.bytes;
      lines.push(entry.line);
      bytes += entry.bytes;
    }
    return lines;
  }
}
