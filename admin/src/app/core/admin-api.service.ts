import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { AdminStatsService } from './services/admin-stats.service';
import { AdminUserService } from './services/admin-user.service';
import { AdminContentService, BareActsListPayload } from './services/admin-content.service';
import { AdminModerationService } from './services/admin-moderation.service';
import {
  AiEnhanceSectionRequest,
  AiEnhanceSectionResponse,
  AiTranslateSectionRequest,
  AiTranslateSectionResponse,
  ApiResponse as ContentApiResponse,
  BareAct,
  CreateActPayload,
  EditMetaPayload,
  HelplineItem,
  LegalResourceItem,
  ToggleFavoriteResponse,
  TogglePinnedSectionResponse,
  UpdateSectionPayload
} from '../pages/legal-content/legal-content.models';
import {
  ActiveSessionItem,
  AdminActionResponse,
  AdminLawyerItem,
  AdminLawyerProfile,
  AdminProfileUpdateResponse,
  AdminReviewItem,
  AdminUser,
  AiSearchResourcesResponse,
  AnnouncementListResponse,
  ApiResponse,
  AuditLogRecord,
  ConsultationItem,
  ContentListResponse,
  DashboardOverview,
  EmergencyScenarioDto,
  HelplineMetrics,
  LawyerListResponse,
  LoginHistoryItem,
  RegistryVerificationResponse,
  ResourceAnalyticsDto,
  ResourceBatchImportResponse,
  ResourceBatchValidationResponse,
  ResourceDuplicatesResponse,
  ResourceGeoJsonResponse,
  ResourceSummaryDto,
  ReviewAuditHistoryResponse,
  ReviewListResponse,
  RightMutationResponse,
  RightsAnalyticsDto,
  RightScenarioMutationResponse,
  SavedViewDto,
  StatutoryRightDto,
  SupportListResponse,
  SystemAnnouncementItem,
  SystemHealthResponse,
  TelemetryStreamEvent,
  TemplateItem,
  TemplateStats,
  TrendMetricsResponse,
  TwoFactorSetupResponse,
  UserListResponse
} from './models/admin.models';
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
} from '../pages/practice-areas/practice-areas.models';

/**
 * AdminApiService - Master Facade Service:
 * Delegates to domain sub-services and maintains 100% backward compatibility across all admin pages!
 */
@Injectable({ providedIn: 'root' })
export class AdminApiService {
  constructor(
    public stats: AdminStatsService,
    public user: AdminUserService,
    public content: AdminContentService,
    public moderation: AdminModerationService
  ) { }

  // -- Telemetry SSE Stream Delegate --
  getTelemetryStream(): Observable<TelemetryStreamEvent> { return this.stats.getTelemetryStream(); }

  // -- Dashboard & Analytics Delegates --
  getOverview(): Observable<DashboardOverview & Record<string, unknown>> { return this.stats.getOverview(); }
  getHealth(): Observable<SystemHealthResponse> { return this.stats.getHealth(); }
  getNodeHealth(): Observable<SystemHealthResponse> { return this.stats.getNodeHealth(); }
  getRegistrationTrends(): Observable<TrendMetricsResponse> { return this.stats.getRegistrationTrends(); }
  getLoginTrends(): Observable<TrendMetricsResponse> { return this.stats.getLoginTrends(); }
  getConsultationTrends(): Observable<TrendMetricsResponse> { return this.stats.getConsultationTrends(); }
  getReviewStats(): Observable<TrendMetricsResponse> { return this.stats.getReviewStats(); }
  getCityStats(): Observable<TrendMetricsResponse> { return this.stats.getCityStats(); }
  getSpecializationStats(): Observable<TrendMetricsResponse> { return this.stats.getSpecializationStats(); }
  getConsentStats(): Observable<TrendMetricsResponse> { return this.stats.getConsentStats(); }
  getTemplateStats(): Observable<ApiResponse<TemplateStats>> { return this.stats.getTemplateStats(); }
  getBookmarkStats(): Observable<TrendMetricsResponse> { return this.stats.getBookmarkStats(); }

