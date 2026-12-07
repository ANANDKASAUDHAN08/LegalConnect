import { IconName } from '../../shared/components/icon/icon.component';
import type { HealthScoreResult, PracticeAreaAdminItem } from './practice-areas.models';

/** Curated icon options supported identically across both Admin and Client portals. */
export const AVAILABLE_ICONS: { name: IconName; label: string; category: string }[] = [
  { name: 'scale', label: 'Scales of Justice', category: 'Legal' },
  { name: 'shield', label: 'Shield / Protection', category: 'Legal' },
  { name: 'shield-check', label: 'Verified Shield', category: 'Legal' },
  { name: 'book-open', label: 'Bare Act / Code', category: 'Legal' },
  { name: 'building', label: 'Court / Tribunal', category: 'Legal' },
  { name: 'briefcase', label: 'Corporate / Business', category: 'Business' },
  { name: 'dollar-sign', label: 'Commercial & Finance', category: 'Business' },
  { name: 'lock', label: 'Privacy / Criminal', category: 'Security' },
  { name: 'users', label: 'Family / Employment', category: 'Civil' },
  { name: 'user-check', label: 'Client / Rights', category: 'Civil' },
  { name: 'file-text', label: 'Contracts / Deeds', category: 'General' },
  { name: 'award', label: 'Landmark / Elite', category: 'General' },
  { name: 'zap', label: 'Speedy / Urgent', category: 'General' },
  { name: 'activity', label: 'Litigation / Action', category: 'General' },
  { name: 'alert-triangle', label: 'Dispute / Conflict', category: 'Legal' },
  { name: 'flag', label: 'Constitutional / PIL', category: 'Civil' },
  { name: 'globe', label: 'Cyber / IT Law', category: 'Tech' },
  { name: 'monitor', label: 'Digital / Online', category: 'Tech' },
  { name: 'code', label: 'Tech & IP Compliance', category: 'Tech' },
  { name: 'compass', label: 'ADR & Mediation', category: 'General' },
  { name: 'key', label: 'Property / Land Law', category: 'Property' },
  { name: 'sparkles', label: 'Specialized Niche', category: 'General' },
  { name: 'check-circle', label: 'Compliance / RERA', category: 'General' }
];

export const ACCENT_PALETTE: { id: string; name: string; bgClass: string; textClass: string; borderClass: string; hex: string }[] = [
  { id: 'blue', name: 'Royal Blue', bgClass: 'bg-blue-500/15', textClass: 'text-blue-400', borderClass: 'border-blue-500/30', hex: '#3b82f6' },
  { id: 'emerald', name: 'Emerald Green', bgClass: 'bg-emerald-500/15', textClass: 'text-emerald-400', borderClass: 'border-emerald-500/30', hex: '#10b981' },
  { id: 'amber', name: 'Amber Gold', bgClass: 'bg-amber-500/15', textClass: 'text-amber-400', borderClass: 'border-amber-500/30', hex: '#f59e0b' },
  { id: 'purple', name: 'Amethyst Purple', bgClass: 'bg-purple-500/15', textClass: 'text-purple-400', borderClass: 'border-purple-500/30', hex: '#a855f7' },
  { id: 'rose', name: 'Crimson Rose', bgClass: 'bg-rose-500/15', textClass: 'text-rose-400', borderClass: 'border-rose-500/30', hex: '#f43f5e' },
  { id: 'cyan', name: 'Azure Cyan', bgClass: 'bg-cyan-500/15', textClass: 'text-cyan-400', borderClass: 'border-cyan-500/30', hex: '#06b6d4' },
  { id: 'indigo', name: 'Indigo Deep', bgClass: 'bg-indigo-500/15', textClass: 'text-indigo-400', borderClass: 'border-indigo-500/30', hex: '#6366f1' }
];

export const SENSITIVE_KEYWORDS = [
  'domestic violence', 'posh', 'sexual harassment', 'harassment',
  'stalking', 'dowry', 'rape', 'assault', 'child custody', 'custody',
  'child abuse', 'cyber bullying', 'mental health', 'divorce', 'matrimonial'
];

