import {
  AuditEntryView,
  StructuredChangeItem,
  StructuredFieldDiff,
  computeInlineTextDiff,
  pluralizeCount
} from './audit-text-diff.utils';

export type StructuredRecord = Record<string, unknown>;

function createModifiedStructuredItem(
  field: 'faqs' | 'forumJourney',
  prevItem: StructuredRecord,
  nextItem: StructuredRecord
): StructuredChangeItem {
  const fieldDefs: Array<{ key: string; label: string }> =
    field === 'faqs'
      ? [
        { key: 'q', label: 'Question' },
        { key: 'a', label: 'Answer' },
        { key: 'q_hi', label: 'Question (Hindi)' },
        { key: 'a_hi', label: 'Answer (Hindi)' }
      ]
      : [
        { key: 'stage', label: 'Stage' },
        { key: 'forum', label: 'Forum / Court' },
        { key: 'note', label: 'Procedural Note' }
      ];

  const fieldDiffs: StructuredFieldDiff[] = [];
  for (const def of fieldDefs) {
    const b = prevItem?.[def.key] == null ? '' : String(prevItem[def.key]);
    const a = nextItem?.[def.key] == null ? '' : String(nextItem[def.key]);
    if (b !== a) {
      fieldDiffs.push({
        label: def.label,
        tokens: computeInlineTextDiff(b, a)
      });
    }
  }

  return {
    status: 'modified',
    title: field === 'faqs' ? String(nextItem?.['q'] || prevItem?.['q'] || 'FAQ') : String(nextItem?.['stage'] || prevItem?.['stage'] || 'Procedural Stage'),
    subtitle: field === 'forumJourney' ? String(nextItem?.['forum'] || prevItem?.['forum'] || '') : undefined,
    fieldDiffs
  };
}

/** Matches, diffs, and summarizes FAQ and procedural-journey structured array edits. */
export function buildStructuredChanges(
  field: 'faqs' | 'forumJourney',
  prevList: StructuredRecord[],
  nextList: StructuredRecord[]
): { changes: StructuredChangeItem[]; unchangedCount: number; summary: string; actionLabel: string; actionTone: AuditEntryView['actionTone'] } {
  const prevUsed = new Array(prevList.length).fill(false);
  const nextUsed = new Array(nextList.length).fill(false);
  let unchangedCount = 0;

  // 1. Exact matches
  for (let ni = 0; ni < nextList.length; ni++) {
    const nJson = JSON.stringify(nextList[ni]);
    for (let pi = 0; pi < prevList.length; pi++) {
      if (!prevUsed[pi] && JSON.stringify(prevList[pi]) === nJson) {
        prevUsed[pi] = true;
        nextUsed[ni] = true;
        unchangedCount++;
        break;
      }
    }
  }

  const changes: StructuredChangeItem[] = [];
  let modifiedCount = 0;
  let addedCount = 0;
  let removedCount = 0;
  const primaryKey = field === 'faqs' ? 'q' : 'stage';

  // 2. Match remaining by primary key (q for FAQs, stage for Procedure)
  for (let ni = 0; ni < nextList.length; ni++) {
    if (nextUsed[ni]) continue;
    const keyVal = nextList[ni]?.[primaryKey];
    if (!keyVal) continue;
    const pi = prevList.findIndex((p, idx) => !prevUsed[idx] && p?.[primaryKey] === keyVal);
    if (pi !== -1) {
      prevUsed[pi] = true;
      nextUsed[ni] = true;
      changes.push(createModifiedStructuredItem(field, prevList[pi], nextList[ni]));
      modifiedCount++;
    }
  }

  // 3. Pair remaining by same index when unmatched leftovers match positionally
  const remainingPrevIndices = prevList.map((_, i) => i).filter(i => !prevUsed[i]);
  const remainingNextIndices = nextList.map((_, i) => i).filter(i => !nextUsed[i]);
  if (remainingPrevIndices.length > 0 && remainingPrevIndices.length === remainingNextIndices.length) {
    for (let k = 0; k < remainingPrevIndices.length; k++) {
      const pi = remainingPrevIndices[k];
      const ni = remainingNextIndices[k];
      prevUsed[pi] = true;
      nextUsed[ni] = true;
      changes.push(createModifiedStructuredItem(field, prevList[pi], nextList[ni]));
      modifiedCount++;
    }
  }

  // 4. Added items
  for (let ni = 0; ni < nextList.length; ni++) {
    if (nextUsed[ni]) continue;
    const item = nextList[ni];
    addedCount++;
    if (field === 'faqs') {
      changes.push({
        status: 'added',
        title: String(item?.['q'] || 'New FAQ'),
        details: String(item?.['a'] || '')
      });
    } else {
      changes.push({
        status: 'added',
        title: String(item?.['stage'] || 'New Procedural Stage'),
        subtitle: String(item?.['forum'] || ''),
        details: String(item?.['note'] || '')
      });
    }
  }

  // 5. Removed items
  for (let pi = 0; pi < prevList.length; pi++) {
    if (prevUsed[pi]) continue;
    const item = prevList[pi];
    removedCount++;
    if (field === 'faqs') {
      changes.push({
        status: 'removed',
        title: String(item?.['q'] || 'Removed FAQ'),
        details: String(item?.['a'] || '')
      });
    } else {
      changes.push({
        status: 'removed',
        title: String(item?.['stage'] || 'Removed Procedural Stage'),
        subtitle: String(item?.['forum'] || ''),
        details: String(item?.['note'] || '')
      });
    }
  }

  const singular = field === 'faqs' ? 'FAQ' : 'procedural stage';
  const plural = field === 'faqs' ? 'FAQs' : 'procedural stages';
  const parts: string[] = [];
  if (addedCount > 0) parts.push(`Added ${pluralizeCount(addedCount, singular, plural)}`);
  if (modifiedCount > 0) parts.push(`${addedCount > 0 ? 'updated' : 'Updated'} ${pluralizeCount(modifiedCount, singular, plural)}`);
  if (removedCount > 0) parts.push(`${addedCount > 0 || modifiedCount > 0 ? 'removed' : 'Removed'} ${pluralizeCount(removedCount, singular, plural)}`);

  let summary = parts.join(', ');
  let actionLabel = 'Updated';
  let actionTone: AuditEntryView['actionTone'] = 'sky';

  if (parts.length === 0) {
    summary = `Reordered ${plural}`;
    actionLabel = 'Reordered';
  } else if (addedCount > 0 && modifiedCount === 0 && removedCount === 0) {
    actionLabel = 'Added';
    actionTone = 'emerald';
  } else if (removedCount > 0 && addedCount === 0 && modifiedCount === 0) {
    actionLabel = 'Removed';
    actionTone = 'rose';
  }

  return { changes, unchangedCount, summary, actionLabel, actionTone };
}