  // -- Tier 2 & 3 Advanced Analytics Delegates --
  getAuthProviderStats(): Observable<TrendMetricsResponse> { return this.stats.getAuthProviderStats(); }
  getChurnRiskStats(): Observable<TrendMetricsResponse> { return this.stats.getChurnRiskStats(); }
  getSupportBreakdown(): Observable<TrendMetricsResponse> { return this.stats.getSupportBreakdown(); }
  getCopExpiryWarnings(): Observable<TrendMetricsResponse> { return this.stats.getCopExpiryWarnings(); }
  getSecurityPosture(): Observable<TrendMetricsResponse> { return this.stats.getSecurityPosture(); }
  getSlaCompliance(): Observable<TrendMetricsResponse> { return this.stats.getSlaCompliance(); }
  getConversionFunnel(): Observable<TrendMetricsResponse> { return this.stats.getConversionFunnel(); }
  getLawyerLeaderboard(): Observable<TrendMetricsResponse> { return this.stats.getLawyerLeaderboard(); }
  getRevenuePotential(): Observable<TrendMetricsResponse> { return this.stats.getRevenuePotential(); }
  getSupplyDemand(): Observable<TrendMetricsResponse> { return this.stats.getSupplyDemand(); }
  getRetentionCohorts(): Observable<TrendMetricsResponse> { return this.stats.getRetentionCohorts(); }
  getVerificationVelocity(): Observable<TrendMetricsResponse> { return this.stats.getVerificationVelocity(); }

  // -- User & Lawyer Management Delegates --
  getUsers(params: object = {}): Observable<UserListResponse> { return this.user.getUsers(params); }
  getUser(id: number): Observable<ApiResponse<AdminUser>> { return this.user.getUser(id); }
  updateUser(id: number, data: Partial<AdminUser>): Observable<AdminActionResponse> { return this.user.updateUser(id, data); }
  deleteUser(id: number): Observable<AdminActionResponse> { return this.user.deleteUser(id); }
  resetUserPassword(id: number): Observable<AdminActionResponse> { return this.user.resetUserPassword(id); }
  bulkUpdateUserStatus(userIds: number[], isActive: boolean): Observable<AdminActionResponse> { return this.user.bulkUpdateUserStatus(userIds, isActive); }
  revokeUserSessions(userId: number): Observable<AdminActionResponse> { return this.user.revokeUserSessions(userId); }
  verifyUserEmail(userId: number): Observable<AdminActionResponse> { return this.user.verifyUserEmail(userId); }
  updateUserRole(userId: number, role: string): Observable<AdminActionResponse> { return this.user.updateUserRole(userId, role); }
  getUserAuditLog(id: number): Observable<ApiResponse<AuditLogRecord[]>> { return this.user.getUserAuditLog(id); }
  impersonateUser(id: number): Observable<AdminActionResponse> { return this.user.impersonateUser(id); }
  getLawyers(params: object = {}): Observable<LawyerListResponse> { return this.user.getLawyers(params); }
  getLawyer(id: number): Observable<ApiResponse<AdminLawyerItem> | AdminLawyerItem> { return this.user.getLawyer(id); }
  verifyLawyer(id: number, statusData: { isVerified: boolean; remarks?: string }): Observable<AdminActionResponse> { return this.user.verifyLawyer(id, statusData); }
  bulkVerifyLawyers(lawyerIds: number[], isVerified: boolean): Observable<AdminActionResponse> { return this.user.bulkVerifyLawyers(lawyerIds, isVerified); }
  verifyBarRegistry(id: number): Observable<RegistryVerificationResponse> { return this.user.verifyBarRegistry(id); }
  getLawyerAuditLogs(id: number): Observable<ApiResponse<AuditLogRecord[]>> { return this.user.getLawyerAuditLogs(id); }
  dispatchCopRenewalNotice(id: number): Observable<AdminActionResponse> { return this.user.dispatchCopRenewalNotice(id); }
  updateLawyerProfile(id: number, data: Partial<AdminLawyerProfile> & Record<string, unknown>): Observable<AdminActionResponse> { return this.user.updateLawyerProfile(id, data); }
  getActiveSessions(page = 1): Observable<ApiResponse<ActiveSessionItem[]>> { return this.user.getActiveSessions(page); }
  forceLogout(sessionId: number): Observable<AdminActionResponse> { return this.user.forceLogout(sessionId); }
  getLoginHistory(params: object = {}): Observable<ApiResponse<LoginHistoryItem[]>> { return this.user.getLoginHistory(params); }

