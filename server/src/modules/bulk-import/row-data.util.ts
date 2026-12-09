import type { BulkImportErrorDto } from './dto/bulk-import.dto';

const MAX_CELL_LENGTH = 200;

/**
 * Copies each problem row's own cells onto its errors, so the admin sees what the
 * row said without opening the file again. Only the uploader gets this back (the
 * same file is already staged under their id); empty cells are left out and long
 * ones cut. Row 0 (a whole-file error) has no row to show.
 */
export function attachRowData(
  errors: BulkImportErrorDto[],
  rows: { rowNumber: number; values: object }[],
): void {
  const byRow = new Map(rows.map((r) => [r.rowNumber, r.values as Record<string, unknown>]));
  const cache = new Map<number, Record<string, string>>();
  for (const error of errors) {
    const values = byRow.get(error.row);
    if (!values) continue;
    let data = cache.get(error.row);
    if (!data) {
      data = {};
      for (const [key, raw] of Object.entries(values)) {
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (text) data[key] = text.slice(0, MAX_CELL_LENGTH);
      }
      cache.set(error.row, data);
    }
    error.row_data = data;
  }
}
