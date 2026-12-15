import { writeFileSync } from 'node:fs';
import { DOCUMENT_TEXT_LIMIT } from '@runner-next/core';

const CUT = '\n\n[The text was cut here: it is longer than 512 kB.]';

export function capText(text: string): string {
  return text.length > DOCUMENT_TEXT_LIMIT ? text.slice(0, DOCUMENT_TEXT_LIMIT) + CUT : text;
}

async function readText(bytes: Buffer, pdf: boolean): Promise<string> {
  if (pdf) {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true });
    return text;
  }
  const mammoth = (await import('mammoth')).default;
  return (await mammoth.extractRawText({ buffer: bytes })).value;
}

/**
 * Writes a PDF's or a Word file's text beside it as `<path>.txt`, so an agent that cannot open the file reads the text
 * (plan 49). Null, and a log line, when the file has no text (a scan) or cannot be read.
 */
export async function writeDocumentText(path: string, bytes: Buffer, name: string, log: (line: string) => void): Promise<string | null> {
  let text: string;
  try {
    text = (await readText(bytes, /\.pdf$/i.test(name) || bytes.subarray(0, 5).toString('latin1') === '%PDF-')).trim();
  } catch (e) {
    log(`${name}: no text could be read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  if (!text) {
    log(`${name}: no text could be read (a scan or an empty document)`);
    return null;
  }
  const textPath = `${path}.txt`;
  writeFileSync(textPath, capText(text));
  return textPath;
}
