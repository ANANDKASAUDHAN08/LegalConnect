import { SpreadsheetCellValue, serializeRowsToCsv } from './spreadsheet.utils';

/**
 * High-performance CSV Exporter Utility
 * Features:
 * - UTF-8 BOM (\uFEFF) for Excel & Multi-language character support (India IT Act statutory audit logs)
 * - Safe CSV escaping (handling embedded quotes, commas, newlines, and formula injection)
 * - Blob memory creation with automatic URL object revoking
 */
export class CsvExporter {
  static export(filename: string, headers: string[], rows: SpreadsheetCellValue[][]): void {
    if (!rows || rows.length === 0) {
      throw new Error('No dataset available to export.');
    }

    const csvContent = serializeRowsToCsv(headers, rows);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.setAttribute('href', url);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const sanitizedFilename = filename.endsWith('.csv') ? filename : `${filename}_${dateStamp}.csv`;
    link.setAttribute('download', sanitizedFilename);
    link.style.visibility = 'hidden';

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}