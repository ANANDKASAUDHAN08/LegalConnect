export interface Pagination {
  total: number;
  page: number;
  limit: number;
  pages?: number;
}

export interface AdminUser {
  id: number;
  fullName: string;
  email: string;
  role: 'Admin' | 'Lawyer' | 'Client' | string;
  phone?: string;
  clientCity?: string;
  clientState?: string;
  isActive: boolean;
  isEmailVerified: boolean;
  isTwoFactorEnabled?: boolean;
  mustChangePassword?: boolean;
  authProvider?: string;
  lastLoginAt?: string | Date;
  lastIpAddress?: string;
  createdAt: string;
}

export interface UserListSummary {
  totalUsers: number;
  totalAdmins: number;
  totalLawyers: number;
  totalClients: number;
  twoFactorPct: number;
}

export interface UserListResponse {
  success?: boolean;
  data?: AdminUser[];
  users?: AdminUser[];
  total?: number;
  page?: number;
  limit?: number;
  summary?: UserListSummary;
  pagination?: Pagination;
}

export interface AdminLawyerProfile {
  id?: number;
  userId?: number;
  fullName?: string;
  email?: string;
  phone?: string;
  barCouncilNumber?: string;
  barCouncilLicenseNumber?: string;
  barCouncilId?: string;
  specialization?: string;
  experienceYears?: number;
  city?: string;
  state?: string;
  consultationFee?: number;
  inPersonFee?: number;
  isVerified?: boolean;
  isAvailable?: boolean;
  casesCompleted?: number;
  successRate?: number;
  activeCourts?: string;
  officeAddress?: string;
  bio?: string;
  verificationRemarks?: string;
  rating?: number;
  reviewCount?: number;
  createdAt?: string;
  avatarUrl?: string;
  barCardUrl?: string;
  documentUrl?: string;
  copCertificateUrl?: string;
  copUrl?: string;
  degreeCertificateUrl?: string;
  degreeUrl?: string;
  [key: string]: unknown;
}

export type LawyerProfile = AdminLawyerProfile;

export interface AdminLawyerItem {
  id: number;
  userId?: number;
  fullName: string;
  email: string;
  phone?: string;
  phoneNumber?: string;
  documentUrl?: string;
  isActive: boolean;
  createdAt?: string;
  rating?: number;
  avgRating?: number;
  sla?: number;
  disputeCount?: number;
  city?: string;
  officeCity?: string;
  location?: string;
  profile?: AdminLawyerProfile | null;
  [key: string]: unknown;
}

export interface LawyerListSummary {
  totalLawyers: number;
  pendingCount: number;
  verifiedCount: number;
  platformRating: number | string;
  cityCounts?: Record<string, number>;
}

export interface LawyerListResponse {
  success?: boolean;
  data?: AdminLawyerItem[];
  lawyers?: AdminLawyerItem[];
  total?: number;
  page?: number;
  limit?: number;
  summary?: LawyerListSummary;
  pagination?: Pagination;
}

export interface DashboardOverview {
  totalUsers: number;
  usersThisMonth?: number;
  totalLawyers: number;
  verifiedLawyers: number;
  pendingLawyerVerifications?: number;
  totalConsultations?: number;
  activeConsultations?: number;
  pendingReviews?: number;
  totalHelplines?: number;
  totalResources?: number;
  systemStatus?: string;
  activeSessions?: number;
  totalContacts?: number;
  newContacts?: number;
}

export type AdminDashboardOverview = DashboardOverview;

export interface ContactSubmissionItem {
  id: number | string;
  fullName: string;
  email: string;
  phone?: string;
  subject: string;
  userEmail?: string;
  message: string;
  status: 'New' | 'Read' | 'In Progress' | 'Escalated to DPO' | 'Resolved' | 'Archived' | string;
  priority?: 'Urgent' | 'High' | 'Normal' | 'Low' | string;
  category?: 'General' | 'Lawyer Verification' | 'Billing' | 'Technical Bug' | 'DPDP Grievance' | string;
  assignedAgent?: string;
  slaDueDate?: string;
  slaTarget?: string;
  createdAt: string;
  source?: string;
  resolutionNote?: string;
  internalNotesJson?: string;
  internalNotes?: Array<{ text: string; date: string; author: string }>;
}

export type SupportTicketItem = ContactSubmissionItem;

export interface SystemAnnouncementItem {
  id: number;
  _id?: string;
  version?: string;
  title: string;
  summary?: string;
  content?: string;
  message?: string;
  detailsMarkdown?: string;
  type: number;
  priority?: string;
  isModalTrigger?: boolean;
  isActive: boolean;
  publishedAt?: string;
  createdAt?: string;
  expiresAt?: string;
}

