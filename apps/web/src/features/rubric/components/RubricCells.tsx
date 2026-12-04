import type { CodeAnchors, Competency } from '@credalent/jobs';
import { useTranslations } from '@credalent/i18n/react';
import { Button, Chip, Input, Select, type DataTableColumn } from '@credalent/ui';
import { anchorLine, type RubricEditorView } from '../domain/rubric.ts';

/**
 * A competency row; `editor` is set while the rubric is in edit mode (AIV-P1-013); `anchors` are its code anchors
 * (AIV-P1-190), null when it has none or while editing.
 */
export type Row = Competency & {
  id: string;
  index: number;
  editor: RubricEditorView | null;
  anchors: CodeAnchors | null;
};

const ANCHOR_LEVELS = [1, 3, 5] as const;

const LEVELS = [1, 2, 3, 4, 5] as const;
const isLevel = (level: number): level is (typeof LEVELS)[number] => LEVELS.some((l) => l === level);
const TYPES = ['mandatory', 'desirable'] as const;

// Module-level cell renderers (stable across renders); the table adds the translated headers.
export const cells: (Omit<DataTableColumn<Row>, 'header'> & { id: 'competency' | 'weight' | 'level' | 'type' })[] = [
  { id: 'competency', cell: (row) => <CompetencyCell row={row} /> },
  { id: 'weight', numeric: true, cell: (row) => <WeightCell row={row} /> },
  { id: 'level', cell: (row) => <LevelCell row={row} /> },
  { id: 'type', cell: (row) => <TypeCell row={row} /> },
];

const label = (row: Row, unnamed: string) => row.name.trim() || unnamed;

function CompetencyCell({ row }: { row: Row }) {
  const t = useTranslations('rubric');
  const { editor } = row;
  // A competency added in edit mode is named here; one already agreed keeps its name and evidence.
  const naming = editor && row.origin === 'added_by_recruiter';
  return (
    <div className="flex min-w-60 items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {naming ? (
          <>
            <Input
              aria-label={t('edit.name', { number: row.index + 1 })}
              value={row.name}
              maxLength={200}
              onChange={(e) => editor.onChange(row.index, { name: e.target.value })}
            />
            <Input
              aria-label={t('edit.evidence', { number: row.index + 1 })}
              value={row.evidenceExpected}
              maxLength={1000}
              onChange={(e) => editor.onChange(row.index, { evidenceExpected: e.target.value })}
            />
          </>
        ) : (
          <>
            <div className="font-semibold">{row.name}</div>
            <div className="text-meta text-text-2">{row.evidenceExpected}</div>
            {row.anchors && <CodeAnchorsDisclosure anchors={row.anchors} />}
          </>
        )}
        {row.origin === 'suggested_by_aivera' && <Chip className="mt-0.5">{t('suggestedAccepted')}</Chip>}
      </div>
      {editor && (
        <Button variant="ghost" size="compact" onClick={() => editor.onRemove(row.index)}>
          {t('edit.remove', { name: label(row, t('edit.unnamed')) })}
        </Button>
      )}
    </div>
  );
}

function CodeAnchorsDisclosure({ anchors }: { anchors: CodeAnchors }) {
  const t = useTranslations('rubric');
  // A native disclosure: the summary takes focus and opens with Enter or Space, like "Show scoring definitions".
  return (
    <details className="mt-1">
      <summary className="min-h-10 cursor-pointer py-2 text-meta font-semibold pointer-coarse:min-h-11">
        {t('codeAnchors')}
      </summary>
      <dl className="flex flex-col gap-2">
        {ANCHOR_LEVELS.map((level) => (
          <div key={level} className="flex flex-col gap-0.5">
            <dt className="text-meta font-semibold">{t('codeAnchorLevel', { level })}</dt>
            <dd className="text-meta text-text-2">{anchorLine(anchors[level])}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function WeightCell({ row }: { row: Row }) {
  const t = useTranslations('rubric');
  if (!row.editor) return t('weight', { weight: row.weightPercent });
  const { editor } = row;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Input
        type="number"
        inputMode="numeric"
        min={1}
        max={100}
        aria-label={t('edit.weight', { name: label(row, t('edit.unnamed')) })}
        value={row.weightPercent || ''}
        className="w-19 text-end tabular-nums"
        onChange={(e) => editor.onChange(row.index, { weightPercent: Math.trunc(Number(e.target.value)) || 0 })}
      />
      <span aria-hidden="true" className="text-text-2">
        {t('percentSign')}
      </span>
    </span>
  );
}

function LevelCell({ row }: { row: Row }) {
  const t = useTranslations('rubric');
  // Read, each level says what it means in one line (AIV-P1-165); the edit select keeps the short "N of 5".
  if (!row.editor)
    return (
      <div className="flex min-w-44 flex-col gap-0.5">
        <span>{t('levelOf', { level: row.levelNeeded })}</span>
        {isLevel(row.levelNeeded) && (
          <span className="text-meta text-text-2">{t(`levelMeaning.${row.levelNeeded}`)}</span>
        )}
      </div>
    );
  const { editor } = row;
  return (
    <Select
      aria-label={t('edit.level', { name: label(row, t('edit.unnamed')) })}
      value={row.levelNeeded}
      className="min-w-28"
      onChange={(e) => editor.onChange(row.index, { levelNeeded: Number(e.target.value) })}
    >
      {LEVELS.map((level) => (
        <option key={level} value={level}>
          {t('level', { level })}
        </option>
      ))}
    </Select>
  );
}

function TypeCell({ row }: { row: Row }) {
  const t = useTranslations('rubric');
  if (!row.editor) return t(`type.${row.type}`);
  const { editor } = row;
  return (
    <Select
      aria-label={t('edit.type', { name: label(row, t('edit.unnamed')) })}
      value={row.type}
      className="min-w-32"
      onChange={(e) => editor.onChange(row.index, { type: TYPES.find((type) => type === e.target.value) ?? row.type })}
    >
      {TYPES.map((type) => (
        <option key={type} value={type}>
          {t(`type.${type}`)}
        </option>
      ))}
    </Select>
  );
}
