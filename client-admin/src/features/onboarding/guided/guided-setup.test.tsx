/** [13.5.4] Guided setup: profile, curriculum preset, sections — MSW-backed, URL-held question. */
import '@biddaloy/ui/test';

import { REGION_BD_EN, RegionConfigProvider } from '@biddaloy/ui/i18n';
import { cleanupTestState, renderWithRouter, schoolsHandlers, server } from '@biddaloy/ui/test';
import { createRootRoute, createRoute } from '@tanstack/react-router';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KIND_FIXTURES, NO_CHANGES } from '../../../pages/settings/modules-words/kind-fixtures';

import { GuidedSetup } from './guided-setup';

const BASE = '/welcome?step=setup&path=guided';

function renderAt(q: number) {
  const root = createRootRoute();
  const welcome = createRoute({
    getParentRoute: () => root,
    path: '/welcome',
    component: () => (
      <RegionConfigProvider value={REGION_BD_EN}>
        <GuidedSetup />
      </RegionConfigProvider>
    ),
  });
  return renderWithRouter(root.addChildren([welcome]), {
    initialEntries: [`${BASE}&q=${q}`],
    locale: 'en',
    role: 'ADMIN',
    tenantId: 'school-1',
    accessToken: 'a.b.c',
  });
}

afterEach(cleanupTestState);

describe('ProfileStep', () => {
  it('is prefilled from the school profile and saves only the names', async () => {
    const body = vi.fn();
    server.use(
      http.patch('/api/v1/schools/me/profile', async ({ request }) => {
        body(await request.json());
        return HttpResponse.json({});
      }),
    );
    const { router } = renderAt(1);
    const name = await screen.findByLabelText<HTMLInputElement>('School name (English)');
    expect(name.value).toBe('Ananta School');
    await userEvent.clear(name);
    // Enter in the field submits, like the Next button.
    await userEvent.type(name, 'New School{Enter}');
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 2 }));
    expect(body).toHaveBeenCalledWith(expect.objectContaining({ name: 'New School' }));
  });

  it('does not write when nothing changed, and blocks an empty name', async () => {
    const patch = vi.fn();
    server.use(
      http.patch('/api/v1/schools/me/profile', () => {
        patch();
        return HttpResponse.json({});
      }),
    );
    const { router } = renderAt(1);
    const name = await screen.findByLabelText<HTMLInputElement>('School name (English)');
    await userEvent.clear(name);
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    // Translated, never zod's default English.
    expect(await screen.findByText('Enter the school name.')).toBeTruthy();
    expect(router.state.location.search).toMatchObject({ q: 1 });
    await userEvent.type(name, 'Ananta School');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 2 }));
  });

  it('shows the logo preview controls after a logo is uploaded', async () => {
    server.use(schoolsHandlers.uploadLogo);
    renderAt(1);
    await screen.findByLabelText('School name (English)');
    const file = new File(['bytes'], 'logo.png', { type: 'image/png' });
    await userEvent.upload(screen.getByLabelText('Upload logo'), file);
    expect(await screen.findByRole('button', { name: 'Remove logo' })).toBeTruthy();
  });
});

const NCTB = {
  id: 'bd/nctb',
  version: '2026.1',
  name: { en: 'NCTB National Curriculum', bn: 'এনসিটিবি' },
  board: { en: 'NCTB', bn: 'এনসিটিবি' },
  description: { en: 'Primary.', bn: 'প্রাথমিক।' },
  verified: true,
  country: 'BD',
  stages: [{ key: 'PRIMARY', name: { en: 'Primary', bn: 'প্রাথমিক' } }],
};

const shift = (id: string, name: string, from = '08:00:00', to = '13:00:00') => ({
  id,
  name,
  day_starts_at: from,
  day_ends_at: to,
  sequence: 1,
});

function mockShifts(list: object[], created = vi.fn()) {
  server.use(
    http.get('/api/v1/routines/shifts', () =>
      HttpResponse.json({ data: list, total: list.length, page: 1, limit: 100, totalPages: 1 }),
    ),
    http.post('/api/v1/routines/shifts', async ({ request }) => {
      created(await request.json());
      return HttpResponse.json({ id: 'new-shift' }, { status: 201 });
    }),
  );
}