export type AnnouncementItem = SystemAnnouncementItem;

export interface ActiveSessionItem {
  id: number;
  userId: number;
  userEmail: string;
  userName: string;
  userRole: string;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
  lastActive: string;
}

export interface LoginHistoryItem {
  id: number;
  userId?: number;
  userName?: string;
  userEmail?: string;
  ipAddress: string;
  userAgent: string;
  status: string;
  failureReason?: string;
  loginTime: string;
}

export interface AdminReviewItem {
  id: number;
  targetId?: number;
  targetName?: string;
  targetType?: string;
  lawyerId?: number;
  lawyerName?: string;
  userName: string;
  userRole?: string;
  rating: number;
  comment?: string;
  content?: string;
  moderationStatus?: 'Approved' | 'Pending' | 'Flagged' | 'Hidden' | string;
  flagReason?: string;
  advocateReply?: string;
  advocateReplyStatus?: string;
  isVerifiedClient?: boolean;
  isApproved?: boolean;
  consultationId?: number;
  ipAddress?: string;
  riskScore?: number;
  redactedContent?: string;
  lastEditedAt?: string;
  originalContent?: string;
  isDisputeRequested?: boolean;
  disputeReason?: string;
  disputeRequestedAt?: string;
  createdAt: string;
}

export type ReviewItem = AdminReviewItem;

export interface HelplineItem {
  id: string | number;
  name: string;
  number: string;
  category: string;
  location: string;
  description?: string;
  is24x7: boolean;
}

export interface ResourceItem {
  id: string | number;
  title: string;
  category: string;
  description: string;
  linkUrl?: string;
  contactNumber?: string;
  address?: string;
  city?: string;
  state?: string;
}

export interface ConsultationItem {
  id: number;
  client?: string;
  clientUser?: string;
  phone?: string;
  lawyer?: string;
  sla?: string;
  priority?: string;
  message?: string;
  lawyerName?: string;
  clientName?: string;
  lawyerEmail?: string;
  clientEmail?: string;
  lawyerPhone?: string;
  clientPhone?: string;
  specialization?: string;
  consultationType?: 'online' | 'in_person' | 'phone' | string;
  scheduledAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  status: string;
  fee?: number;
  paymentStatus?: 'paid' | 'pending' | 'refunded' | 'failed' | string;
  duration?: number;
  notes?: string;
  adminRemark?: string;
  rating?: number;
  createdAt?: string;
  auditLog?: Array<{ action: string; timestamp: string; actor: string; details?: string }>;
  auditLogJson?: string;
}

// ---------------------------------------------------------------
// Generic API Response Wrapper
// ---------------------------------------------------------------

/** Standard paginated API response envelope */
export interface ApiResponse<T> {
  success: boolean;
  data: T;
  message?: string;
  pagination?: Pagination;
  metrics?: Record<string, unknown>;
}

/** Standard list API response with total count */
export interface ApiListResponse<T> {
  success: boolean;
  data: T[];
  total?: number;
  pagination?: Pagination;
}

// ---------------------------------------------------------------
// Template Models
// ---------------------------------------------------------------

