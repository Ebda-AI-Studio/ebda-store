'use client';

/**
 * Left pane: the page structure — Header group, Template, Footer group — each
 * a sortable list of sections with their blocks (Shopify theme editor shape).
 *
 * Three ways to reorder, all the same reducer action: drag (dnd-kit, already
 * a dependency), keyboard (Alt+ArrowUp/Down on a focused row; dnd-kit's own
 * keyboard sensor too), and the row menu. Per row: visibility toggle and a more menu (move, duplicate,
 * delete with an inline confirm); cardinality is enforced by the reducer, which refuses and says why.
 * Logical CSS only (`ps-`, `ms-`, `text-start`), so the tree mirrors in Arabic.
 */
import { Button } from '@/components/ui/Button';
import { useEffect } from 'react';
import { ArrowUp, Eye, EyeOff, GripVertical, Lock, Plus, Trash2 } from 'lucide-react';
import { SectionRowMenu } from './SectionRowMenu';
import { useLocale } from 'next-intl';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  getSectionDefinition,
  type DocumentAction,
  type PageDefinition,
  type SectionList,
  type SectionNode,
  isSectionPageKind,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { useDndA11y } from '@/hooks/useDndA11y';
import { useIsCanvasHovered } from '../_lib/canvas-hover-store';

/** Icons: lucide, 16 px in a 32 px control, stroke 1.75 (never a text glyph). */
const ICON = 'h-4 w-4';
const ICON_STROKE = 1.75;

/** The «مخفي» tag after a hidden section's or block's name: 12 px caption, muted pill, 20 px tall. */
function HiddenTag({ label }: { label: string }) {
  return (
    <span
      className="inline-flex h-5 shrink-0 items-center rounded-full bg-muted px-2 text-xs text-muted-ink"
      data-testid="tree-hidden-tag"
    >
      {label}
    </span>
  );
}

export interface Selection {
  sectionId: string;
  blockId?: string;
}

interface Props {
  doc: PageDefinition;
  selection: Selection | null;
  onSelect: (s: Selection) => void;
  /** Enter on a row: select it and hand keyboard focus to its first target on the canvas. */
  onFocusCanvas?: (s: Selection) => void;
  dispatch: (a: DocumentAction) => void;
  onAddSection: (list: SectionList) => void;
}

function label(node: SectionNode, locale: string): string {
  const d = getSectionDefinition(node.type);
  if (!d) return node.type;
  return locale === 'ar' ? d.labelAr : d.labelEn;
}

