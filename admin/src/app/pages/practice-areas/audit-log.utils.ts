import { AuditLogDto } from './practice-areas.models';
import {
  AuditEntryView,
  computeInlineTextDiff,
  formatAuditActor,
  formatAuditField,
  normalizeAuditValue,
  pluralizeCount
} from './audit-text-diff.utils';
import { StructuredRecord, buildStructuredChanges } from './audit-structured-diff.utils';

export {
  AuditEntryView,
  StructuredChangeItem,
  StructuredFieldDiff,
  TextDiffToken,
  cleanAuditLogs,
  computeInlineTextDiff,
  formatAuditActor,
  formatAuditField,
  getActionBadgeClass,
  getDiffTokenClass,
  getStatusPillClass,
  isMeaningfulAuditLog
} from './audit-text-diff.utils';

const ACCENT_META: Record<string, { name: string; hex: string }> = {
  blue: { name: 'Blue', hex: '#3b82f6' },
  emerald: { name: 'Emerald Green', hex: '#10b981' },
  purple: { name: 'Royal Purple', hex: '#a855f7' },
  amber: { name: 'Warm Amber', hex: '#f59e0b' },
  rose: { name: 'Rose Red', hex: '#f43f5e' },
  cyan: { name: 'Cyan', hex: '#06b6d4' },
  indigo: { name: 'Indigo', hex: '#6366f1' }
};

const LIST_SINGULAR: Record<string, string> = {
  aliases: 'search alias',
  subfields: 'specialization subfield',
  relevantActs: 'linked bare act',
  typicalForums: 'court / forum',
  documentsChecklist: 'checklist document'
};

const LIST_PLURAL: Record<string, string> = {
  aliases: 'search aliases',
  subfields: 'specialization subfields',
  relevantActs: 'linked bare acts',
  typicalForums: 'courts & forums',
  documentsChecklist: 'checklist documents'
};

