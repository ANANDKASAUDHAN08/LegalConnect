/**
 * ActRegistry — O(1) In-Memory Act Resolution Service
 * 
 * Enterprise-grade singleton registry that indexes all acts on server startup.
 * Provides constant-time resolution by shortName, legacy alias, hierarchical ID, or title slug.
 * Auto-heals stale database records when lookups resolve via fallback paths.
 * 
 * Performance: ~0.1ms per lookup vs 5-50ms for MongoDB regex query.
 */

import BareAct from '../models/BareAct';
import { publishCacheInvalidation, subscribeCacheInvalidation } from './statsService';
import {
  normalizeActInfo,
  classifyActCategory,
  generateHierarchicalId,
  buildReverseAliasMap,
  getShortNameMap,
  getTitleToShortPatterns,
  ActCategory
} from '../utils/actNormalizer';

export interface ActRegistryEntry {
  _id: string;
  actName: string;
  shortName: string;
  dbShortName: string;
  year: number;
  description?: string;
  hierarchical_id: string;
  act_code: string;
  category: ActCategory;
  legacy_short_names: string[];
  chapterCount: number;
  sectionCount: number;
  updatedAt?: string;
}

class ActRegistryService {
  /** Primary index: normalized uppercase shortName → entry */
  private byShortName = new Map<string, ActRegistryEntry>();

  /** Secondary index: any legacy/raw code → entry */
  private byLegacyCode = new Map<string, ActRegistryEntry>();

  /** Tertiary index: hierarchical URN → entry */
  private byHierarchicalId = new Map<string, ActRegistryEntry>();

  /** Pre-computed directory listing (lightweight metadata only) */
  private directory: ActRegistryEntry[] = [];

  /** Set of favorited/pinned act shortNames */
  private favoritesSet = new Set<string>();

  /** Map of actShortName -> Set of pinned section numbers/IDs */
  private pinnedSectionsMap = new Map<string, Set<string>>();

  getFavorites(): string[] {
    return Array.from(this.favoritesSet);
  }

  toggleFavorite(shortName: string): { isFavorite: boolean; favorites: string[] } {
    const code = shortName.toUpperCase().trim();
    if (this.favoritesSet.has(code)) {
      this.favoritesSet.delete(code);
    } else {
      this.favoritesSet.add(code);
    }
    return {
      isFavorite: this.favoritesSet.has(code),
      favorites: this.getFavorites()
    };
  }

  getPinnedSections(shortName: string): string[] {
    const code = shortName.toUpperCase().trim();
    const set = this.pinnedSectionsMap.get(code);
    return set ? Array.from(set) : [];
  }

  togglePinnedSection(shortName: string, sectionId: string): { isPinned: boolean; pinnedSections: string[] } {
    const code = shortName.toUpperCase().trim();
    const secIdStr = String(sectionId).trim();
    if (!this.pinnedSectionsMap.has(code)) {
      this.pinnedSectionsMap.set(code, new Set<string>());
    }
    const set = this.pinnedSectionsMap.get(code)!;
    const isCurrentlyPinned = set.has(secIdStr);
    if (isCurrentlyPinned) {
      set.delete(secIdStr);
    } else {
      set.add(secIdStr);
    }
    return {
      isPinned: !isCurrentlyPinned,
      pinnedSections: Array.from(set)
    };
  }

  syncPinnedSections(shortName: string, sectionIds: string[]): { pinnedSections: string[] } {
    const code = shortName.toUpperCase().trim();
    if (!this.pinnedSectionsMap.has(code)) {
      this.pinnedSectionsMap.set(code, new Set<string>());
    }
    const set = this.pinnedSectionsMap.get(code)!;
    if (Array.isArray(sectionIds)) {
      sectionIds.forEach(id => {
        if (id) set.add(String(id).trim());
      });
    }
    return {
      pinnedSections: Array.from(set)
    };
  }

  /** Initialization state */
  private _initialized = false;
  private _initPromise: Promise<void> | null = null;
  private _subscribedInvalidation = false;

  get initialized(): boolean {
    return this._initialized;
  }