function Row({
  node,
  index,
  count,
  selection,
  onSelect,
  onFocusCanvas,
  dispatch,
}: {
  node: SectionNode;
  index: number;
  count: number;
  selection: Selection | null;
  onSelect: (s: Selection) => void;
  onFocusCanvas?: (s: Selection) => void;
  dispatch: (a: DocumentAction) => void;
}) {
  const t = useT('builder.tree');
  const locale = useLocale();
  // A canvas hover is not editor state: only the row whose highlight flips re-renders.
  const hovered = useIsCanvasHovered(node.id);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: node.id,
  });
  const d = getSectionDefinition(node.type);
  const selected = selection?.sectionId === node.id && !selection.blockId;
  const name = label(node, locale);
  const blockDef = d?.blocks[0];
  // The core of a product / collection / cart page: it moves, it is never hidden or removed.
  const pinned = d?.pinned === true;

  const moveTo = (toIndex: number) => dispatch({ type: 'moveSection', id: node.id, toIndex });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? 'opacity-60' : undefined}
      data-testid={`tree-row-${node.id}`}
    >
      <div
        className={`group flex h-11 items-center gap-1 rounded-md px-1 text-sm transition-colors duration-150 ${
          selected ? 'bg-primary/15 text-primary-ink' : hovered ? 'bg-muted' : 'hover:bg-muted'
        }`}
        onKeyDown={e => {
          // Alt+Arrow on anything focused in the row moves it (announced by the editor's live region).
          if (!e.altKey) return;
          if (e.key === 'ArrowUp' && index > 0) {
            e.preventDefault();
            moveTo(index - 1);
          }
          if (e.key === 'ArrowDown' && index < count - 1) {
            e.preventDefault();
            moveTo(index + 1);
          }
        }}
      >
        <button
          data-ui="handle"
          type="button"
          className="inline-flex min-h-6 w-6 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
          aria-label={t('drag', { name })}
          {...attributes}
          {...listeners}
        >
          <GripVertical className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </button>
        <button
          data-ui="row"
          type="button"
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md text-start font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${node.hidden ? 'text-muted-foreground' : ''}`}
          title={name}
          onClick={() => onSelect({ sectionId: node.id })}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.altKey && onFocusCanvas) {
              e.preventDefault();
              onSelect({ sectionId: node.id });
              onFocusCanvas({ sectionId: node.id });
            }
          }}
          aria-current={selected ? 'true' : undefined}
          data-testid={`tree-select-${node.id}`}
        >
          <span className="min-w-0 truncate">{name}</span>
          {node.hidden && <HiddenTag label={t('hiddenTag')} />}
        </button>
        {pinned ? (
          <span
            role="img"
            aria-label={t('pinned')}
            title={t('pinned')}
            className="inline-flex h-8 w-8 items-center justify-center text-muted-foreground"
            data-testid={`tree-pinned-${node.id}`}
          >
            <Lock className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </span>
        ) : (
          <>
            <IconButton
              label={node.hidden ? t('show', { name }) : t('hide', { name })}
              pressed={node.hidden === true}
              onClick={() =>
                dispatch({ type: 'setSectionHidden', id: node.id, hidden: !node.hidden })
              }
            >
              {node.hidden ? (
                <EyeOff className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <Eye className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )}
            </IconButton>
            <SectionRowMenu
              name={name}
              canMoveUp={index > 0}
              canMoveDown={index < count - 1}
              canDuplicate={d?.cardinality === 'many'}
              onMoveUp={() => moveTo(index - 1)}
              onMoveDown={() => moveTo(index + 1)}
              onDuplicate={() => dispatch({ type: 'duplicateSection', id: node.id })}
              onDelete={() => dispatch({ type: 'removeSection', id: node.id })}
            />
          </>
        )}
      </div>
      {(node.blocks?.length || blockDef) && (
        <ul className="ms-6 mt-0.5 space-y-0.5 border-s border-border ps-2">
          {(node.blocks ?? []).map((b, bi) => {
            const bSelected = selection?.sectionId === node.id && selection.blockId === b.id;
            const bName = `${locale === 'ar' ? blockDef?.labelAr : blockDef?.labelEn} ${bi + 1}`;
            return (
              <li
                key={b.id}
                className="flex items-center gap-1"
                data-testid={`tree-block-${node.id}-${b.id}`}
              >
                <button
                  data-ui="row"
                  type="button"
                  onClick={() => onSelect({ sectionId: node.id, blockId: b.id })}
                  onKeyDown={e => {
                    if (e.key !== 'Enter' || !onFocusCanvas) return;
                    e.preventDefault();
                    onSelect({ sectionId: node.id, blockId: b.id });
                    onFocusCanvas({ sectionId: node.id, blockId: b.id });
                  }}
                  title={bName}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-start text-xs ${
                    bSelected ? 'bg-primary/15 text-primary-ink' : 'hover:bg-muted'
                  } ${b.hidden ? 'text-muted-foreground' : ''}`}
                >
                  <span className="min-w-0 truncate">{bName}</span>
                  {b.hidden && <HiddenTag label={t('hiddenTag')} />}
                </button>
                <IconButton
                  label={t('moveUp', { name: bName })}
                  disabled={bi === 0}
                  onClick={() =>
                    dispatch({
                      type: 'moveBlock',
                      sectionId: node.id,
                      blockId: b.id,
                      toIndex: bi - 1,
                    })
                  }
                >
                  <ArrowUp className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
                <IconButton
                  label={b.hidden ? t('show', { name: bName }) : t('hide', { name: bName })}
                  pressed={b.hidden === true}
                  onClick={() =>
                    dispatch({
                      type: 'setBlockHidden',
                      sectionId: node.id,
                      blockId: b.id,
                      hidden: !b.hidden,
                    })
                  }
                >
                  {b.hidden ? (
                    <EyeOff className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  ) : (
                    <Eye className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  )}
                </IconButton>
                <IconButton
                  label={t('remove', { name: bName })}
                  onClick={() =>
                    dispatch({ type: 'removeBlock', sectionId: node.id, blockId: b.id })
                  }
                >
                  <Trash2 className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              </li>
            );
          })}
          {blockDef && (
            <li>
              <Button
                variant="link"
                size="sm"
                type="button"
                onClick={() =>
                  dispatch({ type: 'addBlock', sectionId: node.id, blockType: blockDef.type })
                }
              >
                {t('addBlock', { name: locale === 'ar' ? blockDef.labelAr : blockDef.labelEn })}
              </Button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** A toggle (the visibility eye): `aria-pressed` says whether the thing is hidden. */
  pressed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="text-muted-foreground"
    >
      {children}
    </Button>
  );
}

