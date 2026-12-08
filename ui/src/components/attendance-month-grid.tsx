/**
 * [9.9] The one shared month-grid — today only the guardian portal's
 * per-child attendance view (`client-admin/src/routes/portal/attendance.tsx`)
 * calls it, but it is deliberately domain-general (a plain `AttendanceDayCell`
 * per day, not a `StudentAttendanceDay` API shape) so a future staff-facing
 * calendar can reuse it without a rewrite.
 *
 * Six visual states, each an icon *and* a word — never colour alone, same
 * rule `attendance-status-control.tsx` follows and the same tone tokens
 * (`status-badge.tsx`'s `status-*` pairs) so a PRESENT day here and a
 * PRESENT pill on the marking screen read as the same fact:
 *
 *   Present        — `status === 'PRESENT'`
 *   Late           — `status === 'LATE'` (label includes minutes when known)
 *   Absent         — `status === 'ABSENT'`
 *   Leave          — `status === 'LEAVE'`
 *   Not school day — `isWorkingDay === false` (holiday name in a tooltip)
 *   Not marked     — a working day with `status === null`
 *
 * A real `<table>`, not a CSS grid of `<div>`s — this is genuinely tabular
 * data (one row per week, one column per weekday) and a screen reader
 * should be able to say "row 2, column Wednesday" the way it does for any
 * other table, which only a real `<table>`/`<th scope="col">` structure
 * gives for free.
 *
 * `days` is trusted to be short or missing entries without crashing: any
 * day of the month absent from the array renders as "Not marked" rather
 * than a blank cell or a thrown error — the API always sends one entry per
 * calendar day, but a component this reusable shouldn't assume its caller
 * always will.
 *
 * `firstDayOfWeek` rotates BOTH the weekday header row AND the leading-blank
 * calculation. Getting only one of the two would silently misalign the grid
 * for half the year — `attendance-month-grid.test.tsx` asserts both against
 * a real February.
 */
import { AttendanceStatus } from '@biddaloy/shared';
import { Ban, Calendar, Check, Clock, Hourglass, Minus, X, type LucideIcon } from 'lucide-react';

import { useRegionConfig, useTranslation } from '../i18n';
import { cn } from '../primitives/lib/utils';
import { formatDate, formatMonth, parseServerDate, renderDigits, toIsoDate } from '../utils';

import { MonthHeader } from './month-header';
import { Skeleton } from './skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip';

/** One calendar day this grid renders — deliberately not the API's
 * `StudentAttendanceDay` shape (snake_case, server field names); the
 * caller maps its query response into this before handing it down, which
 * is what keeps this component reusable by a future non-attendance-API
 * caller too. */
export interface AttendanceDayCell {
  /** `YYYY-MM-DD`. */
  date: string;
  /** `null` = not marked. */
  status: AttendanceStatus | null;
  isWorkingDay: boolean;
  holidayName?: string | null;
  minutesLate?: number | null;
  remarks?: string | null;
}

export interface AttendanceMonthGridProps {
  /** `YYYY-MM`. */
  month: string;
  days: readonly AttendanceDayCell[];
  /** 0 (Sunday) – 6 (Saturday). Defaults to 0 — `RegionDateSettings`'s own
   * default (`region-config.ts`). */
  firstDayOfWeek?: number;
  isLoading?: boolean;
  onSelectDay?: (day: AttendanceDayCell) => void;
  /** `YYYY-MM-DD`; default = today. */
  today?: string;
  /** `YYYY-MM-DD`. */
  selectedDate?: string;
  /** When set, the grid renders a `MonthHeader` (prev / next / Today). */
  onMonthChange?: (month: string) => void;
  className?: string;
}

type CellState =
  'present' | 'late' | 'absent' | 'leave' | 'notSchoolDay' | 'notMarked' | 'upcoming';

const STATE_ICON: Record<CellState, LucideIcon> = {
  present: Check,
  late: Clock,
  absent: X,
  leave: Calendar,
  notSchoolDay: Ban,
  notMarked: Minus,
  upcoming: Hourglass,
};

