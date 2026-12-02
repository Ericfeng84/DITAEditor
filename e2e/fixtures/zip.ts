/**
 * Minimal ZIP reader for spec assertions.
 *
 * The workbench exports a real ZIP through a Blob download, so a spec cannot just look at the
 * first four bytes and call it a proof — it has to list the entries and read a file out of the
 * archive. `yauzl`/`unzipper` would add a dependency for ~60 lines of well-specified parsing, and
 * shelling out to `unzip` is not portable across the CI images we care about.
 *
 * Supports the two methods a Node/JS ZIP writer ever emits: stored (0) and deflate (8).
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  /** Decompressed bytes. Directories are emitted with an empty buffer. */
  content: Buffer;
  isDirectory: boolean;
  compressionMethod: number;
}

const SIGNATURE_EOCD = 0x06054b50;
const SIGNATURE_CENTRAL = 0x02014b50;
const SIGNATURE_LOCAL = 0x04034b50;
const EOCD_MIN_SIZE = 22;

function findEndOfCentralDirectory(buffer: Buffer): number {
  // The EOCD record is followed by a comment of at most 65535 bytes; scan backwards for the
  // signature rather than assuming the archive ends exactly at the record.
  const lowest = Math.max(0, buffer.length - EOCD_MIN_SIZE - 0xffff);
  for (let offset = buffer.length - EOCD_MIN_SIZE; offset >= lowest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIGNATURE_EOCD) return offset;
  }
  throw new Error('Not a ZIP archive: end-of-central-directory record not found');
}

/**
 * Lists every entry and its contents.
 *
 * Names are decoded as UTF-8, which is what every modern writer sets in the general-purpose flag
 * and what the DITA export uses (ASCII paths in practice).
 */
export function readZipEntries(buffer: Buffer): ZipEntry[] {
  if (buffer.length < EOCD_MIN_SIZE || buffer.readUInt32LE(0) !== SIGNATURE_LOCAL) {
    throw new Error('Not a ZIP archive: missing the local file header signature');
  }

  const eocd = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  const entries: ZipEntry[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== SIGNATURE_CENTRAL) {
      throw new Error(`Corrupt ZIP: central directory entry ${index} has a bad signature`);
    }
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');

    if (buffer.readUInt32LE(localOffset) !== SIGNATURE_LOCAL) {
      throw new Error(`Corrupt ZIP: local header for ${name} has a bad signature`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const isDirectory = name.endsWith('/');

    let content: Buffer;
    if (compressionMethod === 0) content = Buffer.from(raw);
    else if (compressionMethod === 8) content = inflateRawSync(raw);
    else throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${name}`);
    if (!isDirectory && content.length !== uncompressedSize) {
      throw new Error(
        `Corrupt ZIP: ${name} inflated to ${content.length} bytes, header promised ${uncompressedSize}`,
      );
    }

    entries.push({ name, content, isDirectory, compressionMethod });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
