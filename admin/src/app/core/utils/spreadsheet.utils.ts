import type { CellObject, Row, SheetData } from 'write-excel-file/browser';

export type SpreadsheetCellValue = string | number | boolean | Date | null | undefined;
export type ParsedSpreadsheetRow = Record<string, string | number | boolean | null>;

const FORMULA_PREFIXES = '=+-@\t\r';

export function sanitizeSpreadsheetText(raw: string): string {
  if (raw.length > 0 && FORMULA_PREFIXES.includes(raw[0])) {
    return `'${raw}`;
  }
  return raw;
}

export function sanitizeSpreadsheetValue(value: SpreadsheetCellValue): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  return sanitizeSpreadsheetText(String(value));
}

function toWriteExcelCell(value: SpreadsheetCellValue, isHeader = false): CellObject {
  const safe = isHeader ? String(value ?? '') : sanitizeSpreadsheetValue(value);
  if (typeof safe === 'number') {
    return {
      value: safe,
      type: Number,
      ...(isHeader ? { fontWeight: 'bold' } : {})
    };
  }
  return {
    value: safe,
    type: String,
    ...(isHeader ? { fontWeight: 'bold' } : {})
  };
}

export async function exportSheetToXlsx(params: {
  fileName: string;
  sheetName: string;
  headers: string[];
  rows: SpreadsheetCellValue[][];
}): Promise<void> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const headerRow: Row = params.headers.map(h => toWriteExcelCell(h, true));
  const dataRows: Row[] = params.rows.map(row => row.map(cell => toWriteExcelCell(cell, false)));
  const sheetData: SheetData = [headerRow, ...dataRows];

  const columns = params.headers.map((header, colIdx) => {
    const maxLen = Math.min(
      52,
      Math.max(
        header.length,
        ...params.rows.map(r => String(r[colIdx] ?? '').length)
      )
    );
    return { width: maxLen + 3 };
  });

  const normalizedFileName = params.fileName.endsWith('.xlsx')
    ? params.fileName
    : `${params.fileName}.xlsx`;

  await writeXlsxFile(sheetData, {
    sheet: params.sheetName.slice(0, 31),
    columns
  }).toFile(normalizedFileName);
}

export function serializeRowsToCsv(
  headers: string[],
  rows: SpreadsheetCellValue[][]
): string {
  const escapeCell = (val: SpreadsheetCellValue): string => {
    if (val === null || val === undefined) return '""';
    let str = String(val).trim();
    str = sanitizeSpreadsheetText(str).replace(/"/g, '""');
    return `"${str}"`;
  };
  const headerLine = headers.map(escapeCell).join(',');
  const rowLines = rows.map(row => row.map(escapeCell).join(','));
  return '\uFEFF' + [headerLine, ...rowLines].join('\r\n');
}

export function serializeObjectsToCsv(
  records: Record<string, SpreadsheetCellValue>[]
): string {
  if (!records || records.length === 0) return '';
  const headers = Object.keys(records[0]);
  const rows = records.map(rec => headers.map(h => rec[h]));
  return serializeRowsToCsv(headers, rows);
}

/**
 * RFC-4180 compliant CSV parser handling quoted commas, escaped quotes (""),
 * embedded newlines inside quotes, and UTF-8 BOM stripping.
 */
export function parseCsvToObjects(rawText: string): ParsedSpreadsheetRow[] {
  const text = rawText.replace(/^\uFEFF/, '');
  const matrix: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell);
      matrix.push(currentRow);
      currentRow = [];
      currentCell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell);
      matrix.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    matrix.push(currentRow);
  }

  const nonEmptyRows = matrix.filter(r => r.some(cell => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) return [];

  const headers = nonEmptyRows[0].map((h, idx) => h.trim() || `col_${idx}`);
  return nonEmptyRows.slice(1).map(row => {
    const obj: ParsedSpreadsheetRow = {};
    headers.forEach((header, idx) => {
      obj[header] = (row[idx] ?? '').trim();
    });
    return obj;
  });
}

export async function parseXlsxFileToObjects(file: File): Promise<ParsedSpreadsheetRow[]> {
  const { readSheet } = await import('read-excel-file/browser');
  const sheetData = await readSheet(file);
  if (!Array.isArray(sheetData) || sheetData.length < 2) return [];

  const headerRow = sheetData[0];
  const headers = headerRow.map((cell, idx) => {
    const label = cell === null || cell === undefined ? '' : String(cell).trim();
    return label || `col_${idx}`;
  });

  return sheetData
    .slice(1)
    .filter(row => row.some(cell => cell !== null && cell !== undefined && String(cell).trim() !== ''))
    .map(row => {
      const obj: ParsedSpreadsheetRow = {};
      headers.forEach((header, idx) => {
        const val = row[idx];
        if (val instanceof Date) {
          obj[header] = Number.isNaN(val.getTime()) ? '' : val.toISOString();
        } else {
          obj[header] = val === undefined ? null : val;
        }
      });
      return obj;
    });
}