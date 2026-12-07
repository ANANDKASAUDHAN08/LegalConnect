import { SelectOption } from '../../shared/components/select/select.component';
import { ColumnDef } from '../../shared/components/column-customizer/column-customizer.component';
import {
  EnrichedPracticeArea,
  PracticeAreaAdminItem,
  PracticeAreaAdvocateFilter,
  PracticeAreaColumns,
  PracticeAreaFacets,
  PracticeAreaHealthFilter,
  PracticeAreaSortField,
  PracticeAreaStatusFilter
} from './practice-areas.models';

export const PRACTICE_AREA_COLUMN_DEFS: ColumnDef[] = [
  { key: 'order', label: 'Priority / Order' },
  { key: 'area', label: 'Practice Area' },
  { key: 'health', label: 'Health Score' },
  { key: 'advocates', label: 'Advocates Supply' },
  { key: 'rating', label: 'Rating & Experience' },
  { key: 'fees', label: 'Fee Range' },
  { key: 'dimensions', label: 'Dimensions & Content' },
  { key: 'status', label: 'Publication Status' }
];

export const DEFAULT_PRACTICE_AREA_COLUMNS: PracticeAreaColumns = {
  order: true,
  area: true,
  health: true,
  advocates: true,
  rating: true,
  fees: true,
  dimensions: true,
  status: true
};

export const PRACTICE_AREA_SORT_OPTIONS: SelectOption[] = [
  { label: 'Order: Priority', value: 'sortOrder', icon: 'hash' },
  { label: 'Order: Name', value: 'name', icon: 'type' },
  { label: 'Order: Lawyers', value: 'advocates', icon: 'users' },
  { label: 'Order: Health', value: 'health', icon: 'activity' },
  { label: 'Order: Rating', value: 'rating', icon: 'star' },
  { label: 'Order: Views', value: 'views', icon: 'eye' }
];

export const ALLOWED_STATUS_FILTERS: ReadonlySet<string> = new Set<PracticeAreaStatusFilter>([
  'all', 'published', 'draft', 'featured', 'popular', 'sensitive', 'low-health'
]);

export const ALLOWED_HEALTH_FILTERS: ReadonlySet<string> = new Set<PracticeAreaHealthFilter>([
  'all', 'needs-work', 'good', 'excellent', 'missing-hi', 'missing-simple', 'missing-faqs', 'missing-acts'
]);

export const ALLOWED_ADVOCATE_FILTERS: ReadonlySet<string> = new Set<PracticeAreaAdvocateFilter>([
  'all', 'zero', 'has', 'high'
]);

export const ALLOWED_SORT_FIELDS: ReadonlySet<string> = new Set<PracticeAreaSortField>([
  'sortOrder', 'name', 'advocates', 'rating', 'health', 'views'
]);

/**
 * Merges incoming API or partial practice-area data with sane defaults and fallback preservation.
 */