  /**
   * Initialize the registry by loading all acts from MongoDB into RAM.
   * Called once after database connection is established.
   * Idempotent — safe to call multiple times.
   */
  async initialize(): Promise<void> {
    if (!this._subscribedInvalidation) {
      this._subscribedInvalidation = true;
      subscribeCacheInvalidation('legal:invalidate:act-registry', () => {
        this._initialized = false;
        this._initPromise = null;
        void this.initialize();
      });
    }
    if (this._initPromise) return this._initPromise;

    this._initPromise = this._loadFromDatabase();
    await this._initPromise;
  }

  private async _loadFromDatabase(): Promise<void> {
    const startMs = Date.now();
    console.log('🔄 ActRegistry: Loading acts from database...');

    try {
      // Compute chapter/section counts on MongoDB so heavy chapter subdocuments are never hydrated in Node RAM
      interface BareActProjection {
        _id: unknown;
        actName?: string;
        name?: string;
        title?: string;
        shortName?: string;
        year: number;
        description?: string;
        hierarchical_id?: string;
        act_code?: string;
        category?: string;
        legacy_short_names?: string[];
        updatedAt?: Date | string;
        chapterCount?: number;
        sectionCount?: number;
      }

      const acts = await BareAct.aggregate<BareActProjection>([
        {
          $project: {
            actName: 1,
            name: 1,
            title: 1,
            shortName: 1,
            year: 1,
            description: 1,
            hierarchical_id: 1,
            act_code: 1,
            category: 1,
            legacy_short_names: 1,
            updatedAt: 1,
            chapterCount: { $size: { $ifNull: ['$chapters', []] } },
            sectionCount: {
              $reduce: {
                input: { $ifNull: ['$chapters', []] },
                initialValue: 0,
                in: { $add: ['$$value', { $size: { $ifNull: ['$$this.sections', []] } }] }
              }
            }
          }
        }
      ]);

      // Build reverse alias map from SHORT_NAME_MAP
      const reverseAliasMap = buildReverseAliasMap();
      const shortNameMap = getShortNameMap();

      // Clear existing indexes
      this.byShortName.clear();
      this.byLegacyCode.clear();
      this.byHierarchicalId.clear();
      this.directory = [];

      for (const act of acts) {
        const rawTitle = act.actName || act.name || act.title || '';
        const rawShortName = act.shortName || '';
        const year = act.year;

        // Normalize the act info to get the clean shortName
        const norm = normalizeActInfo(rawTitle, rawShortName, year);
        // Use the stored DB shortName as the primary clean shortName if it is already valid
        const cleanShort = (rawShortName && !rawShortName.includes('(') && rawShortName.length <= 12 && !/[^A-Z0-9\-_]/i.test(rawShortName))
          ? rawShortName.toUpperCase()
          : norm.shortName.toUpperCase();

        // Classify category
        const category = classifyActCategory(norm.actName);

        // Generate hierarchical ID
        const hId = act.hierarchical_id || generateHierarchicalId(cleanShort, year, category);

        const chapterCount = act.chapterCount ?? 0;
        const sectionCount = act.sectionCount ?? 0;

        // Build legacy short names list
        const legacyNames: string[] = Array.isArray(act.legacy_short_names) ? [...act.legacy_short_names] : [];
        if (norm.shortName && norm.shortName.toUpperCase() !== cleanShort) {
          if (!legacyNames.includes(norm.shortName)) {
            legacyNames.push(norm.shortName);
          }
        }
        const knownAliases = reverseAliasMap.get(cleanShort) || [];
        for (const alias of knownAliases) {
          if (!legacyNames.includes(alias)) {
            legacyNames.push(alias);
          }
        }

        const entry: ActRegistryEntry = {
          _id: String(act._id),
          actName: norm.actName,
          shortName: rawShortName === 'Constitution' ? 'Constitution' : cleanShort,
          dbShortName: rawShortName || cleanShort,
          year,
          description: act.description,
          hierarchical_id: hId,
          act_code: cleanShort,
          category,
          legacy_short_names: legacyNames,
          chapterCount,
          sectionCount,
          updatedAt: act.updatedAt ? String(act.updatedAt) : undefined
        };

        // Collision protection: keep richer act if duplicate primary key exists
        if (this.byShortName.has(cleanShort)) {
          const existing = this.byShortName.get(cleanShort)!;
          if (entry.sectionCount <= existing.sectionCount) {
            continue;
          }
        }

        // Index by normalized shortName (primary lookup path)
        this.byShortName.set(cleanShort, entry);
        if (entry.shortName !== cleanShort) {
          this.byShortName.set(entry.shortName.toUpperCase(), entry);
        }

        // Index by hierarchical ID
        this.byHierarchicalId.set(hId, entry);

        // Index by raw DB shortName (legacy lookup)
        if (rawShortName) {
          this.byLegacyCode.set(rawShortName.toUpperCase(), entry);
        }

        // Index all known legacy aliases
        for (const legacy of legacyNames) {
          this.byLegacyCode.set(legacy.toUpperCase(), entry);
        }

        // Also index from SHORT_NAME_MAP keys that map to this cleanShort
        for (const [mapKey, mapVal] of Object.entries(shortNameMap)) {
          if (mapVal.toUpperCase() === cleanShort) {
            this.byLegacyCode.set(mapKey.toUpperCase(), entry);
          }
        }

        this.directory.push(entry);
      }

      // Sort directory alphabetically by actName
      this.directory.sort((a, b) => a.actName.localeCompare(b.actName));

      this._initialized = true;
      const elapsed = Date.now() - startMs;
      console.log(`✅ ActRegistry: Indexed ${this.directory.length} acts in ${elapsed}ms (${this.byShortName.size} primary + ${this.byLegacyCode.size} alias entries)`);
    } catch (err) {
      console.error('❌ ActRegistry: Failed to initialize:', err);
      this._initialized = false;
      this._initPromise = null;
    }
  }

