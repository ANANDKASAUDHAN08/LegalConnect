import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import StatutoryRightModel from '../models/StatutoryRight';
import DiagnosticCrisisModel from '../models/DiagnosticCrisis';
import DiagnosticRuleModel from '../models/DiagnosticRule';
import EmergencyScenarioModel from '../models/EmergencyScenario';
import LegalTemplateModel from '../models/LegalTemplate';
import PracticeAreaModel from '../models/PracticeArea';
import FaqModel from '../models/Faq';
import JudicialDecisionModel from '../models/JudicialDecision';
import IngestionLogModel from '../models/IngestionLog';
import { statutoryRightsCatalog } from '../data/statutoryRightsCatalog';
import { practiceAreasSeedCatalog } from '../data/practiceAreasSeed';
import { runLegalPlatformMigration } from '../utils/legalPlatformMigrator';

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
});