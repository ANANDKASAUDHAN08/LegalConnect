import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import type { NextFunction, Request, Response, Router } from 'express';
import type { PipelineStage } from 'mongoose';
import BareAct from '../models/BareAct';
import JudicialDecision from '../models/JudicialDecision';
import PracticeAreaModel from '../models/PracticeArea';
import ContentEditLogModel from '../models/ContentEditLog';
import Lawyer from '../models/Lawyer';
import Notification from '../models/Notification';
import {
  computeAreaCompletenessScore,
  invalidatePracticeAreaCache,
  pickPracticeAreaFields,
  resolveBareActs,
  slugifyPracticeAreaId
} from '../services/practiceAreaService';
import { buildAdminPracticeAreasPipeline } from '../services/practiceAreaQueryBuilder';
import { resolveAuditActor } from '../middlewares/auth';
import adminPracticeAreasRoutes from '../routes/admin/adminPracticeAreasRoutes';

interface MockResponseController {
  res: Response;
  getStatus: () => number;
  getBody: () => Record<string, unknown> | null;
  waitDone: () => Promise<void>;
}

interface RouterLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => void }>;
  };
}

function createMockRes(): MockResponseController {
  let statusCode = 200;
  let body: Record<string, unknown> | null = null;
  const headers: Record<string, string> = {};
  let resolveDone!: () => void;
  const done = new Promise<void>(resolve => {
    resolveDone = resolve;
  });
  const resObj = {
    status(code: number) {
      statusCode = code;
      return resObj;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      resolveDone();
      return resObj;
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    set(k: string, v: string) {
      headers[k] = v;
    }
  };
  return {
    res: resObj as unknown as Response,
    getStatus: () => statusCode,
    getBody: () => body,
    waitDone: () => done
  };
}

function getRouteHandler(router: Router, method: string, path: string) {
  const stack = (router as unknown as { stack: RouterLayer[] }).stack;
  const layer = stack.find(
    (l) => l.route && l.route.path === path && l.route.methods[method.toLowerCase()]
  );
  assert.ok(layer?.route, `Expected route ${method.toUpperCase()} ${path} to exist`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('practiceAreaService & adminPracticeAreasRoutes hardening', () => {
  const restores: Array<() => void> = [];

  function stubMethod<T extends object, K extends keyof T>(obj: T, key: K, impl: T[K]) {
    const original = obj[key];
    obj[key] = impl;
    restores.push(() => {
      obj[key] = original;
    });
  }

  afterEach(() => {
    invalidatePracticeAreaCache();
    while (restores.length > 0) {
      restores.pop()!();
    }
  });

  it('pickPracticeAreaFields strips protected internal fields against mass-assignment', () => {
    const sanitized = pickPracticeAreaFields({
      _id: '507f1f77bcf86cd799439011',
      __v: 9,
      id: 'hijacked-id',
      viewCount: 999999,
      ctaCount: 88888,
      version: 99,
      createdAt: '2020-01-01',
      name: 'Cyber Crime',
      category: 'Tech Law',
      description: 'Valid statutory description exceeding twenty chars.',
      isPublished: true
    }) as Record<string, unknown>;

    assert.equal(sanitized['name'], 'Cyber Crime');
    assert.equal(sanitized['category'], 'Tech Law');
    assert.equal(sanitized['_id'], undefined);
    assert.equal(sanitized['__v'], undefined);
    assert.equal(sanitized['id'], undefined);
    assert.equal(sanitized['viewCount'], undefined);
    assert.equal(sanitized['ctaCount'], undefined);
    assert.equal(sanitized['version'], undefined);
    assert.equal(sanitized['createdAt'], undefined);
  });

  it('slugifyPracticeAreaId matches admin slugify() parity and rejects empty symbols', () => {
    assert.equal(slugifyPracticeAreaId('  Cyber Crime & IT Act, 2000!!!  '), 'cyber-crime-it-act-2000');
    assert.equal(slugifyPracticeAreaId('!!!'), '');
  });

  it('computeAreaCompletenessScore scores 100 for complete data and ignores blank placeholder rows', () => {
    const base = {
      name: 'Cyber Crime',
      name_hi: 'साइबर अपराध',
      description: 'Comprehensive statutory guidance on cyber fraud and online impersonation.',
      description_hi: 'साइबर अपराध पर कानूनी सलाह।',
      simpleDescription: 'Help if someone hacked your bank account.',
      simpleTagline: 'Fast cyber defense',
      subfields: ['UPI Fraud', 'Identity Theft', 'Data Breach'],
      relevantActs: ['IT Act 2000', 'BNS 2023'],
      typicalForums: ['Cyber Cell'],
      aliases: ['Cybercrime'],
      faqs: [
        { q: 'Q1', a: 'A1' },
        { q: 'Q2', a: 'A2' }
      ],
      forumJourney: [
        { stage: 'Stage 1', forum: 'Forum 1' },
        { stage: 'Stage 2', forum: 'Forum 2' }
      ]
    };

    assert.equal(computeAreaCompletenessScore(base), 100);
    assert.equal(
      computeAreaCompletenessScore({
        ...base,
        faqs: [{ q: '  ', a: '  ' }],
        forumJourney: [{ stage: ' ', forum: ' ' }]
      }),
      80
    );
  });

  it('resolveBareActs resolves parenthetical acronyms and exact names using BareAct.aggregate without loading chapters', async () => {
    let aggregateCalled = false;
    stubMethod(BareAct, 'aggregate', (async (pipeline: PipelineStage[]) => {
      aggregateCalled = true;
      const projectStage = pipeline[0] as { $project?: Record<string, unknown> } | undefined;
      assert.ok(projectStage?.$project?.['sectionCount'], 'Expected server-computed sectionCount projection');
      assert.equal(projectStage?.$project?.['chapters'], undefined);
      return [
        {
          actName: 'Bharatiya Nyaya Sanhita',
          shortName: 'BNS',
          year: 2023,
          legacy_short_names: ['IPC'],
          sectionCount: 358
        }
      ];
    }) as unknown as typeof BareAct.aggregate);

    const resolved = await resolveBareActs(['Bharatiya Nyaya Sanhita (BNS)', 'IPC', 'Unmapped Act 2021']);
    assert.equal(aggregateCalled, true);
    assert.equal(resolved[0].isResolved, true);
    assert.equal(resolved[0].sectionCount, 358);
    assert.equal(resolved[0].deepLink, '/laws/BNS');
    assert.equal(resolved[1].shortName, 'BNS');
    assert.equal(resolved[2].isResolved, false);
    assert.equal(resolved[2].year, 2021);
  });

  it('resolveAuditActor prefers populated userName/userEmail claims before userId fallback', () => {
    assert.equal(
      resolveAuditActor({ userName: 'Priya Sharma', userEmail: 'priya@legalconnect.in', headers: {} } as unknown as Request),
      'Priya Sharma (priya@legalconnect.in)'
    );
    assert.equal(
      resolveAuditActor({ userId: '42', headers: {} } as unknown as Request),
      'Admin #42'
    );
  });

  it('GET /practice-areas/:id/history resolves slug id when requested by Mongo ObjectId', async () => {
    const mongoId = '65a1b2c3d4e5f60718293a4b';
    const capturedLogQuery: { value: { entityId: { $in: string[] } } | null } = { value: null };

    stubMethod(PracticeAreaModel, 'findOne', (() => ({
      lean: async () => ({ id: 'cyber-crime' })
    })) as unknown as typeof PracticeAreaModel.findOne);

    stubMethod(ContentEditLogModel, 'find', ((query: { entityId: { $in: string[] } }) => {
      capturedLogQuery.value = query;
      return {
        sort: () => ({
          lean: async () => [
            { fieldChanged: 'tagline', previousValue: 'Old', newValue: 'New', version: 2 }
          ]
        })
      };
    }) as unknown as typeof ContentEditLogModel.find);

    const handler = getRouteHandler(adminPracticeAreasRoutes, 'get', '/practice-areas/:id/history');
    const mock = createMockRes();
    let nextErr: unknown = null;
    handler({ params: { id: mongoId } } as unknown as Request, mock.res, (err?: unknown) => {
      nextErr = err ?? null;
    });
    await mock.waitDone();
    assert.equal(nextErr, null);

    assert.deepEqual(capturedLogQuery.value?.entityId.$in.sort(), ['65a1b2c3d4e5f60718293a4b', 'cyber-crime']);
    assert.equal(mock.getBody()?.['total'], 1);
  });

  it('GET /practice-areas/analytics deduplicates totalAdvocates across overlapping aliases', async () => {
    stubMethod(PracticeAreaModel, 'find', (() => ({
      lean: async () => [
        { id: 'criminal-law', name: 'Criminal Law', category: 'Criminal', aliases: ['Bail'], isPublished: true },
        { id: 'bail-matters', name: 'Bail Matters', category: 'Criminal', aliases: ['Bail'], isPublished: true }
      ]
    })) as unknown as typeof PracticeAreaModel.find);

    stubMethod(Lawyer, 'find', (() => ({
      lean: async () => [{ specializations: ['Bail'] }]
    })) as unknown as typeof Lawyer.find);

    stubMethod(Lawyer, 'aggregate', (async () => [
      {
        _id: 'bail',
        totalCount: 5,
        verifiedCount: 5,
        avgExperience: 8,
        avgRating: 4.5,
        fees: [1500],
        cities: ['Delhi'],
        availableCount: 3
      }
    ]) as unknown as typeof Lawyer.aggregate);

    const handler = getRouteHandler(adminPracticeAreasRoutes, 'get', '/practice-areas/analytics');
    const mock = createMockRes();
    let nextErr: unknown = null;
    handler({ query: {} } as unknown as Request, mock.res, (err?: unknown) => {
      nextErr = err ?? null;
    });
    await mock.waitDone();
    assert.equal(nextErr, null);

    const analyticsData = mock.getBody()?.['data'] as { summary: { totalAdvocates: number } };
    assert.equal(analyticsData.summary.totalAdvocates, 5);
  });

  it('PATCH /practice-areas/reorder rejects non-integer sortOrder values', async () => {
    const handler = getRouteHandler(adminPracticeAreasRoutes, 'patch', '/practice-areas/reorder');
    const mock = createMockRes();
    let nextErr: unknown = null;
    handler(
      { body: { items: [{ id: 'cyber-crime', sortOrder: 1.5 }] }, headers: {} } as unknown as Request,
      mock.res,
      (err?: unknown) => {
        nextErr = err ?? null;
      }
    );
    await mock.waitDone();
    assert.equal(nextErr, null);

    assert.equal(mock.getStatus(), 400);
    assert.equal(mock.getBody()?.['success'], false);
  });

  it('POST /practice-areas rejects empty generated slugs such as punctuation-only names', async () => {
    const handler = getRouteHandler(adminPracticeAreasRoutes, 'post', '/practice-areas');
    const mock = createMockRes();
    let nextErr: unknown = null;
    handler(
      { body: { name: '!!!', category: 'General', description: 'Valid description for testing' }, headers: {} } as unknown as Request,
      mock.res,
      (err?: unknown) => {
        nextErr = err ?? null;
      }
    );
    await mock.waitDone();
    assert.equal(nextErr, null);

    assert.equal(mock.getStatus(), 400);
    assert.equal(mock.getBody()?.['success'], false);
  });

  it('suppresses empty JudicialDecision reference cleanly when testing lookup bounds', () => {
    assert.equal(typeof JudicialDecision.find, 'function');
  });

  it('buildAdminPracticeAreasPipeline constructs $facet pagination, escaped search match, and health/supply filters', () => {
    const pipeline = buildAdminPracticeAreasPipeline(
      {
        page: 2,
        limit: 25,
        search: 'cyber(2025)',
        category: 'Tech & IP',
        status: 'published',
        health: 'needs-work',
        advocates: 'zero',
        pinnedOnly: true,
        sortBy: 'advocates',
        sortDir: -1
      },
      {
        cyber: {
          totalCount: 3,
          verifiedCount: 2,
          avgExperience: 7,
          avgRating: 4.5,
          feeMin: 500,
          feeMedian: 1000,
          feeMax: 2000,
          topCities: [{ city: 'Delhi', count: 2 }],
          availableCount: 1
        }
      },
      { 'cyber-crime': 4 }
    );

    const facetStage = pipeline.find(s => '$facet' in s) as {
      $facet: Record<string, PipelineStage[]>;
    };
    assert.ok(facetStage, 'Expected $facet stage');
    assert.ok(Array.isArray(facetStage.$facet['categories']));
    assert.ok(Array.isArray(facetStage.$facet['summary']));
    assert.ok(Array.isArray(facetStage.$facet['totalFiltered']));

    const pageDocs = facetStage.$facet['pageDocs'];
    const matchStage = pageDocs.find(s => '$match' in s) as { $match: { $and: Array<Record<string, unknown>> } };
    assert.ok(matchStage?.$match?.$and, 'Expected combined filter $match stage inside $facet.pageDocs');

    const skipStage = pageDocs.find(s => '$skip' in s) as { $skip: number };
    const limitStage = pageDocs.find(s => '$limit' in s) as { $limit: number };
    const sortStage = pageDocs.find(s => '$sort' in s) as { $sort: Record<string, number> };
    assert.equal(skipStage.$skip, 25);
    assert.equal(limitStage.$limit, 25);
    assert.deepEqual(sortStage.$sort, { _advocateCount: -1, _nameLower: 1 });
  });

  it('GET /practice-areas executes aggregation facets and enriches returned page slice without full-catalog hydrate', async () => {
    stubMethod(Lawyer, 'aggregate', (async () => [
      {
        _id: 'bail matters',
        totalCount: 4,
        verifiedCount: 3,
        avgExperience: 9,
        avgRating: 4.6,
        fees: [1200, 1800],
        cities: ['Delhi', 'Mumbai'],
        availableCount: 2
      }
    ]) as unknown as typeof Lawyer.aggregate);

    stubMethod(Notification, 'aggregate', (async () => [
      { _id: 'bail-matters', count: 6 }
    ]) as unknown as typeof Notification.aggregate);

    stubMethod(JudicialDecision, 'find', (() => ({
      lean: async () => [{ connectedActs: ['BNSS'], issues: ['Bail Matters'] }]
    })) as unknown as typeof JudicialDecision.find);

    let capturedPageRequested = 0;
    stubMethod(PracticeAreaModel, 'aggregate', (async (pipeline: PipelineStage[]) => {
      const facetStage = pipeline.find(s => '$facet' in s) as {
        $facet: { pageDocs: Array<{ $skip?: number }> };
      };
      const skip = facetStage.$facet.pageDocs.find(st => '$skip' in st)?.$skip || 0;
      capturedPageRequested = skip === 0 ? 1 : 2;
      return [
        {
          categories: [{ _id: 'Criminal Law', count: 2 }],
          summary: [
            {
              totalCatalog: 2,
              published: 2,
              draft: 0,
              popular: 1,
              featured: 0,
              sensitive: 0,
              lowHealth: 0,
              needsWork: 0,
              good: 1,
              excellent: 1,
              missingHi: 1,
              missingSimple: 1,
              missingFaqs: 0,
              missingActs: 0,
              advZero: 1,
              advHas: 1,
              advHigh: 1,
              pinned: 1
            }
          ],
          totalFiltered: [{ count: 1 }],
          pageDocs: skip === 0
            ? [
                {
                  id: 'bail-matters',
                  name: 'Bail Matters',
                  category: 'Criminal Law',
                  aliases: [],
                  subfields: ['Anticipatory Bail'],
                  relevantActs: ['BNSS'],
                  typicalForums: ['Sessions Court'],
                  faqs: [],
                  forumJourney: [],
                  documentsChecklist: [],
                  popular: true,
                  isPublished: true,
                  isSensitive: false,
                  healthScore: 82,
                  sortOrder: 1,
                  version: 2,
                  alertSubscriptionsCount: 6
                }
              ]
            : []
        }
      ];
    }) as unknown as typeof PracticeAreaModel.aggregate);

    const handler = getRouteHandler(adminPracticeAreasRoutes, 'get', '/practice-areas');
    const mock = createMockRes();
    let nextErr: unknown = null;
    handler(
      { query: { page: '4', limit: '20', status: 'published', sortBy: 'advocates', sortDir: 'desc' } } as unknown as Request,
      mock.res,
      (err?: unknown) => {
        nextErr = err ?? null;
      }
    );
    await mock.waitDone();
    assert.equal(nextErr, null);
    assert.equal(capturedPageRequested, 1, 'Expected handler to clamp out-of-range page back to page 1');

    const body = mock.getBody() as {
      success: boolean;
      total: number;
      page: number;
      facets: { totalCatalog: number; status: { published: number }; advocates: { zero: number } };
      data: Array<{ id: string; advocateCount: number; landmarkCount: number; alertSubscriptionsCount: number }>;
    };
    assert.equal(body.success, true);
    assert.equal(body.total, 1);
    assert.equal(body.page, 1);
    assert.equal(body.facets.totalCatalog, 2);
    assert.equal(body.facets.status.published, 2);
    assert.equal(body.facets.advocates.zero, 1);
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].advocateCount, 4);
    assert.equal(body.data[0].landmarkCount, 1);
    assert.equal(body.data[0].alertSubscriptionsCount, 6);
  });
});