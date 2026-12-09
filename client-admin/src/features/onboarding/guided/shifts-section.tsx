import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TimeInput,
} from '@biddaloy/ui/components';
import { useCreateShift, useShifts } from '@biddaloy/ui/hooks';
import { useTranslation } from '@biddaloy/ui/i18n';
import { Link } from '@tanstack/react-router';
import * as React from 'react';

interface Draft {
  key: string;
  name: string;
  from: string;
  to: string;
  ticked: boolean;
  custom: boolean;
}

const SUGGESTED: Draft[] = [
  { key: 'morning', name: 'Morning', from: '08:00', to: '13:00', ticked: false, custom: false },
  { key: 'day', name: 'Day', from: '10:00', to: '16:00', ticked: false, custom: false },
];

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

/**
 * Guided setup: the school's shifts, before the curriculum preset. Existing shifts are shown
 * ticked and are never recreated. Reports the shift the preset's classes will join
 * (the only one, or the picked default) and how many shifts exist.
 */
export function ShiftsSection({
  onChange,
}: {
  onChange: (state: { count: number; shiftId?: string }) => void;
}) {
  const { t } = useTranslation('onboardingSetup');
  const shiftsQuery = useShifts();
  const createShift = useCreateShift();
  const existing = React.useMemo(() => shiftsQuery.data?.data ?? [], [shiftsQuery.data]);
  const [drafts, setDrafts] = React.useState<Draft[]>(SUGGESTED);
  const [picked, setPicked] = React.useState<string | undefined>();
  const [failed, setFailed] = React.useState(false);
  const nextKey = React.useRef(0);

  const defaultId = existing.find((s) => s.id === picked)?.id ?? existing[0]?.id;
  React.useEffect(() => {
    onChange(defaultId ? { count: existing.length, shiftId: defaultId } : { count: existing.length });
  }, [existing.length, defaultId, onChange]);

  const names = new Set(existing.map((s) => s.name));
  // Duplicate-name filtering applies to suggested rows only; a custom row stays so the user can finish typing.
  const visible = drafts.filter((d) => d.custom || !names.has(d.name));
  const isDuplicate = (d: Draft) => d.custom && names.has(d.name.trim());
  const valid = (d: Draft) =>
    d.name.trim() !== '' && !isDuplicate(d) && toMinutes(d.to) > toMinutes(d.from);
  const toCreate = visible.filter((d) => d.ticked && valid(d));
  const invalidTicked = visible.some((d) => d.ticked && !valid(d));
  const patch = (key: string, p: Partial<Draft>) =>
    setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...p } : d)));

  async function save() {
    setFailed(false);
    // Rule 25: sequential, never retried. A failure stops the rest and leaves the error on screen.
    let sequence = existing.length;
    for (const d of toCreate) {
      try {
        await createShift.mutateAsync({
          name: d.name.trim(),
          day_starts_at: d.from,
          day_ends_at: d.to,
          sequence: ++sequence,
        });
        setDrafts((all) => all.filter((x) => x.key !== d.key));
      } catch {
        setFailed(true);
        return;
      }
    }
  }

  if (shiftsQuery.isError) {
    return (
      <section className="flex flex-col gap-3" aria-labelledby="guided-shifts-title">
        <h3 id="guided-shifts-title" className="text-h3">
          {t('guided.shifts.title')}
        </h3>
        <p role="alert" className="text-sm text-destructive">
          {t('guided.shifts.loadError')}{' '}
          <Link
            to="/settings"
            search={{ section: 'modulesWords' }}
            className="font-medium underline"
          >
            {t('guided.shifts.loadErrorLink')}
          </Link>
        </p>
        <Button type="button" variant="outline" onClick={() => void shiftsQuery.refetch()}>
          {t('guided.shifts.retry')}
        </Button>
      </section>
    );
  }

  const busy = createShift.isPending;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="guided-shifts-title">
      <h3 id="guided-shifts-title" className="text-h3">
        {t('guided.shifts.title')}
      </h3>
      <p className="text-text-secondary">{t('guided.shifts.hint')}</p>
      <ul className="flex flex-col gap-2">
        {existing.map((s) => (
          <li key={s.id} className="flex items-center gap-2">
            <Checkbox checked disabled aria-label={s.name} />
            <span className="font-medium">{s.name}</span>
            <span className="text-text-secondary">
              {s.day_starts_at.slice(0, 5)} - {s.day_ends_at.slice(0, 5)}
            </span>
          </li>
        ))}
        {visible.map((d) => (
          <li key={d.key} className="flex flex-wrap items-center gap-2">
            <Checkbox
              checked={d.ticked}
              disabled={busy}
              onCheckedChange={(v) => patch(d.key, { ticked: v === true })}
              aria-label={d.name || t('guided.shifts.customName')}
            />
            {d.custom ? (
              <Input
                className="w-40"
                value={d.name}
                maxLength={50}
                aria-label={t('guided.shifts.customName')}
                disabled={busy}
                onChange={(e) => patch(d.key, { name: e.target.value })}
              />
            ) : (
              <span className="font-medium">{d.name}</span>
            )}
            <TimeInput
              aria-label={t('guided.shifts.from', { name: d.name })}
              value={d.from}
              disabled={busy}
              onValueChange={(v) => patch(d.key, { from: v })}
              stepMinutes={15}
            />
            <TimeInput
              aria-label={t('guided.shifts.to', { name: d.name })}
              value={d.to}
              disabled={busy}
              onValueChange={(v) => patch(d.key, { to: v })}
              stepMinutes={15}
            />
          </li>
        ))}
      </ul>
      {invalidTicked && (
        <p role="alert" className="text-sm text-destructive">
          {t('guided.shifts.invalid')}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t('guided.shifts.error')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            setDrafts((all) => [
              ...all,
              {
                key: `custom-${nextKey.current++}`,
                name: '',
                from: '08:00',
                to: '16:00',
                ticked: true,
                custom: true,
              },
            ])
          }
        >
          {t('guided.shifts.add')}
        </Button>
        <Button
          type="button"
          disabled={toCreate.length === 0 || invalidTicked}
          loading={createShift.isPending}
          onClick={() => void save()}
        >
          {t('guided.shifts.save')}
        </Button>
      </div>
      {existing.length > 1 && (
        <div className="flex flex-col gap-1">
          <Label htmlFor="guided-default-shift">{t('guided.shifts.default')}</Label>
          <Select value={defaultId} onValueChange={setPicked}>
            <SelectTrigger id="guided-default-shift" className="w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {existing.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {existing.length === 0 && <p className="text-sm">{t('guided.shifts.required')}</p>}
    </section>
  );
}