export interface TemplateItem {
  _id: string;
  title: string;
  category: string;
  description?: string;
  actRef?: string;
  body?: string;
  fields?: Array<{ label?: string; type?: string; name?: string; required?: boolean }>;
  content?: string;
  language?: string;
  downloadCount?: number;
  viewCount?: number;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface TemplateStats {
  totalTemplates: number;
  totalDrafts?: number;
  totalDownloads?: number;
  totalViews?: number;
  categoryCounts?: Record<string, number>;
  categoryStats?: Array<{ _id: string; count?: number; countDocs?: number }>;
}

// ---------------------------------------------------------------
// Notification Models
// ---------------------------------------------------------------

export interface NotificationItem {
  id: number;
  userId?: number;
  userName?: string;
  type: string;
  title: string;
  message: string;
  channel?: 'push' | 'email' | 'sms' | 'in_app' | string;
  status?: 'sent' | 'delivered' | 'failed' | 'pending' | string;
  isRead?: boolean;
  createdAt: string;
}

// ---------------------------------------------------------------
// Moderation Models
// ---------------------------------------------------------------

export interface ModerationReport {
  id: number;
  reportRef?: string;
  targetId: number;
  targetType: 'Review' | 'Lawyer' | 'LegalResource' | 'Helpline' | 'BareActSection' | string;
  targetName?: string;
  reason: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | string;
  status: 'Pending' | 'Resolved' | 'Dismissed' | string;
  reporterName?: string;
  reporterIp?: string;
  duplicateCount?: number;
  moderatorNotes?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionAction?: string;
  createdAt: string;
}

export interface ModerationStats {
  totalReports: number;
  pendingCount: number;
  resolvedCount: number;
  criticalPendingCount: number;
  reportsByType?: Record<string, number>;
  reportsBySeverity?: Record<string, number>;
}

// ---------------------------------------------------------------
// Additional Typed Service & Endpoint Contracts
// ---------------------------------------------------------------

export interface ContentPagination {
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface HelplineMetrics {
  total: number;
  active: number;
  p0Critical: number;
  p1Urgent: number;
  p2Advisory: number;
  national: number;
  offline: number;
}

export interface ContentListResponse<T, M = Record<string, unknown>> {
  success: boolean;
  message?: string;
  data: T[];
  helplines?: T[];
  count?: number;
  fromCache?: boolean;
  pagination?: ContentPagination;
  metrics?: M;
}

export interface AdminActionResponse {
  success: boolean;
  message?: string;
  token?: string;
  tempPassword?: string;
  redirectUrl?: string;
  deletedCount?: number;
  updatedCount?: number;
  sanitizedText?: string;
  hasPii?: boolean;
  detectedTypes?: string[];
}

export interface AuditLogRecord {
  id?: number | string;
  action?: string;
  detail?: string;
  details?: string;
  performedBy?: string;
  adminEmail?: string;
  actor?: string;
  reasonCode?: string;
  remarks?: string;
  notes?: string;
  ipAddress?: string;
  createdAt?: string;
  timestamp?: string;
}

export interface RegistryVerificationResponse {
  standingStatus?: string;
  verified?: boolean;
  enrollmentId?: string;
  councilName?: string;
  checkedAt?: string;
  [key: string]: unknown;
}

export interface SupportListResponse {
  success?: boolean;
  data?: ContactSubmissionItem[];
  items?: ContactSubmissionItem[];
  pagination?: Pagination & { totalItems?: number; totalPages?: number };
}

export interface ReviewListResponse {
  success?: boolean;
  data?: AdminReviewItem[];
  items?: AdminReviewItem[];
  pagination?: Pagination & { totalItems?: number; totalPages?: number };
}

export interface ReviewAuditHistoryResponse {
  success?: boolean;
  data?: AuditLogRecord[];
  items?: AuditLogRecord[];
}

export interface AnnouncementListResponse {
  success?: boolean;
  data?: SystemAnnouncementItem[];
  announcements?: SystemAnnouncementItem[];
  items?: SystemAnnouncementItem[];
}

export interface SavedViewDto {
  id?: string | number;
  _id?: string;
  pageKey?: string;
  name: string;
  paramsJson?: string;
  params?: Record<string, string>;
}

export interface TwoFactorSetupResponse {
  success?: boolean;
  secret: string;
  qrUri: string;
  backupCodes?: string[];
}

export interface AdminProfileUpdateResponse {
  success?: boolean;
  message?: string;
  user?: Partial<AdminUser> & { isTwoFactorEnabled?: boolean };
}

export interface SystemHealthResponse {
  status?: string;
  uptime?: number;
  activeConnections?: number;
  dbConnections?: number;
  database?: string;
  timestamp?: string;
}

export interface StatBucketItem {
  _id?: string;
  name?: string;
  label?: string;
  date?: string;
  count: number;
}

export interface TrendMetricsResponse {
  specCounts?: StatBucketItem[];
  leaderboard?: Array<Record<string, unknown>>;
  cohorts?: Array<Record<string, unknown>>;
  matrix?: Array<Record<string, unknown>>;
  series?: StatBucketItem[];
  labels?: string[];
  values?: number[];
  total?: number;
  totalConsents?: number;
  analyticsOptIn?: number;
  marketingOptIn?: number;
  policyVersion?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ResourceSummaryDto {
  total: number;
  verified: number;
  courts: number;
  legalAid: number;
  policeStations: number;
  efilingEnabled: number;
  ladcsActive: number;
  pending: number;
  coveredStatesCount: number;
}

export interface ResourceGeoJsonFeature {
  id?: string;
  type?: string;
  geometry?: {
    type?: string;
    coordinates: [number, number];
  };
  properties?: {
    id?: string;
    name?: string;
    type?: string;
    address?: string;
    state?: string;
    district?: string;
    city?: string;
    contactNumber?: string | string[];
    status?: string;
    isVerified?: boolean;
  };
}

export interface ResourceGeoJsonResponse {
  type?: string;
  features?: ResourceGeoJsonFeature[];
}

export interface ResourceAnalyticsDto {
  totalViews?: number;
  satisfactionRate?: number;
  totalUpvotes?: number;
  totalDownvotes?: number;
  approvedCount?: number;
  pendingCount?: number;
  staleCount?: number;
  typeBreakdown?: StatBucketItem[];
  typeDistribution?: StatBucketItem[];
  stateDistribution?: StatBucketItem[];
  topStates?: StatBucketItem[];
  facilities?: {
    efilingCount?: number;
    ladcsCount?: number;
    vcRoomCount?: number;
    accessibleCount?: number;
  };
  topViewed?: Array<{ _id: string; name?: string; views?: number }>;
  topStale?: Array<{ _id: string; name?: string; lastAuditDate?: string }>;
}

export interface ResourceDuplicatePairDto<T = ResourceItem> {
  primary: T;
  duplicate: T;
  similarityScore: number;
  reason: string;
}

export interface ResourceDuplicatesResponse<T = ResourceItem> {
  success?: boolean;
  duplicates?: Array<ResourceDuplicatePairDto<T>>;
}

export interface ResourceValidationItemDto {
  index: number;
  name: string;
  type: string;
  jurisdictionLevel?: string;
  city: string;
  state: string;
  district?: string;
  address?: string;
  pincode?: string;
  email?: string;
  website?: string;
  lat?: number;
  lng?: number;
  contactNumber?: string;
  status: 'VALID' | 'WARNING' | 'INVALID';
  excluded?: boolean;
  errors?: string[];
  warnings?: string[];
  validationNotes?: string[];
}

export interface ResourceBatchValidationResponse {
  totalCount: number;
  validCount: number;
  errorCount: number;
  warningCount: number;
  items: ResourceValidationItemDto[];
}

export interface ResourceBatchImportResponse {
  success?: boolean;
  message?: string;
  importedCount?: number;
  updatedCount?: number;
  skippedCount?: number;
  failedCount?: number;
  durationMs?: number;
  batchId?: string;
}

export interface AiSearchResourcesResponse {
  success?: boolean;
  filters?: {
    state?: string;
    type?: string;
    facility?: string;
    search?: string;
  };
  explanation?: string;
}

export interface StatutoryRightDto {
  _id?: string;
  id: string;
  slug: string;
  title: string;
  category: string;
  icon: string;
  summary: string;
  statutoryBasis: {
    actName: string;
    shortAct: string;
    sections: string[];
    actUrl?: string;
    landmarkCases?: string[];
  };
  keyProtections: string[];
  actionableSteps: string[];
  legalRemedy: string;
  emergencyHelpline?: {
    name: string;
    number: string;
    description: string;
    portalUrl?: string;
  };
  penaltiesForViolation?: string;
  scenarioTag?: string;
  whatToSay?: string;
  dos?: string[];
  donts?: string[];
  title_hi?: string;
  summary_hi?: string;
  whatToSay_hi?: string;
  dos_hi?: string[];
  donts_hi?: string[];
  verifiedDate?: string;
  verifiedBy?: string;
  isPopular?: boolean;
  isPublished?: boolean;
}

export interface EmergencyScenarioDto {
  _id?: string;
  tag: string;
  label: string;
  label_hi?: string;
  icon: string;
  color: string;
  description: string;
  description_hi?: string;
  subtext?: string;
  subtext_hi?: string;
  badge?: string;
  filterKeywords?: string[];
  sortOrder: number;
  isActive: boolean;
}

export interface RightsAnalyticsDto {
  totalSearches?: number;
  totalNoticeDownloads?: number;
  topCategory?: string;
  topCategoryShare?: number;
  telemetryActive?: boolean;
  summary?: { totalCodified?: number; publishedCount?: number };
  topQueries?: Array<{ topic?: string; query?: string; count?: number; category?: string }>;
  uncodifiedGaps?: Array<{ query?: string; count?: number }>;
}

export interface RightMutationResponse {
  success: boolean;
  message: string;
  data?: StatutoryRightDto;
  isPopular?: boolean;
  isPublished?: boolean;
}

export interface RightScenarioMutationResponse {
  success: boolean;
  message: string;
  data?: EmergencyScenarioDto;
}

export interface TelemetryStreamEvent {
  type?: string;
  timestamp?: string;
  payload?: Record<string, unknown>;
}