/** Evaluates taxonomy content completeness across bilingual, statutory, and procedural dimensions. */
export function computeHealthScore(area: PracticeAreaAdminItem): HealthScoreResult {
  const trimLen = (v: unknown) => (typeof v === 'string' ? v.trim().length : 0);
  const nonEmptyList = (v: unknown) =>
    Array.isArray(v) ? v.filter(item => String(item ?? '').trim().length > 0) : [];

  const subfields = nonEmptyList(area.subfields);
  const relevantActs = nonEmptyList(area.relevantActs);
  const typicalForums = nonEmptyList(area.typicalForums);
  const aliases = nonEmptyList(area.aliases);
  const validFaqs = Array.isArray(area.faqs)
    ? area.faqs.filter(f => trimLen(f?.q) > 0 && trimLen(f?.a) > 0)
    : [];
  const validJourney = Array.isArray(area.forumJourney)
    ? area.forumJourney.filter(j => trimLen(j?.stage) > 0 && trimLen(j?.forum) > 0)
    : [];

  const breakdown = [
    {
      item: 'Name & Hindi Name',
      points: 10,
      earned: (trimLen(area.name) > 0 ? 5 : 0) + (trimLen(area.name_hi) > 0 ? 5 : 0)
    },
    {
      item: 'Full Description (EN/HI)',
      points: 20,
      earned: (trimLen(area.description) > 20 ? 12 : 0) +
        (trimLen(area.description_hi) > 10 ? 8 : 0)
    },
    {
      item: 'Simple Jargon-Free Content',
      points: 15,
      earned: (trimLen(area.simpleDescription) > 10 ? 10 : 0) +
        (trimLen(area.simpleTagline) > 0 ? 5 : 0)
    },
    {
      item: 'Subfields (at least 3)',
      points: 10,
      earned: subfields.length >= 3 ? 10 : (subfields.length > 0 ? 5 : 0)
    },
    {
      item: 'Relevant Bare Acts',
      points: 15,
      earned: relevantActs.length >= 2 ? 15 : (relevantActs.length === 1 ? 8 : 0)
    },
    {
      item: 'Typical Forums & Aliases',
      points: 10,
      earned: (typicalForums.length > 0 ? 5 : 0) +
        (aliases.length > 0 ? 5 : 0)
    },
    {
      item: 'FAQs (at least 2)',
      points: 10,
      earned: validFaqs.length >= 2 ? 10 : (validFaqs.length === 1 ? 5 : 0)
    },
    {
      item: 'Procedure Journey Stages',
      points: 10,
      earned: validJourney.length >= 2 ? 10 : (validJourney.length === 1 ? 5 : 0)
    }
  ];

  const totalPoints = breakdown.reduce((sum, b) => sum + b.points, 0);
  const earnedPoints = breakdown.reduce((sum, b) => sum + b.earned, 0);
  const score = Math.round((earnedPoints / totalPoints) * 100);

  let label: 'Excellent' | 'Good' | 'Needs Work' = 'Needs Work';
  let color: 'emerald' | 'amber' | 'rose' = 'rose';
  if (score >= 80) {
    label = 'Excellent';
    color = 'emerald';
  } else if (score >= 50) {
    label = 'Good';
    color = 'amber';
  }

  const missingItems: string[] = [];
  if (trimLen(area.name_hi) === 0) missingItems.push('Hindi Name');
  if (trimLen(area.description) <= 20) missingItems.push('Full Description (>20 chars)');
  if (trimLen(area.description_hi) <= 10) missingItems.push('Hindi Description');
  if (trimLen(area.simpleDescription) <= 10) missingItems.push('Jargon-Free Copy');
  if (trimLen(area.simpleTagline) === 0) missingItems.push('Simple Tagline');
  if (subfields.length < 3) missingItems.push('3+ Subfields');
  if (relevantActs.length < 2) missingItems.push('2+ Bare Acts');
  if (typicalForums.length === 0) missingItems.push('Typical Forums');
  if (aliases.length === 0) missingItems.push('Search Aliases');
  if (validFaqs.length < 2) missingItems.push('2+ FAQs');
  if (validJourney.length < 2) missingItems.push('2+ Procedure Stages');

  const missingSummary = missingItems.length > 0
    ? missingItems.slice(0, 3).join(', ') + (missingItems.length > 3 ? ` (+${missingItems.length - 3} more)` : '')
    : '';

  return { score, label, color, breakdown, missingItems, missingSummary };
}

/** Checks whether the practice area covers sensitive topics that enable client Discreet Mode. */
export function isSensitiveArea(area: PracticeAreaAdminItem): boolean {
  const text = `${area.id} ${area.name} ${area.category} ${(area.subfields || []).join(' ')}`.toLowerCase();
  return SENSITIVE_KEYWORDS.some(kw => text.includes(kw));
}

export function getAccentClasses(accent: string | undefined): { bg: string; text: string; border: string; hex: string } {
  const item = ACCENT_PALETTE.find(p => p.id === accent) || ACCENT_PALETTE[0];
  return { bg: item.bgClass, text: item.textClass, border: item.borderClass, hex: item.hex };
}

export function getHealthClasses(color: string): string {
  if (color === 'emerald') return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25';
  if (color === 'amber') return 'bg-amber-500/15 text-amber-400 border-amber-500/25';
  return 'bg-rose-500/15 text-rose-400 border-rose-500/25';
}

export function splitLines(text: string): string[] {
  if (!text) return [];
  return text.split('\n').map(s => s.trim()).filter(s => s.length > 0);
}

export function slugify(text: string): string {
  return (text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');
}

const VALID_ICON_NAMES = new Set<string>(AVAILABLE_ICONS.map(ic => ic.name));

/** Safely coerces an arbitrary area icon string to a known IconName. */
export function asIconName(icon?: string | null, fallback: IconName = 'scale'): IconName {
  if (icon && VALID_ICON_NAMES.has(icon)) {
    return icon as IconName;
  }
  return fallback;
}

/** Tooltip explaining current display priority rank and how to enable drag/step reordering. */
export function getOrderTooltip(area: PracticeAreaAdminItem, canReorder: boolean): string {
  if (!canReorder) {
    return 'Clear filters and sort by Priority (Asc) to reorder items';
  }
  const order = area.sortOrder || 0;
  return order > 0
    ? `Priority Rank #${order} on public portal (Use Move Up/Down or drag to re-rank)`
    : 'Unranked default (Click Move Up or drag to assign priority rank)';
}

/** Tooltip summarizing completeness score and the top missing taxonomy fields. */
export function getHealthTooltip(area: PracticeAreaAdminItem): string {
  const health = area.health || computeHealthScore(area);
  const summary = health.missingSummary ? ` • Missing: ${health.missingSummary}` : ' • 100% Complete';
  return `${health.score}% Completeness (${health.label})${summary}`;
}

/** Generates a CSS conic-gradient ring visualizing the 0–100% completeness score. */
export function getHealthRingStyle(area: PracticeAreaAdminItem): string {
  const health = area.health || computeHealthScore(area);
  const color = health.color === 'emerald' ? '#10b981' : (health.color === 'amber' ? '#f59e0b' : '#f43f5e');
  return `conic-gradient(${color} ${health.score}%, rgba(51, 65, 85, 0.55) 0)`;
}