/** Same four tones `attendance-status-control.tsx`'s `STATUS_TONE_CLASSES`
 * uses, plus the two states that control doesn't have (a mark is either
 * one of the four statuses or unset — this grid also has "not a school
 * day" and, unlike that control, renders "not marked" as a first-class
 * visible state rather than an empty pill). */
const STATE_TONE_CLASSES: Record<CellState, string> = {
  present: 'text-status-paid-fg bg-status-paid-bg',
  absent: 'text-status-overdue-fg bg-status-overdue-bg',
  late: 'text-status-due-fg bg-status-due-bg',
  leave: 'text-status-partial-fg bg-status-partial-bg',
  notSchoolDay: 'text-muted-foreground bg-muted',
  notMarked: 'text-muted-foreground bg-transparent border border-dashed border-border-subtle',
  upcoming: 'text-muted-foreground bg-transparent',
};

function stateOf(day: AttendanceDayCell, today: string): CellState {
  if (!day.isWorkingDay) return 'notSchoolDay';
  switch (day.status) {
    case AttendanceStatus.PRESENT:
      return 'present';
    case AttendanceStatus.LATE:
      return 'late';
    case AttendanceStatus.ABSENT:
      return 'absent';
    case AttendanceStatus.LEAVE:
      return 'leave';
    default:
      // ISO dates compare lexically. An unmarked day still ahead of "today"
      // is not a missed mark.
      return day.date > today ? 'upcoming' : 'notMarked';
  }
}

/** Literal per-state lookup, not `t(\`attendanceGrid.status.${state}\`)` —
 * a computed key is invisible to `check-i18n-keys.mjs` (same reasoning
 * `portal/fees.tsx`'s `useMonthNames` documents). */
function stateLabel(t: ReturnType<typeof useTranslation>['t'], state: CellState) {
  switch (state) {
    case 'present':
      return t('attendanceGrid.status.present');
    case 'late':
      return t('attendanceGrid.status.late');
    case 'absent':
      return t('attendanceGrid.status.absent');
    case 'leave':
      return t('attendanceGrid.status.leave');
    case 'notSchoolDay':
      return t('attendanceGrid.status.notSchoolDay');
    case 'notMarked':
      return t('attendanceGrid.status.notMarked');
    case 'upcoming':
      return t('attendanceGrid.status.upcoming');
  }
}

const WEEKDAY_KEYS = [
  'attendanceGrid.weekdays.0',
  'attendanceGrid.weekdays.1',
  'attendanceGrid.weekdays.2',
  'attendanceGrid.weekdays.3',
  'attendanceGrid.weekdays.4',
  'attendanceGrid.weekdays.5',
  'attendanceGrid.weekdays.6',
] as const;

interface GridDay {
  date: string;
  dayOfMonth: number;
  cell: AttendanceDayCell;
}

/** `Date.UTC` arithmetic throughout — never a local-timezone `Date` — same
 * rule `resolveDateRange` (`attendance-summary.dto.ts`) follows server-side,
 * so a browser in a non-Dhaka timezone still computes the same grid. */
