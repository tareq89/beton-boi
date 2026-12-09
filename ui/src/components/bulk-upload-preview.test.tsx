import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { type BulkImportError, type PreviewResult } from '../hooks/use-bulk-upload-preview';
import { renderWithProviders } from '../test/render-with-providers';

import { BulkUploadPreview } from './bulk-upload-preview';
import { HelpProvider } from './help-hint';

interface Summary {
  totalRows: number;
}

interface CommitResult {
  processedCount: number;
}

function makeFile(): File {
  return new File(['content'], 'upload.csv', { type: 'text/csv' });
}

function renderSummary(result: PreviewResult<Summary>) {
  return <p>{result.summary.totalRows} rows</p>;
}

function renderDone(result: CommitResult) {
  return <p>done: {result.processedCount}</p>;
}

function baseResult(overrides: Partial<PreviewResult<Summary>> = {}): PreviewResult<Summary> {
  return {
    staging_id: 'staging-1',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    errors: [],
    hard_error_count: 0,
    summary: { totalRows: 5 },
    ...overrides,
  };
}

// DEFAULT_LOCALE is 'bn' (`locale-storage.ts`); every render here forces
// 'en' so assertions can match plain English copy — same idiom as
// `change-password-form.test.tsx`.
async function renderPreview(
  props: Partial<React.ComponentProps<typeof BulkUploadPreview<Summary, CommitResult>>> = {},
) {
  const { canCommit, confirmSlot, onControllerChange, hideConfirm, skipErrors, ...rest } = props;
  const result = renderWithProviders(
    <BulkUploadPreview<Summary, CommitResult>
      validate={rest.validate ?? vi.fn().mockResolvedValue(baseResult())}
      commit={rest.commit ?? vi.fn()}
      renderSummary={rest.renderSummary ?? renderSummary}
      renderDone={rest.renderDone ?? renderDone}
      {...(canCommit ? { canCommit } : {})}
      {...(confirmSlot ? { confirmSlot } : {})}
      {...(onControllerChange ? { onControllerChange } : {})}
      {...(hideConfirm ? { hideConfirm } : {})}
      {...(skipErrors ? { skipErrors } : {})}
      {...(rest.accept ? { accept: rest.accept } : {})}
    />,
    { locale: 'en' },
  );
  await result.localeReady;
  return result;
}

async function selectFile() {
  const user = userEvent.setup();
  const input = await screen.findByLabelText('Choose file');
  await user.upload(input, makeFile());
}

