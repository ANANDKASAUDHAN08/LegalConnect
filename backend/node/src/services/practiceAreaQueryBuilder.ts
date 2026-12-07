import { PipelineStage } from 'mongoose';
import { escapeRegex } from '../utils/escapeRegex';
import { SpecCountMap } from './practiceAreaService';

export const SENSITIVE_PRACTICE_KEYWORDS = [
  'domestic violence', 'posh', 'sexual harassment', 'harassment',
  'stalking', 'dowry', 'rape', 'assault', 'child custody', 'custody',
  'child abuse', 'cyber bullying', 'mental health', 'divorce', 'matrimonial'
] as const;

export interface AdminPracticeAreaListQuery {
  page: number;
  limit: number;
  search: string;
  category: string;
  status: string;
  health: string;
  advocates: string;
  pinnedOnly: boolean;
  sortBy: string;
  sortDir: 1 | -1;
}

export interface AdminPracticeAreaFacetSummary {
  totalCatalog: number;
  published: number;
  draft: number;
  popular: number;
  featured: number;
  sensitive: number;
  lowHealth: number;
  needsWork: number;
  good: number;
  excellent: number;
  missingHi: number;
  missingSimple: number;
  missingFaqs: number;
  missingActs: number;
  advZero: number;
  advHas: number;
  advHigh: number;
  pinned: number;
}

export interface AdminPracticeAreaAggregateResult<TDoc> {
  categories: Array<{ _id: string; count: number }>;
  summary: AdminPracticeAreaFacetSummary[];
  totalFiltered: Array<{ count: number }>;
  pageDocs: TDoc[];
}

const trimLenExpr = (fieldExpr: unknown) => ({
  $strLenCP: { $trim: { input: { $ifNull: [fieldExpr, ''] } } }
});

const nonEmptyArrayCountExpr = (fieldExpr: unknown) => ({
  $size: {
    $filter: {
      input: { $ifNull: [fieldExpr, []] },
      as: 'item',
      cond: { $gt: [{ $strLenCP: { $trim: { input: { $toString: { $ifNull: ['$$item', ''] } } } } }, 0] }
    }
  }
});

/**
 * Builds the MongoDB aggregation pipeline for GET /api/admin/practice-areas so
 * filtering, sorting, pagination, and global facet counts all execute inside MongoDB.
 */
