import { firstValueFrom, forkJoin } from 'rxjs';
import { AdminApiService } from '../../core/admin-api.service';
import { ExportConfig } from '../../shared/components/export-modal/export-modal.component';
import { CsvExporter } from '../../core/utils/csv-exporter';
import { exportSheetToXlsx } from '../../core/utils/spreadsheet.utils';
import {
  PracticeAreaAdminItem,
  PracticeAreaListResponse,
  PracticeAreaQueryParams,
  computeHealthScore
} from './practice-areas.models';
import { sanitizePracticeArea } from './practice-areas-options.utils';

export const PRACTICE_AREA_EXPORT_COLUMNS = [
  { key: 'name', label: 'Practice Area Name' },
  { key: 'name_hi', label: 'Hindi Name' },
  { key: 'id', label: 'Slug / ID' },
  { key: 'category', label: 'Discipline / Category' },
  { key: 'tagline', label: 'Tagline' },
  { key: 'description', label: 'Full Description' },
  { key: 'isPublished', label: 'Published Status' },
  { key: 'popular', label: 'Popular Flag' },
  { key: 'isFeatured', label: 'Featured Flag' },
  { key: 'sortOrder', label: 'Priority Rank' },
  { key: 'advocateCount', label: 'Advocates Supply' },
  { key: 'avgRating', label: 'Avg Client Rating' },
  { key: 'avgExperience', label: 'Avg Experience (Yrs)' },
  { key: 'medianFee', label: 'Median Fee (₹)' },
  { key: 'healthScore', label: 'Content Health %' },
  { key: 'faqCount', label: 'FAQ Count' },
  { key: 'stageCount', label: 'Procedure Stage Count' },
  { key: 'docCount', label: 'Checklist Doc Count' },
  { key: 'viewCount', label: 'Catalog Views' },
  { key: 'ctaCount', label: 'CTA Clicks' },
  { key: 'subfields', label: 'Subfields / Domains' },
  { key: 'relevantActs', label: 'Relevant Bare Acts' },
  { key: 'typicalForums', label: 'Typical Forums / Courts' },
  { key: 'aliases', label: 'Search Aliases' },
  { key: 'createdAt', label: 'Created Date' },
  { key: 'updatedAt', label: 'Last Updated' }
];

interface ExportColumnSpec {
  header: string;
  extractText: (a: PracticeAreaAdminItem) => string | number;
  extractTyped: (a: PracticeAreaAdminItem) => string | number | boolean | string[];
}

const EXPORT_COLUMN_MAP: Record<string, ExportColumnSpec> = {
  name: { header: 'Practice Area Name', extractText: a => a.name || '', extractTyped: a => a.name || '' },
  name_hi: { header: 'Hindi Name', extractText: a => a.name_hi || '', extractTyped: a => a.name_hi || '' },
  id: { header: 'Slug / ID', extractText: a => a.id || '', extractTyped: a => a.id || '' },
  category: { header: 'Category', extractText: a => a.category || '', extractTyped: a => a.category || '' },
  tagline: { header: 'Tagline', extractText: a => a.tagline || '', extractTyped: a => a.tagline || '' },
  description: { header: 'Description', extractText: a => a.description || '', extractTyped: a => a.description || '' },
  isPublished: { header: 'Published Status', extractText: a => a.isPublished ? 'Published' : 'Draft', extractTyped: a => !!a.isPublished },
  popular: { header: 'Popular', extractText: a => a.popular ? 'Yes' : 'No', extractTyped: a => !!a.popular },
  isFeatured: { header: 'Featured', extractText: a => a.isFeatured ? 'Yes' : 'No', extractTyped: a => !!a.isFeatured },
  sortOrder: { header: 'Priority Rank', extractText: a => a.sortOrder || 0, extractTyped: a => a.sortOrder || 0 },
  advocateCount: { header: 'Advocates Supply', extractText: a => a.advocateCount || 0, extractTyped: a => a.advocateCount || 0 },
  avgRating: { header: 'Avg Rating', extractText: a => a.avgRating ? Number(a.avgRating.toFixed(1)) : 0, extractTyped: a => a.avgRating || 0 },
  avgExperience: { header: 'Avg Experience (Yrs)', extractText: a => a.avgExperience || 0, extractTyped: a => a.avgExperience || 0 },
  medianFee: { header: 'Median Fee (INR)', extractText: a => a.feeRange?.median || 0, extractTyped: a => a.feeRange?.median || 0 },
  healthScore: {
    header: 'Content Health %',
    extractText: a => `${(a.health || computeHealthScore(a)).score}%`,
    extractTyped: a => (a.health || computeHealthScore(a)).score
  },
  faqCount: { header: 'FAQ Count', extractText: a => (a.faqs || []).length, extractTyped: a => (a.faqs || []).length },
  stageCount: { header: 'Procedure Stage Count', extractText: a => (a.forumJourney || []).length, extractTyped: a => (a.forumJourney || []).length },
  docCount: { header: 'Checklist Doc Count', extractText: a => (a.documentsChecklist || []).length, extractTyped: a => (a.documentsChecklist || []).length },
  viewCount: { header: 'Catalog Views', extractText: a => a.viewCount || 0, extractTyped: a => a.viewCount || 0 },
  ctaCount: { header: 'CTA Clicks', extractText: a => a.ctaCount || 0, extractTyped: a => a.ctaCount || 0 },
  subfields: { header: 'Subfields', extractText: a => (a.subfields || []).join('; '), extractTyped: a => a.subfields || [] },
  relevantActs: { header: 'Relevant Acts', extractText: a => (a.relevantActs || []).join('; '), extractTyped: a => a.relevantActs || [] },
  typicalForums: { header: 'Typical Forums', extractText: a => (a.typicalForums || []).join('; '), extractTyped: a => a.typicalForums || [] },
  aliases: { header: 'Search Aliases', extractText: a => (a.aliases || []).join('; '), extractTyped: a => a.aliases || [] },
  createdAt: { header: 'Created Date', extractText: a => a.createdAt ? new Date(a.createdAt).toISOString() : '', extractTyped: a => a.createdAt || '' },
  updatedAt: { header: 'Last Updated', extractText: a => a.updatedAt ? new Date(a.updatedAt).toISOString() : '', extractTyped: a => a.updatedAt || '' }
};

