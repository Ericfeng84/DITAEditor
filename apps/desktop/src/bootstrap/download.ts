/**
 * Streaming downloader used by the first-launch component bootstrap.
 *
 * `fetch` is injected so the Electron main process can pass `net.fetch` (system proxy + OS
 * certificate store) while unit tests use a plain stub. Progress is throttled: a 95 MB font
 * archive must not push ~1500 IPC snapshots at the renderer.
 */

import { once } from 'node:events';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
}

export interface DownloadFileOptions {
  url: string;
  destPath: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  /** Minimum gap between `onProgress` calls (default 120 ms). */
  progressIntervalMs?: number;
}

export interface DownloadFileResult extends DownloadProgress {
  contentType: string | null;
}

const DEFAULT_PROGRESS_INTERVAL_MS = 120;

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(String(chunk));
}

/** Removes a half-written archive so a retry never resumes from a truncated file. */
function discardPartialFile(destPath: string): void {
  try {
    rmSync(destPath, { force: true });
  } catch {
    // The retry overwrites it anyway; a locked file surfaces as a clear write error.
  }
}

export async function downloadFile(options: DownloadFileOptions): Promise<DownloadFileResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(options.url, {
    redirect: 'follow',
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    throw new Error(`Download failed with HTTP ${response.status} for ${options.url}`);
  }
  if (!response.body) {
    throw new Error(`Download returned an empty body for ${options.url}`);
  }

  const declaredTotal = Number(response.headers.get('content-length') ?? '');
  const totalBytes = Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : 0;

  mkdirSync(path.dirname(options.destPath), { recursive: true });
  const stream = createWriteStream(options.destPath);
  const interval = options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
  let receivedBytes = 0;
  let lastEmitAt = 0;

  const emit = (force = false): void => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmitAt < interval) return;
    lastEmitAt = now;
    options.onProgress({ receivedBytes, totalBytes });
  };

  emit(true);
  try {
    // `res.body` is a WHATWG stream; Readable.fromWeb adapts it to async iteration.
    const body = Readable.fromWeb(
      response.body as unknown as Parameters<typeof Readable.fromWeb>[0],
    );
    for await (const chunk of body) {
      const buffer = toBuffer(chunk);
      receivedBytes += buffer.length;
      if (!stream.write(buffer)) {
        await once(stream, 'drain');
      }
      emit();
    }
    await new Promise<void>((resolve, reject) => {
      stream.once('error', reject);
      stream.end(resolve);
    });
  } catch (error) {
    stream.destroy();
    discardPartialFile(options.destPath);
    throw error;
  }

  emit(true);
  return { receivedBytes, totalBytes, contentType: response.headers.get('content-type') };
}
