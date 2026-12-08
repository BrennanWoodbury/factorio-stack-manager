import fs from 'node:fs';
import path from 'node:path';
import type { Writable } from 'node:stream';
import yazl from 'yazl';
import { z } from 'zod';
import { ValidationError } from '../lib/errors.js';
import { descriptionSchema, nameSchema, parse, saveNameSchema } from '../lib/schemas.js';
import { openSave, requireSave, storedEntries } from './saveFile.js';

/*
 * A timeline as one zip, to take it to another server or another FSM install.
 *
 *   timeline.json      what the timeline is: its name and note, its branches, and for every save
 *                      and autosave its branch, place, pin, note, Factorio version and mods
 *   saves/<name>.zip   its saves
 *   autosaves/<n>.zip  its autosaves that are still kept
 *
 * Files are stored, not compressed: saves are zips already, so compressing gains nothing, and a
 * stored entry can be copied straight out at its offset. Branches and autosaves are named by the
 * exporting server's ids ("keys"), which mean nothing elsewhere: an import gives them new ones.
 */

export const MANIFEST = 'timeline.json';
const FORMAT = 'fsm-timeline';

const key = z.number().int().nonnegative();
const mods = z.array(z.object({ name: z.string(), version: z.string() })).nullable();

const manifestSchema = z.object({
  format: z.literal(FORMAT),
  version: z.literal(1),
  exportedAt: z.string(),
  timeline: z.object({ name: nameSchema, note: descriptionSchema }),
  branches: z.array(z.object({
    key, name: z.string().max(100), note: descriptionSchema, startedAt: z.string(), source: z.string().max(200),
    /** The autosave it was restored from, or null for the timeline's start. */
    from: key.nullable(),
  })),
  autosaves: z.array(z.object({
    key, branch: key, createdAt: z.string(), pinned: z.boolean(),
    /** Its file in the zip, or null when it had aged out. */
    file: z.string().nullable(), factorio: z.string().nullable(), mods,
  })),
  holds: z.array(z.object({ autosave: key, branch: key })),
  saves: z.array(z.object({
    name: saveNameSchema.min(1), kind: z.string(), branch: key.nullable(), after: key.nullable(),
    note: descriptionSchema, at: z.string().nullable(), file: z.string(), factorio: z.string().nullable(), mods,
  })),
});

export type Manifest = z.infer<typeof manifestSchema>;

/** What a save in the export says about itself: its Factorio version and mods. */
export function describeSave(file: string): { factorio: string | null; mods: { name: string; version: string }[] | null } {
  const save = openSave(file);
  return { factorio: save.version, mods: save.mods?.map((m) => ({ name: m.name, version: m.version })) ?? null };
}

/** Write the export to `out`: the manifest, then each file, streamed. */
export function writeBundle(out: Writable, manifest: Manifest, files: { entry: string; file: string }[]): void {
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify({ ...manifest, format: FORMAT, version: 1 }, null, 2)), MANIFEST, { compress: false });
  for (const f of files) zip.addFile(f.file, f.entry, { compress: false });
  // A file that can't be read part way through ends the download, rather than the process.
  zip.on('error', (err: Error) => out.destroy(err));
  zip.outputStream.pipe(out);
  zip.end(); // yazl promotes large entries and offsets to ZIP64 automatically.
}

/**
 * Read an export from disk and copy its files into `dir` (which must be on the same disk as
 * where they'll go), checking that each one is a whole Factorio save. Throws, having copied
 * nothing it keeps, when the export is damaged or isn't one. Gives the manifest and where each
 * of its files now is.
 */
export function unpackBundle(bundle: string, dir: string): { manifest: Manifest; files: Map<string, string> } {
  const notAnExport = 'That file isn’t a timeline export from FSM.';
  const entries = storedEntries(bundle);
  if (!entries) throw new ValidationError(notAnExport);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const head = byName.get(MANIFEST);
  if (!head || head.size > 64 * 1024 * 1024) throw new ValidationError(notAnExport);

  const fd = fs.openSync(bundle, 'r');
  try {
    const raw = Buffer.alloc(head.size);
    fs.readSync(fd, raw, 0, head.size, head.start);
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ValidationError(notAnExport);
    }
    if ((json as { format?: unknown })?.format !== FORMAT) throw new ValidationError(notAnExport);
    if ((json as { version?: unknown }).version !== 1) throw new ValidationError('That timeline export was made by a newer FSM. Update FSM to import it.');
    const manifest = parse(manifestSchema, json, undefined);
    checkReferences(manifest);

    if (!manifest.saves.length && !manifest.autosaves.some((a) => a.file)) throw new ValidationError('That timeline export has no saves in it.');
    const wanted = [...manifest.saves.map((s) => s.file), ...manifest.autosaves.flatMap((a) => (a.file ? [a.file] : []))];
    if (new Set(wanted).size !== wanted.length) throw new ValidationError(`${notAnExport} It lists a file twice.`);
    fs.mkdirSync(dir, { recursive: true });
    const files = new Map<string, string>();
    wanted.forEach((entry, i) => {
      const at = byName.get(entry);
      if (!at) throw new ValidationError(`The export is missing ${entry}.`);
      const target = path.join(dir, `${i}.zip`);
      copyRange(fd, at.start, at.size, target);
      try {
        requireSave(openSave(target));
      } catch (err) {
        throw new ValidationError(`${entry} in the export is damaged: ${(err as Error).message}`);
      }
      files.set(entry, target);
    });
    return { manifest, files };
  } finally {
    fs.closeSync(fd);
  }
}

/** Every key the manifest refers to is one it defines, once. */
function checkReferences(m: Manifest): void {
  const bad = (what: string) => {
    throw new ValidationError(`That timeline export doesn’t add up: ${what}.`);
  };
  const branches = new Set(m.branches.map((b) => b.key));
  const autosaves = new Set(m.autosaves.map((a) => a.key));
  if (branches.size !== m.branches.length) bad('a branch is listed twice');
  if (autosaves.size !== m.autosaves.length) bad('an autosave is listed twice');
  for (const b of m.branches) if (b.from !== null && !autosaves.has(b.from)) bad(`a branch starts from autosave ${b.from}, which it doesn’t list`);
  for (const a of m.autosaves) if (!branches.has(a.branch)) bad(`an autosave belongs to branch ${a.branch}, which it doesn’t list`);
  for (const h of m.holds) if (!autosaves.has(h.autosave) || !branches.has(h.branch)) bad('a kept autosave names something it doesn’t list');
  for (const s of m.saves) {
    if (s.branch !== null && !branches.has(s.branch)) bad(`${s.name} belongs to a branch it doesn’t list`);
    if (s.after !== null && !autosaves.has(s.after)) bad(`${s.name} follows an autosave it doesn’t list`);
  }
}

/** Copy `size` bytes from `start` of an open file to a new file, a piece at a time. */
function copyRange(fd: number, start: number, size: number, target: string): void {
  const out = fs.openSync(target, 'wx');
  try {
    const buf = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
    for (let done = 0; done < size;) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - done), start + done);
      if (n === 0) throw new ValidationError('The export ends early: it may not have finished downloading.');
      fs.writeSync(out, buf, 0, n);
      done += n;
    }
  } finally {
    fs.closeSync(out);
  }
}
