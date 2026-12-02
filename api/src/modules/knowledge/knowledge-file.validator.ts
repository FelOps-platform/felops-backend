import { createHash } from 'node:crypto';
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

const FILE_CONTENT_TYPES: Record<KnowledgeFileType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
};

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export function validateAndHashKnowledgeFile(input: {
  buffer: Buffer;
  originalName?: string;
  declaredType?: KnowledgeFileType;
}): ValidatedKnowledgeFile {
  if (input.buffer.length === 0) {
    throw new UnprocessableEntityError('Uploaded file is empty', 'VALIDATION_ERROR', [
      { field: 'file', code: 'empty_file' },
    ]);
  }

  const detectedType = detectFileType(input.buffer, input.originalName);
  if (!detectedType) {
    throw unsupportedFileTypeError();
  }

  if (input.declaredType && input.declaredType !== detectedType) {
    throw unsupportedFileTypeError();
  }

  const contentHash = createHash('sha256').update(input.buffer).digest('hex');
  return {
    fileType: detectedType,
    contentType: FILE_CONTENT_TYPES[detectedType],
    contentHash,
  };
}

function detectFileType(buffer: Buffer, originalName?: string): KnowledgeFileType | null {
  if (buffer.length >= PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    return 'pdf';
  }

  if (
    buffer.length >= ZIP_LOCAL_HEADER.length &&
    buffer.subarray(0, ZIP_LOCAL_HEADER.length).equals(ZIP_LOCAL_HEADER)
  ) {
    if (buffer.includes(DOCX_CONTENT_TYPES_MARKER) && buffer.includes(DOCX_WORD_DIR_MARKER)) {
      return 'docx';
    }
    return null;
  }

  if (isPlainUtf8Text(buffer)) {
    // Reject spoofed non-text extensions (e.g., plain text renamed to .pdf, .docx, or .png).
    const ext = originalName ? extname(originalName).toLowerCase() : '';
    if (ext && ext !== '.txt') {
      return null;
    }
    return 'txt';
  }

  return null;
}

function isPlainUtf8Text(buffer: Buffer): boolean {
  for (const byte of buffer) {
    if (byte === 0x00) {
      return false;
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
      return false;
    }
  }

  try {
    UTF8_DECODER.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function unsupportedFileTypeError(): UnprocessableEntityError {
  return new UnprocessableEntityError('Unsupported file type', 'VALIDATION_ERROR', [
    { field: 'file', code: 'unsupported_file_type' },
  ]);
}
