import type { BulkImportErrorDto } from './dto/bulk-import.dto';
import { attachRowData } from './row-data.util';

const error = (row: number): BulkImportErrorDto => ({
  row,
  column: null,
  message: 'x',
  severity: 'error',
});

describe('attachRowData', () => {
  it("copies the problem row's own non-empty cells onto its error", () => {
    const errors = [error(3)];
    attachRowData(errors, [
      { rowNumber: 2, values: { name: 'Fine' } },
      { rowNumber: 3, values: { name: ' Bad Row ', mobile: '', email: 'b@x.com' } },
    ]);
    // Trimmed, and the empty mobile cell is left out.
    expect(errors[0].row_data).toEqual({ name: 'Bad Row', email: 'b@x.com' });
  });

  it('cuts a very long cell', () => {
    const errors = [error(2)];
    attachRowData(errors, [{ rowNumber: 2, values: { name: 'a'.repeat(500) } }]);
    expect(errors[0].row_data?.name).toHaveLength(200);
  });

  it('leaves a whole-file error (row 0) and an unknown row without row_data', () => {
    const errors = [error(0), error(9)];
    attachRowData(errors, [{ rowNumber: 2, values: { name: 'Fine' } }]);
    expect(errors[0].row_data).toBeUndefined();
    expect(errors[1].row_data).toBeUndefined();
  });
});
