import fs from 'fs';

/**
 * Streams top-level JSON objects `{ ... }` from a JSON array file (`[ { ... }, ... ]`)
 * without loading or parsing the entire file in V8 memory at once.
 */
export async function streamJsonArrayObjects<T = Record<string, unknown>>(
  filePath: string,
  onObject: (item: T, index: number) => Promise<void> | void,
  highWaterMark: number = 64 * 1024
): Promise<number> {
  const stream = fs.createReadStream(filePath, { encoding: 'utf-8', highWaterMark });

  let buffer = '';
  let scanPos = 0;
  let objStart = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let count = 0;

  try {
    for await (const rawChunk of stream) {
      const chunk = typeof rawChunk === 'string' ? rawChunk : String(rawChunk);
      buffer += chunk;

      while (scanPos < buffer.length) {
        const ch = buffer[scanPos];

        if (depth === 0) {
          if (ch === '{') {
            objStart = scanPos;
            depth = 1;
            inString = false;
            escaped = false;
          }
          scanPos++;
          continue;
        }

        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
          scanPos++;
          continue;
        }

        if (ch === '"') {
          inString = true;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0 && objStart !== -1) {
            const rawObj = buffer.slice(objStart, scanPos + 1);
            const parsed = JSON.parse(rawObj) as T;
            await onObject(parsed, count);
            count++;

            // Drop already-parsed bytes from memory so V8 heap stays flat across huge files
            buffer = buffer.slice(scanPos + 1);
            scanPos = 0;
            objStart = -1;
            continue;
          }
        }

        scanPos++;
      }

      // Discard leading array brackets/commas/whitespace when outside an object
      if (depth === 0 && buffer.length > 0) {
        buffer = '';
        scanPos = 0;
      }
    }
  } finally {
    stream.destroy();
  }

  return count;
}