/** Exports a prepared slice of practice areas to CSV, XLSX, or JSON and returns a user-facing summary. */
export async function runPracticeAreasExport(
  config: ExportConfig,
  dataToExport: PracticeAreaAdminItem[]
): Promise<string> {
  const activeKeys = config.columns.filter(k => Boolean(EXPORT_COLUMN_MAP[k]));
  const activeCols = activeKeys.map(k => EXPORT_COLUMN_MAP[k]);
  const headers = activeCols.map(c => c.header);
  const timestamp = new Date().toISOString().slice(0, 10);

  if (config.format === 'csv') {
    const rows = dataToExport.map(item => activeCols.map(c => c.extractText(item)));
    CsvExporter.export('practice_areas_catalog', headers, rows);
    return `Exported ${dataToExport.length} practice areas to CSV.`;
  }

  if (config.format === 'xlsx') {
    const rows = dataToExport.map(item => activeCols.map(c => c.extractText(item)));
    await exportSheetToXlsx({
      fileName: `practice_areas_catalog_${timestamp}.xlsx`,
      sheetName: 'Practice Areas',
      headers,
      rows
    });
    return `Exported ${dataToExport.length} practice areas to Excel (.xlsx).`;
  }

  const jsonPayload = dataToExport.map(a => {
    const obj: Record<string, string | number | boolean | string[]> = {};
    activeKeys.forEach(col => {
      obj[col] = EXPORT_COLUMN_MAP[col].extractTyped(a);
    });
    return obj;
  });
  const blob = new Blob([JSON.stringify(jsonPayload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `practice_areas_catalog_${timestamp}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Defer revocation briefly so browsers with async download handoff do not truncate the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return `Exported ${dataToExport.length} practice areas to JSON.`;
}

/** Fetches all pages sequentially-then-parallel when exporting filtered or full-catalog scopes. */
async function fetchPagedExportItems(
  fetchPage: (page: number, pageSize: number) => ReturnType<AdminApiService['getPracticeAreas']>,
  pageSize = 100
): Promise<PracticeAreaAdminItem[]> {
  const firstRes: PracticeAreaListResponse = await firstValueFrom(fetchPage(1, pageSize));
  const totalPages = Math.max(1, firstRes?.totalPages || Math.ceil((firstRes?.total || 0) / pageSize));
  let all: PracticeAreaAdminItem[] = Array.isArray(firstRes?.data) ? [...firstRes.data] : [];
  if (totalPages > 1) {
    const restCalls = Array.from({ length: totalPages - 1 }, (_, i) => fetchPage(i + 2, pageSize));
    const restResults = await firstValueFrom(forkJoin(restCalls));
    for (const r of restResults) {
      if (Array.isArray(r?.data)) all = all.concat(r.data);
    }
  }
  return all.map(a => {
    const clean = sanitizePracticeArea(a);
    return { ...clean, health: computeHealthScore(clean) };
  });
}

/** Resolves the requested export scope (selected, filtered, or full catalog) and triggers download. */
export async function exportPracticeAreasCatalog(params: {
  api: AdminApiService;
  config: ExportConfig;
  enrichedAreas: PracticeAreaAdminItem[];
  currentAreasCount: number;
  selectedIds: Set<string>;
  isFilterActive: boolean;
  totalFiltered: number;
  totalCatalog: number;
  buildListParams: (page?: number, limit?: number) => PracticeAreaQueryParams;
}): Promise<string | null> {
  let dataToExport: PracticeAreaAdminItem[] = params.enrichedAreas;

  if (params.config.scope === 'selected' && params.selectedIds.size > 0) {
    dataToExport = params.enrichedAreas.filter(a => params.selectedIds.has(a.id));
  } else if (params.config.scope === 'filtered' && params.isFilterActive) {
    if (params.totalFiltered > params.currentAreasCount) {
      dataToExport = await fetchPagedExportItems((p, lim) =>
        params.api.getPracticeAreas(params.buildListParams(p, lim))
      );
    }
  } else if (
    params.config.scope === 'all' &&
    (params.currentAreasCount < params.totalCatalog || params.isFilterActive)
  ) {
    const fetched = await fetchPagedExportItems((p, lim) =>
      params.api.getPracticeAreas({ page: p, limit: lim })
    );
    if (fetched.length > 0) dataToExport = fetched;
  }

  if (!dataToExport || dataToExport.length === 0) {
    return null;
  }

  return runPracticeAreasExport(params.config, dataToExport);
}