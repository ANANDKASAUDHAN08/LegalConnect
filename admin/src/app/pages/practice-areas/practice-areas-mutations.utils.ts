import {
  PracticeAreaAdminItem,
  PracticeAreaAnalyticsData,
  PracticeAreaAnalyticsSummary
} from './practice-areas.models';
import { sanitizePracticeArea } from './practice-areas-options.utils';

/** Applies an optimistic field patch to the matching practice area in the current list. */
export function applyPatchToAreaList(
  areas: PracticeAreaAdminItem[],
  areaId: string,
  patch: Partial<PracticeAreaAdminItem>
): { nextAreas: PracticeAreaAdminItem[]; updatedItem: PracticeAreaAdminItem | null } {
  let updatedItem: PracticeAreaAdminItem | null = null;
  const nextAreas = areas.map(a => {
    if (a.id === areaId || a._id === areaId) {
      updatedItem = { ...a, ...patch };
      return updatedItem;
    }
    return a;
  });
  return { nextAreas, updatedItem };
}

/** Upserts a newly created or edited practice area into the catalog slice without a full reload. */
export function mergeSavedAreaIntoList(
  currentList: PracticeAreaAdminItem[],
  savedArea: PracticeAreaAdminItem
): { nextAreas: PracticeAreaAdminItem[]; merged: PracticeAreaAdminItem } {
  const targetId = savedArea.id || savedArea._id;
  const existing = currentList.find(
    a => a.id === savedArea.id || (targetId && a._id === targetId)
  );
  const merged = sanitizePracticeArea(savedArea, existing);

  const nextAreas = existing
    ? currentList.map(a =>
      a.id === existing.id || (a._id && a._id === existing._id) ? merged : a
    )
    : [merged, ...currentList];

  return { nextAreas, merged };
}

/** Updates headline analytics summary counters optimistically after a single-row flag toggle. */
export function computeAnalyticsToggleDelta(
  current: PracticeAreaAnalyticsData | null,
  area: PracticeAreaAdminItem,
  summaryKey: 'popular' | 'published' | 'featured',
  delta: 1 | -1
): PracticeAreaAnalyticsData | null {
  if (!current?.summary) return current;

  const nextSummary: PracticeAreaAnalyticsSummary = {
    ...current.summary,
    [summaryKey]: Math.max(0, (current.summary[summaryKey] || 0) + delta)
  };
  if (summaryKey === 'published') {
    nextSummary.drafts = Math.max(0, (nextSummary.total || 0) - nextSummary.published);
  }

  let nextZeroAreas = current.zeroAdvocatePublishedAreas;
  if (summaryKey === 'published' && Array.isArray(nextZeroAreas) && (area.advocateCount || 0) === 0) {
    if (delta === 1 && !nextZeroAreas.some(z => z.id === area.id)) {
      nextZeroAreas = [...nextZeroAreas, { id: area.id, name: area.name, category: area.category }];
    } else if (delta === -1) {
      nextZeroAreas = nextZeroAreas.filter(z => z.id !== area.id);
    }
  }

  return {
    ...current,
    summary: nextSummary,
    zeroAdvocatePublishedAreas: nextZeroAreas
  };
}

/** Computes page-aware global `sortOrder` ranks when dragging or nudging rows within a slice. */
export function buildReorderedSlice(
  displayList: PracticeAreaAdminItem[],
  allAreas: PracticeAreaAdminItem[],
  sourceIndex: number,
  targetIndex: number,
  page: number,
  limit: number
): {
  moved: PracticeAreaAdminItem;
  offset: number;
  targetRank: number;
  payload: { id: string; sortOrder: number }[];
  nextAreas: PracticeAreaAdminItem[];
} | null {
  if (
    sourceIndex < 0 ||
    targetIndex < 0 ||
    sourceIndex >= displayList.length ||
    targetIndex >= displayList.length ||
    sourceIndex === targetIndex
  ) {
    return null;
  }

  const reordered = [...displayList];
  const [moved] = reordered.splice(sourceIndex, 1);
  reordered.splice(targetIndex, 0, moved);

  const offset = (page - 1) * limit;
  const payload = reordered.map((item, idx) => ({
    id: item.id,
    sortOrder: offset + idx + 1
  }));

  const orderMap = new Map(payload.map(p => [p.id, p.sortOrder]));
  const nextAreas = allAreas.map(a =>
    orderMap.has(a.id) ? { ...a, sortOrder: orderMap.get(a.id)! } : a
  );

  return {
    moved,
    offset,
    targetRank: offset + targetIndex + 1,
    payload,
    nextAreas
  };
}