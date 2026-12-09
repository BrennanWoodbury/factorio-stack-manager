import fs from 'node:fs';
import path from 'node:path';
import { finished, pipeline } from 'node:stream/promises';
import type { Request } from 'express';
import busboy from 'busboy';
import { AppError, ValidationError } from '../lib/errors.js';

const maxSaveBytes = 1024 ** 3;
const formOverhead = 64 * 1024;

function tooLarge() {
  return new AppError('Save upload exceeds the size limit', 413, 'UPLOAD_TOO_LARGE');
}

/** The multipart name field may follow the file, so publish only after the whole form passes. */
async function receive(req: Request, file: string, fileLimit: number): Promise<string> {
  if (!req.is('multipart/form-data')) throw new ValidationError('Expected a multipart save upload');
  let form: busboy.Busboy;
  try {
    form = busboy({
      headers: req.headers,
      limits: { fileSize: fileLimit + 1, fields: 1, files: 1, parts: 3, fieldSize: 1024 },
    });
  } catch {
    throw new ValidationError('Expected a multipart save upload');
  }

  const controller = new AbortController();
  let failure: Error | undefined;
  // Busboy may still be inside its boundary parser when it emits a limit event.
  const fail = (err: Error) => {
    if (failure) return;
    failure = err;
    queueMicrotask(() => {
      form.destroy(err);
      controller.abort();
    });
  };
  let filename: string | undefined;
  let name: string | undefined;
  let writing: Promise<void> | undefined;
  form.on('file', (key, stream, info) => {
    if (key !== 'file' || !info.filename) {
      stream.on('error', () => {}).resume();
      fail(new ValidationError('Expected a file field named "file"'));
      return;
    }
    filename = info.filename;
    stream.once('limit', () => fail(tooLarge()));
    writing = pipeline(stream, fs.createWriteStream(file, { flags: 'wx' }), { signal: controller.signal });
    writing.catch(fail);
  });
  form.on('field', (key, value, info) => {
    if (key !== 'name' || info.valueTruncated) fail(new ValidationError('Invalid save name field'));
    else name = value;
  });
  const extraParts = () => fail(new ValidationError('Expected one file and at most one name field'));
  form.on('fieldsLimit', extraParts).on('filesLimit', extraParts).on('partsLimit', extraParts);
  const abort = () => fail(new ValidationError('Save upload interrupted'));
  let received = 0;
  const count = (chunk: Buffer) => {
    received += chunk.length;
    if (received > fileLimit + formOverhead) fail(tooLarge());
  };
  form.once('error', () => fail(new ValidationError('Incomplete multipart save upload')));
  const parsed = finished(form, { cleanup: true });
  req.once('aborted', abort).once('error', abort).on('data', count);
  req.pipe(form);
  if (req.destroyed && !req.complete) abort();
  try {
    await parsed;
    await writing;
    if (failure) throw failure;
    if (!filename) throw new ValidationError('Expected a file field named "file"');
    return name || filename;
  } catch (err) {
    // A parser error can arrive while the file writer is still closing.
    controller.abort();
    await writing?.catch(() => {});
    throw failure ?? err;
  } finally {
    req.unpipe(form);
    req.off('aborted', abort).off('error', abort).off('data', count);
    if (!req.complete && !req.destroyed) req.resume();
  }
}

export class SaveUploads {
  private active = 0;

  constructor(private readonly fileLimit = maxSaveBytes, private readonly concurrent = 2) {}

  async withFile<T>(req: Request, savesDir: string, consume: (file: string, name: string) => T | Promise<T>): Promise<T> {
    if (this.active >= this.concurrent) throw new AppError('Save uploads are busy. Try again shortly.', 429, 'UPLOAD_BUSY');
    if (Number(req.headers['content-length']) > this.fileLimit + formOverhead) throw tooLarge();
    this.active++;
    let temp: string | undefined;
    try {
      fs.mkdirSync(savesDir, { recursive: true });
      // Same filesystem as the destination. Factorio and the library only see
      // the .zip name once the caller atomically renames the completed upload.
      temp = fs.mkdtempSync(path.join(savesDir, '.upload-'));
      const file = path.join(temp, 'incoming');
      const name = await receive(req, file, this.fileLimit);
      return await consume(file, name);
    } finally {
      this.active--;
      if (temp) fs.rmSync(temp, { recursive: true, force: true });
    }
  }
}