export function sanitizePracticeArea(
  a: Partial<PracticeAreaAdminItem>,
  fallback?: PracticeAreaAdminItem
): PracticeAreaAdminItem {
  return {
    ...(fallback || {}),
    ...a,
    id: a.id ?? fallback?.id ?? '',
    version: a.version ?? fallback?.version ?? 1,
    name: a.name ?? fallback?.name ?? '',
    name_hi: a.name_hi ?? '',
    category: a.category || fallback?.category || 'General',
    description: a.description ?? '',
    description_hi: a.description_hi ?? '',
    tagline: a.tagline ?? '',
    simpleDescription: a.simpleDescription ?? '',
    simpleDescription_hi: a.simpleDescription_hi ?? '',
    simpleTagline: a.simpleTagline ?? '',
    accent: a.accent || 'blue',
    icon: a.icon || 'scale',
    subfields: Array.isArray(a.subfields) ? a.subfields : [],
    relevantActs: Array.isArray(a.relevantActs) ? a.relevantActs : [],
    typicalForums: Array.isArray(a.typicalForums) ? a.typicalForums : [],
    aliases: Array.isArray(a.aliases) ? a.aliases : [],
    faqs: Array.isArray(a.faqs) ? a.faqs : [],
    forumJourney: Array.isArray(a.forumJourney) ? a.forumJourney : [],
    documentsChecklist: Array.isArray(a.documentsChecklist) ? a.documentsChecklist : [],
    advocateCount: a.advocateCount ?? fallback?.advocateCount ?? 0,
    verifiedCount: a.verifiedCount ?? fallback?.verifiedCount ?? 0,
    avgExperience: a.avgExperience ?? fallback?.avgExperience ?? 0,
    avgRating: a.avgRating ?? fallback?.avgRating ?? 0,
    feeRange: a.feeRange ?? fallback?.feeRange ?? { min: 0, median: 0, max: 0 },
    topCities: Array.isArray(a.topCities) ? a.topCities : (fallback?.topCities || []),
    availableCount: a.availableCount ?? fallback?.availableCount ?? 0,
    alertSubscriptionsCount: a.alertSubscriptionsCount ?? fallback?.alertSubscriptionsCount ?? 0,
    landmarkCount: a.landmarkCount ?? fallback?.landmarkCount ?? 0,
    featuredLawyers: a.featuredLawyers ?? fallback?.featuredLawyers,
    resolvedActs: a.resolvedActs ?? fallback?.resolvedActs,
    landmarkDecisions: a.landmarkDecisions ?? fallback?.landmarkDecisions,
    createdAt: a.createdAt || fallback?.createdAt || '',
    updatedAt: a.updatedAt || fallback?.updatedAt || '',
    popular: !!a.popular,
    isFeatured: !!a.isFeatured,
    isPublished: a.isPublished !== false,
    sortOrder: a.sortOrder ?? 0
  };
}

/** Builds category filter dropdown options with live facet or client-computed counts. */
export function buildCategoryOptions(
  cats: string[],
  facets: PracticeAreaFacets | null,
  allAreas: EnrichedPracticeArea[]
): SelectOption[] {
  const catCounts: Record<string, number> = facets?.categories || {};
  const totalAll = facets?.totalCatalog ?? allAreas.length;
  return [
    { label: 'All Categories', value: 'All', icon: 'layers', count: totalAll },
    ...cats.filter(c => c !== 'All').map(c => ({
      label: c,
      value: c,
      icon: 'briefcase',
      count: facets ? (catCounts[c] || 0) : allAreas.filter(a => (a.category || '').toLowerCase() === c.toLowerCase()).length
    }))
  ];
}

export function buildStatusOptions(
  facets: PracticeAreaFacets | null,
  all: EnrichedPracticeArea[]
): SelectOption[] {
  const f = facets?.status;
  return [
    { label: 'All Statuses', value: 'all', icon: 'layers', count: f?.all ?? all.length },
    { label: 'Published', value: 'published', icon: 'check-circle', color: '#10b981', count: f?.published ?? all.filter(a => a.isPublished).length },
    { label: 'Draft', value: 'draft', icon: 'eye-off', color: '#94a3b8', count: f?.draft ?? all.filter(a => !a.isPublished).length },
    { label: 'Popular', value: 'popular', icon: 'star', color: '#f59e0b', count: f?.popular ?? all.filter(a => a.popular).length },
    { label: 'Featured', value: 'featured', icon: 'sparkles', color: '#a855f7', count: f?.featured ?? all.filter(a => a.isFeatured).length },
    { label: 'Discreet', value: 'sensitive', icon: 'shield', color: '#f43f5e', count: f?.sensitive ?? all.filter(a => a.isSensitive).length }
  ];
}

