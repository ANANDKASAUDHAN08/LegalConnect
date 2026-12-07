import { AuditLogDto } from './practice-areas.models';

export interface TextDiffToken {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export interface StructuredFieldDiff {
  label: string;
  tokens: TextDiffToken[];
}

export interface StructuredChangeItem {
  status: 'added' | 'removed' | 'modified';
  title: string;
  subtitle?: string;
  details?: string;
  fieldDiffs?: StructuredFieldDiff[];
}

export interface AuditEntryView {
  id: string;
  version: number;
  editedAt: string | Date | undefined;
  actor: string;
  fieldChanged: string;
  fieldLabel: string;
  actionLabel: string;
  actionTone: 'emerald' | 'rose' | 'indigo' | 'amber' | 'sky';
  summary: string;
  customNote: string | null;
  kind: 'status' | 'text-diff' | 'list-diff' | 'structured-diff';
  statusDiff?: {
    beforeLabel: string;
    afterLabel: string;
    beforeTone: 'slate' | 'rose' | 'amber' | 'indigo' | 'emerald' | 'purple';
    afterTone: 'slate' | 'rose' | 'amber' | 'indigo' | 'emerald' | 'purple';
    beforeHex?: string;
    afterHex?: string;
  };
  textDiff?: {
    tokens: TextDiffToken[];
    beforeText: string;
    afterText: string;
    isFullAdd: boolean;
    isFullRemove: boolean;
    showCompactComparison: boolean;
  };
  listDiff?: {
    added: string[];
    removed: string[];
    unchangedCount: number;
    reordered: boolean;
    currentItems: string[];
  };
  structuredDiff?: {
    changes: StructuredChangeItem[];
    unchangedCount: number;
  };
}

export const normalizeAuditValue = (input: unknown): unknown => {
  if (input === null || input === undefined) return undefined;
  if (typeof input === 'string') {
    const t = input.trim();
    return t === '' ? undefined : t;
  }
  if (Array.isArray(input)) {
    const arr = input.map(normalizeAuditValue).filter(v => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      if (key === '_id' || key === '__v') continue;
      const n = normalizeAuditValue(obj[key]);
      if (n !== undefined) out[key] = n;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return input;
};

/** True when the log represents a real content change (not metadata noise). */
export function isMeaningfulAuditLog(log: AuditLogDto | null | undefined): boolean {
  return JSON.stringify(normalizeAuditValue(log?.previousValue)) !== JSON.stringify(normalizeAuditValue(log?.newValue));
}

/** Filters out no-op entries and returns logs newest first. */
export function cleanAuditLogs(logs: AuditLogDto[] | null | undefined): AuditLogDto[] {
  return (logs || []).filter(isMeaningfulAuditLog);
}

/** Legacy entries stored the raw numeric user id; show it as a readable label. */
export function formatAuditActor(actor: unknown): string {
  const value = String(actor ?? '').trim();
  if (!value) return 'Admin';
  return /^\d+$/.test(value) ? `Admin #${value}` : value;
}

/** Formats tracked backend PracticeArea field names into admin-friendly labels. */
export function formatAuditField(field: string): string {
  if (!field) return 'Practice Area';
  const map: Record<string, string> = {
    name: 'Practice Area Name',
    name_hi: 'Hindi Name',
    description: 'Statutory Description',
    description_hi: 'Statutory Description (Hindi)',
    simpleDescription: 'Plain-Language Description',
    simpleDescription_hi: 'Plain-Language Description (Hindi)',
    tagline: 'Public Tagline',
    simpleTagline: 'Plain-Language Tagline',
    category: 'Category',
    icon: 'Catalog Icon',
    accent: 'Card Theme Color',
    subfields: 'Specialization Subfields',
    relevantActs: 'Linked Bare Acts',
    typicalForums: 'Courts & Forums',
    aliases: 'Search Aliases',
    faqs: 'FAQs',
    forumJourney: 'Procedural Roadmap',
    documentsChecklist: 'Documents Checklist',
    isPublished: 'Portal Visibility',
    popular: 'Popular Badge',
    isFeatured: 'Featured Spotlight',
    sortOrder: 'Priority Rank',
    bulk_import: 'Bulk Catalog Import',
    created: 'Practice Area Created',
    deleted: 'Practice Area Deleted'
  };
  return map[field] || field.replace(/_/g, ' ').replace(/([A-Z])/g, ' $1').replace(/^./, str => str.toUpperCase()).trim();
}

export function pluralizeCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function mergeTokens(tokens: TextDiffToken[]): TextDiffToken[] {
  const merged: TextDiffToken[] = [];
  for (const tok of tokens) {
    if (!tok.text) continue;
    const last = merged[merged.length - 1];
    if (last && last.type === tok.type) {
      last.text += tok.text;
    } else {
      merged.push({ type: tok.type, text: tok.text });
    }
  }
  return merged;
}

/** Separates leading/trailing whitespace from added/removed pills for crisp inline rendering. */
function polishTokenWhitespace(tokens: TextDiffToken[]): TextDiffToken[] {
  const out: TextDiffToken[] = [];
  for (const tok of tokens) {
    if (tok.type === 'same' || !tok.text.trim()) {
      out.push(tok);
      continue;
    }
    const leadMatch = tok.text.match(/^(\s+)([\s\S]*)$/);
    let core = tok.text;
    if (leadMatch) {
      out.push({ type: 'same', text: leadMatch[1] });
      core = leadMatch[2];
    }
    const trailMatch = core.match(/^([\s\S]*?)(\s+)$/);
    if (trailMatch) {
      out.push({ type: tok.type, text: trailMatch[1] });
      out.push({ type: 'same', text: trailMatch[2] });
    } else {
      out.push({ type: tok.type, text: core });
    }
  }
  return mergeTokens(out);
}

/** Word-level LCS diff (with O(n) prefix/suffix fallback for very long text). */
export function computeInlineTextDiff(before: string, after: string): TextDiffToken[] {
  if (before === '' && after === '') return [];
  if (before === '') return [{ type: 'added', text: after }];
  if (after === '') return [{ type: 'removed', text: before }];
  if (before === after) return [{ type: 'same', text: before }];

  const aTokens = before.match(/\S+|\s+/g) || [before];
  const bTokens = after.match(/\S+|\s+/g) || [after];
  const m = aTokens.length;
  const n = bTokens.length;

  if (m * n <= 60000) {
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (aTokens[i] === bTokens[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    const raw: TextDiffToken[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aTokens[i] === bTokens[j]) {
        raw.push({ type: 'same', text: aTokens[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        raw.push({ type: 'removed', text: aTokens[i] });
        i++;
      } else {
        raw.push({ type: 'added', text: bTokens[j] });
        j++;
      }
    }
    while (i < m) raw.push({ type: 'removed', text: aTokens[i++] });
    while (j < n) raw.push({ type: 'added', text: bTokens[j++] });
    return polishTokenWhitespace(mergeTokens(raw));
  }

  // Fallback for huge paragraphs: common prefix + common suffix
  let prefix = 0;
  while (prefix < m && prefix < n && aTokens[prefix] === bTokens[prefix]) prefix++;
  let suffix = 0;
  while (suffix < m - prefix && suffix < n - prefix && aTokens[m - 1 - suffix] === bTokens[n - 1 - suffix]) suffix++;

  const raw: TextDiffToken[] = [];
  if (prefix > 0) raw.push({ type: 'same', text: aTokens.slice(0, prefix).join('') });
  if (m - prefix - suffix > 0) raw.push({ type: 'removed', text: aTokens.slice(prefix, m - suffix).join('') });
  if (n - prefix - suffix > 0) raw.push({ type: 'added', text: bTokens.slice(prefix, n - suffix).join('') });
  if (suffix > 0) raw.push({ type: 'same', text: aTokens.slice(m - suffix).join('') });
  return polishTokenWhitespace(mergeTokens(raw));
}

export function getActionBadgeClass(tone: AuditEntryView['actionTone']): string {
  switch (tone) {
    case 'emerald':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    case 'rose':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    case 'amber':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    case 'indigo':
      return 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30';
    default:
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
}

export function getStatusPillClass(
  tone: 'slate' | 'rose' | 'amber' | 'indigo' | 'emerald' | 'purple'
): string {
  switch (tone) {
    case 'emerald':
      return 'bg-emerald-500/15 text-emerald-200 border-emerald-500/30';
    case 'rose':
      return 'bg-rose-500/15 text-rose-200 border-rose-500/30';
    case 'amber':
      return 'bg-amber-500/15 text-amber-200 border-amber-500/30';
    case 'indigo':
      return 'bg-indigo-500/15 text-indigo-200 border-indigo-500/30';
    case 'purple':
      return 'bg-purple-500/15 text-purple-200 border-purple-500/30';
    default:
      return 'bg-slate-800/90 text-slate-300 border-white/10';
  }
}

export function getDiffTokenClass(type: TextDiffToken['type']): string {
  if (type === 'removed') {
    return 'bg-rose-500/20 text-rose-200 line-through decoration-rose-400/80 px-1 py-0.5 rounded mx-0.5';
  }
  if (type === 'added') {
    return 'bg-emerald-500/20 text-emerald-200 font-semibold px-1 py-0.5 rounded mx-0.5 border border-emerald-500/30';
  }
  return 'text-slate-300';
}