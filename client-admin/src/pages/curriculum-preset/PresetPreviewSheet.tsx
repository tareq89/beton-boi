/**
 * [35.4.3] Read-only preview of one pack. A choice group's members are shown
 * together as "One of: A / B / C" (amended 2026-10-02, #1296), not as
 * separate compulsory lines. Full-screen on phone, centred dialog from `sm`
 * (the app has no separate Sheet primitive; settings dialogs use `Dialog`).
 */
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ErrorState,
  Skeleton,
  SkeletonText,
} from '@biddaloy/ui/components';
import { useRegionConfig, useTranslation } from '@biddaloy/ui/i18n';
import { formatNumber } from '@biddaloy/ui/utils';

import { usePickText, usePresetPreview, type PresetPreview } from './use-presets';

export interface PresetPreviewSheetProps {
  /** `null` = closed. */
  presetId: string | null;
  /** Element to focus when the dialog closes (it has no Radix trigger to return to). */
  returnFocusTo?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}

type Tone = 'brand' | 'neutral' | 'paid' | 'partial' | 'due' | 'overdue';

/** Tint pairs come from the app's own tokens, so dark mode follows for free. */
const TONE: Record<Tone, { chip: string; dot: string }> = {
  brand: { chip: 'bg-secondary text-secondary-foreground', dot: 'bg-primary' },
  neutral: { chip: 'bg-muted text-foreground', dot: 'bg-border-functional' },
  paid: { chip: 'bg-status-paid-bg text-status-paid-fg', dot: 'bg-status-paid-fg' },
  partial: { chip: 'bg-status-partial-bg text-status-partial-fg', dot: 'bg-status-partial-fg' },
  due: { chip: 'bg-status-due-bg text-status-due-fg', dot: 'bg-status-due-fg' },
  overdue: { chip: 'bg-status-overdue-bg text-status-overdue-fg', dot: 'bg-status-overdue-fg' },
};

function Section({
  title,
  tone = 'brand',
  children,
}: {
  title: string;
  tone?: Tone;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5 border-t border-border-subtle pt-5 first:border-t-0 first:pt-0">
      <h3 className="flex items-center gap-2 text-h3">
        <span aria-hidden className={`size-2 rounded-full ${TONE[tone].dot}`} />
        {title}
      </h3>
      {children}
    </section>
  );
}

/** A wrapped row of small labels. Empty list falls back to a muted "None". */
function Chips({
  items,
  empty,
  tone = 'neutral',
}: {
  items: string[];
  empty?: string;
  tone?: Tone;
}) {
  if (items.length === 0) return <p className="text-text-secondary">{empty}</p>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <li key={item} className={`rounded-md px-2.5 py-1 text-label ${TONE[tone].chip}`}>
          {item}
        </li>
      ))}
    </ul>
  );
}

