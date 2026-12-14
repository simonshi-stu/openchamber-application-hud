import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplicationLedger, APPLICATION_LEDGER_STATUS } from '../../../core/application-ledger.js';
import { createServiceServer } from './entry.js';

const NOW = '2026-11-09T00:00:00.000Z';

async function createEnvironment(t) {
  const base = path.join(process.cwd(), 'private', `test-openchamber-ledger-${randomUUID()}`);
  const project = path.join(base, 'project');
  await fs.mkdir(project, { recursive: true });
  const env = {
    base,
    project,
    token: `test-token-${randomUUID()}`,
    apps: [],
  };
  t.after(async () => {
    for (const app of env.apps.splice(0).reverse()) await app.stop().catch(() => {});
    await fs.rm(env.base, { recursive: true, force: true });
  });
  return env;
}

async function startApp(env) {
  const app = createServiceServer({
    token: env.token,
    projectRoots: [env.base],
    now: () => NOW,
    newId: () => randomUUID(),
  });
  const info = await app.start();
  env.apps.push(app);
  return { ...env, app, baseUrl: `http://127.0.0.1:${info.port}` };
}

async function request(client, pathname, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${client.token}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return fetch(`${client.baseUrl}${pathname}`, init);
}

async function readResponse(response) {
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : null };
}

async function readState(client) {
  return readResponse(await request(
    client,
    `/api/state?directory=${encodeURIComponent(client.project)}`,
  ));
}

async function command(client, name, input = {}) {
  return readResponse(await request(client, '/api/command', {
    method: 'POST',
    body: {
      directory: client.project,
      command: name,
      input,
    },
  }));
}

function materialBinding(suffix) {
  return {
    candidateId: `fixture-candidate-${suffix}`,
    sourceName: 'fixture-resume.txt',
    sourceParagraphIds: [`fixture-paragraph-${suffix}`],
    profileRevision: 3,
    coreRevision: 8,
    facts: [{
      id: `fixture-fact-${suffix}`,
      section: 'project_content',
      version: 2,
      confirmedVersion: 2,
    }],
  };
}

function planBinding(suffix) {
  return {
    planId: `fixture-plan-${suffix}`,
    snapshotId: `fixture-snapshot-${suffix}`,
    targetId: `fixture-position-${suffix}`,
    profileVersion: 3,
    coreRevision: 8,
    items: [{
      controlRef: `fixture-control-${suffix}`,
      factId: `fixture-fact-${suffix}`,
      fieldKey: 'project.content',
      factVersion: 2,
      confirmedVersion: 2,
    }],
  };
}

async function seedLedger(client) {
  const privateRoot = path.join(client.project, 'private');
  const appRoot = path.join(privateRoot, 'application-copilot');
  const directory = path.join(appRoot, 'application-ledger');
  await fs.mkdir(appRoot, { recursive: true });
  await fs.writeFile(path.join(appRoot, '.gitignore'), '*\n', 'utf8');
  const ledger = createApplicationLedger({ directory, privateRoot, now: () => NOW });
  const create = (suffix, companyName, officialId) => ledger.ensurePrepared({
    companyName,
    batch: '虚构批次',
    companyId: `fixture-company-${suffix}`,
    positionId: `fixture-position-${suffix}`,
    officialId,
    materialBinding: materialBinding(suffix),
    planBinding: planBinding(suffix),
    preparedAt: NOW,
    reviewPassed: true,
    readbackFields: 1,
    writeCount: 1,
    diffCount: 0,
  });
  await create('A', '虚构宿主公司甲', 'FIXTURE-JOB-A');
  await create('B', '虚构宿主公司乙', 'FIXTURE-JOB-B');
}

function officialEvidence(sourceVersion, overrides = {}) {
  return {
    kind: 'official_receipt',
    trustedOfficialObservation: true,
    acknowledged: true,
    sourceUrl: 'https://example.invalid/fixture/receipt',
    ackId: 'FIXTURE-ACK-1',
    evidenceText: '虚构官网回执文本；仅用于离线测试。',
    sourceVersion,
    verifiedAt: NOW,
    synthetic: true,
    ...overrides,
  };
}

