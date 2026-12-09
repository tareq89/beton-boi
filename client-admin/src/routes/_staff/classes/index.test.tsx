import {
  academicYearFactory,
  classFactory,
  classHandlers,
  cleanupTestState,
  renderWithRouter,
  server,
  type Class,
} from '@biddaloy/ui/test';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { routeTree } from '../../../routeTree.gen';

/**
 * [8.11.2]'s list page — real `ListShell`/`DataTable` against the real
 * route tree, same reasoning `academic-years/index.test.tsx`'s own header
 * comment. Every case carries `role` since `/classes` sits under `_staff`.
 */
describe('/classes', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await cleanupTestState();
  });

  it('shows a (?) after the Add header action [44.3.04]', async () => {
    vi.stubEnv('VITE_HANDBOOK_URL', 'https://guide.test');
    server.use(
      classHandlers.vocabularyPopulated,
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 100, totalPages: 0 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 25, totalPages: 0 }),
      ),
    );
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });
    await screen.findByRole('heading', { name: 'Classes' });
    await screen.findAllByRole('button', { name: /^Help:/ });
    expect(document.querySelector('[data-help-id="academics.classes.action.add"]')).not.toBeNull();
  });

  it('lists classes, with grade/sections/students columns', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    const klass = {
      ...classFactory({
        id: 'class-1',
        name: 'Class 6',
        numeric_grade: 6,
        shift: 'Morning',
        version: 'Bangla',
        academic_year: year,
        academic_year_id: year.id,
      }),
      // Server-computed by `ClassService.findAll` (`ClassWithCounts`) —
      // no separate `GET /classes/:id/sections` request needed to render
      // this row, unlike the old per-row `StudentsCountCell`.
      section_count: 1,
      student_count: 5,
    };
    let requestedLimit: string | null = null;
    server.use(
      classHandlers.vocabularyPopulated,
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', ({ request }) => {
        requestedLimit = new URL(request.url).searchParams.get('limit');
        return HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 });
      }),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await screen.findByRole('heading', { name: 'Classes' });
    // Every filter has a visible label (not just an aria-label).
    expect(await screen.findByText('Academic year', { selector: 'label' })).toBeTruthy();
    expect(await screen.findByText('Shift', { selector: 'label' })).toBeTruthy();
    expect(await screen.findByText('Version', { selector: 'label' })).toBeTruthy();
    // `getAllByRole('row')` alone can't distinguish "loaded, one data row"
    // from "still loading" — the loading placeholder is its own `<tr>`,
    // so both states report the same row count (header + one row).
    // Anchoring on the class's own name first avoids that race.
    await screen.findByText('Class 6');
    const row = screen.getAllByRole('row')[1] as HTMLElement;
    expect(within(row).getByText('Class 6')).toBeTruthy();
    // Grade goes through `formatNumber` (tenant numerals; default region is Bangla).
    expect(within(row).getByText(/^(6|৬)$/)).toBeTruthy();
    // Same-named classes are told apart by the shift · version line.
    expect(within(row).getByText('Morning · Bangla')).toBeTruthy();
    // Row actions: view / edit / delete, no underlined text links, no expander.
    expect(within(row).getByRole('link', { name: 'View' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sections for/ })).toBeNull();
    // Default page size is 25.
    expect(requestedLimit).toBe('25'); // Sections column reads `section_count` straight off the list
    // payload — no `sections` relation loaded on this endpoint anymore.
    // [8.14.10]: rendered through `formatNumber`, so it picks up the
    // tenant's region numerals (Bengali by default here) — same fix as
    // `communications/batches/index.tsx`'s recipient counts, not raw
    // ASCII digits regardless of UI language.
    expect(within(row).getByText('1')).toBeTruthy();
    // Students column reads `student_count`, same list payload — no
    // per-row request.
    expect(within(row).getByText('5')).toBeTruthy();
  });

  // [8.14.17]: `_staff.tsx`'s `RequirePermission` now refuses the whole
  // route for a role without `CLASS_MANAGE` — before this ticket the
  // route still rendered for them with the table visible and only the
  // write buttons hidden, a partial view [8.14.17] intentionally
  // replaces with a blanket refusal.
  it('refuses the whole route for a role without CLASS_MANAGE', async () => {
    const klass = classFactory({ id: 'class-1', name: 'Class 6' });
    server.use(
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'TEACHER',
      locale: 'en',
    });

    expect(await screen.findByText("You don't have access to this page.")).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Classes' })).toBeNull();
  });

  it('creating a class shows up in the list once the dialog is submitted', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    let classes: Class[] = [];
    server.use(
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({
          data: classes,
          total: classes.length,
          page: 1,
          limit: 10,
          totalPages: 1,
        }),
      ),
      http.post('/api/v1/classes', async ({ request }) => {
        const body = (await request.json()) as { name: string; academic_year_id: string };
        const created = classFactory({
          id: 'new-class',
          name: body.name,
          academic_year_id: body.academic_year_id,
        });
        classes = [...classes, created];
        return HttpResponse.json(created, { status: 201 });
      }),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add class' }));

    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText(/^Name/), 'Class 9');
    await user.click(dialog.getByRole('combobox', { name: /^Academic year/ }));
    await user.click(await screen.findByRole('option', { name: '2026-2027' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await screen.findByText('Class 9');
  });

  // [33.4.1] D5 — no shift/version select at all with an empty vocabulary.
  it('the class form has no shift/version select with an empty organisation vocabulary', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    server.use(
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 25, totalPages: 1 }),
      ),
    );

    const user = userEvent.setup();
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await user.click(await screen.findByRole('button', { name: 'Add class' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('Shift')).toBeNull();
    expect(dialog.queryByLabelText('Version')).toBeNull();
  });

  it('the class form shows shift/version selects with 2+ entries, and the chosen values reach the payload', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    let postedBody: Record<string, unknown> | undefined;
    server.use(
      classHandlers.vocabularyPopulated,
      // The class form lists the Shift table's rows and sends the chosen id.
      http.get('/api/v1/routines/shifts', () =>
        HttpResponse.json({
          data: [
            { id: 'shift-m', name: 'Morning' },
            { id: 'shift-d', name: 'Day' },
          ],
          total: 2,
          page: 1,
          limit: 100,
          totalPages: 1,
        }),
      ),
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 25, totalPages: 1 }),
      ),
      http.post('/api/v1/classes', async ({ request }) => {
        postedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(classFactory({ id: 'new-class' }), { status: 201 });
      }),
    );

    const user = userEvent.setup();
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await user.click(await screen.findByRole('button', { name: 'Add class' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText(/^Name/), 'Class 9');
    await user.click(dialog.getByRole('combobox', { name: /^Academic year/ }));
    await user.click(await screen.findByRole('option', { name: '2026-2027' }));

    await user.click(dialog.getByRole('combobox', { name: 'Shift' }));
    await user.click(await screen.findByRole('option', { name: 'Morning' }));
    await user.click(dialog.getByRole('combobox', { name: 'Version' }));
    await user.click(await screen.findByRole('option', { name: 'Bangla' }));

    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postedBody).toBeDefined());
    expect(postedBody?.shift_id).toBe('shift-m');
    expect(postedBody).not.toHaveProperty('shift');
    expect(postedBody?.version).toBe('Bangla');
  });

  it('deleting a class blocked by enrolled students shows the translated sentence, never the server text or UUID', async () => {
    const klass = classFactory({ id: 'class-1', name: 'Class 6' });
    server.use(
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
      http.delete('/api/v1/classes/:id', () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message:
              'Cannot delete class "class-1": 5 student(s) are still enrolled in it. Move or unenroll them first.',
            timestamp: new Date().toISOString(),
            path: '/api/v1/classes/class-1',
            requestId: 'req-1',
            details: { code: 'CLASS_IN_USE', students_count: 3 },
          },
          { status: 409 },
        ),
      ),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Delete' }));

    await dialog.findByText(/still has students\./);
    // The server sentence (English, embeds the class id) is never shown.
    expect(dialog.queryByText(/class-1/)).toBeNull();
    expect(dialog.queryByText(/unenroll/)).toBeNull();
    expect(dialog.getByRole('link', { name: 'Move students' })).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('deleting a class blocked by exams and fee structures names them and offers no Move students', async () => {
    const klass = classFactory({ id: 'class-1', name: 'Class 6' });
    server.use(
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
      http.delete('/api/v1/classes/:id', () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message: 'in use',
            timestamp: new Date().toISOString(),
            path: '/api/v1/classes/class-1',
            requestId: 'req-1',
            details: { code: 'CLASS_IN_USE', dependents: { exams: 2, fee_structures: 1 } },
          },
          { status: 409 },
        ),
      ),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Delete' }));

    await dialog.findByText(/used by exams and fee structures/);
    expect(dialog.queryByRole('link', { name: 'Move students' })).toBeNull();
  });

  it('deleting a class that fails with a non-409 error keeps the normal retry path, not the blocked state', async () => {
    const klass = classFactory({ id: 'class-1', name: 'Class 6' });
    server.use(
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
      // 403, not 500 — `useDeleteClass` sets its own `retry: shouldRetryQuery`
      // (`ui/src/hooks/retry.ts`), which retries any *5xx* a couple of
      // times with backoff before settling. A 4xx never retries, so this
      // still settles well within the test's default `waitFor` timeout.
      http.delete('/api/v1/classes/:id', () =>
        HttpResponse.json(
          {
            statusCode: 403,
            message: 'Forbidden',
            timestamp: new Date().toISOString(),
            path: '/api/v1/classes/class-1',
            requestId: 'req-1',
          },
          { status: 403 },
        ),
      ),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Delete' }));

    // Not the "blocked" state — a non-409 failure is not necessarily
    // permanent, so the destructive-Delete button (retry) stays instead of
    // being swapped for "Move students", which may not even apply here.
    await dialog.findByRole('alert');
    expect(dialog.getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(dialog.queryByRole('link', { name: 'Move students' })).toBeNull();
  });

  it('filtering by academic year requests classes scoped to that year', async () => {
    const currentYear = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    const otherYear = academicYearFactory({ id: 'year-2', name: '2025-2026', is_current: false });
    let requestedAcademicYearId: string | null = null;
    server.use(
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({
          data: [currentYear, otherYear],
          total: 2,
          page: 1,
          limit: 100,
          totalPages: 1,
        }),
      ),
      http.get('/api/v1/classes', ({ request }) => {
        requestedAcademicYearId = new URL(request.url).searchParams.get('academic_year_id');
        return HttpResponse.json({ data: [], total: 0, page: 1, limit: 25, totalPages: 1 });
      }),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    // Defaults to the current year on first load.
    await waitFor(() => expect(requestedAcademicYearId).toBe('year-1'));

    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: /^Academic year/ }));
    await user.click(await screen.findByRole('option', { name: '2025-2026' }));

    await waitFor(() => expect(requestedAcademicYearId).toBe('year-2'));
  });

  // [14.13.2]: same migrate-in entry point as `/students` and
  // `/academic-years`, offered where a newcomer with an empty class list is
  // already looking. No other role holds CLASS_MANAGE (this route's own
  // view gate), so there is no reachable role that can view this list
  // while lacking BACKUP_MANAGE — same note as `academic-years/index.test.tsx`.
  it('shows the migrate-a-whole-school link when the list is empty, for ADMIN (BACKUP_MANAGE)', async () => {
    server.use(
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 25, totalPages: 1 }),
      ),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await screen.findByText('No classes yet');
    // The empty state's ghost action replaces the old inline link.
    expect(
      await screen.findByRole('button', { name: 'Use the full workbook template' }),
    ).toBeTruthy();
  });

  it('a failed class save shows the translated message, not the server text', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    const klass = classFactory({ id: 'class-1', name: 'Class 6', academic_year_id: year.id });
    let patched = false;
    server.use(
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
      // 4xx, not 5xx: the mutation retries 5xx with backoff.
      http.patch('/api/v1/classes/:id', () => {
        patched = true;
        return HttpResponse.json(
          {
            statusCode: 403,
            message: 'Raw server sentence',
            timestamp: new Date().toISOString(),
            path: '/api/v1/classes/class-1',
            requestId: 'req-1',
          },
          { status: 403 },
        );
      }),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patched).toBe(true));
    expect(await dialog.findByText('Failed to save class')).toBeTruthy();
    expect(dialog.queryByText('Raw server sentence')).toBeNull();
  });

  it('is axe clean with data loaded', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    const klass = classFactory({ id: 'class-1', name: 'Class 6', academic_year_id: year.id });
    server.use(
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
    );

    const { container } = renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await screen.findByRole('heading', { name: 'Classes' });
    await screen.findByText('Class 6');
    await expect(container).toHaveNoViolations();
  });

  // [33.4.1] D5 — a single-shift school (the default empty-vocabulary
  // handler) sees no shift/version filter chip at all.
  it('shows no shift/version filter chips with an empty organisation vocabulary', async () => {
    const klass = classFactory({ id: 'class-1', name: 'Class 6' });
    server.use(
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [klass], total: 1, page: 1, limit: 25, totalPages: 1 }),
      ),
    );

    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await screen.findByText('Class 6');
    expect(screen.queryByLabelText('Shift')).toBeNull();
    expect(screen.queryByLabelText('Version')).toBeNull();
  });

  it('filters classes by the shift chip once the tenant has 2+ shifts', async () => {
    const morningClass = classFactory({ id: 'class-1', name: 'Class 6 Morning', shift: 'Morning' });
    const dayClass = classFactory({ id: 'class-2', name: 'Class 6 Day', shift: 'Day' });
    server.use(
      classHandlers.vocabularyPopulated,
      http.get('/api/v1/classes', ({ request }) => {
        const shift = new URL(request.url).searchParams.get('shift');
        const data = shift
          ? [morningClass, dayClass].filter((c) => c.shift === shift)
          : [morningClass, dayClass];
        return HttpResponse.json({ data, total: data.length, page: 1, limit: 25, totalPages: 1 });
      }),
    );

    const user = userEvent.setup();
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await screen.findByText('Class 6 Morning');
    await screen.findByText('Class 6 Day');

    const shiftSelect = await screen.findByLabelText('Shift');
    await user.click(shiftSelect);
    await user.click(await screen.findByRole('option', { name: 'Morning' }));

    await waitFor(() => expect(screen.queryByText('Class 6 Day')).toBeNull());
    expect(screen.getByText('Class 6 Morning')).toBeTruthy();
  });

  // A shift filter that matches nothing is not "no classes yet".
  it('shows "no classes match" and no migrate link when a filter yields zero rows', async () => {
    const morningClass = classFactory({ id: 'class-1', name: 'Class 6 Morning', shift: 'Morning' });
    server.use(
      classHandlers.vocabularyPopulated,
      http.get('/api/v1/classes', ({ request }) => {
        const data = new URL(request.url).searchParams.get('shift') ? [] : [morningClass];
        return HttpResponse.json({ data, total: data.length, page: 1, limit: 25, totalPages: 1 });
      }),
    );
    const user = userEvent.setup();
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });
    await screen.findByText('Class 6 Morning');
    await user.click(await screen.findByLabelText('Shift'));
    await user.click(await screen.findByRole('option', { name: 'Day' }));
    await screen.findByText('No classes match these filters');
    expect(screen.queryByText('No classes yet')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use the full workbook template' })).toBeNull();
  });

  // [CodeRabbit, PR #916] A shift genuinely named the same text as the
  // "All shifts"/"no shift" sentinel must stay selectable as itself, not
  // get swallowed into "All"/"unset" — proven behaviourally (not just by
  // asserting the constant's shape) by round-tripping a vocabulary entry
  // whose name is exactly the sentinel's un-spaced text.
  it('a shift literally named "__all__" stays a distinct, selectable filter value', async () => {
    const klass = classFactory({ id: 'class-1', name: 'Class 6', shift: '__all__' });
    server.use(
      http.get('/api/v1/classes/vocabulary', () =>
        HttpResponse.json({ shifts: ['__all__', 'Day'], versions: [], groups: [] }),
      ),
      http.get('/api/v1/classes', ({ request }) => {
        const shift = new URL(request.url).searchParams.get('shift');
        const data = shift === '__all__' || shift === null ? [klass] : [];
        return HttpResponse.json({ data, total: data.length, page: 1, limit: 25, totalPages: 1 });
      }),
    );

    const user = userEvent.setup();
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await screen.findByText('Class 6');
    const shiftSelect = await screen.findByLabelText('Shift');
    await user.click(shiftSelect);
    // Two real options ("__all__", "Day") plus the sentinel-labelled "All
    // shifts" entry — the vocabulary's own "__all__" must appear as its
    // own selectable option, not merge into the built-in one.
    await screen.findByRole('option', { name: '__all__' });
    await user.click(screen.getByRole('option', { name: '__all__' }));

    await waitFor(() => expect(screen.getByText('Class 6')).toBeTruthy());
  });

  it('a shift literally named " __none__" (the form\'s sentinel text) reaches the create payload', async () => {
    const year = academicYearFactory({ id: 'year-1', name: '2026-2027', is_current: true });
    let postedBody: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/v1/classes/vocabulary', () =>
        HttpResponse.json({ shifts: ['__none__', 'Day'], versions: [], groups: [] }),
      ),
      http.get('/api/v1/routines/shifts', () =>
        HttpResponse.json({
          data: [
            { id: 'shift-n', name: '__none__' },
            { id: 'shift-d', name: 'Day' },
          ],
          total: 2,
          page: 1,
          limit: 100,
          totalPages: 1,
        }),
      ),
      http.get('/api/v1/academic-years', () =>
        HttpResponse.json({ data: [year], total: 1, page: 1, limit: 100, totalPages: 1 }),
      ),
      http.get('/api/v1/classes', () =>
        HttpResponse.json({ data: [], total: 0, page: 1, limit: 25, totalPages: 1 }),
      ),
      http.post('/api/v1/classes', async ({ request }) => {
        postedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(classFactory({ id: 'new-class' }), { status: 201 });
      }),
    );

    const user = userEvent.setup();
    renderWithRouter(routeTree, {
      initialEntries: ['/classes'],
      tenantId: 'tenant-1',
      role: 'ADMIN',
      locale: 'en',
    });

    await user.click(await screen.findByRole('button', { name: 'Add class' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText(/^Name/), 'Class 9');
    await user.click(dialog.getByRole('combobox', { name: /^Academic year/ }));
    await user.click(await screen.findByRole('option', { name: '2026-2027' }));

    await user.click(dialog.getByRole('combobox', { name: 'Shift' }));
    // The real vocabulary entry "__none__" is a distinct option from the
    // select's own built-in placeholder ("Select a shift", the sentinel's
    // display label) — this asserts it's clickable and reaches the
    // payload as the literal string, not treated as "no shift chosen".
    await user.click(await screen.findByRole('option', { name: '__none__' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postedBody).toBeDefined());
    expect(postedBody?.shift_id).toBe('shift-n');
  });
});