function SubjectsByClass({ preview }: { preview: PresetPreview }) {
  const { t, i18n } = useTranslation('curriculumPreset');
  const config = useRegionConfig();
  const bn = i18n.language.startsWith('bn');
  const names = new Map(preview.subjects.map((s) => [s.code, bn ? s.nameBn : s.nameEn]));
  const rows = preview.classSubjects ?? [];
  const grades = [...new Set(rows.map((r) => r.classGrade))].sort((a, b) => a - b);

  return (
    <Section title={t('preview.subjectsByClass')} tone="brand">
      <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle">
        {grades.map((grade) => {
          const inClass = rows.filter((r) => r.classGrade === grade);
          const compulsory = inClass
            .filter((r) => !r.choiceGroup)
            .map((r) => names.get(r.subjectCode) ?? r.subjectCode);
          const choices = new Map<string, string[]>();
          for (const r of inClass) {
            if (r.choiceGroup) {
              choices.set(r.choiceGroup, [
                ...(choices.get(r.choiceGroup) ?? []),
                names.get(r.subjectCode) ?? r.subjectCode,
              ]);
            }
          }
          return (
            <li key={grade} className="flex flex-col gap-2 p-3 sm:flex-row sm:gap-4">
              <span className="text-label font-semibold sm:w-24 sm:shrink-0">
                {t('preview.className', { grade: formatNumber(grade, config) })}
              </span>
              <div className="flex min-w-0 flex-col gap-2">
                {compulsory.length > 0 && <Chips items={compulsory} />}
                {[...choices.entries()].map(([group, members]) => (
                  <p
                    key={group}
                    className="rounded-md border border-dashed border-primary/50 bg-secondary/50 px-2.5 py-1 text-label text-secondary-foreground"
                  >
                    {t('preview.oneOf', { names: members.join(' / ') })}
                  </p>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function GradingScale({ preview }: { preview: PresetPreview }) {
  const { t } = useTranslation('curriculumPreset');
  const config = useRegionConfig();
  if (!preview.gradingScale) return <p className="text-text-secondary">{t('preview.noScale')}</p>;
  // Highest band first reads like a report card; the data comes lowest first.
  const bands = [...preview.gradingScale.bands].sort((a, b) => b.from - a.from);
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
      {bands.map((b) => {
        const tone: Tone =
          b.from >= 70 ? 'paid' : b.from >= 50 ? 'partial' : b.from >= 33 ? 'due' : 'overdue';
        const from = formatNumber(b.from, config);
        const to = formatNumber(b.to, config);
        return (
          <li
            key={b.grade}
            aria-label={t('preview.band', { from, to, grade: b.grade })}
            className={`flex flex-col rounded-lg px-3 py-2 ${TONE[tone].chip}`}
          >
            <span className="text-h3">{b.grade}</span>
            <span className="text-caption tabular-nums">
              {from}–{to}%
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function PresetPreviewSheet({ presetId, onClose, returnFocusTo }: PresetPreviewSheetProps) {
  const { t } = useTranslation('curriculumPreset');
  const config = useRegionConfig();
  const pick = usePickText();
  const query = usePresetPreview(presetId);
  const preview = query.data;

  return (
    <Dialog open={presetId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="h-dvh max-h-dvh w-full max-w-none overflow-y-auto rounded-none sm:h-auto sm:max-h-[85vh] sm:max-w-2xl sm:rounded-lg"
        onCloseAutoFocus={(event) => {
          if (returnFocusTo?.current) {
            event.preventDefault();
            returnFocusTo.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {preview
              ? t('preview.title', { name: pick(preview.summary.name) })
              : t('cards.preview')}
          </DialogTitle>
          <DialogDescription>{preview ? pick(preview.summary.board) : ''}</DialogDescription>
        </DialogHeader>
        {query.isError ? (
          <ErrorState
            message={t('preview.loadError')}
            retryLabel={t('retry')}
            onRetry={() => void query.refetch()}
          />
        ) : !preview ? (
          <div aria-busy="true" className="flex flex-col gap-3">
            <Skeleton className="h-5 w-1/2" />
            <SkeletonText lines={4} />
          </div>
        ) : (
          <div className="flex flex-col gap-5 text-sm">
            <p className="text-label text-text-secondary">
              {t('preview.subjects', { count: formatNumber(preview.counts.subjects, config) })}
            </p>
            <Section title={t('preview.stages')}>
              <Chips tone="brand" items={preview.stages.map((s) => pick(s.name))} />
            </Section>
            <Section title={t('preview.classes')}>
              <Chips items={preview.classes.map((c) => c.name)} />
            </Section>
            {preview.groups.length > 0 && (
              <Section title={t('preview.groups')} tone="partial">
                <Chips tone="partial" items={preview.groups} />
              </Section>
            )}
            {preview.classSubjects && <SubjectsByClass preview={preview} />}
            <Section title={t('preview.gradingScale')} tone="paid">
              <GradingScale preview={preview} />
            </Section>
            <Section title={t('preview.examTemplates')} tone="due">
              <Chips
                tone="due"
                items={preview.examTemplates.map((e) => e.name)}
                empty={t('preview.none')}
              />
            </Section>
            <Section title={t('preview.certificates')} tone="paid">
              <Chips
                tone="paid"
                items={preview.certificates.map((c) => t(`preview.certificateKind.${c}`))}
                empty={t('preview.none')}
              />
            </Section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