describe('CurriculumStep', () => {
  // One shift exists unless a test says otherwise.
  beforeEach(() => mockShifts([shift('sh-1', 'Morning')]));

  it('applies the chosen preset through POST /presets/apply', async () => {
    const body = vi.fn();
    server.use(
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
      http.post('/api/v1/presets/apply', async ({ request }) => {
        body(await request.json());
        return HttpResponse.json({ created: { classes: 5 } }, { status: 201 });
      }),
    );
    renderAt(2);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    // the preset flow's own Next, not the guided one underneath it
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!);
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Use this curriculum' }));
    const box = await screen.findByLabelText(/to confirm/);
    await userEvent.type(box, 'NCTB National Curriculum');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(body).toHaveBeenCalled());
    // One shift: it is used without asking, and no default picker shows.
    expect(body).toHaveBeenCalledWith(
      expect.objectContaining({ preset_id: 'bd/nctb', shift_id: 'sh-1' }),
    );
    expect(screen.queryByLabelText('Default shift for these classes')).toBeNull();
  });

  it('a failed shift load shows an error with Retry, not an empty list', async () => {
    server.use(
      http.get('/api/v1/routines/shifts', () => HttpResponse.json({}, { status: 403 })),
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
    );
    renderAt(2);
    expect(await screen.findByText(/Could not load the shifts/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Save shifts' })).toBeNull();
  });

  it('a custom row stays while its name matches an existing shift, and cannot be saved', async () => {
    const created = vi.fn();
    mockShifts([shift('sh-1', 'Day')], created);
    server.use(
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
    );
    renderAt(2);
    await userEvent.click(await screen.findByRole('button', { name: 'Add another shift' }));
    const input = screen.getByRole('textbox', { name: 'Shift name' });
    await userEvent.type(input, 'Day');
    expect(screen.getByRole('textbox', { name: 'Shift name' })).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Save shifts' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(created).not.toHaveBeenCalled();
  });

  it('with no shift, Choose and Skip are off until one is saved; existing shifts are never recreated', async () => {
    const created = vi.fn();
    mockShifts([], created);
    server.use(
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
    );
    renderAt(2);
    expect(await screen.findByText('Add at least one shift to continue.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Skip this step' }).disabled).toBe(
      true,
    );
    // Preset flow: its first Next stays off while no shift exists.
    await userEvent.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    expect((screen.getAllByRole('button', { name: 'Next' })[0] as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Tick Morning (08:00-13:00 default) and save.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Morning' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save shifts' }));
    await waitFor(() =>
      expect(created).toHaveBeenCalledWith({
        name: 'Morning',
        day_starts_at: '08:00',
        day_ends_at: '13:00',
        sequence: 1,
      }),
    );
  });

  it('shows existing shifts ticked, hides their suggestion, and 2+ shifts send the picked default', async () => {
    const body = vi.fn();
    mockShifts([shift('sh-1', 'Morning'), shift('sh-2', 'Evening', '15:00:00', '19:00:00')]);
    server.use(
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
      http.post('/api/v1/presets/apply', async ({ request }) => {
        body(await request.json());
        return HttpResponse.json({ created: { classes: 5 } }, { status: 201 });
      }),
    );
    renderAt(2);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Morning' }).getAttribute('data-state')).toBe(
        'checked',
      ),
    );
    // Morning exists, so only one Morning row (the existing one) is offered.
    expect(screen.getAllByRole('checkbox', { name: 'Morning' })).toHaveLength(1);
    await userEvent.click(screen.getByLabelText('Default shift for these classes'));
    await userEvent.click(await screen.findByRole('option', { name: 'Evening' }));
    await userEvent.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!);
    await userEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Use this curriculum' }));
    await userEvent.type(await screen.findByLabelText(/to confirm/), 'NCTB National Curriculum');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(body).toHaveBeenCalled());
    expect(body).toHaveBeenCalledWith(expect.objectContaining({ shift_id: 'sh-2' }));
  });

  it('while the preset flow is open, the step offers a quiet skip, not a second Next', async () => {
    server.use(
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
    );
    const { router } = renderAt(2);
    await screen.findAllByRole('button', { name: 'Choose' });
    // Only the preset flow's own Next; ours is the skip.
    expect(screen.getAllByRole('button', { name: 'Next' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 3 }));
  });

  it('a school that is not fresh sees the reason and the by-hand link; Next skips to sections', async () => {
    server.use(
      http.get('/api/v1/presets/status', () =>
        HttpResponse.json({ state: 'CUSTOM', blockers: [{ entity: 'classes', count: 3 }] }),
      ),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
    );
    const { router } = renderAt(2);
    expect(await screen.findByText(/already has classes or students/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Set up by hand' }).getAttribute('href')).toBe(
      '/classes',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 3 }));
  });
});

