import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import type { NextFunction, Request, Response, Router } from 'express';
import StatutoryRightModel from '../models/StatutoryRight';
import EmergencyScenarioModel from '../models/EmergencyScenario';
import ContentEditLogModel from '../models/ContentEditLog';
import adminRightsRoutes from '../routes/admin/adminRightsRoutes';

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
    l => l.route && l.route.path === path && l.route.methods[method.toLowerCase()]
  );
  assert.ok(layer?.route, `Expected route ${method.toUpperCase()} ${path} to exist`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('adminRightsRoutes hardening', () => {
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

  it('POST /rights rejects punctuation-only titles that yield an empty slug', async () => {
    const handler = getRouteHandler(adminRightsRoutes, 'post', '/rights');
    const mock = createMockRes();
    let nextErr: unknown = null;

    handler(
      {
        body: {
          title: '!!!',
          category: 'Criminal Law',
          summary: 'Summary text',
          statutoryBasis: { actName: 'BNSS 2023' }
        },
        headers: {}
      } as unknown as Request,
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

  it('POST /rights/import allowlists fields and records bulk_import audit attribution', async () => {
    const capturedRightsUpdate: Record<string, unknown>[] = [];
    const capturedScenariosUpdate: Record<string, unknown>[] = [];
    const capturedAuditLogs: Record<string, unknown>[] = [];

    stubMethod(StatutoryRightModel, 'updateOne', (async (_filter: unknown, update: { $set: Record<string, unknown> }) => {
      capturedRightsUpdate.push(update.$set);
      return { acknowledged: true };
    }) as unknown as typeof StatutoryRightModel.updateOne);

    stubMethod(EmergencyScenarioModel, 'updateOne', (async (_filter: unknown, update: { $set: Record<string, unknown> }) => {
      capturedScenariosUpdate.push(update.$set);
      return { acknowledged: true };
    }) as unknown as typeof EmergencyScenarioModel.updateOne);

    stubMethod(ContentEditLogModel, 'create', (async (doc: Record<string, unknown>) => {
      capturedAuditLogs.push(doc);
      return doc;
    }) as unknown as typeof ContentEditLogModel.create);

    const handler = getRouteHandler(adminRightsRoutes, 'post', '/rights/import');
    const mock = createMockRes();
    let nextErr: unknown = null;

    handler(
      {
        userName: 'Ananya Verma',
        userEmail: 'ananya@legalconnect.in',
        body: {
          scenarios: [
            {
              tag: '  Police Stop!! ',
              label: 'Police Stop',
              _id: 'evil-mongo-id',
              __v: 99,
              injectedField: 'should-be-stripped'
            }
          ],
          rights: [
            {
              id: 'right-to-counsel',
              title: 'Right to Legal Counsel',
              _id: 'evil-mongo-id',
              __v: 5,
              rogueInternalFlag: true
            }
          ]
        },
        headers: {}
      } as unknown as Request,
      mock.res,
      (err?: unknown) => {
        nextErr = err ?? null;
      }
    );
    await mock.waitDone();

    assert.equal(nextErr, null);
    assert.equal(mock.getBody()?.['rightsImported'], 1);
    assert.equal(mock.getBody()?.['scenariosImported'], 1);

    assert.equal(capturedScenariosUpdate[0]?.['tag'], 'police-stop');
    assert.equal(capturedScenariosUpdate[0]?.['_id'], undefined);
    assert.equal(capturedScenariosUpdate[0]?.['injectedField'], undefined);

    assert.equal(capturedRightsUpdate[0]?.['id'], 'right-to-counsel');
    assert.equal(capturedRightsUpdate[0]?.['_id'], undefined);
    assert.equal(capturedRightsUpdate[0]?.['rogueInternalFlag'], undefined);

    assert.equal(capturedAuditLogs.length, 1);
    assert.equal(capturedAuditLogs[0]?.['editedBy'], 'Ananya Verma (ananya@legalconnect.in)');
    assert.equal(capturedAuditLogs[0]?.['fieldChanged'], 'bulk_import');
  });

  it('GET /rights/:id/history resolves slug, alias slug, and Mongo ObjectId', async () => {
    const mongoId = '65a1b2c3d4e5f60718293a4b';
    let capturedQuery: { entityId: { $in: string[] } } | null = null;

    stubMethod(StatutoryRightModel, 'findOne', (() => ({
      lean: async () => ({ id: 'right-to-bail', slug: 'bail-rights' })
    })) as unknown as typeof StatutoryRightModel.findOne);

    stubMethod(ContentEditLogModel, 'find', ((query: { entityId: { $in: string[] } }) => {
      capturedQuery = query;
      return {
        sort: () => ({
          lean: async () => [{ fieldChanged: 'summary', version: 2 }]
        })
      };
    }) as unknown as typeof ContentEditLogModel.find);

    const handler = getRouteHandler(adminRightsRoutes, 'get', '/rights/:id/history');
    const mock = createMockRes();
    let nextErr: unknown = null;

    handler({ params: { id: mongoId } } as unknown as Request, mock.res, (err?: unknown) => {
      nextErr = err ?? null;
    });
    await mock.waitDone();

    assert.equal(nextErr, null);
    assert.equal(mock.getBody()?.['total'], 1);
    assert.deepEqual(
      capturedQuery!.entityId.$in.slice().sort(),
      ['65a1b2c3d4e5f60718293a4b', 'bail-rights', 'right-to-bail']
    );
  });
});