  // -- Reviews & Consultations Delegates --
  getReviews(params: object = {}): Observable<ReviewListResponse> { return this.user.getReviews(params); }
  updateReviewModeration(id: number, data: { moderationStatus?: string; flagReason?: string; advocateReply?: string; advocateReplyStatus?: string; reasonCode?: string; notes?: string }): Observable<AdminActionResponse> { return this.user.updateReviewModeration(id, data); }
  getReviewAuditHistory(id: number): Observable<ReviewAuditHistoryResponse> { return this.user.getReviewAuditHistory(id); }
  redactReviewContent(id: number, data: { redactedContent: string; reasonCode?: string; notes?: string }): Observable<AdminActionResponse> { return this.user.redactReviewContent(id, data); }
  autoSanitizeReviewContent(content: string): Observable<AdminActionResponse> { return this.user.autoSanitizeReviewContent(content); }
  resolveReviewDispute(id: number, data: { decision: 'Upheld' | 'Rejected'; rationale?: string }): Observable<AdminActionResponse> { return this.user.resolveReviewDispute(id, data); }
  deleteReview(id: number): Observable<AdminActionResponse> { return this.user.deleteReview(id); }
  getConsultations(params: object = {}): Observable<ApiResponse<ConsultationItem[]>> { return this.user.getConsultations(params); }
  updateConsultationStatus(id: number, status: string): Observable<AdminActionResponse> { return this.user.updateConsultationStatus(id, status); }
  bulkUpdateConsultationStatus(ids: number[], status: string): Observable<AdminActionResponse> { return this.user.bulkUpdateConsultationStatus(ids, status); }
  updateConsultationNotes(id: number, adminRemark: string): Observable<AdminActionResponse> { return this.user.updateConsultationNotes(id, adminRemark); }
  dispatchConsultationEmail(id: number, data: { template: string; recipient: string; customMessage?: string }): Observable<AdminActionResponse> { return this.user.dispatchConsultationEmail(id, data); }

  // -- Announcements Delegates --
  getAnnouncements(_params: object = {}): Observable<AnnouncementListResponse | SystemAnnouncementItem[]> { return this.user.getAnnouncements(); }
  createAnnouncement(data: Partial<SystemAnnouncementItem>): Observable<AdminActionResponse> { return this.user.createAnnouncement(data); }
  updateAnnouncement(id: number, data: Partial<SystemAnnouncementItem>): Observable<AdminActionResponse> { return this.user.updateAnnouncement(id, data); }
  deleteAnnouncement(id: number): Observable<AdminActionResponse> { return this.user.deleteAnnouncement(id); }

  // -- Contacts / Support Delegates --
  getContacts(params: object = {}): Observable<SupportListResponse> { return this.user.getContacts(params); }
  updateContactStatus(id: number | string, status: string): Observable<AdminActionResponse> { return this.user.updateContactStatus(id, status); }
  updateContactTicket(id: number | string, data: { status?: string; priority?: string; category?: string; assignedAgent?: string; resolutionNote?: string; internalNotesJson?: string }): Observable<AdminActionResponse> { return this.user.updateContactTicket(id, data); }