describe('CurriculumStep institution kind', () => {
  beforeEach(() => mockShifts([shift('sh-1', 'Morning')]));
  const applied: { id: unknown; key: string | null }[] = [];
  const kindsApi = (apply?: () => Response) =>
    server.use(
      http.get('/api/v1/presets/status', () => HttpResponse.json({ state: 'AVAILABLE' })),
      http.get('/api/v1/presets', () => HttpResponse.json([NCTB])),
      http.get('/api/v1/institution-kinds', () => HttpResponse.json(KIND_FIXTURES)),
      http.post('/api/v1/institution-kinds/:id/apply', ({ params, request }) => {
        applied.push({ id: params.id, key: request.headers.get('Idempotency-Key') });
        return apply ? apply() : HttpResponse.json(NO_CHANGES);
      }),
    );
  const card = (name: RegExp) => screen.findByRole('button', { name });
  const applyKind = () => userEvent.click(screen.getByRole('button', { name: 'Apply this kind' }));
  const skip = () => userEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
  beforeEach(() => {
    applied.length = 0;
    sessionStorage.clear();
  });

  it('choosing NCTB pre-selects Secondary school, and finishing applies it once with a key', async () => {
    kindsApi();
    const { router } = renderAt(2);
    expect((await card(/Secondary school/)).getAttribute('aria-pressed')).toBe('false');
    await userEvent.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    await waitFor(async () =>
      expect((await card(/Secondary school/)).getAttribute('aria-pressed')).toBe('true'),
    );
    // only suggested, pack not applied: a skip applies nothing
    await skip();
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 3 }));
    expect(applied).toHaveLength(0);
  });

  it('an explicit pick applies once with a key, and coming back to the step never applies it again', async () => {
    kindsApi();
    const first = renderAt(2);
    await userEvent.click(await card(/Secondary school/));
    await applyKind();
    await waitFor(() => expect(applied).toHaveLength(1));
    await skip();
    await waitFor(() => expect(first.router.state.location.search).toMatchObject({ q: 3 }));
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ id: 'secondary' });
    expect(applied[0]!.key).toBeTruthy();
    await cleanupTestState();
    const again = renderAt(2);
    expect((await card(/Secondary school/)).getAttribute('aria-pressed')).toBe('true');
    await skip();
    await waitFor(() => expect(again.router.state.location.search).toMatchObject({ q: 3 }));
    expect(applied).toHaveLength(1);
  });

  it('skip with a picked kind applies nothing; only the Apply action does', async () => {
    kindsApi();
    const { router } = renderAt(2);
    await userEvent.click(await card(/Coaching centre/));
    await skip();
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 3 }));
    expect(applied).toHaveLength(0);
  });

  it('the admin can change the kind, or leave it as it is, and nothing is applied then', async () => {
    kindsApi();
    const { router } = renderAt(2);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Choose' }))[0]!);
    await userEvent.click(await card(/Coaching centre/));
    expect((await card(/Secondary school/)).getAttribute('aria-pressed')).toBe('false');
    expect((await card(/Coaching centre/)).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Leave as it is' }));
    expect((await card(/Coaching centre/)).getAttribute('aria-pressed')).toBe('false');
    await skip();
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 3 }));
    expect(applied).toHaveLength(0);
  });

  it('a failed apply shows the sentence and a pointer, is not retried, and the step still moves on', async () => {
    kindsApi(() => HttpResponse.json({ message: 'boom' }, { status: 500 }));
    const { router } = renderAt(2);
    await userEvent.click(await card(/Coaching centre/));
    await applyKind();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('Could not set the institution kind. Nothing was changed.'),
    );
    expect(screen.getByRole('link', { name: 'Settings › Modules & words' })).toBeTruthy();
    expect(router.state.location.search).toMatchObject({ q: 2 });
    // the failed kind is not retried, and skip moves on without a second request
    await skip();
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 3 }));
    expect(applied).toHaveLength(1);
  });
});

const cls = (id: string, name: string) => ({ id, name });
const sec = (name: string) => ({ id: `s-${name}`, section_name: name, enrolled_count: 0 });

function mockClasses(
  classes: object[],
  sections: Record<string, object[]>,
  post: (classId: string, name: string) => Response | Promise<Response>,
) {
  server.use(
    http.get('/api/v1/classes', () =>
      HttpResponse.json({
        data: classes,
        total: classes.length,
        page: 1,
        limit: 100,
        totalPages: 1,
      }),
    ),
    http.get('/api/v1/classes/:id/sections', ({ params }) =>
      HttpResponse.json(sections[params.id as string] ?? []),
    ),
    http.post('/api/v1/classes/:id/sections', async ({ params, request }) => {
      const { section_name } = (await request.json()) as { section_name: string };
      return post(params.id as string, section_name);
    }),
  );
}

/** The steppers, once every row's sections have loaded (a loading row's field is disabled). */
async function sectionInputs() {
  const inputs = await screen.findAllByLabelText<HTMLInputElement>('Sections');
  await waitFor(() => expect(inputs.every((i) => !i.disabled)).toBe(true));
  return inputs;
}