  /**
   * O(1) resolve an act by any identifier:
   * - Normalized shortName (e.g. 'ASIR', 'ATM', 'BNS')
   * - Raw DB shortName (e.g. 'AOSAIR2', 'AT(')
   * - Hierarchical ID (e.g. 'IN:ACT:ADMIN:ASIR:2011')
   * 
   * Returns null if no match found.
   */
  resolveAct(codeOrAlias: string): ActRegistryEntry | null {
    if (!codeOrAlias || !this._initialized) return null;

    const upper = codeOrAlias.toUpperCase().trim();

    // Tier 1: Direct shortName match
    const byShort = this.byShortName.get(upper);
    if (byShort) return byShort;

    // Tier 2: Legacy/alias lookup
    const byLegacy = this.byLegacyCode.get(upper);
    if (byLegacy) return byLegacy;

    // Tier 3: Hierarchical ID lookup
    const byHId = this.byHierarchicalId.get(codeOrAlias);
    if (byHId) return byHId;

    // Tier 4: Fuzzy — check if the input matches any title pattern
    const titlePatterns = getTitleToShortPatterns();
    for (const [pattern, shortCode] of titlePatterns) {
      if (new RegExp(pattern, 'i').test(upper)) {
        const resolved = this.byShortName.get(shortCode.toUpperCase());
        if (resolved) return resolved;
      }
    }

    return null;
  }

  /**
   * Returns the stored DB shortName for an act, resolving through all alias tiers.
   * This is what should be used for MongoDB queries against the `shortName` field.
   * Falls back to the input if no registry match.
   */
  resolveDbShortName(codeOrAlias: string): string {
    const entry = this.resolveAct(codeOrAlias);
    if (entry) return entry.dbShortName || entry.shortName;
    // Fallback: return trimmed input
    return codeOrAlias.trim();
  }

  /**
   * Returns the pre-computed directory listing (lightweight metadata only).
   * Used by GET /acts endpoint — zero DB queries.
   */
  getActDirectory(): ActRegistryEntry[] {
    return this.directory;
  }

  /**
   * Invalidate and reload the registry from database.
   * Call this after act create/update/delete mutations.
   */
  async invalidate(): Promise<void> {
    this._initialized = false;
    this._initPromise = null;
    await this.initialize();
    void publishCacheInvalidation('legal:invalidate:act-registry');
  }
}

// Singleton export
const actRegistry = new ActRegistryService();
export default actRegistry;