export function buildHealthOptions(
  facets: PracticeAreaFacets | null,
  all: EnrichedPracticeArea[]
): SelectOption[] {
  const f = facets?.health;
  return [
    { label: 'All Completeness', value: 'all', icon: 'activity', count: f?.all ?? all.length },
    { label: 'Needs Work (<70%)', value: 'needs-work', icon: 'alert-triangle', color: '#f43f5e', count: f?.needsWork ?? all.filter(a => a.health.score < 70).length },
    { label: 'Good (70–79%)', value: 'good', icon: 'clock', color: '#f59e0b', count: f?.good ?? all.filter(a => a.health.score >= 70 && a.health.score < 80).length },
    { label: 'Excellent (≥80%)', value: 'excellent', icon: 'check', color: '#10b981', count: f?.excellent ?? all.filter(a => a.health.score >= 80).length },
    { label: 'Missing Hindi', value: 'missing-hi', icon: 'globe', color: '#06b6d4', count: f?.missingHi ?? all.filter(a => !a.name_hi || !a.description_hi).length },
    { label: 'Missing Plain Copy', value: 'missing-simple', icon: 'book', color: '#3b82f6', count: f?.missingSimple ?? all.filter(a => !a.simpleDescription || a.simpleDescription.length < 10).length },
    { label: 'Missing 2nd FAQ', value: 'missing-faqs', icon: 'help-circle', color: '#8b5cf6', count: f?.missingFaqs ?? all.filter(a => !a.faqs || a.faqs.length < 2).length },
    { label: 'Missing Bare Acts', value: 'missing-acts', icon: 'book-open', color: '#eab308', count: f?.missingActs ?? all.filter(a => !a.relevantActs || a.relevantActs.length < 2).length }
  ];
}

export function buildAdvocateOptions(
  facets: PracticeAreaFacets | null,
  all: EnrichedPracticeArea[]
): SelectOption[] {
  const f = facets?.advocates;
  return [
    { label: 'All Supply', value: 'all', icon: 'users', count: f?.all ?? all.length },
    { label: 'Zero Lawyers (Gaps)', value: 'zero', icon: 'alert-circle', color: '#f43f5e', count: f?.zero ?? all.filter(a => (a.advocateCount || 0) === 0).length },
    { label: 'Has Lawyers (1+)', value: 'has', icon: 'user-check', color: '#10b981', count: f?.has ?? all.filter(a => (a.advocateCount || 0) > 0).length },
    { label: 'High Supply (4+)', value: 'high', icon: 'award', color: '#6366f1', count: f?.high ?? all.filter(a => (a.advocateCount || 0) >= 4).length }
  ];
}

/** Builds active filter summary pills rendered above the directory list. */
export function buildActiveFilterPills(params: {
  search: string;
  filterCategory: string;
  filterStatus: string;
  filterHealth: string;
  filterAdvocates: string;
  filterSortOrderPinned: boolean;
  statusOptions: SelectOption[];
  healthOptions: SelectOption[];
  advocateOptions: SelectOption[];
}): { key: string; prefix: string; value: string; label: string; icon: string }[] {
  const pills: { key: string; prefix: string; value: string; label: string; icon: string }[] = [];
  const trimmedSearch = params.search.trim();
  if (trimmedSearch) {
    const value = `"${trimmedSearch}"`;
    pills.push({ key: 'search', prefix: 'Search', value, label: `Search: ${value}`, icon: 'search' });
  }
  if (params.filterCategory !== 'All') {
    pills.push({
      key: 'category',
      prefix: 'Category',
      value: params.filterCategory,
      label: `Category: ${params.filterCategory}`,
      icon: 'briefcase'
    });
  }
  if (params.filterStatus !== 'all') {
    const opt = params.statusOptions.find(o => o.value === params.filterStatus);
    const value = opt?.label || params.filterStatus;
    pills.push({ key: 'status', prefix: 'Status', value, label: `Status: ${value}`, icon: 'check-circle' });
  }
  if (params.filterHealth !== 'all') {
    const opt = params.healthOptions.find(o => o.value === params.filterHealth);
    const value = opt?.label || params.filterHealth;
    pills.push({ key: 'health', prefix: 'Health', value, label: `Health: ${value}`, icon: 'activity' });
  }
  if (params.filterAdvocates !== 'all') {
    const opt = params.advocateOptions.find(o => o.value === params.filterAdvocates);
    const value = opt?.label || params.filterAdvocates;
    pills.push({ key: 'advocates', prefix: 'Supply', value, label: `Supply: ${value}`, icon: 'users' });
  }
  if (params.filterSortOrderPinned) {
    const value = 'Pinned (#1+) Only';
    pills.push({ key: 'pinned', prefix: 'Priority', value, label: `Priority: ${value}`, icon: 'hash' });
  }
  return pills;
}

/** Normalizes free-form search terms or advocate tags into Title Case for creation drafts. */
export function titleCaseText(str: string): string {
  if (!str) return '';
  return str
    .split(' ')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}