  // -- Bare Acts Delegates --
  getActs(): Observable<BareActsListPayload> { return this.content.getActs(); }
  createAct(data: CreateActPayload | Partial<BareAct>): Observable<BareAct> { return this.content.createAct(data); }
  getActDetail(shortName: string): Observable<BareAct> { return this.content.getActDetail(shortName); }
  updateSection(shortName: string, sectionId: string, data: Partial<UpdateSectionPayload> | Record<string, unknown>): Observable<ContentApiResponse<void>> { return this.content.updateSection(shortName, sectionId, data); }
  translateSectionWithAi(data: AiTranslateSectionRequest): Observable<AiTranslateSectionResponse> { return this.content.translateSectionWithAi(data); }
  enhanceSectionWithAi(data: AiEnhanceSectionRequest): Observable<AiEnhanceSectionResponse> { return this.content.enhanceSectionWithAi(data); }
  patchActMetadata(shortName: string, data: EditMetaPayload): Observable<ContentApiResponse<{ actName: string; shortName: string; year: number; description: string }>> { return this.content.patchActMetadata(shortName, data); }
  deleteAct(shortName: string): Observable<ContentApiResponse<void>> { return this.content.deleteAct(shortName); }
  getFavorites(): Observable<ContentApiResponse<string[]>> { return this.content.getFavorites(); }
  toggleFavorite(shortName: string): Observable<ToggleFavoriteResponse> { return this.content.toggleFavorite(shortName); }
  getPinnedSections(shortName: string): Observable<{ success: boolean; data: string[] }> { return this.content.getPinnedSections(shortName); }
  togglePinnedSection(shortName: string, sectionId: string): Observable<TogglePinnedSectionResponse> { return this.content.togglePinnedSection(shortName, sectionId); }
  syncPinnedSections(shortName: string, sectionIds: string[]): Observable<ContentApiResponse<{ pinnedCount: number }>> { return this.content.syncPinnedSections(shortName, sectionIds); }

  // -- Resources Delegates --
  getResources(params: object = {}): Observable<ContentListResponse<LegalResourceItem, ResourceSummaryDto>> { return this.content.getResources(params); }
  createResource(data: Partial<LegalResourceItem>): Observable<ContentApiResponse<LegalResourceItem>> { return this.content.createResource(data); }
  updateResource(id: string | number, data: Partial<LegalResourceItem>): Observable<ContentApiResponse<LegalResourceItem>> { return this.content.updateResource(String(id), data); }
  deleteResource(id: string | number): Observable<ContentApiResponse<void>> { return this.content.deleteResource(String(id)); }
  validateResourceBatch(items: Array<Record<string, unknown>>): Observable<ResourceBatchValidationResponse> { return this.content.validateResourceBatch(items); }
  importResourceBatch(items: unknown[], duplicateStrategy: string = 'skip'): Observable<ResourceBatchImportResponse> { return this.content.importResourceBatch(items, duplicateStrategy); }
  verifyResourceCycle(id: string | number, data: { notes?: string; verifiedBy?: string } = {}): Observable<ContentApiResponse<LegalResourceItem>> { return this.content.verifyResourceCycle(String(id), data); }
  resolveResourceIssues(id: string | number): Observable<ContentApiResponse<LegalResourceItem>> { return this.content.resolveResourceIssues(String(id)); }
  bulkUpdateResourceStatus(ids: string[], status: string): Observable<ContentApiResponse<void>> { return this.content.bulkUpdateResourceStatus(ids, status); }
  bulkVerifyResourceCycles(ids: string[], notes?: string): Observable<ContentApiResponse<void>> { return this.content.bulkVerifyResourceCycles(ids, notes); }
  bulkDeleteResources(ids: string[]): Observable<ContentApiResponse<void>> { return this.content.bulkDeleteResources(ids); }
  getResourceSummary(fresh = false): Observable<ContentApiResponse<ResourceSummaryDto>> { return this.content.getResourceSummary(fresh); }
  getResourceGeoJson(params: object = {}): Observable<ResourceGeoJsonResponse> { return this.content.getResourceGeoJson(params); }
  getResourceAnalytics(): Observable<ContentApiResponse<ResourceAnalyticsDto>> { return this.content.getResourceAnalytics(); }
  getResourceDuplicates(): Observable<ResourceDuplicatesResponse<LegalResourceItem>> { return this.content.getResourceDuplicates(); }
  mergeResourceDuplicates(primaryId: string, duplicateId: string): Observable<ContentApiResponse<{ mergedId?: string }>> { return this.content.mergeResourceDuplicates(primaryId, duplicateId); }
  geocodeMissingResources(): Observable<ContentApiResponse<{ updatedCount?: number; geocodedCount?: number }>> { return this.content.geocodeMissingResources(); }
  aiSearchResources(query: string): Observable<AiSearchResourcesResponse> { return this.content.aiSearchResources(query); }