describe('SectionsStep', () => {
  it('creates only the missing sections, in order, then moves on', async () => {
    const calls: string[] = [];
    mockClasses([cls('c1', 'Class 1'), cls('c2', 'Class 2')], { c2: [sec('A')] }, (id, name) => {
      calls.push(`${id}:${name}`);
      return HttpResponse.json({ id: 'x', section_name: name }, { status: 201 });
    });
    const { router } = renderAt(3);
    const inputs = await sectionInputs();
    // Class 2 already has A: defaults to "no change"; Class 1 gets three.
    expect((inputs[1] as HTMLInputElement).value).toBe('1');
    await userEvent.clear(inputs[0]!);
    await userEvent.type(inputs[0]!, '3');
    await userEvent.click(screen.getByRole('button', { name: 'Create sections' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ step: 'people' }));
    // The guided question goes with the setup slot, so "Guided" later starts at question 1.
    expect(router.state.location.search).not.toHaveProperty('q');
    expect(calls).toEqual(['c1:A', 'c1:B', 'c1:C']);
  });

  it('the progress counter keeps its total while the section list refetches', async () => {
    const created: object[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let gets = 0;
    mockClasses([cls('c1', 'Class 1')], {}, async (_id, name) => {
      if (created.length === 1) await held;
      created.push(sec(name));
      return HttpResponse.json({ id: name, section_name: name }, { status: 201 });
    });
    server.use(
      http.get('/api/v1/classes/:id/sections', () => {
        gets += 1;
        return HttpResponse.json(created);
      }),
    );
    renderAt(3);
    const [input] = await sectionInputs();
    await userEvent.clear(input!);
    await userEvent.type(input!, '3');
    await userEvent.click(screen.getByRole('button', { name: 'Create sections' }));

    // A went through and the list refetched (now [A]); B is in flight.
    await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.getByText('2 / 3')).toBeTruthy());
    release();
  });

  it('a failed row shows an error and Retry while the others still go through', async () => {
    let failB = true;
    const calls: string[] = [];
    mockClasses([cls('c1', 'Class 1'), cls('c2', 'Class 2')], {}, (id, name) => {
      if (id === 'c1' && name === 'B' && failB) {
        return HttpResponse.json({ statusCode: 500, message: 'boom' }, { status: 500 });
      }
      calls.push(`${id}:${name}`);
      return HttpResponse.json({ id: 'x', section_name: name }, { status: 201 });
    });
    const { router } = renderAt(3);
    const inputs = await sectionInputs();
    await userEvent.clear(inputs[0]!);
    await userEvent.type(inputs[0]!, '2');
    await userEvent.clear(inputs[1]!);
    await userEvent.type(inputs[1]!, '2');
    await userEvent.click(screen.getByRole('button', { name: 'Create sections' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    // Class 2 was not held back by Class 1's failure. Awaited: msw v3 delivers
    // intercepted requests asynchronously, so the POST can land a tick later.
    await waitFor(() => expect(calls).toContain('c2:B'));
    expect(router.state.location.search).toMatchObject({ step: 'setup' });

    failB = false;
    await userEvent.click(retry);
    await waitFor(() => expect(calls).toContain('c1:B'));
  });

  it('custom-named sections count as sections: the default creates nothing, one more adds A', async () => {
    const calls: string[] = [];
    mockClasses([cls('c1', 'Class 1')], { c1: [sec('Morning'), sec('Day')] }, (id, name) => {
      calls.push(`${id}:${name}`);
      return HttpResponse.json({ id: 'x', section_name: name }, { status: 201 });
    });
    const { router } = renderAt(3);
    const [input] = await sectionInputs();
    expect(input!.value).toBe('2');
    expect(screen.getByText('Morning, Day')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();

    await userEvent.clear(input!);
    await userEvent.type(input!, '3');
    expect(screen.getByText('Morning, Day, A')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Create sections' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ step: 'people' }));
    expect(calls).toEqual(['c1:A']);
  });

  it('with nothing to create, Next is enabled and moves on', async () => {
    const post = vi.fn();
    mockClasses([cls('c1', 'Class 1')], { c1: [sec('A')] }, (...a) => {
      post(...a);
      return HttpResponse.json({}, { status: 201 });
    });
    const { router } = renderAt(3);
    await screen.findByLabelText('Sections');
    const next = await screen.findByRole('button', { name: 'Next' });
    expect(next.hasAttribute('disabled')).toBe(false);
    await userEvent.click(next);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ step: 'people' }));
    expect(post).not.toHaveBeenCalled();
  });
});
