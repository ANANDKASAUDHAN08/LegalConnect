import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, afterEach } from 'node:test';
import mongoose from 'mongoose';
import StatutoryRightModel from '../models/StatutoryRight';
import DiagnosticCrisisModel from '../models/DiagnosticCrisis';
import DiagnosticRuleModel from '../models/DiagnosticRule';
import EmergencyScenarioModel from '../models/EmergencyScenario';
import LegalTemplateModel from '../models/LegalTemplate';
import PracticeAreaModel from '../models/PracticeArea';
import FaqModel from '../models/Faq';
import JudicialDecisionModel from '../models/JudicialDecision';
import IngestionLogModel from '../models/IngestionLog';
import BareActModel, { SectionModel } from '../models/BareAct';
import HelpCategoryModel from '../models/HelpCategory';
import LegalResourceModel from '../models/LegalResource';
import LawyerModel from '../models/Lawyer';
import PracticeSearchLogModel from '../models/PracticeSearchLog';
import SeedManifestModel from '../models/SeedManifest';
import actRegistry from '../services/actRegistry';
import { getHelpCategories, getBareActs } from '../services/actService';
import { invalidatePracticeAreaCache, buildSpecCountMap } from '../services/practiceAreaService';
import { statutoryRightsCatalog } from '../data/statutoryRightsCatalog';
import { practiceAreasSeedCatalog } from '../data/practiceAreasSeed';
import { DEFAULT_PRACTICE_AREA_ALIASES } from '../data/defaultPracticeAliases';
import { buildSlsaAuthorityDocuments } from '../data/slsaAuthoritiesSeed';
import { streamJsonArrayObjects } from '../utils/jsonArrayStream';
import { reconcileUniqueIndexes } from '../config/db';
import { sanitizeTextSearchQuery } from '../utils/escapeRegex';
import {
  markCatalogReady,
  runLegalPlatformMigration,
  waitForCatalogReady
} from '../utils/legalPlatformMigrator';

interface CapturedBulkOp {
  updateOne: {
    filter: Record<string, unknown>;
    update: { $set?: Record<string, unknown>; $setOnInsert?: Record<string, unknown> };
    upsert?: boolean;
  };
}