  // -- Helplines Delegates --
  getCachedHelplines(params: object = {}): ContentListResponse<HelplineItem, HelplineMetrics> | null { return this.content.getCachedHelplines(params); }
  clearHelplinesCache(): void { this.content.clearHelplinesCache(); }
  getHelplines(params: object = {}): Observable<ContentListResponse<HelplineItem, HelplineMetrics>> { return this.content.getHelplines(params); }
  createHelpline(data: Partial<HelplineItem>): Observable<ContentApiResponse<HelplineItem>> { return this.content.createHelpline(data); }
  updateHelpline(id: string | number, data: Partial<HelplineItem>): Observable<ContentApiResponse<HelplineItem>> { return this.content.updateHelpline(String(id), data); }
  deleteHelpline(id: string | number): Observable<ContentApiResponse<void>> { return this.content.deleteHelpline(String(id)); }
  verifyHelplinePing(id: string | number, data: { notes?: string; verifiedBy?: string } = {}): Observable<ContentApiResponse<HelplineItem>> { return this.content.verifyHelplinePing(String(id), data); }
  bulkUpdateHelplineStatus(ids: string[], isActive: boolean): Observable<ContentApiResponse<void>> { return this.content.bulkUpdateHelplineStatus(ids, isActive); }

  // -- Templates Delegates --
  getCachedTemplates(params: object = {}): ContentListResponse<TemplateItem> | null { return this.content.getCachedTemplates(params); }
  clearTemplatesCache(): void { this.content.clearTemplatesCache(); }
  getTemplates(params: object = {}): Observable<ContentListResponse<TemplateItem>> { return this.content.getTemplates(params); }
  deleteTemplate(id: string): Observable<ContentApiResponse<void>> { return this.content.deleteTemplate(id); }

  // -- Admin Account Self-Service Delegates --
  changeOwnPassword(data: { currentPassword: string; newPassword: string }): Observable<AdminActionResponse> { return this.user.changeOwnPassword(data); }
  setup2FA(): Observable<TwoFactorSetupResponse> { return this.user.setup2FA(); }
  verify2FA(code: string): Observable<AdminActionResponse> { return this.user.verify2FA(code); }
  disable2FA(password: string): Observable<AdminActionResponse> { return this.user.disable2FA(password); }
  getOwnSessions(): Observable<ApiResponse<ActiveSessionItem[]>> { return this.user.getOwnSessions(); }
  revokeOwnSession(sessionId: number): Observable<AdminActionResponse> { return this.user.revokeOwnSession(sessionId); }
  revokeAllOtherSessions(): Observable<AdminActionResponse> { return this.user.revokeAllOtherSessions(); }
  updateOwnProfile(data: Partial<AdminUser>): Observable<AdminProfileUpdateResponse> { return this.user.updateOwnProfile(data); }
  getAccountAuditLog(): Observable<ApiResponse<AuditLogRecord[]>> { return this.user.getAccountAuditLog(); }

  // -- Saved Views Cloud Persistence Delegates --
  getSavedViews(pageKey: string): Observable<ApiResponse<SavedViewDto[]> | SavedViewDto[]> { return this.user.getSavedViews(pageKey); }
  saveSavedView(dto: { pageKey: string; name: string; paramsJson: string }): Observable<ApiResponse<SavedViewDto>> { return this.user.saveSavedView(dto); }
  deleteSavedView(id: string): Observable<AdminActionResponse> { return this.user.deleteSavedView(id); }

  // -- Statutory Citizen Rights Delegates --
  getRights(params: object = {}): Observable<ContentApiResponse<StatutoryRightDto[]>> { return this.content.getRights(params); }
  getRight(id: string): Observable<ContentApiResponse<StatutoryRightDto>> { return this.content.getRight(id); }
  createRight(data: Partial<StatutoryRightDto>): Observable<RightMutationResponse> { return this.content.createRight(data); }
  updateRight(id: string, data: Partial<StatutoryRightDto>): Observable<RightMutationResponse> { return this.content.updateRight(id, data); }
  deleteRight(id: string): Observable<RightMutationResponse> { return this.content.deleteRight(id); }
  togglePopularRight(id: string): Observable<RightMutationResponse> { return this.content.togglePopularRight(id); }
  togglePublishRight(id: string): Observable<RightMutationResponse> { return this.content.togglePublishRight(id); }
  syncRightsCatalog(): Observable<RightMutationResponse> { return this.content.syncRightsCatalog(); }
  getRightsScenarios(): Observable<ContentApiResponse<EmergencyScenarioDto[]>> { return this.content.getRightsScenarios(); }
  createScenario(data: Partial<EmergencyScenarioDto>): Observable<RightScenarioMutationResponse> { return this.content.createScenario(data); }
  updateScenario(id: string, data: Partial<EmergencyScenarioDto>): Observable<RightScenarioMutationResponse> { return this.content.updateScenario(id, data); }
  deleteScenario(id: string): Observable<RightScenarioMutationResponse> { return this.content.deleteScenario(id); }
  aiCodifyRight(legalText: string): Observable<ContentApiResponse<Partial<StatutoryRightDto>>> { return this.content.aiCodifyRight(legalText); }
  getRightsAnalytics(): Observable<ContentApiResponse<RightsAnalyticsDto>> { return this.content.getRightsAnalytics(); }

