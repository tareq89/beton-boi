import '@biddaloy/ui/test';

import { REGION_BD_EN, RegionConfigProvider } from '@biddaloy/ui/i18n';
import { cleanupTestState, renderWithRouter, server } from '@biddaloy/ui/test';
import { createRootRoute } from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CurriculumPresetPage } from './CurriculumPresetPage';

const SCHOOL_ID = 'school-1';

const NCTB = {
  id: 'bd/nctb',
  version: '2026.1',
  name: { en: 'NCTB National Curriculum', bn: 'এনসিটিবি জাতীয় কারিকুলাম' },
  board: { en: 'NCTB', bn: 'এনসিটিবি' },
  description: { en: 'Primary to higher secondary.', bn: 'প্রাথমিক থেকে উচ্চ মাধ্যমিক।' },
  verified: true,
  country: 'BD',
  stages: [
    { key: 'PRIMARY', name: { en: 'Primary', bn: 'প্রাথমিক' } },
    { key: 'SECONDARY', name: { en: 'Secondary', bn: 'মাধ্যমিক' } },
  ],
  versions: [
    { key: 'Bangla', name: { en: 'Bangla', bn: 'বাংলা' } },
    { key: 'English', name: { en: 'English', bn: 'ইংরেজি' } },
  ],
};
const QAWMI = {
  ...NCTB,
  id: 'bd/qawmi',
  name: { en: 'Qawmi Madrasa', bn: 'কওমি মাদ্রাসা' },
  verified: false,
  versions: undefined,
};

const PREVIEW = {
  summary: NCTB,
  stages: NCTB.stages,
  versions: NCTB.versions,
  classes: [{ name: 'Class 1', numericGrade: 1, stage: 'PRIMARY' }],
  subjects: [
    { code: 'BAN', nameEn: 'Bangla', nameBn: 'বাংলা' },
    { code: 'ISL', nameEn: 'Islam', nameBn: 'ইসলাম' },
    { code: 'HIN', nameEn: 'Hindu', nameBn: 'হিন্দু' },
    { code: 'BUD', nameEn: 'Buddhist', nameBn: 'বৌদ্ধ' },
    { code: 'CHR', nameEn: 'Christian', nameBn: 'খ্রিস্টান' },
  ],
  classSubjects: [
    { classGrade: 1, subjectCode: 'BAN' },
    ...['ISL', 'HIN', 'BUD', 'CHR'].map((subjectCode) => ({
      classGrade: 1,
      subjectCode,
      choiceGroup: 'Religion',
    })),
  ],
  groups: [],
  gradingScale: { name: 'GPA', bands: [{ from: 80, to: 100, grade: 'A+', gpa: 5, isFail: false }] },
  terms: [],
  examTemplates: [{ name: 'Half-yearly', rowCount: 3 }],
  certificates: ['TESTIMONIAL'],
  counts: { stages: 2, classes: 1, subjects: 5, classSubjects: 5, terms: 0, examTemplates: 1 },
};

function mockApi(status: Record<string, unknown>, presets: object[] = [NCTB, QAWMI]) {
  server.use(
    http.get('/api/v1/presets/status', () => HttpResponse.json(status)),
    http.get('/api/v1/presets', () => HttpResponse.json(presets)),
    http.get('/api/v1/presets/:id', () => HttpResponse.json(PREVIEW)),
  );
}

// Pinned: the default RegionConfig is Bangla, and these assertions read English.
function PinnedPage() {
  return (
    <RegionConfigProvider value={REGION_BD_EN}>
      <CurriculumPresetPage schoolId={SCHOOL_ID} />
    </RegionConfigProvider>
  );
}

function renderPage() {
  const root = createRootRoute({ component: PinnedPage });
  const user = userEvent.setup();
  renderWithRouter(root, { locale: 'en', role: 'ADMIN', tenantId: SCHOOL_ID });
  return user;
}