function Group({
  list,
  title,
  nodes,
  ...rest
}: Omit<Props, 'doc'> & { list: SectionList; title: string; nodes: SectionNode[] }) {
  const t = useT('builder.tree');
  const dndA11y = useDndA11y();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const to = nodes.findIndex(n => n.id === e.over!.id);
    if (to >= 0) rest.dispatch({ type: 'moveSection', id: String(e.active.id), toIndex: to });
  };
  return (
    <section aria-label={title} className="mb-4" data-testid={`tree-group-${list}`}>
      <h2 className="mb-1 px-2 text-xs font-semibold text-muted-foreground">{title}</h2>
      <DndContext
        {...dndA11y}
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
      >
        <SortableContext items={nodes.map(n => n.id)} strategy={verticalListSortingStrategy}>
          <ul className="space-y-0.5">
            {nodes.map((n, i) => (
              <Row key={n.id} node={n} index={i} count={nodes.length} {...rest} />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => rest.onAddSection(list)}
        className="mt-1 w-full justify-start"
        data-testid={`add-section-${list}`}
        data-setting-id="builder.add-section"
      >
        <Plus className={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
        {t('addSection')}
      </Button>
    </section>
  );
}

export function SectionTree({ doc, ...rest }: Props) {
  const t = useT('builder.tree');
  const sectionsOnly = isSectionPageKind(doc.pageKey);
  const sel = rest.selection;
  // A click on the canvas selects here too: bring the row into view.
  useEffect(() => {
    if (!sel) return;
    const testId = sel.blockId
      ? `tree-block-${sel.sectionId}-${sel.blockId}`
      : `tree-row-${sel.sectionId}`;
    document
      .querySelector(`[data-testid="${window.CSS.escape(testId)}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [sel?.sectionId, sel?.blockId]); // eslint-disable-line react-hooks/exhaustive-deps -- the ids are the identity
  return (
    <nav aria-label={t('label')} className="p-2">
      {/* a product / collection / cart page holds sections only: the header and footer belong to every page */}
      {!sectionsOnly && (
        <Group list="header" title={t('header')} nodes={doc.sectionGroups.header} {...rest} />
      )}
      <Group list="template" title={t('template')} nodes={doc.sections} {...rest} />
      {!sectionsOnly && (
        <Group list="footer" title={t('footer')} nodes={doc.sectionGroups.footer} {...rest} />
      )}
    </nav>
  );
}
