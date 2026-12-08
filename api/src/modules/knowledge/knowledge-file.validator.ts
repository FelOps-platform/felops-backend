import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { extname } from 'node:path';
import { UnprocessableEntityError } from '../../errors/app-error.js';
import type { KNOWLEDGE_FILE_TYPES } from './knowledge.constants.js';

export type KnowledgeFileType = (typeof KNOWLEDGE_FILE_TYPES)[number];

export interface ValidatedKnowledgeFile {
  fileType: KnowledgeFileType;
  contentType: string;
  contentHash: string;
}

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const ZIP_LOCAL_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const DOCX_CONTENT_TYPES_MARKER = Buffer.from('[Content_Types].xml', 'ascii');
const DOCX_WORD_DIR_MARKER = Buffer.from('word/', 'ascii');
const DOCX_MARKER_OVERLAP_BYTES = DOCX_CONTENT_TYPES_MARKER.length - 1;
const STREAM_CHUNK_BYTES = 64 * 1024;

const FILE_CONTENT_TYPES: Record<KnowledgeFileType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
};

export async function validateAndHashKnowledgeFile(
  input: (
    | {
        buffer: Buffer;
      }
    | {
        filePath: string;
      }
  ) & {
    originalName?: string;
    declaredType?: KnowledgeFileType;
  },
): Promise<ValidatedKnowledgeFile> {
  const chunks: AsyncIterable<Buffer> =
    'buffer' in input
      ? singleBufferChunks(input.buffer)
      : createReadStream(input.filePath, { highWaterMark: STREAM_CHUNK_BYTES });

  const hash = createHash('sha256');
  let totalBytes = 0;
  let header: Buffer = Buffer.alloc(0);
  let candidateType: KnowledgeFileType | null = null;
  let hasDocxContentTypes = false;
  let hasDocxWordDir = false;
  let docxTail: Buffer = Buffer.alloc(0);
  const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

  for await (const rawChunk of chunks) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    if (chunk.length === 0) {
      continue;
    }

    totalBytes += chunk.length;
    hash.update(chunk);

    if (header.length < PDF_MAGIC.length) {
      header = Buffer.concat([header, chunk.subarray(0, PDF_MAGIC.length - header.length)]);
    }

    if (candidateType === null && header.length >= ZIP_LOCAL_HEADER.length) {
      if (header.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
        candidateType = 'pdf';
      } else if (header.subarray(0, ZIP_LOCAL_HEADER.length).equals(ZIP_LOCAL_HEADER)) {
        candidateType = 'docx';
      }
    }

    if (candidateType === 'docx') {
      const scanWindow = docxTail.length > 0 ? Buffer.concat([docxTail, chunk]) : chunk;
      if (!hasDocxContentTypes && scanWindow.includes(DOCX_CONTENT_TYPES_MARKER)) {
        hasDocxContentTypes = true;
      }
      if (!hasDocxWordDir && scanWindow.includes(DOCX_WORD_DIR_MARKER)) {
        hasDocxWordDir = true;
      }
      docxTail = scanWindow.subarray(Math.max(0, scanWindow.length - DOCX_MARKER_OVERLAP_BYTES));
    } else if (candidateType === null) {
      assertPlainUtf8Chunk(chunk, utf8Decoder);
    }
  }

  if (totalBytes === 0) {
    throw new UnprocessableEntityError('Uploaded file is empty', 'VALIDATION_ERROR', [
      { field: 'file', code: 'empty_file' },
    ]);
  }

  const detectedType = resolveFinalType({
    header,
    candidateType,
    hasDocxContentTypes,
    hasDocxWordDir,
    originalName: input.originalName,
    utf8Decoder,
  });

  if (!detectedType || (input.declaredType && input.declaredType !== detectedType)) {
    throw unsupportedFileTypeError();
  }

  return {
    fileType: detectedType,
    contentType: FILE_CONTENT_TYPES[detectedType],
    contentHash: hash.digest('hex'),
  };
}

async function* singleBufferChunks(buffer: Buffer): AsyncIterable<Buffer> {
  if (buffer.length > 0) {
    yield buffer;
  }
}

function resolveFinalType(input: {
  header: Buffer;
  candidateType: KnowledgeFileType | null;
  hasDocxContentTypes: boolean;
  hasDocxWordDir: boolean;
  originalName?: string;
  utf8Decoder: TextDecoder;
}): KnowledgeFileType | null {
  if (input.candidateType === 'pdf') {
    return 'pdf';
  }

  if (input.candidateType === 'docx') {
    return input.hasDocxContentTypes && input.hasDocxWordDir ? 'docx' : null;
  }

  // Short files (< 5 bytes) may still match %PDF- prefix if header was checked earlier; flush UTF-8.
  if (input.header.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    return 'pdf';
  }

  try {
    input.utf8Decoder.decode();
  } catch {
    return null;
  }

  // Reject spoofed non-text extensions (e.g., plain text renamed to .pdf, .docx, or .png).
  const ext = input.originalName ? extname(input.originalName).toLowerCase() : '';
  if (ext && ext !== '.txt') {
    return null;
  }

  return 'txt';
}

function assertPlainUtf8Chunk(chunk: Buffer, decoder: TextDecoder): void {
  for (const byte of chunk) {
    if (byte === 0x00) {
      throw unsupportedFileTypeError();
    }
    // Disallow ASCII control characters except tab, LF, VT, FF, CR.
    if (
      byte < 0x20 &&
      byte !== 0x09 &&
      byte !== 0x0a &&
      byte !== 0x0b &&
      byte !== 0x0c &&
      byte !== 0x0d
    ) {
      throw unsupportedFileTypeError();
    }
  }

  try {
    decoder.decode(chunk, { stream: true });
  } catch {
    throw unsupportedFileTypeError();
  }
}

function unsupportedFileTypeError(): UnprocessableEntityError {
  return new UnprocessableEntityError('Unsupported file type', 'VALIDATION_ERROR', [
    { field: 'file', code: 'unsupported_file_type' },
  ]);
}