  // -- Practice Areas Admin Delegates --
  getPracticeAreas(params: PracticeAreaQueryParams = {}): Observable<PracticeAreaListResponse> { return this.content.getPracticeAreas(params); }
  getPracticeAreasLookup(): Observable<PracticeAreaLookupResponse> { return this.content.getPracticeAreasLookup(); }
  getPracticeArea(id: string): Observable<PracticeAreaDetailResponse> { return this.content.getPracticeArea(id); }
  createPracticeArea(data: Record<string, unknown>): Observable<PracticeAreaMutationResponse> { return this.content.createPracticeArea(data); }
  updatePracticeArea(id: string, data: Record<string, unknown>): Observable<PracticeAreaMutationResponse> { return this.content.updatePracticeArea(id, data); }
  deletePracticeArea(id: string): Observable<PracticeAreaActionResponse> { return this.content.deletePracticeArea(id); }
  togglePopularPracticeArea(id: string): Observable<PracticeAreaToggleResponse> { return this.content.togglePopularPracticeArea(id); }
  togglePublishPracticeArea(id: string): Observable<PracticeAreaToggleResponse> { return this.content.togglePublishPracticeArea(id); }
  toggleFeaturedPracticeArea(id: string): Observable<PracticeAreaToggleResponse> { return this.content.toggleFeaturedPracticeArea(id); }
  backfillPracticeAreaAliases(): Observable<PracticeAreaActionResponse> { return this.content.backfillPracticeAreaAliases(); }
  getPracticeAreaAnalytics(): Observable<PracticeAreaAnalyticsResponse> { return this.content.getPracticeAreaAnalytics(); }
  getPracticeAreaDemandGaps(): Observable<PracticeAreaDemandGapsResponse> { return this.content.getPracticeAreaDemandGaps(); }
  dismissPracticeAreaDemandGap(id: string): Observable<PracticeAreaActionResponse> { return this.content.dismissPracticeAreaDemandGap(id); }
  addPracticeAreaAlias(id: string, alias: string): Observable<PracticeAreaToggleResponse> { return this.content.addPracticeAreaAlias(id, alias); }
  reorderPracticeAreas(items: { id: string; sortOrder: number }[], offset = 0): Observable<PracticeAreaActionResponse> { return this.content.reorderPracticeAreas(items, offset); }
  autoSequencePracticeAreas(): Observable<PracticeAreaActionResponse> { return this.content.autoSequencePracticeAreas(); }
  pinPracticeAreaToTop(id: string): Observable<PracticeAreaToggleResponse> { return this.content.pinPracticeAreaToTop(id); }
  getPracticeAreaHistory(id: string): Observable<PracticeAreaHistoryResponse> { return this.content.getPracticeAreaHistory(id); }
  importPracticeAreas(items: Record<string, unknown>[], strategy: 'upsert' | 'skip_existing' = 'upsert'): Observable<PracticeAreaImportResponse> { return this.content.importPracticeAreas(items, strategy); }
  bulkUpdatePracticeAreasStatus(ids: string[], patch: Record<string, boolean>, changeNote?: string): Observable<PracticeAreaBulkStatusResponse> { return this.content.bulkUpdatePracticeAreasStatus(ids, patch, changeNote); }
  bulkDeletePracticeAreas(ids: string[]): Observable<PracticeAreaBulkDeleteResponse> { return this.content.bulkDeletePracticeAreas(ids); }
}