function buildGridDays(month: string, days: readonly AttendanceDayCell[]): GridDay[] {
  const [yearStr, monthStr] = month.split('-');
  const year = Number(yearStr);
  const monthNum = Number(monthStr);
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const byDate = new Map(days.map((day) => [day.date, day]));

  const result: GridDay[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${yearStr}-${monthStr}-${String(d).padStart(2, '0')}`;
    const cell = byDate.get(date) ?? {
      date,
      status: null,
      isWorkingDay: true,
      holidayName: null,
      minutesLate: null,
      remarks: null,
    };
    result.push({ date, dayOfMonth: d, cell });
  }
  return result;
}

function shiftMonth(month: string, delta: number): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

function firstWeekdayOfMonth(month: string): number {
  const [yearStr, monthStr] = month.split('-');
  return new Date(Date.UTC(Number(yearStr), Number(monthStr) - 1, 1)).getUTCDay();
}

export function AttendanceMonthGrid({
  month,
  days,
  firstDayOfWeek = 0,
  isLoading = false,
  onSelectDay,
  today: todayProp,
  selectedDate,
  onMonthChange,
  className,
}: AttendanceMonthGridProps) {
  const { t } = useTranslation('portal');
  const config = useRegionConfig();

  const today = todayProp ?? toIsoDate(new Date());
  const caption = formatMonth(month, config);

  const weekdayLabels = Array.from({ length: 7 }, (_, i) =>
    t(WEEKDAY_KEYS[(firstDayOfWeek + i) % 7] ?? WEEKDAY_KEYS[0]),
  );

  if (isLoading) {
    return (
      <div className={cn('flex flex-col gap-3', className)}>
        {/* `table-fixed` forces all 7 columns to share the table's own
         * `w-full` width equally, regardless of content — without it, a
         * fixed-size day cell keeps its intrinsic width and the table (and
         * the whole page) overflows a 320px viewport instead of shrinking
         * the cells (WCAG 1.4.10 reflow, [9.9 fix]). */}
        <table className="w-full table-fixed border-collapse" aria-hidden="true">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {weekdayLabels.map((label, i) => (
                <th key={i} scope="col" className="p-1 text-center text-xs text-muted-foreground">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 6 }, (_, row) => (
              <tr key={row}>
                {Array.from({ length: 7 }, (_, col) => (
                  <td key={col} className="p-1">
                    <Skeleton className="mx-auto aspect-square w-full max-w-10 rounded-md" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <span className="sr-only" aria-live="polite">
          {t('attendanceGrid.loading')}
        </span>
      </div>
    );
  }

  const gridDays = buildGridDays(month, days);
  const leadingBlanks = (((firstWeekdayOfMonth(month) - firstDayOfWeek) % 7) + 7) % 7;

  const cells: (GridDay | null)[] = [
    ...Array.from({ length: leadingBlanks }, () => null),
    ...gridDays,
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const rows: (GridDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));

  const header = onMonthChange && (
    <div className="p-3 md:px-4">
      <MonthHeader
        label={caption}
        onPrevious={() => onMonthChange(shiftMonth(month, -1))}
        onNext={() => onMonthChange(shiftMonth(month, 1))}
        onToday={() => {
          onMonthChange(today.slice(0, 7));
          const todayCell = gridDays.find((d) => d.date === today);
          if (todayCell) onSelectDay?.(todayCell.cell);
        }}
      />
    </div>
  );

  return (
    <TooltipProvider>
      <div
        className={cn(
          'overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-e1',
          className,
        )}
      >
        {header}
        {/* `table-fixed` — see the loading table's comment above; same
         * reflow constraint applies here. */}
        <table className="w-full table-fixed border-collapse">
          <caption className={onMonthChange ? 'sr-only' : 'p-3 text-start text-h3 md:px-4'}>
            {caption}
          </caption>
          <thead>
            <tr className="bg-muted text-label text-text-secondary">
              {weekdayLabels.map((label, i) => (
                <th key={i} scope="col" className="h-8 text-center font-normal">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((gridDay, colIndex) => {
                  if (gridDay === null) {
                    return (
                      <td
                        key={colIndex}
                        aria-hidden="true"
                        className="border-s border-t border-border-subtle bg-bg p-1 first:border-s-0"
                      />
                    );
                  }

                  const state = stateOf(gridDay.cell, today);
                  const Icon = STATE_ICON[state];
                  const toneClasses = STATE_TONE_CLASSES[state];
                  const label = stateLabel(t, state);
                  const lateLabel =
                    state === 'late' && gridDay.cell.minutesLate != null
                      ? t('attendanceGrid.lateWithMinutes', { minutes: gridDay.cell.minutesLate })
                      : label;
                  const accessibleDate = formatDate(parseServerDate(gridDay.date), config);
                  const isToday = gridDay.date === today;
                  const isSelected = gridDay.date === selectedDate;
                  const dayNumber = renderDigits(String(gridDay.dayOfMonth), config.numerals);
                  // Starts with the visible day number (WCAG 2.5.3, label in name).
                  const accessibleLabel = [
                    dayNumber,
                    accessibleDate,
                    lateLabel,
                    ...(isSelected ? [t('attendanceGrid.selected')] : []),
                  ].join(' — ');

                  const content = (
                    <div className="mx-auto flex min-h-14 w-full flex-col items-center gap-1 py-1">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'flex size-7 items-center justify-center rounded-full text-label',
                          isToday && 'font-semibold text-primary ring-2 ring-primary ring-inset',
                          isSelected && 'bg-primary font-semibold text-primary-foreground ring-0',
                        )}
                      >
                        {dayNumber}
                      </span>
                      {state !== 'notMarked' && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'flex size-5 items-center justify-center rounded-full',
                            toneClasses,
                          )}
                        >
                          <Icon className="size-3.5" />
                        </span>
                      )}
                      <span className="sr-only">{lateLabel}</span>
                    </div>
                  );

                  // [8.13.8 fix] 7 columns inside the portal's existing
                  // `main`/`Card` padding leaves ~32-35px per day at the
                  // 360px comfortable-density viewport — not enough to make
                  // the cell itself 44px without redesigning the page
                  // chrome. `after:-inset-2` is this repo's own established
                  // hit-area-extension pattern (see `target-size.spec.ts`'s
                  // `pseudoGrowth` comment): the visual cell stays small,
                  // the invisible pseudo-element grows the actual tappable
                  // area to comfortably clear 44x44.
                  const wrapped =
                    state === 'notSchoolDay' && gridDay.cell.holidayName ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          {onSelectDay ? (
                            <button
                              type="button"
                              aria-label={`${accessibleLabel} — ${gridDay.cell.holidayName}`}
                              onClick={() => onSelectDay(gridDay.cell)}
                              className="relative w-full rounded-md after:absolute after:-inset-2 after:content-['']"
                            >
                              {content}
                            </button>
                          ) : (
                            <div
                              aria-label={`${accessibleLabel} — ${gridDay.cell.holidayName}`}
                              className="w-full"
                            >
                              {content}
                            </div>
                          )}
                        </TooltipTrigger>
                        <TooltipContent>{gridDay.cell.holidayName}</TooltipContent>
                      </Tooltip>
                    ) : onSelectDay ? (
                      <button
                        type="button"
                        aria-label={accessibleLabel}
                        onClick={() => onSelectDay(gridDay.cell)}
                        className="relative w-full rounded-md after:absolute after:-inset-2 after:content-['']"
                      >
                        {content}
                      </button>
                    ) : (
                      <div aria-label={accessibleLabel} className="w-full">
                        {content}
                      </div>
                    );

                  return (
                    <td
                      key={colIndex}
                      aria-current={isToday ? 'date' : undefined}
                      data-selected={isSelected || undefined}
                      className={cn(
                        'border-s border-t border-border-subtle p-1 text-center first:border-s-0',
                        isSelected
                          ? 'bg-secondary'
                          : state === 'notSchoolDay'
                            ? 'bg-muted'
                            : 'bg-surface',
                      )}
                    >
                      {wrapped}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <Legend t={t} />
      </div>
    </TooltipProvider>
  );
}

const LEGEND_STATES: CellState[] = [
  'present',
  'late',
  'absent',
  'leave',
  'notSchoolDay',
  'notMarked',
  'upcoming',
];

function Legend({ t }: { t: ReturnType<typeof useTranslation>['t'] }) {
  return (
    <ul
      aria-label={t('attendanceGrid.legendTitle')}
      className="flex flex-wrap gap-x-4 gap-y-2 border-t border-border-subtle p-3 text-caption text-text-secondary md:px-4"
    >
      {LEGEND_STATES.map((state) => {
        const Icon = STATE_ICON[state];
        return (
          <li key={state} className="flex items-center gap-1.5">
            <span
              className={cn(
                'flex size-5 items-center justify-center rounded-full',
                STATE_TONE_CLASSES[state],
              )}
            >
              <Icon aria-hidden="true" className="size-3.5" />
            </span>
            <span>{stateLabel(t, state)}</span>
          </li>
        );
      })}
    </ul>
  );
}
