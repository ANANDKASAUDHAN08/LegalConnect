import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { shareReplay, tap } from 'rxjs/operators';
import { SwrCacheService } from './admin-swr-cache.service';
import { environment } from '../../../environments/environment';

import {
  BareAct,
  CreateActPayload,
  EditMetaPayload,
  ApiResponse,
  UpdateSectionPayload,
  AiTranslateSectionRequest,
  AiTranslateSectionResponse,
  AiEnhanceSectionRequest,
  AiEnhanceSectionResponse,
  PinnedSectionsResponse,
  TogglePinnedSectionResponse,
  ToggleFavoriteResponse,
  LegalResourceItem,
  HelplineItem
} from '../../pages/legal-content/legal-content.models';
import {
  AiSearchResourcesResponse,
  ContentListResponse,
  EmergencyScenarioDto,
  HelplineMetrics,
  ResourceAnalyticsDto,
  ResourceBatchImportResponse,
  ResourceBatchValidationResponse,
  ResourceDuplicatesResponse,
  ResourceGeoJsonResponse,
  ResourceSummaryDto,
  RightMutationResponse,
  RightsAnalyticsDto,
  RightScenarioMutationResponse,
  StatutoryRightDto,
  TemplateItem
} from '../models/admin.models';

export type BareActsListPayload = ApiResponse<BareAct[]> | BareAct[] | { data?: BareAct[]; acts?: BareAct[]; items?: BareAct[] };