export function buildAdminPracticeAreasPipeline(
  query: AdminPracticeAreaListQuery,
  specMap: SpecCountMap,
  alertMap: Record<string, number>
): PipelineStage[] {
  const specEntries = Object.entries(specMap).map(([k, v]) => ({
    k,
    totalCount: v.totalCount || 0,
    avgRating: v.avgRating || 0
  }));
  const alertEntries = Object.entries(alertMap).map(([k, count]) => ({ k, count }));
  const sensitiveRegex = SENSITIVE_PRACTICE_KEYWORDS.map(escapeRegex).join('|');

  const advocateStatsExpr = specEntries.length === 0
    ? { count: 0, ratingSum: 0, ratingCount: 0 }
    : {
      $let: {
        vars: {
          matched: {
            $filter: {
              input: specEntries,
              as: 'se',
              cond: { $in: ['$$se.k', '$_keys'] }
            }
          }
        },
        in: {
          count: { $sum: '$$matched.totalCount' },
          ratingSum: {
            $reduce: {
              input: '$$matched',
              initialValue: 0,
              in: {
                $add: [
                  '$$value',
                  { $cond: [{ $gt: ['$$this.avgRating', 0] }, { $multiply: ['$$this.avgRating', '$$this.totalCount'] }, 0] }
                ]
              }
            }
          },
          ratingCount: {
            $reduce: {
              input: '$$matched',
              initialValue: 0,
              in: {
                $add: [
                  '$$value',
                  { $cond: [{ $gt: ['$$this.avgRating', 0] }, '$$this.totalCount', 0] }
                ]
              }
            }
          }
        }
      }
    };

  const alertCountExpr = alertEntries.length === 0
    ? 0
    : {
      $let: {
        vars: {
          hit: {
            $arrayElemAt: [
              { $filter: { input: alertEntries, as: 'ae', cond: { $eq: ['$$ae.k', '$id'] } } },
              0
            ]
          }
        },
        in: { $ifNull: ['$$hit.count', 0] }
      }
    };

  const matchConditions: Record<string, unknown>[] = [];
  if (query.category && query.category !== 'All') {
    matchConditions.push({ _cat: { $regex: new RegExp(`^${escapeRegex(query.category)}$`, 'i') } });
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), 'i');
    matchConditions.push({
      $or: [
        { name: rx },
        { name_hi: rx },
        { id: rx },
        { _cat: rx },
        { description: rx },
        { tagline: rx },
        { simpleDescription: rx },
        { subfields: rx },
        { relevantActs: rx },
        { aliases: rx }
      ]
    });
  }
  if (query.status === 'published') matchConditions.push({ _isPublished: true });
  else if (query.status === 'draft') matchConditions.push({ _isPublished: false });
  else if (query.status === 'featured') matchConditions.push({ isFeatured: true });
  else if (query.status === 'popular') matchConditions.push({ popular: true });
  else if (query.status === 'sensitive') matchConditions.push({ _isSensitive: true });
  else if (query.status === 'low-health') matchConditions.push({ _healthScore: { $lt: 70 } });

  if (query.health === 'needs-work') matchConditions.push({ _healthScore: { $lt: 70 } });
  else if (query.health === 'good') matchConditions.push({ _healthScore: { $gte: 70, $lt: 80 } });
  else if (query.health === 'excellent') matchConditions.push({ _healthScore: { $gte: 80 } });
  else if (query.health === 'missing-hi') matchConditions.push({ _missingHi: true });
  else if (query.health === 'missing-simple') matchConditions.push({ _missingSimple: true });
  else if (query.health === 'missing-faqs') matchConditions.push({ _missingFaqs: true });
  else if (query.health === 'missing-acts') matchConditions.push({ _missingActs: true });

  if (query.advocates === 'zero') matchConditions.push({ _advocateCount: 0 });
  else if (query.advocates === 'has') matchConditions.push({ _advocateCount: { $gt: 0 } });
  else if (query.advocates === 'high') matchConditions.push({ _advocateCount: { $gte: 4 } });

  if (query.pinnedOnly) matchConditions.push({ sortOrder: { $gt: 0 } });

  const filterStages: PipelineStage.FacetPipelineStage[] = matchConditions.length > 0
    ? [{ $match: matchConditions.length === 1 ? matchConditions[0] : { $and: matchConditions } }]
    : [];

  let sortStage: Record<string, 1 | -1>;
  if (query.sortBy === 'name') {
    sortStage = { _nameLower: query.sortDir, id: 1 };
  } else if (query.sortBy === 'advocates') {
    sortStage = { _advocateCount: query.sortDir, _nameLower: 1 };
  } else if (query.sortBy === 'rating') {
    sortStage = { _avgRating: query.sortDir, _nameLower: 1 };
  } else if (query.sortBy === 'health') {
    sortStage = { _healthScore: query.sortDir, _nameLower: 1 };
  } else if (query.sortBy === 'views') {
    sortStage = { _viewCountNum: query.sortDir, _nameLower: 1 };
  } else {
    const dir = query.sortBy === 'sortOrder' ? query.sortDir : 1;
    sortStage = { _hasOrderRank: 1, _sortOrderNum: dir, _nameLower: dir };
  }

  const skip = (Math.max(1, query.page) - 1) * query.limit;

  return [
    {
      $addFields: {
        _cat: {
          $cond: [
            { $gt: [trimLenExpr('$category'), 0] },
            '$category',
            'General'
          ]
        },
        _isPublished: { $ne: ['$isPublished', false] },
        _nameLower: { $toLower: { $ifNull: ['$name', ''] } },
        _sortOrderNum: { $ifNull: ['$sortOrder', 0] },
        _viewCountNum: { $ifNull: ['$viewCount', 0] },
        _hasOrderRank: { $cond: [{ $gt: [{ $ifNull: ['$sortOrder', 0] }, 0] }, 0, 1] },
        _keys: {
          $setUnion: [
            [{ $toLower: { $trim: { input: { $ifNull: ['$name', ''] } } } }],
            {
              $map: {
                input: { $ifNull: ['$aliases', []] },
                as: 'al',
                in: { $toLower: { $trim: { input: { $toString: { $ifNull: ['$$al', ''] } } } } }
              }
            }
          ]
        },
        _subfieldsCount: nonEmptyArrayCountExpr('$subfields'),
        _actsCount: nonEmptyArrayCountExpr('$relevantActs'),
        _forumsCount: nonEmptyArrayCountExpr('$typicalForums'),
        _aliasesCount: nonEmptyArrayCountExpr('$aliases'),
        _validFaqsCount: {
          $size: {
            $filter: {
              input: { $ifNull: ['$faqs', []] },
              as: 'f',
              cond: { $and: [{ $gt: [trimLenExpr('$$f.q'), 0] }, { $gt: [trimLenExpr('$$f.a'), 0] }] }
            }
          }
        },
        _validJourneyCount: {
          $size: {
            $filter: {
              input: { $ifNull: ['$forumJourney', []] },
              as: 'j',
              cond: { $and: [{ $gt: [trimLenExpr('$$j.stage'), 0] }, { $gt: [trimLenExpr('$$j.forum'), 0] }] }
            }
          }
        },
        _missingHi: {
          $or: [
            { $eq: [{ $ifNull: ['$name_hi', ''] }, ''] },
            { $eq: [{ $ifNull: ['$description_hi', ''] }, ''] }
          ]
        },
        _missingSimple: { $lt: [{ $strLenCP: { $ifNull: ['$simpleDescription', ''] } }, 10] },
        _missingFaqs: { $lt: [{ $size: { $ifNull: ['$faqs', []] } }, 2] },
        _missingActs: { $lt: [{ $size: { $ifNull: ['$relevantActs', []] } }, 2] }
      }
    },
    {
      $addFields: {
        _sensitiveCorpus: {
          $toLower: {
            $concat: [
              { $ifNull: ['$id', ''] }, ' ',
              { $ifNull: ['$name', ''] }, ' ',
              '$_cat', ' ',
              {
                $reduce: {
                  input: { $ifNull: ['$subfields', []] },
                  initialValue: '',
                  in: { $concat: ['$$value', ' ', { $toString: { $ifNull: ['$$this', ''] } }] }
                }
              }
            ]
          }
        },
        _advStats: advocateStatsExpr,
        _alertCount: alertCountExpr,
        _healthScore: {
          $add: [
            { $cond: [{ $gt: [trimLenExpr('$name'), 0] }, 5, 0] },
            { $cond: [{ $gt: [trimLenExpr('$name_hi'), 0] }, 5, 0] },
            { $cond: [{ $gt: [trimLenExpr('$description'), 20] }, 12, 0] },
            { $cond: [{ $gt: [trimLenExpr('$description_hi'), 10] }, 8, 0] },
            { $cond: [{ $gt: [trimLenExpr('$simpleDescription'), 10] }, 10, 0] },
            { $cond: [{ $gt: [trimLenExpr('$simpleTagline'), 0] }, 5, 0] },
            { $cond: [{ $gte: ['$_subfieldsCount', 3] }, 10, { $cond: [{ $gt: ['$_subfieldsCount', 0] }, 5, 0] }] },
            { $cond: [{ $gte: ['$_actsCount', 2] }, 15, { $cond: [{ $eq: ['$_actsCount', 1] }, 8, 0] }] },
            { $cond: [{ $gt: ['$_forumsCount', 0] }, 5, 0] },
            { $cond: [{ $gt: ['$_aliasesCount', 0] }, 5, 0] },
            { $cond: [{ $gte: ['$_validFaqsCount', 2] }, 10, { $cond: [{ $eq: ['$_validFaqsCount', 1] }, 5, 0] }] },
            { $cond: [{ $gte: ['$_validJourneyCount', 2] }, 10, { $cond: [{ $eq: ['$_validJourneyCount', 1] }, 5, 0] }] }
          ]
        }
      }
    },
    {
      $addFields: {
        _isSensitive: { $regexMatch: { input: '$_sensitiveCorpus', regex: sensitiveRegex } },
        _advocateCount: '$_advStats.count',
        _avgRating: {
          $cond: [
            { $gt: ['$_advStats.ratingCount', 0] },
            { $round: [{ $divide: ['$_advStats.ratingSum', '$_advStats.ratingCount'] }, 1] },
            0
          ]
        }
      }
    },
    {
      $facet: {
        categories: [
          { $group: { _id: '$_cat', count: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ],
        summary: [
          {
            $group: {
              _id: null,
              totalCatalog: { $sum: 1 },
              published: { $sum: { $cond: ['$_isPublished', 1, 0] } },
              draft: { $sum: { $cond: ['$_isPublished', 0, 1] } },
              popular: { $sum: { $cond: [{ $eq: ['$popular', true] }, 1, 0] } },
              featured: { $sum: { $cond: [{ $eq: ['$isFeatured', true] }, 1, 0] } },
              sensitive: { $sum: { $cond: ['$_isSensitive', 1, 0] } },
              lowHealth: { $sum: { $cond: [{ $lt: ['$_healthScore', 70] }, 1, 0] } },
              needsWork: { $sum: { $cond: [{ $lt: ['$_healthScore', 70] }, 1, 0] } },
              good: { $sum: { $cond: [{ $and: [{ $gte: ['$_healthScore', 70] }, { $lt: ['$_healthScore', 80] }] }, 1, 0] } },
              excellent: { $sum: { $cond: [{ $gte: ['$_healthScore', 80] }, 1, 0] } },
              missingHi: { $sum: { $cond: ['$_missingHi', 1, 0] } },
              missingSimple: { $sum: { $cond: ['$_missingSimple', 1, 0] } },
              missingFaqs: { $sum: { $cond: ['$_missingFaqs', 1, 0] } },
              missingActs: { $sum: { $cond: ['$_missingActs', 1, 0] } },
              advZero: { $sum: { $cond: [{ $eq: ['$_advocateCount', 0] }, 1, 0] } },
              advHas: { $sum: { $cond: [{ $gt: ['$_advocateCount', 0] }, 1, 0] } },
              advHigh: { $sum: { $cond: [{ $gte: ['$_advocateCount', 4] }, 1, 0] } },
              pinned: { $sum: { $cond: [{ $gt: ['$_sortOrderNum', 0] }, 1, 0] } }
            }
          }
        ],
        totalFiltered: [
          ...filterStages,
          { $count: 'count' }
        ],
        pageDocs: [
          ...filterStages,
          { $sort: sortStage },
          { $skip: skip },
          { $limit: query.limit },
          {
            $addFields: {
              category: '$_cat',
              isPublished: '$_isPublished',
              isSensitive: '$_isSensitive',
              healthScore: '$_healthScore',
              alertSubscriptionsCount: '$_alertCount'
            }
          },
          {
            $project: {
              _cat: 0,
              _isPublished: 0,
              _nameLower: 0,
              _sortOrderNum: 0,
              _viewCountNum: 0,
              _hasOrderRank: 0,
              _keys: 0,
              _subfieldsCount: 0,
              _actsCount: 0,
              _forumsCount: 0,
              _aliasesCount: 0,
              _validFaqsCount: 0,
              _validJourneyCount: 0,
              _missingHi: 0,
              _missingSimple: 0,
              _missingFaqs: 0,
              _missingActs: 0,
              _sensitiveCorpus: 0,
              _advStats: 0,
              _alertCount: 0,
              _isSensitive: 0,
              _advocateCount: 0,
              _avgRating: 0,
              _healthScore: 0
            }
          }
        ]
      }
    }
  ];
}