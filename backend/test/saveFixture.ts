import AdmZip from 'adm-zip';
import type { SaveMod } from '../src/services/saveInspect.js';

/** A `level-init.dat` header, in the byte layout the parser documents. */
export function buildHeader(mods: SaveMod[], gameVersion = [2, 0, 77, 0]): Buffer {
  const str = (s: string) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s, 'utf8')]);
  const version = Buffer.alloc(8);
  gameVersion.forEach((n, i) => version.writeUInt16LE(n, i * 2));
  return Buffer.concat([
    version,
    Buffer.from([0]), // flag
    str(''), // campaign
    str('freeplay'),
    str('base'),
    Buffer.alloc(20), // fixed scenario/difficulty block
    Buffer.from([mods.length]),
    ...mods.flatMap((m) => [
      str(m.name),
      // Each part as Factorio writes it: one byte, or 0xff and two bytes from 255 up.
      ...m.version.split('.').map(Number).map((n) => (n < 255 ? Buffer.from([n]) : Buffer.from([0xff, n & 0xff, n >> 8]))),
      Buffer.alloc(4), // crc32
    ]),
    Buffer.alloc(64, 0xab), // trailing map data
  ]);
}

/** A save file carrying that header — what the wizard's upload receives. */
export function saveZip(mods: SaveMod[], gameVersion?: number[]): Buffer {
  const zip = new AdmZip();
  zip.addFile('my-world/level-init.dat', buildHeader(mods, gameVersion));
  return zip.toBuffer();
}