function buildHttpParams(params: object): HttpParams {
  let httpParams = new HttpParams();
  for (const [key, val] of Object.entries(params)) {
    if (val !== null && val !== undefined && val !== '') {
      httpParams = httpParams.set(key, typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean' ? val : String(val));
    }
  }
  return httpParams;
}
import {
  PracticeAreaActionResponse,
  PracticeAreaAnalyticsResponse,
  PracticeAreaBulkDeleteResponse,
  PracticeAreaBulkStatusResponse,
  PracticeAreaDemandGapsResponse,
  PracticeAreaDetailResponse,
  PracticeAreaHistoryResponse,
  PracticeAreaImportResponse,
  PracticeAreaListResponse,
  PracticeAreaLookupResponse,
  PracticeAreaMutationResponse,
  PracticeAreaQueryParams,
  PracticeAreaToggleResponse
} from '../../pages/practice-areas/practice-areas.models';

@Injectable({ providedIn: 'root' })
export class AdminContentService {
  private readonly NODE_API = environment.nodeUrl;
  private helplinesCache$?: Observable<ApiResponse<HelplineItem[]>>;
  private actDetailCache = new Map<string, Observable<BareAct>>();

  constructor(
    private http: HttpClient,
    public swrCache: SwrCacheService
  ) { }

  getCachedHelplines(params: object = {}): ContentListResponse<HelplineItem, HelplineMetrics> | null {
    return this.swrCache.get<ContentListResponse<HelplineItem, HelplineMetrics>>('helplines', params as Record<string, unknown>);
  }

  clearHelplinesCache(): void {
    this.swrCache.invalidate('helplines');
  }

  getCachedTemplates(params: object = {}): ContentListResponse<TemplateItem> | null {
    return this.swrCache.get<ContentListResponse<TemplateItem>>('templates', params as Record<string, unknown>);
  }

  clearTemplatesCache(): void {
    this.swrCache.invalidate('templates');
  }

  // -- Legal Content (Bare Acts & Sections) --
  getActs(): Observable<BareActsListPayload> {
    return this.http.get<BareActsListPayload>(`${this.NODE_API}/acts?refresh=true`);
  }

  createAct(data: CreateActPayload | Partial<BareAct>): Observable<BareAct> {
    return this.http.post<BareAct>(`${this.NODE_API}/admin/acts`, data);
  }

  getActDetail(shortName: string): Observable<BareAct> {
    const key = shortName.toUpperCase();
    if (!this.actDetailCache.has(key)) {
      this.actDetailCache.set(
        key,
        this.http.get<BareAct>(`${this.NODE_API}/acts/${shortName}`).pipe(
          shareReplay({ bufferSize: 1, refCount: true })
        )
      );
    }
    return this.actDetailCache.get(key)!;
  }

  /** Invalidate cached act detail after mutations (save, delete, metadata change) */
  private invalidateActDetailCache(shortName?: string): void {
    if (shortName) {
      this.actDetailCache.delete(shortName.toUpperCase());
    } else {
      this.actDetailCache.clear();
    }
  }

  updateSection(shortName: string, sectionId: string, data: Partial<UpdateSectionPayload> | Record<string, unknown>): Observable<ApiResponse<void>> {
    this.invalidateActDetailCache(shortName);
    return this.http.put<ApiResponse<void>>(`${this.NODE_API}/admin/sections/${sectionId}`, { shortName, ...data });
  }

  translateSectionWithAi(data: AiTranslateSectionRequest): Observable<AiTranslateSectionResponse> {
    return this.http.post<AiTranslateSectionResponse>(`${this.NODE_API}/admin/ai/translate-section`, data);
  }

  enhanceSectionWithAi(data: AiEnhanceSectionRequest): Observable<AiEnhanceSectionResponse> {
    return this.http.post<AiEnhanceSectionResponse>(`${this.NODE_API}/admin/ai/enhance-section`, data);
  }

  patchActMetadata(shortName: string, data: EditMetaPayload): Observable<ApiResponse<{ actName: string; shortName: string; year: number; description: string }>> {
    this.invalidateActDetailCache(shortName);
    return this.http.patch<ApiResponse<{ actName: string; shortName: string; year: number; description: string }>>(`${this.NODE_API}/admin/acts/${shortName}/metadata`, data);
  }

  deleteAct(shortName: string): Observable<ApiResponse<void>> {
    this.invalidateActDetailCache(shortName);
    return this.http.delete<ApiResponse<void>>(`${this.NODE_API}/admin/acts/${shortName}`);
  }

  getFavorites(): Observable<ApiResponse<string[]>> {
    return this.http.get<ApiResponse<string[]>>(`${this.NODE_API}/admin/favorites`);
  }

  toggleFavorite(shortName: string): Observable<ToggleFavoriteResponse> {
    return this.http.post<ToggleFavoriteResponse>(`${this.NODE_API}/admin/favorites/toggle`, { shortName });
  }

  getPinnedSections(shortName: string): Observable<PinnedSectionsResponse> {
    return this.http.get<PinnedSectionsResponse>(`${this.NODE_API}/admin/acts/${shortName}/pinned-sections`);
  }

  togglePinnedSection(shortName: string, sectionId: string): Observable<TogglePinnedSectionResponse> {
    return this.http.post<TogglePinnedSectionResponse>(`${this.NODE_API}/admin/acts/${shortName}/pinned-sections/toggle`, { sectionId });
  }

  syncPinnedSections(shortName: string, sectionIds: string[]): Observable<ApiResponse<{ pinnedCount: number }>> {
    return this.http.post<ApiResponse<{ pinnedCount: number }>>(`${this.NODE_API}/admin/acts/${shortName}/pinned-sections/sync`, { sectionIds });
  }

  // -- Legal Resources --
  getResources(params: object = {}): Observable<ContentListResponse<LegalResourceItem, ResourceSummaryDto>> {
    const httpParams = buildHttpParams(params);
    return this.http.get<ContentListResponse<LegalResourceItem, ResourceSummaryDto>>(`${this.NODE_API}/admin/resources`, { params: httpParams });
  }

  createResource(data: Partial<LegalResourceItem>): Observable<ApiResponse<LegalResourceItem>> {
    return this.http.post<ApiResponse<LegalResourceItem>>(`${this.NODE_API}/admin/resources`, data);
  }

  updateResource(id: string, data: Partial<LegalResourceItem>): Observable<ApiResponse<LegalResourceItem>> {
    return this.http.put<ApiResponse<LegalResourceItem>>(`${this.NODE_API}/admin/resources/${id}`, data);
  }

  deleteResource(id: string): Observable<ApiResponse<void>> {
    return this.http.delete<ApiResponse<void>>(`${this.NODE_API}/admin/resources/${id}`);
  }

  validateResourceBatch(items: Array<Record<string, unknown>>): Observable<ResourceBatchValidationResponse> {
    return this.http.post<ResourceBatchValidationResponse>(`${this.NODE_API}/admin/resources/batch-validate`, { items });
  }

  importResourceBatch(items: unknown[], duplicateStrategy: string = 'skip'): Observable<ResourceBatchImportResponse> {
    return this.http.post<ResourceBatchImportResponse>(`${this.NODE_API}/admin/resources/batch-import`, { items, duplicateStrategy });
  }

  verifyResourceCycle(id: string, data: { notes?: string; verifiedBy?: string } = {}): Observable<ApiResponse<LegalResourceItem>> {
    return this.http.patch<ApiResponse<LegalResourceItem>>(`${this.NODE_API}/admin/resources/${id}/verify-cycle`, data);
  }

  resolveResourceIssues(id: string): Observable<ApiResponse<LegalResourceItem>> {
    return this.http.patch<ApiResponse<LegalResourceItem>>(`${this.NODE_API}/admin/resources/${id}/resolve-issues`, {});
  }

  bulkUpdateResourceStatus(ids: string[], status: string): Observable<ApiResponse<void>> {
    return this.http.post<ApiResponse<void>>(`${this.NODE_API}/admin/resources/bulk-status`, { ids, status });
  }

  bulkVerifyResourceCycles(ids: string[], notes?: string): Observable<ApiResponse<void>> {
    return this.http.post<ApiResponse<void>>(`${this.NODE_API}/admin/resources/bulk-verify`, { ids, notes });
  }

  bulkDeleteResources(ids: string[]): Observable<ApiResponse<void>> {
    return this.http.post<ApiResponse<void>>(`${this.NODE_API}/admin/resources/bulk-delete`, { ids });
  }

  // ── Phase 5: Analytics, Duplicates, Geocoding, AI Search, GeoJSON & Summary ──

  getResourceSummary(fresh = false): Observable<ApiResponse<ResourceSummaryDto>> {
    const params = fresh ? new HttpParams().set('fresh', 'true') : undefined;
    return this.http.get<ApiResponse<ResourceSummaryDto>>(`${this.NODE_API}/admin/resources/summary`, { params });
  }

  getResourceGeoJson(params: object = {}): Observable<ResourceGeoJsonResponse> {
    const httpParams = buildHttpParams(params);
    return this.http.get<ResourceGeoJsonResponse>(`${this.NODE_API}/admin/resources/geojson`, { params: httpParams });
  }

  getResourceAnalytics(): Observable<ApiResponse<ResourceAnalyticsDto>> {
    return this.http.get<ApiResponse<ResourceAnalyticsDto>>(`${this.NODE_API}/admin/resources/analytics`);
  }

  getResourceDuplicates(): Observable<ResourceDuplicatesResponse<LegalResourceItem>> {
    return this.http.get<ResourceDuplicatesResponse<LegalResourceItem>>(`${this.NODE_API}/admin/resources/duplicates`);
  }

  mergeResourceDuplicates(primaryId: string, duplicateId: string): Observable<ApiResponse<{ mergedId?: string }>> {
    return this.http.post<ApiResponse<{ mergedId?: string }>>(`${this.NODE_API}/admin/resources/duplicates/merge`, { primaryId, duplicateId });
  }

  geocodeMissingResources(): Observable<ApiResponse<{ updatedCount?: number; geocodedCount?: number }>> {
    return this.http.post<ApiResponse<{ updatedCount?: number; geocodedCount?: number }>>(`${this.NODE_API}/admin/resources/geocode-missing`, {});
  }

  aiSearchResources(query: string): Observable<AiSearchResourcesResponse> {
    return this.http.post<AiSearchResourcesResponse>(`${this.NODE_API}/admin/resources/ai-search`, { query });
  }

  // -- Helplines & Emergency Directories --
  getHelplines(params: object = {}): Observable<ContentListResponse<HelplineItem, HelplineMetrics>> {
    const httpParams = buildHttpParams(params);
    return this.http.get<ContentListResponse<HelplineItem, HelplineMetrics>>(`${this.NODE_API}/admin/helplines`, { params: httpParams }).pipe(
      tap(res => {
        if (res && res.success) {
          this.swrCache.set('helplines', params as Record<string, unknown>, res);
        }
      })
    );
  }

  createHelpline(data: Partial<HelplineItem>): Observable<ApiResponse<HelplineItem>> {
    return this.http.post<ApiResponse<HelplineItem>>(`${this.NODE_API}/admin/helplines`, data).pipe(
      tap(() => this.clearHelplinesCache())
    );
  }

  updateHelpline(id: string, data: Partial<HelplineItem>): Observable<ApiResponse<HelplineItem>> {
    return this.http.put<ApiResponse<HelplineItem>>(`${this.NODE_API}/admin/helplines/${id}`, data).pipe(
      tap(() => this.clearHelplinesCache())
    );
  }

  deleteHelpline(id: string): Observable<ApiResponse<void>> {
    return this.http.delete<ApiResponse<void>>(`${this.NODE_API}/admin/helplines/${id}`).pipe(
      tap(() => this.clearHelplinesCache())
    );
  }

  verifyHelplinePing(id: string, data: { notes?: string; verifiedBy?: string } = {}): Observable<ApiResponse<HelplineItem>> {
    return this.http.post<ApiResponse<HelplineItem>>(`${this.NODE_API}/admin/helplines/${id}/verify-ping`, data).pipe(
      tap(() => this.clearHelplinesCache())
    );
  }

  bulkUpdateHelplineStatus(ids: string[], isActive: boolean): Observable<ApiResponse<void>> {
    return this.http.post<ApiResponse<void>>(`${this.NODE_API}/admin/helplines/bulk-status`, { ids, isActive }).pipe(
      tap(() => this.clearHelplinesCache())
    );
  }

  // -- Template & Draft Catalog --
  getTemplates(params: object = {}): Observable<ContentListResponse<TemplateItem>> {
    const httpParams = buildHttpParams(params);
    return this.http.get<ContentListResponse<TemplateItem>>(`${this.NODE_API}/admin/templates`, { params: httpParams }).pipe(
      tap(res => {
        if (res && res.success) {
          this.swrCache.set('templates', params as Record<string, unknown>, res);
        }
      })
    );
  }

  deleteTemplate(id: string): Observable<ApiResponse<void>> {
    return this.http.delete<ApiResponse<void>>(`${this.NODE_API}/admin/templates/${id}`).pipe(
      tap(() => this.clearTemplatesCache())
    );
  }

  // -- Statutory Citizen Rights & Safeguards Catalog --
  getRights(params: object = {}): Observable<ApiResponse<StatutoryRightDto[]>> {
    const httpParams = buildHttpParams(params);
    return this.http.get<ApiResponse<StatutoryRightDto[]>>(`${this.NODE_API}/admin/rights`, { params: httpParams });
  }

  getRight(id: string): Observable<ApiResponse<StatutoryRightDto>> {
    return this.http.get<ApiResponse<StatutoryRightDto>>(`${this.NODE_API}/admin/rights/${encodeURIComponent(id)}`);
  }

  createRight(data: Partial<StatutoryRightDto>): Observable<RightMutationResponse> {
    return this.http.post<RightMutationResponse>(`${this.NODE_API}/admin/rights`, data);
  }

  updateRight(id: string, data: Partial<StatutoryRightDto>): Observable<RightMutationResponse> {
    return this.http.put<RightMutationResponse>(`${this.NODE_API}/admin/rights/${encodeURIComponent(id)}`, data);
  }

  deleteRight(id: string): Observable<RightMutationResponse> {
    return this.http.delete<RightMutationResponse>(`${this.NODE_API}/admin/rights/${encodeURIComponent(id)}`);
  }

  togglePopularRight(id: string): Observable<RightMutationResponse> {
    return this.http.patch<RightMutationResponse>(`${this.NODE_API}/admin/rights/${encodeURIComponent(id)}/toggle-popular`, {});
  }

  togglePublishRight(id: string): Observable<RightMutationResponse> {
    return this.http.patch<RightMutationResponse>(`${this.NODE_API}/admin/rights/${encodeURIComponent(id)}/toggle-publish`, {});
  }

  syncRightsCatalog(): Observable<RightMutationResponse> {
    return this.http.post<RightMutationResponse>(`${this.NODE_API}/admin/rights/sync-catalog`, {});
  }

  getRightsScenarios(): Observable<ApiResponse<EmergencyScenarioDto[]>> {
    return this.http.get<ApiResponse<EmergencyScenarioDto[]>>(`${this.NODE_API}/admin/rights/scenarios`);
  }

  createScenario(data: Partial<EmergencyScenarioDto>): Observable<RightScenarioMutationResponse> {
    return this.http.post<RightScenarioMutationResponse>(`${this.NODE_API}/admin/rights/scenarios`, data);
  }

  updateScenario(id: string, data: Partial<EmergencyScenarioDto>): Observable<RightScenarioMutationResponse> {
    return this.http.put<RightScenarioMutationResponse>(`${this.NODE_API}/admin/rights/scenarios/${encodeURIComponent(id)}`, data);
  }

  deleteScenario(id: string): Observable<RightScenarioMutationResponse> {
    return this.http.delete<RightScenarioMutationResponse>(`${this.NODE_API}/admin/rights/scenarios/${encodeURIComponent(id)}`);
  }

  aiCodifyRight(legalText: string): Observable<ApiResponse<Partial<StatutoryRightDto>>> {
    return this.http.post<ApiResponse<Partial<StatutoryRightDto>>>(`${this.NODE_API}/admin/rights/ai-codify`, { legalText });
  }

  getRightsAnalytics(): Observable<ApiResponse<RightsAnalyticsDto>> {
    return this.http.get<ApiResponse<RightsAnalyticsDto>>(`${this.NODE_API}/admin/rights/analytics`);
  }

  // ──────────────────────────────────────────────────
  // Practice Areas Admin CRUD
  // ──────────────────────────────────────────────────

  getPracticeAreas(params: PracticeAreaQueryParams = {}): Observable<PracticeAreaListResponse> {
    let p = new HttpParams();
    if (params.page) p = p.set('page', params.page);
    if (params.limit) p = p.set('limit', params.limit);
    if (params.search) p = p.set('search', params.search);
    if (params.category) p = p.set('category', params.category);
    if (params.status && params.status !== 'all') p = p.set('status', params.status);
    if (params.health && params.health !== 'all') p = p.set('health', params.health);
    if (params.advocates && params.advocates !== 'all') p = p.set('advocates', params.advocates);
    if (params.pinned) p = p.set('pinned', 'true');
    if (params.sortBy) p = p.set('sortBy', params.sortBy);
    if (params.sortDir) p = p.set('sortDir', params.sortDir);
    return this.http.get<PracticeAreaListResponse>(`${this.NODE_API}/admin/practice-areas`, { params: p });
  }

  getPracticeAreasLookup(): Observable<PracticeAreaLookupResponse> {
    return this.http.get<PracticeAreaLookupResponse>(`${this.NODE_API}/admin/practice-areas/lookup`);
  }

  getPracticeArea(id: string): Observable<PracticeAreaDetailResponse> {
    return this.http.get<PracticeAreaDetailResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}`);
  }

  createPracticeArea(data: Record<string, unknown>): Observable<PracticeAreaMutationResponse> {
    return this.http.post<PracticeAreaMutationResponse>(`${this.NODE_API}/admin/practice-areas`, data);
  }

  updatePracticeArea(id: string, data: Record<string, unknown>): Observable<PracticeAreaMutationResponse> {
    return this.http.put<PracticeAreaMutationResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}`, data);
  }

  deletePracticeArea(id: string): Observable<PracticeAreaActionResponse> {
    return this.http.delete<PracticeAreaActionResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}`);
  }

  togglePopularPracticeArea(id: string): Observable<PracticeAreaToggleResponse> {
    return this.http.patch<PracticeAreaToggleResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}/toggle-popular`, {});
  }

  togglePublishPracticeArea(id: string): Observable<PracticeAreaToggleResponse> {
    return this.http.patch<PracticeAreaToggleResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}/toggle-publish`, {});
  }

  toggleFeaturedPracticeArea(id: string): Observable<PracticeAreaToggleResponse> {
    return this.http.patch<PracticeAreaToggleResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}/toggle-featured`, {});
  }

  backfillPracticeAreaAliases(): Observable<PracticeAreaActionResponse> {
    return this.http.patch<PracticeAreaActionResponse>(`${this.NODE_API}/admin/practice-areas/backfill-aliases`, {});
  }

  getPracticeAreaAnalytics(): Observable<PracticeAreaAnalyticsResponse> {
    return this.http.get<PracticeAreaAnalyticsResponse>(`${this.NODE_API}/admin/practice-areas/analytics`);
  }

  getPracticeAreaDemandGaps(): Observable<PracticeAreaDemandGapsResponse> {
    return this.http.get<PracticeAreaDemandGapsResponse>(`${this.NODE_API}/admin/practice-areas/demand-gaps`);
  }

  dismissPracticeAreaDemandGap(id: string): Observable<PracticeAreaActionResponse> {
    return this.http.delete<PracticeAreaActionResponse>(`${this.NODE_API}/admin/practice-areas/demand-gaps/${encodeURIComponent(id)}`);
  }

  addPracticeAreaAlias(id: string, alias: string): Observable<PracticeAreaToggleResponse> {
    return this.http.patch<PracticeAreaToggleResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}/aliases`, { alias });
  }

  reorderPracticeAreas(items: { id: string; sortOrder: number }[], offset = 0): Observable<PracticeAreaActionResponse> {
    return this.http.patch<PracticeAreaActionResponse>(`${this.NODE_API}/admin/practice-areas/reorder`, { items, offset });
  }

  autoSequencePracticeAreas(): Observable<PracticeAreaActionResponse> {
    return this.http.patch<PracticeAreaActionResponse>(`${this.NODE_API}/admin/practice-areas/reorder`, { mode: 'auto-sequence' });
  }

  pinPracticeAreaToTop(id: string): Observable<PracticeAreaToggleResponse> {
    return this.http.patch<PracticeAreaToggleResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}/pin-top`, {});
  }

  getPracticeAreaHistory(id: string): Observable<PracticeAreaHistoryResponse> {
    return this.http.get<PracticeAreaHistoryResponse>(`${this.NODE_API}/admin/practice-areas/${encodeURIComponent(id)}/history`);
  }

  importPracticeAreas(items: Record<string, unknown>[], strategy: 'upsert' | 'skip_existing' = 'upsert'): Observable<PracticeAreaImportResponse> {
    return this.http.post<PracticeAreaImportResponse>(`${this.NODE_API}/admin/practice-areas/import`, { items, strategy });
  }

  bulkUpdatePracticeAreasStatus(ids: string[], patch: Record<string, boolean>, changeNote?: string): Observable<PracticeAreaBulkStatusResponse> {
    return this.http.patch<PracticeAreaBulkStatusResponse>(`${this.NODE_API}/admin/practice-areas/bulk-status`, { ids, patch, changeNote });
  }

  bulkDeletePracticeAreas(ids: string[]): Observable<PracticeAreaBulkDeleteResponse> {
    return this.http.post<PracticeAreaBulkDeleteResponse>(`${this.NODE_API}/admin/practice-areas/bulk-delete`, { ids });
  }
}