/** Transforms a raw ContentEditLog document into an admin-friendly AuditEntryView. */
export function describeAuditLog(log: AuditLogDto): AuditEntryView {
  const fieldChanged = String(log?.fieldChanged || '');
  const fieldLabel = formatAuditField(fieldChanged);
  const prev = normalizeAuditValue(log?.previousValue);
  const next = normalizeAuditValue(log?.newValue);
  const actor = formatAuditActor(log?.editedBy);
  const rawNote = String(log?.changeNote || '').trim();
  const customNote =
    !rawNote || /^(admin editorial update|editorial update)$/i.test(rawNote) ? null : rawNote;

  const base = {
    id: String(log?._id || `${log?.editedAt || ''}-${fieldChanged}`),
    version: Number(log?.version || 1),
    editedAt: log?.editedAt,
    actor,
    fieldChanged,
    fieldLabel,
    customNote
  };

  if (fieldChanged === 'isFeatured') {
    const isNow = next === true;
    return {
      ...base,
      actionLabel: isNow ? 'Featured' : 'Unfeatured',
      actionTone: isNow ? 'emerald' : 'rose',
      summary: isNow
        ? 'Highlighted in Featured Spotlight on the public portal'
        : 'Removed from Featured Spotlight on the public portal',
      kind: 'status',
      statusDiff: isNow
        ? { beforeLabel: 'Not Featured', afterLabel: 'Featured Spotlight', beforeTone: 'slate', afterTone: 'purple' }
        : { beforeLabel: 'Featured Spotlight', afterLabel: 'Not Featured', beforeTone: 'purple', afterTone: 'slate' }
    };
  }

  if (fieldChanged === 'isPublished') {
    const isNow = next === true;
    return {
      ...base,
      actionLabel: isNow ? 'Published' : 'Unpublished',
      actionTone: isNow ? 'emerald' : 'rose',
      summary: isNow
        ? 'Published live — now visible to citizens on the public portal'
        : 'Unpublished — hidden from citizens and moved to Draft',
      kind: 'status',
      statusDiff: isNow
        ? { beforeLabel: 'Draft (Hidden)', afterLabel: 'Live Published', beforeTone: 'amber', afterTone: 'emerald' }
        : { beforeLabel: 'Live Published', afterLabel: 'Draft (Hidden)', beforeTone: 'emerald', afterTone: 'amber' }
    };
  }

  if (fieldChanged === 'popular') {
    const isNow = next === true;
    return {
      ...base,
      actionLabel: isNow ? 'Promoted' : 'Demoted',
      actionTone: isNow ? 'amber' : 'rose',
      summary: isNow
        ? 'Marked with the Popular badge in discovery listings'
        : 'Removed the Popular badge from discovery listings',
      kind: 'status',
      statusDiff: isNow
        ? { beforeLabel: 'Standard', afterLabel: 'Popular', beforeTone: 'slate', afterTone: 'amber' }
        : { beforeLabel: 'Popular', afterLabel: 'Standard', beforeTone: 'amber', afterTone: 'slate' }
    };
  }

  if (fieldChanged === 'sortOrder') {
    const fmtOrder = (v: unknown) => (!v || Number(v) <= 0 ? 'Unranked' : `Priority #${Number(v)}`);
    const beforeLabel = fmtOrder(prev);
    const afterLabel = fmtOrder(next);
    return {
      ...base,
      actionLabel: 'Reordered',
      actionTone: 'sky',
      summary: `Changed display priority from ${beforeLabel} to ${afterLabel}`,
      kind: 'status',
      statusDiff: { beforeLabel, afterLabel, beforeTone: 'slate', afterTone: 'indigo' }
    };
  }

  if (fieldChanged === 'category') {
    const beforeLabel = prev ? String(prev) : 'Uncategorized';
    const afterLabel = next ? String(next) : 'Uncategorized';
    return {
      ...base,
      actionLabel: 'Moved',
      actionTone: 'indigo',
      summary: `Moved category from "${beforeLabel}" to "${afterLabel}"`,
      kind: 'status',
      statusDiff: { beforeLabel, afterLabel, beforeTone: 'slate', afterTone: 'indigo' }
    };
  }

  if (fieldChanged === 'accent') {
    const bKey = String(prev || '').toLowerCase();
    const aKey = String(next || '').toLowerCase();
    const bMeta = ACCENT_META[bKey] || { name: prev ? String(prev) : 'Default', hex: '#64748b' };
    const aMeta = ACCENT_META[aKey] || { name: next ? String(next) : 'Default', hex: '#6366f1' };
    return {
      ...base,
      actionLabel: 'Styled',
      actionTone: 'indigo',
      summary: `Changed card theme color from ${bMeta.name} to ${aMeta.name}`,
      kind: 'status',
      statusDiff: {
        beforeLabel: bMeta.name,
        afterLabel: aMeta.name,
        beforeTone: 'slate',
        afterTone: 'indigo',
        beforeHex: bMeta.hex,
        afterHex: aMeta.hex
      }
    };
  }

  if (fieldChanged === 'icon') {
    const beforeLabel = prev ? String(prev) : 'default';
    const afterLabel = next ? String(next) : 'default';
    return {
      ...base,
      actionLabel: 'Styled',
      actionTone: 'indigo',
      summary: `Changed catalog icon from "${beforeLabel}" to "${afterLabel}"`,
      kind: 'status',
      statusDiff: { beforeLabel, afterLabel, beforeTone: 'slate', afterTone: 'indigo' }
    };
  }

  if (
    fieldChanged === 'aliases' ||
    fieldChanged === 'subfields' ||
    fieldChanged === 'relevantActs' ||
    fieldChanged === 'typicalForums' ||
    fieldChanged === 'documentsChecklist'
  ) {
    const prevArr: string[] = Array.isArray(prev) ? prev.map(String) : [];
    const nextArr: string[] = Array.isArray(next) ? next.map(String) : [];
    const prevSet = new Set(prevArr);
    const nextSet = new Set(nextArr);
    const prevCounts = new Map<string, number>();
    const nextCounts = new Map<string, number>();
    prevArr.forEach(item => prevCounts.set(item, (prevCounts.get(item) || 0) + 1));
    nextArr.forEach(item => nextCounts.set(item, (nextCounts.get(item) || 0) + 1));
    const sameMultiset =
      prevArr.length === nextArr.length &&
      Array.from(prevCounts.entries()).every(([k, count]) => nextCounts.get(k) === count);

    const added = nextArr.filter(item => !prevSet.has(item));
    const removed = prevArr.filter(item => !nextSet.has(item));
    const unchangedCount = nextArr.filter(item => prevSet.has(item)).length;
    const reordered =
      added.length === 0 &&
      removed.length === 0 &&
      sameMultiset &&
      JSON.stringify(prevArr) !== JSON.stringify(nextArr);

    const singular = LIST_SINGULAR[fieldChanged] || 'item';
    const plural = LIST_PLURAL[fieldChanged] || 'items';
    const summaryParts: string[] = [];
    if (added.length > 0) summaryParts.push(`Added ${pluralizeCount(added.length, singular, plural)}`);
    if (removed.length > 0) summaryParts.push(`${added.length > 0 ? 'removed' : 'Removed'} ${pluralizeCount(removed.length, singular, plural)}`);

    let summary = summaryParts.join(', ');
    let actionLabel = 'Updated';
    let actionTone: AuditEntryView['actionTone'] = 'sky';

    if (reordered) {
      summary = `Reordered ${plural}`;
      actionLabel = 'Reordered';
    } else if (added.length === 0 && removed.length === 0 && !sameMultiset) {
      const duplicateDelta = prevArr.length - nextArr.length;
      if (duplicateDelta > 0) {
        summary = `Removed ${pluralizeCount(duplicateDelta, `duplicate ${singular}`, `duplicate ${plural}`)}`;
        actionLabel = 'Deduplicated';
      } else {
        const addedDupes = Math.abs(duplicateDelta);
        summary = `Added ${pluralizeCount(addedDupes, `duplicate ${singular}`, `duplicate ${plural}`)}`;
        actionLabel = 'Updated';
      }
    } else if (added.length > 0 && removed.length === 0) {
      actionLabel = 'Added';
      actionTone = 'emerald';
    } else if (removed.length > 0 && added.length === 0) {
      actionLabel = 'Removed';
      actionTone = 'rose';
    } else if (!summary) {
      summary = `Updated ${plural}`;
    }

    return {
      ...base,
      actionLabel,
      actionTone,
      summary,
      kind: 'list-diff',
      listDiff: {
        added,
        removed,
        unchangedCount,
        reordered,
        currentItems: nextArr
      }
    };
  }

  if (fieldChanged === 'faqs' || fieldChanged === 'forumJourney') {
    const toStructuredList = (raw: unknown): StructuredRecord[] =>
      Array.isArray(raw) ? raw.filter((item): item is StructuredRecord => Boolean(item && typeof item === 'object')) : [];
    const prevArr = toStructuredList(prev);
    const nextArr = toStructuredList(next);
    const res = buildStructuredChanges(fieldChanged, prevArr, nextArr);
    return {
      ...base,
      actionLabel: res.actionLabel,
      actionTone: res.actionTone,
      summary: res.summary,
      kind: 'structured-diff',
      structuredDiff: {
        changes: res.changes,
        unchangedCount: res.unchangedCount
      }
    };
  }

  // Text fields (and safe fallback)
  const formatVal = (v: unknown) => {
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  };
  const beforeText = formatVal(prev);
  const afterText = formatVal(next);
  const isFullAdd = beforeText === '' && afterText !== '';
  const isFullRemove = beforeText !== '' && afterText === '';

  let actionLabel = 'Updated';
  let actionTone: AuditEntryView['actionTone'] = 'sky';
  let summary = `Updated ${fieldLabel.toLowerCase()}`;

  if (fieldChanged === 'name' && beforeText && afterText) {
    actionLabel = 'Renamed';
    actionTone = 'sky';
    summary = 'Renamed practice area';
  } else if (fieldChanged === 'created') {
    actionLabel = 'Created';
    actionTone = 'emerald';
    summary = 'Created practice area entry';
  } else if (fieldChanged === 'deleted') {
    actionLabel = 'Deleted';
    actionTone = 'rose';
    summary = 'Removed practice area from catalog';
  } else if (fieldChanged === 'bulk_import') {
    actionLabel = 'Imported';
    actionTone = 'sky';
    summary = 'Updated via bulk JSON catalog import';
  } else if (isFullAdd) {
    actionLabel = 'Added';
    actionTone = 'emerald';
    summary = `Added ${fieldLabel.toLowerCase()}`;
  } else if (isFullRemove) {
    actionLabel = 'Cleared';
    actionTone = 'rose';
    summary = `Cleared ${fieldLabel.toLowerCase()}`;
  }

  return {
    ...base,
    actionLabel,
    actionTone,
    summary,
    kind: 'text-diff',
    textDiff: {
      tokens: computeInlineTextDiff(beforeText, afterText),
      beforeText,
      afterText,
      isFullAdd,
      isFullRemove,
      showCompactComparison: !isFullAdd && !isFullRemove && beforeText.length <= 140 && afterText.length <= 140
    }
  };
}