describe('legalPlatformMigrator additive boot synchronization', () => {
  const restores: Array<() => void> = [];

  function stubMethod<T extends object, K extends keyof T>(obj: T, key: K, impl: T[K]) {
    const original = obj[key];
    obj[key] = impl;
    restores.push(() => {
      obj[key] = original;
    });
  }

  afterEach(() => {
    while (restores.length > 0) {
      restores.pop()!();
    }
  });

  function stubEmptyFindAndBulk(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    model: any,
    existingRows: Array<Record<string, unknown>>,
    capturedOps?: CapturedBulkOp[]
  ) {
    stubMethod(model, 'find', (() => ({
      lean: async () => existingRows
    })) as unknown as typeof model.find);

    stubMethod(model, 'bulkWrite', (async (ops: CapturedBulkOp[]) => {
      if (capturedOps) {
        capturedOps.push(...ops);
      }
      return { ok: 1, upsertedCount: ops.length };
    }) as unknown as typeof model.bulkWrite);
  }

  it('seeds empty PracticeAreas even when StatutoryRights already exist (prod Render scenario)', async () => {
    const existingRightRows = statutoryRightsCatalog.map(r => ({ id: r.id }));
    existingRightRows.push({ id: 'custom-prod-right-39' });

    const rightsOps: CapturedBulkOp[] = [];
    const practiceOps: CapturedBulkOp[] = [];
    const createdLogs: Array<Record<string, unknown>> = [];

    stubEmptyFindAndBulk(StatutoryRightModel, existingRightRows, rightsOps);
    stubEmptyFindAndBulk(DiagnosticCrisisModel, []);
    stubEmptyFindAndBulk(DiagnosticRuleModel, []);
    stubEmptyFindAndBulk(EmergencyScenarioModel, []);
    stubEmptyFindAndBulk(LegalTemplateModel, []);
    stubEmptyFindAndBulk(PracticeAreaModel, [], practiceOps);
    stubEmptyFindAndBulk(FaqModel, []);
    stubEmptyFindAndBulk(JudicialDecisionModel, []);

    stubMethod(EmergencyScenarioModel, 'updateOne', (async () => ({ modifiedCount: 0 })) as unknown as typeof EmergencyScenarioModel.updateOne);
    stubMethod(IngestionLogModel, 'countDocuments', (async () => 0) as unknown as typeof IngestionLogModel.countDocuments);
    stubMethod(IngestionLogModel, 'create', (async (doc: Record<string, unknown>) => {
      createdLogs.push(doc);
      return doc;
    }) as unknown as typeof IngestionLogModel.create);

    const res = await runLegalPlatformMigration(false);

    assert.equal(res.success, true);
    assert.equal(rightsOps.length, 0, 'Existing rights must not be overwritten');
    assert.equal(res.rightsCount, statutoryRightsCatalog.length + 1);
    assert.equal(practiceOps.length, practiceAreasSeedCatalog.length);
    assert.equal(res.practiceAreasCount, practiceAreasSeedCatalog.length);
    assert.ok(
      practiceOps.every(op => Boolean(op.updateOne.update.$setOnInsert) && !op.updateOne.update.$set && op.updateOne.upsert === true),
      'Boot inserts must use $setOnInsert + upsert to preserve admin edits'
    );
    assert.equal(createdLogs.length, 3);
  });

  it('inserts only newly added future seed entries and preserves admin edits even when force=true', async () => {
    const existingPracticeRows = practiceAreasSeedCatalog.slice(0, -1).map(p => ({ id: p.id }));
    const lastExpectedId = practiceAreasSeedCatalog[practiceAreasSeedCatalog.length - 1].id;
    const capturedPracticeOps: CapturedBulkOp[] = [];

    stubEmptyFindAndBulk(StatutoryRightModel, statutoryRightsCatalog.map(r => ({ id: r.id })));
    stubEmptyFindAndBulk(DiagnosticCrisisModel, [{ crisisId: 'police' }]);
    stubEmptyFindAndBulk(DiagnosticRuleModel, [{ ruleId: 'police-unlawful-arrest-custody' }]);
    stubEmptyFindAndBulk(EmergencyScenarioModel, [{ tag: 'police-stop' }]);
    stubEmptyFindAndBulk(LegalTemplateModel, [{ templateId: 'cheque-bounce-notice' }]);
    stubEmptyFindAndBulk(PracticeAreaModel, existingPracticeRows, capturedPracticeOps);
    stubEmptyFindAndBulk(FaqModel, [{ faqId: 'faq-1' }]);
    stubEmptyFindAndBulk(JudicialDecisionModel, [{ caseId: 'maneka-gandhi-v-uoi-1978' }]);

    stubMethod(EmergencyScenarioModel, 'updateOne', (async () => ({ modifiedCount: 0 })) as unknown as typeof EmergencyScenarioModel.updateOne);
    stubMethod(IngestionLogModel, 'countDocuments', (async () => 3) as unknown as typeof IngestionLogModel.countDocuments);
    stubMethod(IngestionLogModel, 'create', (async (doc: Record<string, unknown>) => doc) as unknown as typeof IngestionLogModel.create);

    const res = await runLegalPlatformMigration(false);
    assert.equal(capturedPracticeOps.length, 1);
    assert.equal(capturedPracticeOps[0].updateOne.filter['id'], lastExpectedId);
    assert.equal(res.practiceAreasCount, practiceAreasSeedCatalog.length);

    // Now simulate forced migration: PracticeAreas must STILL use $setOnInsert (never overwrite admin edits)
    const forcedPracticeOps: CapturedBulkOp[] = [];
    stubEmptyFindAndBulk(PracticeAreaModel, existingPracticeRows, forcedPracticeOps);
    await runLegalPlatformMigration(true);
    assert.equal(forcedPracticeOps.length, 1);
    assert.ok(forcedPracticeOps.every(op => Boolean(op.updateOne.update.$setOnInsert) && !op.updateOne.update.$set));
  });

  it('isolates step failures so a failing collection never prevents remaining collections from seeding', async () => {
    const practiceOps: CapturedBulkOp[] = [];
    let logCalls = 0;

    stubEmptyFindAndBulk(StatutoryRightModel, statutoryRightsCatalog.map(r => ({ id: r.id })));
    stubMethod(DiagnosticCrisisModel, 'find', (() => ({
      lean: async () => {
        throw new Error('Simulated transient index failure');
      }
    })) as unknown as typeof DiagnosticCrisisModel.find);
    stubEmptyFindAndBulk(DiagnosticRuleModel, []);
    stubEmptyFindAndBulk(EmergencyScenarioModel, []);
    stubEmptyFindAndBulk(LegalTemplateModel, []);
    stubEmptyFindAndBulk(PracticeAreaModel, [], practiceOps);
    stubEmptyFindAndBulk(FaqModel, []);
    stubEmptyFindAndBulk(JudicialDecisionModel, []);

    stubMethod(EmergencyScenarioModel, 'updateOne', (async () => ({ modifiedCount: 0 })) as unknown as typeof EmergencyScenarioModel.updateOne);
    stubMethod(IngestionLogModel, 'countDocuments', (async () => 3) as unknown as typeof IngestionLogModel.countDocuments);
    stubMethod(IngestionLogModel, 'create', (async (doc: Record<string, unknown>) => {
      logCalls++;
      return doc;
    }) as unknown as typeof IngestionLogModel.create);

    const originalConsoleError = console.error;
    console.error = () => { };
    try {
      const res = await runLegalPlatformMigration(false);
      assert.equal(res.success, false, 'Overall result flags step failure');
      assert.equal(res.crisesCount, 0);
      assert.equal(practiceOps.length, practiceAreasSeedCatalog.length, 'PracticeAreas still seeded cleanly');
      assert.equal(res.practiceAreasCount, practiceAreasSeedCatalog.length);
      assert.equal(logCalls, 3);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it('resolves waitForCatalogReady() cleanly via bounded timeout and immediate signal', async () => {
    await waitForCatalogReady(10);
    markCatalogReady();
    await waitForCatalogReady(1000);
  });

  it('actRegistry uses server-side $project+$reduce aggregation instead of loading BareAct chapters into RAM', async () => {
    const capturedPipeline: Array<Record<string, unknown>> = [];
    stubMethod(BareActModel, 'aggregate', (async (pipeline: Array<Record<string, unknown>>) => {
      capturedPipeline.splice(0, capturedPipeline.length, ...pipeline);
      return [
        {
          _id: 'act1',
          actName: 'Bharatiya Nyaya Sanhita, 2023',
          shortName: 'BNS',
          year: 2023,
          description: 'Primary criminal code',
          chapterCount: 20,
          sectionCount: 358
        }
      ];
    }) as unknown as typeof BareActModel.aggregate);

    await actRegistry.invalidate();

    assert.ok(capturedPipeline.length > 0);
    const projectStage = (capturedPipeline as Array<{ $project?: Record<string, unknown> }>)[0].$project;
    assert.ok(projectStage && projectStage['chapterCount'] && projectStage['sectionCount']);
    assert.equal(projectStage['chapters'], undefined, 'Raw chapters array must not be projected into RAM');
    const resolved = actRegistry.resolveAct('BNS');
    assert.equal(resolved?.chapterCount, 20);
    assert.equal(resolved?.sectionCount, 358);
  });

  it('actService aggregates HelpCategory counts in a single DB query and projects BareActs without chapters', async () => {
    let resourceCountCalls = 0;
    let capturedBareActProjection: unknown = null;

    stubMethod(HelpCategoryModel, 'find', (() => ({
      lean: async () => [{ id: 'Criminal Matter', name: 'Criminal Matter' }, { id: 'Cyber Crime', name: 'Cyber Crime' }]
    })) as unknown as typeof HelpCategoryModel.find);
    stubMethod(LegalResourceModel, 'countDocuments', (async () => {
      resourceCountCalls++;
      return 0;
    }) as unknown as typeof LegalResourceModel.countDocuments);
    stubMethod(LegalResourceModel, 'aggregate', (async () => [
      { _id: 'Criminal Matter', count: 12 },
      { _id: 'Cyber Crime', count: 4 }
    ]) as unknown as typeof LegalResourceModel.aggregate);

    const categories = await getHelpCategories();
    assert.equal(resourceCountCalls, 0, 'Must use aggregate instead of N+1 countDocuments');
    assert.equal(categories.length, 2);
    assert.equal((categories[0] as { resourceCount: number }).resourceCount, 12);
    assert.equal((categories[1] as { resourceCount: number }).resourceCount, 4);

    stubMethod(BareActModel, 'find', ((_filter: unknown, projection: unknown) => {
      capturedBareActProjection = projection;
      return {
        sort: () => ({
          lean: async () => [{ actName: 'Bharatiya Nyaya Sanhita', shortName: 'BNS' }]
        })
      };
    }) as unknown as typeof BareActModel.find);

    const bareActs = await getBareActs();
    assert.equal(bareActs.length, 1);
    assert.ok(typeof capturedBareActProjection === 'string' && !capturedBareActProjection.includes('chapters'));
  });

  it('seed catalogs cover all 27 practice area slugs with canonical aliases and all 38 SLSA/NALSA authorities', () => {
    const seedIds = new Set(practiceAreasSeedCatalog.map(p => p.id));
    assert.equal(seedIds.size, 27);
    for (const slug of Object.keys(DEFAULT_PRACTICE_AREA_ALIASES)) {
      assert.ok(seedIds.has(slug), `PracticeArea seed must include canonical slug ${slug}`);
    }
    const slsaDocs = buildSlsaAuthorityDocuments();
    assert.equal(slsaDocs.length, 38, 'Must include 37 State/UT SLSAs plus 1 NALSA HQ');
  });

  it('streamJsonArrayObjects parses objects incrementally across tiny chunks with embedded braces & escapes', async () => {
    const tmpFile = path.join(os.tmpdir(), `legalconnect-stream-${Date.now()}.json`);
    const sample = [
      { actName: 'Act "One" {Bracketed}', shortName: 'AO', nested: { arr: [1, 2], note: 'Closing } brace' } },
      { actName: 'Act Two — धारा', shortName: 'AT', nested: { arr: [], note: 'Escaped \\"quote\\" test' } }
    ];
    fs.writeFileSync(tmpFile, JSON.stringify(sample, null, 2), 'utf-8');

    try {
      const parsed: Array<{ actName: string; shortName: string }> = [];
      const count = await streamJsonArrayObjects<{ actName: string; shortName: string }>(
        tmpFile,
        item => {
          parsed.push(item);
        },
        19 // force multi-chunk splits mid-string & mid-object
      );
      assert.equal(count, 2);
      assert.equal(parsed[0].actName, 'Act "One" {Bracketed}');
      assert.equal(parsed[1].shortName, 'AT');
    } finally {
      fs.unlinkSync(tmpFile);
    }
  });

  it('reconcileUniqueIndexes deduplicates legacy docs cleanly without allowDiskUse and records manifest markers', async () => {
    const dropped: string[] = [];
    const deletedOps: Array<{ model: string; count: number }> = [];
    const manifestKeys = new Set<string>();
    let sectionIndexesBuilt = false;
    let sawAllowDiskUse = false;

    const fakeConn = {
      readyState: 1,
      model: (name: string) => {
        if (name === 'SeedManifest') {
          return {
            findOne: () => ({ lean: async () => null }),
            updateOne: async (q: { key: string }) => {
              manifestKeys.add(q.key);
              return { ok: 1 };
            }
          };
        }
        if (name === 'PracticeSearchLog') {
          return {
            aggregate: async () => [{ _id: 'bail', ids: ['p1', 'p2'], totalCount: 5, maxLastSeen: new Date() }],
            updateOne: async () => ({ ok: 1 }),
            deleteMany: async (q: { _id: { $in: unknown[] } }) => {
              deletedOps.push({ model: name, count: q._id.$in.length });
              return { deletedCount: q._id.$in.length };
            },
            collection: {
              indexes: async () => [{ name: 'query_1', unique: false }],
              dropIndex: async (idx: string) => { dropped.push(`${name}:${idx}`); }
            }
          };
        }
        if (name === 'Lawyer') {
          return {
            aggregate: async () => [{ _id: 'dup@legalconnect.in', ids: ['l1', 'l2'] }],
            deleteMany: async (q: { _id: { $in: unknown[] } }) => {
              deletedOps.push({ model: name, count: q._id.$in.length });
              return { deletedCount: q._id.$in.length };
            },
            collection: {
              indexes: async () => [{ name: 'email_1', unique: false }],
              dropIndex: async (idx: string) => { dropped.push(`${name}:${idx}`); }
            }
          };
        }
        if (name === 'Section') {
          return {
            distinct: async () => ['BNS', 'BNSS'],
            aggregate: async (_pipeline: unknown, opts?: { allowDiskUse?: boolean }) => {
              if (opts?.allowDiskUse) sawAllowDiskUse = true;
              return [{ _id: { actShortName: 'BNS', section_number: '1' }, ids: ['s1', 's2', 's3'] }];
            },
            deleteMany: async (q: { _id: { $in: unknown[] } }) => {
              deletedOps.push({ model: name, count: q._id.$in.length });
              return { deletedCount: q._id.$in.length };
            },
            createIndexes: async () => {
              sectionIndexesBuilt = true;
            },
            collection: {
              indexes: async () => [{ name: 'actShortName_1_section_number_1', unique: false }],
              dropIndex: async (idx: string) => { dropped.push(`${name}:${idx}`); }
            }
          };
        }
        throw new Error(`Unexpected model ${name}`);
      }
    } as unknown as mongoose.Connection;

    assert.ok(PracticeSearchLogModel && LawyerModel && SectionModel && SeedManifestModel);
    const ok = await reconcileUniqueIndexes(fakeConn, false);
    assert.equal(ok, true);
    assert.equal(sawAllowDiskUse, false, 'Atlas M0 rejects allowDiskUse: true');
    assert.equal(sectionIndexesBuilt, true);
    assert.equal(manifestKeys.size, 2);
    assert.deepEqual(dropped, [
      'PracticeSearchLog:query_1',
      'Lawyer:email_1',
      'Section:actShortName_1_section_number_1'
    ]);
    assert.deepEqual(deletedOps, [
      { model: 'PracticeSearchLog', count: 1 },
      { model: 'Lawyer', count: 1 },
      { model: 'Section', count: 2 }
    ]);
  });

  it('sanitizeTextSearchQuery prevents leading hyphens from negating MongoDB $text terms', () => {
    assert.equal(sanitizeTextSearchQuery('e-commerce dispute'), 'e commerce dispute');
    assert.equal(sanitizeTextSearchQuery('-bail -arrest sec-138'), 'bail arrest sec 138');
  });

  it('invalidatePracticeAreaCache clears in-memory aggregation cache immediately', async () => {
    let aggCalls = 0;
    stubMethod(LawyerModel, 'aggregate', (async () => {
      aggCalls++;
      return [{ _id: 'criminal law', totalCount: 3, verifiedCount: 3, avgExperience: 5, avgRating: 4.5, fees: [1000], cities: ['Delhi'], availableCount: 2 }];
    }) as unknown as typeof LawyerModel.aggregate);

    invalidatePracticeAreaCache();
    await buildSpecCountMap();
    await buildSpecCountMap();
    assert.equal(aggCalls, 1, 'Second read must hit L1 cache');

    invalidatePracticeAreaCache();
    await buildSpecCountMap();
    assert.equal(aggCalls, 2, 'Invalidation must evict cached aggregation map');
  });
});