/** Walks to the confirm dialog for NCTB (versions required). */
async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByLabelText('Bangla'));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByRole('button', { name: 'Use this curriculum' }));
}

describe('CurriculumPresetPage', () => {
  afterEach(async () => {
    await cleanupTestState();
  });

  it('renders a card per preset and flags unverified packs', async () => {
    mockApi({ state: 'AVAILABLE' });
    const root = createRootRoute({ component: PinnedPage });
    const { baseElement } = renderWithRouter(root, {
      locale: 'en',
      role: 'ADMIN',
      tenantId: SCHOOL_ID,
    });
    expect(await screen.findByText('NCTB National Curriculum')).toBeDefined();
    expect(screen.getByText('Qawmi Madrasa')).toBeDefined();
    expect(screen.getAllByText('Not checked — review marks and grading before use')).toHaveLength(
      1,
    );
    await expect(baseElement).toHaveNoViolations();
  });

  it('opens the preview with Enter on a focused card and shows the choice group', async () => {
    mockApi({ state: 'AVAILABLE' });
    const user = renderPage();
    await screen.findByText('NCTB National Curriculum');
    await user.tab(); // first tab stop is the first card
    await user.keyboard('{Enter}');
    expect(await screen.findByText('One of: Islam / Hindu / Buddhist / Christian')).toBeDefined();
  });

  it('returns focus to the card that opened the preview when it is closed with Escape', async () => {
    mockApi({ state: 'AVAILABLE' });
    const user = renderPage();
    await screen.findByText('NCTB National Curriculum');
    await user.tab(); // first tab stop is the first card
    const card = document.activeElement;
    expect(card).not.toBe(document.body);
    await user.keyboard('{Enter}');
    await screen.findByText('One of: Islam / Hindu / Buddhist / Christian');
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByText('One of: Islam / Hindu / Buddhist / Christian')).toBeNull(),
    );
    expect(document.activeElement).toBe(card);
  });

  it('encodes the slash in the preset id when previewing', async () => {
    const seen = vi.fn();
    mockApi({ state: 'AVAILABLE' });
    server.use(
      http.get('/api/v1/presets/:id', ({ request }) => {
        seen(new URL(request.url).pathname);
        return HttpResponse.json(PREVIEW);
      }),
    );
    const user = renderPage();
    await screen.findByText('NCTB National Curriculum');
    await user.click(screen.getByRole('button', { name: 'Preview: NCTB National Curriculum' }));
    await waitFor(() => expect(seen).toHaveBeenCalledWith('/api/v1/presets/bd%2Fnctb'));
  });

  describe('in Bangla', () => {
    async function openConfirmBn() {
      mockApi({ state: 'AVAILABLE' });
      const root = createRootRoute({
        component: () => <CurriculumPresetPage schoolId={SCHOOL_ID} />,
      });
      const user = userEvent.setup();
      renderWithRouter(root, { locale: 'bn', role: 'ADMIN', tenantId: SCHOOL_ID });
      await user.click((await screen.findAllByRole('button', { name: 'বেছে নিন' }))[0]!);
      await user.click(screen.getByRole('button', { name: 'পরবর্তী' }));
      await user.click(screen.getByLabelText('বাংলা'));
      await user.click(screen.getByRole('button', { name: 'পরবর্তী' }));
      await user.click(screen.getByRole('button', { name: 'এই শিক্ষাক্রম ব্যবহার করুন' }));
      return user;
    }

    it('accepts the Bangla pack name to confirm', async () => {
      const user = await openConfirmBn();
      const box = await screen.findByLabelText(/এনসিটিবি জাতীয় কারিকুলাম.*লিখুন/);
      await user.type(box, 'এনসিটিবি জাতীয় কারিকুলাম');
      expect(screen.getByRole('button', { name: 'প্রয়োগ করুন' }).hasAttribute('disabled')).toBe(
        false,
      );
    });

    it('also accepts the English pack name, but not a lower-cased one', async () => {
      const user = await openConfirmBn();
      const box = await screen.findByLabelText(/লিখুন/);
      const apply = screen.getByRole('button', { name: 'প্রয়োগ করুন' });
      await user.type(box, 'nctb national curriculum');
      expect(apply.hasAttribute('disabled')).toBe(true);
      await user.clear(box);
      await user.type(box, 'NCTB National Curriculum');
      expect(apply.hasAttribute('disabled')).toBe(false);
    });
  });

  it('needs at least one version for a pack with versions, and the exact name to apply', async () => {
    mockApi({ state: 'AVAILABLE' });
    const user = renderPage();
    await user.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    // no version chosen yet
    expect(screen.getByText('Choose at least one version.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(true);
    await user.click(screen.getByLabelText('Primary')); // stage on -> off
    await user.click(screen.getByLabelText('Secondary'));
    expect(screen.getByText('Choose at least one stage.')).toBeDefined();
    await user.click(screen.getByLabelText('Primary'));
    await user.click(screen.getByLabelText('Bangla'));
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(false);
  });

  it('keeps Apply disabled until the exact English name is typed, then shows the summary', async () => {
    const body = vi.fn();
    mockApi({ state: 'AVAILABLE' });
    server.use(
      http.post('/api/v1/presets/apply', async ({ request }) => {
        body(await request.json());
        return HttpResponse.json({ created: { classes: 12, subjects: 30 } }, { status: 201 });
      }),
    );
    const user = renderPage();
    await openConfirm(user);
    const box = await screen.findByLabelText(/Type .NCTB National Curriculum. to confirm/);
    expect(document.activeElement).toBe(box);
    const applyButton = screen.getByRole('button', { name: 'Apply' });
    await user.type(box, 'nctb national curriculum');
    expect(applyButton.hasAttribute('disabled')).toBe(true);
    await user.clear(box);
    await user.type(box, 'NCTB National Curriculum');
    expect(applyButton.hasAttribute('disabled')).toBe(false);

    // after success the page re-reads status
    server.use(
      http.get('/api/v1/presets/status', () =>
        HttpResponse.json({
          state: 'APPLIED',
          preset: {
            id: 'bd/nctb',
            version: '2026.1',
            appliedAt: '2026-10-01T00:00:00Z',
            appliedByUserId: 'u1',
          },
        }),
      ),
    );
    await user.click(applyButton);
    expect(await screen.findByTestId('preset-applied')).toBeDefined();
    expect(screen.getByText('Classes')).toBeDefined();
    expect(body).toHaveBeenCalledWith({
      preset_id: 'bd/nctb',
      start_year: new Date().getFullYear(),
      stages: ['PRIMARY', 'SECONDARY'],
      versions: ['Bangla'],
    });
  });

  it('closes the dialog on a 409 and shows the blockers once status turns CUSTOM', async () => {
    mockApi({ state: 'AVAILABLE' });
    server.use(
      http.post('/api/v1/presets/apply', () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message: 'not fresh',
            timestamp: '',
            path: '',
            requestId: 'r',
            details: { code: 'PRESET_NOT_FRESH', blockers: [{ entity: 'classes', count: 3 }] },
          },
          { status: 409 },
        ),
      ),
    );
    const user = renderPage();
    await openConfirm(user);
    await user.type(await screen.findByLabelText(/Type .* to confirm/), 'NCTB National Curriculum');
    server.use(
      http.get('/api/v1/presets/status', () =>
        HttpResponse.json({ state: 'CUSTOM', blockers: [{ entity: 'classes', count: 3 }] }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const blocked = await screen.findByTestId('preset-blocked');
    expect(within(blocked).getByText('Classes')).toBeDefined();
    expect(within(blocked).getByText('3')).toBeDefined();
  });

  it('a 409 PRESET_NEEDS_SHIFT closes the dialog and tells the admin to add a shift', async () => {
    mockApi({ state: 'AVAILABLE' });
    server.use(
      http.post('/api/v1/presets/apply', () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message: 'Add at least one shift before applying a preset',
            timestamp: '',
            path: '',
            requestId: 'r',
            details: { code: 'PRESET_NEEDS_SHIFT' },
          },
          { status: 409 },
        ),
      ),
    );
    const user = renderPage();
    await openConfirm(user);
    await user.type(await screen.findByLabelText(/Type .* to confirm/), 'NCTB National Curriculum');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(/has no shift yet/)).toBeDefined();
    expect(screen.getByRole('link', { name: 'Add a shift first' })).toBeDefined();
  });

  it('CUSTOM shows the status card and blockers, never an apply button', async () => {
    mockApi({ state: 'CUSTOM', blockers: [{ entity: 'students', count: 40 }] });
    renderPage();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'A ready-made curriculum can no longer be added to this school',
      }),
    ).toBeDefined();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('brand-new school');
    expect(within(screen.getByTestId('preset-blocked')).getByText('Students')).toBeDefined();
    expect(screen.queryByRole('button', { name: /apply/i })).toBeNull();
  });

  it('CUSTOM names each blocker in plain words, links the ones with a list, and never shows the server label', async () => {
    mockApi({
      state: 'CUSTOM',
      blockers: [
        { entity: 'academic years', count: 2 },
        { entity: 'subjects', count: 6 },
        { entity: 'exam templates', count: 3 },
      ],
    });
    renderPage();
    const blocked = await screen.findByTestId('preset-blocked');
    expect(within(blocked).getByText('Academic years')).toBeDefined();
    expect(within(blocked).getByText('Subjects')).toBeDefined();
    expect(within(blocked).getByText('Exam structures')).toBeDefined();
    const links = within(blocked).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/academic-years',
      '/exams/templates',
    ]);
    expect(within(blocked).queryByText(/academic years/)).toBeNull();
  });

  it('APPLIED shows the curriculum name and a long date, never an id', async () => {
    mockApi({
      state: 'APPLIED',
      preset: {
        id: 'bd/nctb',
        version: '2026.1',
        appliedAt: '2026-09-09T05:00:00Z',
        appliedByUserId: 'user-uuid-42',
      },
    });
    renderPage();
    const applied = await screen.findByTestId('preset-applied');
    expect(within(applied).getByText('NCTB National Curriculum (version 2026.1)')).toBeDefined();
    expect(within(applied).getByText('Applied on 9th September, 2026')).toBeDefined();
    expect(applied.textContent).not.toContain('user-uuid-42');
    expect(applied.textContent).not.toContain('bd/nctb');
  });

  it('pick step: a selected card is ringed and its select button stays outline', async () => {
    mockApi({ state: 'AVAILABLE' });
    const user = renderPage();
    await user.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    const chosen = screen.getByRole('button', { name: 'Chosen' });
    expect(chosen.getAttribute('aria-pressed')).toBe('true');
    expect(chosen.getAttribute('data-variant')).toBe('outline');
    expect(screen.getByTestId('preset-card-bd/nctb').className).toContain('ring-primary');
  });

  it('flags an unverified curriculum with a "Not verified" badge', async () => {
    mockApi({ state: 'AVAILABLE' });
    renderPage();
    await screen.findByText('Qawmi Madrasa');
    expect(screen.getAllByText('Not verified')).toHaveLength(1);
  });

  it('shows an error panel with retry when status fails', async () => {
    server.use(
      http.get('/api/v1/presets/status', () =>
        HttpResponse.json({ message: 'x' }, { status: 400 }),
      ),
      http.get('/api/v1/presets', () => HttpResponse.json([])),
    );
    renderPage();
    expect(await screen.findByText('Could not load the ready-made curricula.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });
});