describe('BulkUploadPreview', () => {
  it('helpId draws a (?) right after Confirm', async () => {
    const index = {
      ok: {
        title: { bn: 'আমদানি', en: 'Importing staff' },
        summary: { bn: 's', en: 's' },
        path: 'p',
        anchor: 'task-main',
        knownIssues: 0,
      },
    };
    const { localeReady } = renderWithProviders(
      <HelpProvider index={index} lang="en" baseUrl="https://g.test">
        <BulkUploadPreview<Summary, CommitResult>
          validate={vi.fn().mockResolvedValue(baseResult())}
          commit={vi.fn()}
          renderSummary={renderSummary}
          renderDone={renderDone}
          helpId="ok"
        />
      </HelpProvider>,
      { locale: 'en' },
    );
    await localeReady;
    await selectFile();
    const hint = await screen.findByRole('button', { name: 'Help: Importing staff' });
    expect(hint.previousElementSibling).toBe(screen.getByRole('button', { name: 'Confirm' }));
  });

  it('disables Confirm when hard_error_count > 0, enables it on a clean preview', async () => {
    const errors: BulkImportError[] = [{ row: 1, column: 'x', message: 'bad', severity: 'error' }];
    const validate = vi.fn().mockResolvedValue(baseResult({ errors, hard_error_count: 1 }));
    await renderPreview({ validate });

    await selectFile();
    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    expect(confirmButton.hasAttribute('disabled')).toBe(true);
  });

  it('enables Confirm on a clean preview', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    await renderPreview({ validate });

    await selectFile();
    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    expect(confirmButton.hasAttribute('disabled')).toBe(false);
  });

  it('canCommit returning false disables Confirm even with zero hard errors', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    await renderPreview({ validate, canCommit: () => false });

    await selectFile();
    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    expect(confirmButton.hasAttribute('disabled')).toBe(true);
  });

  it('holds Confirm disabled from the first render whenever a confirmSlot is supplied', async () => {
    // Fail closed: a consumer that supplies a confirmSlot is gating Confirm
    // on something only the slot knows (the restore wizard's typed school
    // name), so Confirm must never be clickable in the window between the
    // preview rendering and the slot's own effect running.
    const validate = vi.fn().mockResolvedValue(baseResult());
    await renderPreview({ validate, confirmSlot: () => null });

    await selectFile();
    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    expect(confirmButton.hasAttribute('disabled')).toBe(true);
    // And it stays held — nothing released it.
    await waitFor(() => expect(confirmButton.hasAttribute('disabled')).toBe(true));
  });

  it('confirmSlot calling setBlocked(true) disables Confirm; false re-enables it', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    let externalSetBlocked: ((blocked: boolean) => void) | undefined;
    await renderPreview({
      validate,
      confirmSlot: ({ setBlocked }) => {
        externalSetBlocked = setBlocked;
        return null;
      },
    });

    await selectFile();
    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    // Held by default because a confirmSlot is present; the slot releases it.
    expect(confirmButton.hasAttribute('disabled')).toBe(true);

    externalSetBlocked?.(false);
    await waitFor(() => expect(confirmButton.hasAttribute('disabled')).toBe(false));

    externalSetBlocked?.(true);
    await waitFor(() => expect(confirmButton.hasAttribute('disabled')).toBe(true));

    externalSetBlocked?.(false);
    await waitFor(() => expect(confirmButton.hasAttribute('disabled')).toBe(false));
  });

  it('a confirmSlot that releases the hold from its own mount effect stays released', async () => {
    // Regression: the "new preview → reset the hold" logic used to run in
    // an effect, and effects run child-before-parent — so a slot releasing
    // itself on mount (e.g. an empty-tenant summary needing no typed
    // confirmation) always got immediately re-blocked by that reset
    // running right after, in the same commit.
    const validate = vi.fn().mockResolvedValue(baseResult());
    function SelfReleasingSlot({ setBlocked }: { setBlocked: (blocked: boolean) => void }) {
      React.useEffect(() => {
        setBlocked(false);
      }, [setBlocked]);
      return null;
    }
    await renderPreview({
      validate,
      confirmSlot: ({ setBlocked }) => <SelfReleasingSlot setBlocked={setBlocked} />,
    });

    await selectFile();
    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    await waitFor(() => expect(confirmButton.hasAttribute('disabled')).toBe(false));
  });

  it('the countdown reaches zero and disables Confirm once expires_at passes', async () => {
    const validate = vi
      .fn()
      .mockResolvedValue(baseResult({ expires_at: new Date(Date.now() + 3000).toISOString() }));
    await renderPreview({ validate });

    await selectFile();
    await screen.findByRole('button', { name: 'Confirm' });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    await vi.advanceTimersByTimeAsync(4000);
    vi.useRealTimers();

    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    await waitFor(() => expect(confirmButton.hasAttribute('disabled')).toBe(true));
    expect(await screen.findByText('This check has expired')).toBeTruthy();
  });

  it('an expired commit (410) renders the re-upload copy', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    const commit = vi.fn().mockRejectedValue({ response: { status: 410 } });
    await renderPreview({ validate, commit });

    await selectFile();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'This check expired — upload the file again',
    );
  });

  it('a failed commit is announced once: the alert holds the sentence, the live region is empty', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    const commit = vi.fn().mockRejectedValue({ response: { status: 410 } });
    const { container } = await renderPreview({ validate, commit });

    await selectFile();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    await screen.findByRole('alert');
    expect(screen.getAllByText('This check expired — upload the file again')).toHaveLength(1);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe('');
  });

  it('carries the progress/status text in an aria-live region', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    const { container } = await renderPreview({ validate });

    const liveRegion = container.querySelector('[aria-live="polite"]');
    expect(liveRegion).toBeTruthy();

    await selectFile();
    await screen.findByRole('button', { name: 'Confirm' });
    expect(liveRegion?.textContent).toBe('');
  });

  it('renders the error table with a tab column only when some error has tab, and shows CSV export', async () => {
    const errors: BulkImportError[] = [
      { row: 1, column: 'x', message: 'bad', severity: 'error', tab: 'Sheet1' },
    ];
    const validate = vi.fn().mockResolvedValue(baseResult({ errors, hard_error_count: 1 }));
    await renderPreview({ validate });

    await selectFile();
    await screen.findByText('Rows with problems');
    expect(screen.getByText('Sheet1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download problem rows (CSV)' })).toBeTruthy();
  });

  it("shows each problem row's own cells beside the problem, and in the CSV header", async () => {
    const errors: BulkImportError[] = [
      {
        row: 3,
        column: 'mobile',
        message: 'bad',
        severity: 'error',
        row_data: { name: 'Karim', email: 'k@example.com' },
      },
    ];
    const validate = vi.fn().mockResolvedValue(baseResult({ errors, hard_error_count: 1 }));
    await renderPreview({ validate });

    await selectFile();
    await screen.findByText('Rows with problems');
    expect(screen.getByText('Row contents')).toBeTruthy();
    expect(screen.getByText('name: Karim · email: k@example.com')).toBeTruthy();
  });

  it('omits the row contents column when the server sent none', async () => {
    const errors: BulkImportError[] = [{ row: 1, column: 'x', message: 'bad', severity: 'error' }];
    const validate = vi.fn().mockResolvedValue(baseResult({ errors, hard_error_count: 1 }));
    await renderPreview({ validate });

    await selectFile();
    await screen.findByText('Rows with problems');
    expect(screen.queryByText('Row contents')).toBeNull();
  });

  describe('skipErrors', () => {
    const errors: BulkImportError[] = [{ row: 3, column: 'x', message: 'bad', severity: 'error' }];
    const withProblems = () =>
      vi.fn().mockResolvedValue(baseResult({ errors, hard_error_count: 1 }));

    it('keeps Confirm off while problem rows are not skipped, then lets it through once ticked', async () => {
      function Host({ rows }: { rows: number }) {
        const [checked, setChecked] = React.useState(false);
        return (
          <BulkUploadPreview<Summary, CommitResult>
            validate={withProblems()}
            commit={vi.fn()}
            renderSummary={renderSummary}
            renderDone={renderDone}
            skipErrors={{ checked, onCheckedChange: setChecked, importableRows: () => rows }}
          />
        );
      }
      const { localeReady } = renderWithProviders(<Host rows={4} />, { locale: 'en' });
      await localeReady;
      await selectFile();

      const confirm = await screen.findByRole('button', { name: 'Confirm' });
      expect(confirm.hasAttribute('disabled')).toBe(true);
      await userEvent.setup().click(
        // The numbers follow the region's numerals, so only the words are matched.
        screen.getByRole('checkbox', { name: /good rows and leave out the .* problem rows/ }),
      );
      expect(screen.getByRole('button', { name: 'Confirm' }).hasAttribute('disabled')).toBe(false);
    });

    it('stays blocked when every row has a problem, even if ticked', async () => {
      await renderPreview({
        validate: withProblems(),
        skipErrors: { checked: true, onCheckedChange: vi.fn(), importableRows: () => 0 },
      });
      await selectFile();

      expect(await screen.findByText(/nothing to import yet/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Confirm' }).hasAttribute('disabled')).toBe(true);
    });

    it('offers no checkbox when there are no problem rows', async () => {
      await renderPreview({
        skipErrors: { checked: false, onCheckedChange: vi.fn(), importableRows: () => 5 },
      });
      await selectFile();

      await screen.findByRole('button', { name: 'Confirm' });
      expect(screen.queryByRole('checkbox')).toBeNull();
    });
  });

  it('omits the tab column when no error carries a tab', async () => {
    const errors: BulkImportError[] = [{ row: 1, column: 'x', message: 'bad', severity: 'error' }];
    const validate = vi.fn().mockResolvedValue(baseResult({ errors, hard_error_count: 1 }));
    await renderPreview({ validate });

    await selectFile();
    await screen.findByText('Rows with problems');
    expect(screen.queryByText('Sheet')).toBeNull();
  });

  it('rejects a file whose extension is not in `accept`, without uploading', async () => {
    // Fires `change` directly rather than going through `user.upload`:
    // jsdom enforces `accept` strictly, but a real OS dialog lets the user
    // switch to "All Files" and pick anything, which is the case guarded
    // against here — a .pdf would otherwise cost a full upload and one of
    // the endpoint's throttle slots before the server answered.
    const validate = vi.fn();
    await renderPreview({ accept: '.csv,.xlsx', validate });

    const input = await screen.findByLabelText('Choose file');
    const pdf = new File(['x'], 'notes.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { value: [pdf], configurable: true });
    fireEvent.change(input);

    expect(await screen.findByText(/file type isn't supported/i)).toBeTruthy();
    expect(validate).not.toHaveBeenCalled();
  });

  it('accepts a file matching `accept` and validates it', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    await renderPreview({ accept: '.csv,.xlsx', validate });
    await selectFile();

    await waitFor(() => expect(validate).toHaveBeenCalledTimes(1));
  });

  it('renderCommitting replaces the confirm controls while committing, and receives the result', async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    let commitResolve: (() => void) | undefined;
    const commit = vi.fn(
      () =>
        new Promise<CommitResult>((resolve) => {
          commitResolve = () => resolve({ processedCount: 5 });
        }),
    );
    const renderCommitting = vi.fn((result: PreviewResult<Summary>) => (
      <p>Starting… {result.summary.totalRows} rows</p>
    ));

    const result = renderWithProviders(
      <BulkUploadPreview<Summary, CommitResult>
        validate={validate}
        commit={commit}
        renderSummary={renderSummary}
        renderDone={renderDone}
        renderCommitting={renderCommitting}
      />,
      { locale: 'en' },
    );
    await result.localeReady;

    await selectFile();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('Starting… 5 rows')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload another' })).toBeNull();

    commitResolve?.();
    await screen.findByText('done: 5');
  });

  it("omitting renderCommitting preserves today's default committing state (busy Confirm button)", async () => {
    const validate = vi.fn().mockResolvedValue(baseResult());
    const commit = vi.fn(() => new Promise<CommitResult>(() => {}));
    await renderPreview({ validate, commit });

    await selectFile();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('button', { name: 'Confirming…' })).toBeTruthy();
  });

  describe('host-owned Confirm', () => {
    it('reports the controller through idle, uploading and preview, and confirm() commits', async () => {
      const onControllerChange = vi.fn();
      const validate = vi.fn().mockResolvedValue(baseResult());
      const commit = vi.fn().mockResolvedValue({ processedCount: 5 });
      await renderPreview({ validate, commit, onControllerChange });

      expect(onControllerChange.mock.calls[0]?.[0]).toMatchObject({ status: 'idle' });
      await selectFile();
      await screen.findByText('5 rows');

      // Confirm is disabled until the expiry countdown's first tick lands.
      await waitFor(() =>
        expect(onControllerChange.mock.calls.at(-1)?.[0]).toMatchObject({
          status: 'preview',
          confirmDisabled: false,
        }),
      );
      const statuses = [...new Set(onControllerChange.mock.calls.map(([c]) => c.status))];
      expect(statuses).toEqual(['idle', 'uploading', 'preview']);
      const last = onControllerChange.mock.calls.at(-1)?.[0];

      await React.act(() => Promise.resolve(last.confirm()));
      await waitFor(() => expect(commit).toHaveBeenCalledWith('staging-1'));
      await screen.findByText('done: 5');
    });

    describe('confirm() is a no-op while Confirm is disabled', () => {
      async function lastController(onControllerChange: ReturnType<typeof vi.fn>) {
        await selectFile();
        await screen.findByText('5 rows');
        return () => onControllerChange.mock.calls.at(-1)?.[0];
      }

      it('hard errors', async () => {
        const onControllerChange = vi.fn();
        const commit = vi.fn();
        const validate = vi.fn().mockResolvedValue(baseResult({ hard_error_count: 1 }));
        await renderPreview({ validate, commit, onControllerChange });
        const get = await lastController(onControllerChange);
        expect(get().confirmDisabled).toBe(true);
        await React.act(() => Promise.resolve(get().confirm()));
        expect(commit).not.toHaveBeenCalled();
      });

      it('a held confirmSlot', async () => {
        const onControllerChange = vi.fn();
        const commit = vi.fn();
        await renderPreview({
          commit,
          onControllerChange,
          // Held by default whenever a slot is present.
          confirmSlot: () => null,
        });
        const get = await lastController(onControllerChange);
        expect(get().confirmDisabled).toBe(true);
        await React.act(() => Promise.resolve(get().confirm()));
        expect(commit).not.toHaveBeenCalled();
      });

      it('an expired preview', async () => {
        const onControllerChange = vi.fn();
        const commit = vi.fn();
        const validate = vi
          .fn()
          .mockResolvedValue(baseResult({ expires_at: new Date(Date.now() + 3000).toISOString() }));
        await renderPreview({ validate, commit, onControllerChange });
        const get = await lastController(onControllerChange);
        vi.useFakeTimers({ shouldAdvanceTime: true });
        await vi.advanceTimersByTimeAsync(4000);
        vi.useRealTimers();
        await waitFor(() => expect(get().confirmDisabled).toBe(true));
        await React.act(() => Promise.resolve(get().confirm()));
        expect(commit).not.toHaveBeenCalled();
      });
    });

    it('does not report again on a re-render with unchanged state', async () => {
      const onControllerChange = vi.fn();
      const { rerender } = await renderPreview({ onControllerChange });
      const calls = onControllerChange.mock.calls.length;
      rerender(
        <BulkUploadPreview<Summary, CommitResult>
          validate={vi.fn()}
          commit={vi.fn()}
          renderSummary={renderSummary}
          renderDone={renderDone}
          onControllerChange={onControllerChange}
        />,
      );
      expect(onControllerChange.mock.calls.length).toBe(calls);
    });

    it('hideConfirm drops the Confirm button and Card, shows the file row, and upload-another resets', async () => {
      const user = userEvent.setup();
      const onControllerChange = vi.fn();
      const { container } = await renderPreview({ hideConfirm: true, onControllerChange });

      await selectFile();
      await screen.findByText('5 rows');
      expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
      expect(container.querySelector('[data-slot="card"]')).toBeNull();
      expect(screen.getByText('upload.csv')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: 'Upload another' }));
      await screen.findByLabelText('Choose file');
      expect(onControllerChange.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'idle' });
    });
  });
});