test('OpenChamber service reads the HUD06 ledger and gates result actions', async (t) => {
  const env = await createEnvironment(t);
  const client = await startApp(env);

  const initial = await readState(client);
  assert.equal(initial.status, 200, initial.text);
  assert.equal(initial.body.state.ledger.storage, 'missing');

  await seedLedger(client);
  const prepared = await readState(client);
  assert.equal(prepared.status, 200, prepared.text);
  assert.equal(prepared.body.state.ledger.storage, 'ready');
  assert.equal(prepared.body.state.ledger.applications.length, 2);
  assert.equal(prepared.body.state.ledger.application.status, APPLICATION_LEDGER_STATUS.PREPARED_WAITING_HUMAN_SUBMIT);
  assert.equal(prepared.body.state.ledger.actions.recordSubmissionReport, true);
  assert.equal(prepared.body.state.ledger.actions.recordOfficialVerification, false);

  const first = prepared.body.state.ledger.applications.find((item) => item.companyId === 'fixture-company-A');
  const second = prepared.body.state.ledger.applications.find((item) => item.companyId === 'fixture-company-B');
  assert.ok(first?.currentBinding);
  assert.ok(second?.currentBinding);

  const missingConfirmation = await command(client, 'user.recordApplicationSubmission', {
    applicationId: first.applicationId,
    binding: first.currentBinding,
    expectedLedgerRevision: prepared.body.state.ledger.revision,
    eventId: 'fixture-host-report-missing-confirmation',
    confirmedByUser: false,
  });
  assert.equal(missingConfirmation.status, 400);
  assert.equal(missingConfirmation.body.error.code, 'CONFIRMATION_REQUIRED');

  const reportPayload = {
    applicationId: first.applicationId,
    binding: first.currentBinding,
    expectedLedgerRevision: prepared.body.state.ledger.revision,
    eventId: 'fixture-host-report-A',
    reportedAt: NOW,
    reference: 'FIXTURE-LOCAL-REPORT-A',
    blockReason: '本人报告是本地记录；没有虚构官网 ack。',
    confirmedByUser: true,
  };
  const reported = await command(client, 'user.recordApplicationSubmission', reportPayload);
  assert.equal(reported.status, 200, reported.text);
  assert.equal(reported.body.result.application.status, APPLICATION_LEDGER_STATUS.SUBMITTED_REPORTED);
  assert.equal(reported.body.state.ledger.application.verification, null);
  assert.equal(reported.body.state.ledger.actions.recordOfficialVerification, true);

  const duplicateReport = await command(client, 'user.recordApplicationSubmission', reportPayload);
  assert.equal(duplicateReport.status, 200, duplicateReport.text);
  assert.equal(duplicateReport.body.result.duplicate, true);
  assert.equal(duplicateReport.body.state.ledger.revision, reported.body.state.ledger.revision);

  const repeatedReport = await command(client, 'user.recordApplicationSubmission', {
    ...reportPayload,
    eventId: 'fixture-host-report-A-replay',
    binding: reported.body.state.ledger.application.currentBinding,
    expectedLedgerRevision: reported.body.state.ledger.revision,
    reference: 'FIXTURE-DIFFERENT-REPORT',
  });
  assert.equal(repeatedReport.status, 409);
  assert.equal(repeatedReport.body.error.code, 'ALREADY_REPORTED');

  const untrusted = await command(client, 'user.recordApplicationVerification', {
    applicationId: first.applicationId,
    binding: reported.body.state.ledger.application.currentBinding,
    expectedLedgerRevision: reported.body.state.ledger.revision,
    eventId: 'fixture-host-untrusted-A',
    evidence: officialEvidence(first.currentBinding.sourceVersion, {
      trustedOfficialObservation: false,
      acknowledged: false,
      ackId: '',
    }),
    confirmedByUser: true,
  });
  assert.equal(untrusted.status, 409);
  assert.equal(untrusted.body.error.code, 'UNTRUSTED_OFFICIAL_EVIDENCE');

  const staleBinding = { ...reported.body.state.ledger.application.currentBinding, planDigest: '0'.repeat(64) };
  const stale = await command(client, 'user.recordApplicationVerification', {
    applicationId: first.applicationId,
    binding: staleBinding,
    expectedLedgerRevision: reported.body.state.ledger.revision,
    eventId: 'fixture-host-stale-A',
    evidence: officialEvidence(first.currentBinding.sourceVersion),
    confirmedByUser: true,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'STALE_APPLICATION_BINDING');

  const verified = await command(client, 'user.recordApplicationVerification', {
    applicationId: first.applicationId,
    binding: reported.body.state.ledger.application.currentBinding,
    expectedLedgerRevision: reported.body.state.ledger.revision,
    eventId: 'fixture-host-verified-A',
    evidence: officialEvidence(first.currentBinding.sourceVersion),
    confirmedByUser: true,
  });
  assert.equal(verified.status, 200, verified.text);
  assert.equal(verified.body.result.application.status, APPLICATION_LEDGER_STATUS.OFFICIAL_VERIFIED);
  assert.equal(verified.body.result.application.verification.synthetic, true);
  assert.equal(verified.body.state.ledger.actions.preparationLocked, true);

  const duplicateVerification = await command(client, 'user.recordApplicationVerification', {
    applicationId: first.applicationId,
    binding: reported.body.state.ledger.application.currentBinding,
    expectedLedgerRevision: reported.body.state.ledger.revision,
    eventId: 'fixture-host-verified-A',
    evidence: officialEvidence(first.currentBinding.sourceVersion),
    confirmedByUser: true,
  });
  assert.equal(duplicateVerification.status, 200, duplicateVerification.text);
  assert.equal(duplicateVerification.body.result.duplicate, true);
  assert.equal(duplicateVerification.body.state.ledger.revision, verified.body.state.ledger.revision);

  const unknownPayload = {
    applicationId: second.applicationId,
    binding: second.currentBinding,
    expectedLedgerRevision: verified.body.state.ledger.revision,
    eventId: 'fixture-host-unknown-B',
    observedAt: NOW,
    blockReason: '虚构结果没有 ack，保留未知。',
    confirmedByUser: true,
  };
  const unknown = await command(client, 'user.recordApplicationUnknown', unknownPayload);
  assert.equal(unknown.status, 200, unknown.text);
  assert.equal(unknown.body.result.application.status, APPLICATION_LEDGER_STATUS.UNKNOWN);
  assert.equal(unknown.body.state.ledger.actions.preparationLocked, true);

  const duplicateUnknown = await command(client, 'user.recordApplicationUnknown', unknownPayload);
  assert.equal(duplicateUnknown.status, 200, duplicateUnknown.text);
  assert.equal(duplicateUnknown.body.result.duplicate, true);
  assert.equal(duplicateUnknown.body.state.ledger.revision, unknown.body.state.ledger.revision);

  const verifyUnknown = await command(client, 'user.recordApplicationVerification', {
    applicationId: second.applicationId,
    binding: unknown.body.result.application.currentBinding,
    expectedLedgerRevision: unknown.body.state.ledger.revision,
    eventId: 'fixture-host-verify-unknown-B',
    evidence: officialEvidence(second.currentBinding.sourceVersion, { ackId: 'FIXTURE-ACK-B' }),
    confirmedByUser: true,
  });
  assert.equal(verifyUnknown.status, 409);
  assert.equal(verifyUnknown.body.error.code, 'NOT_SUBMITTED');

  const replayPreparation = await command(client, 'user.mokaPrepareFill', {
    companyId: second.companyId,
    jobId: second.positionId,
    sendAuthorized: true,
  });
  assert.equal(replayPreparation.status, 409, replayPreparation.text);
  assert.equal(replayPreparation.body.error.code, 'APPLICATION_RESULT_LOCKED');
});
