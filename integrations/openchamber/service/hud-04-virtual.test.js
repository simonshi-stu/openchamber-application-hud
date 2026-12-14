import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHud04VirtualDriver,
  createHud04VirtualInput,
  HUD_04_VIRTUAL_COMPANY_URL,
  HUD_04_VIRTUAL_JOB_URL,
} from './fixtures/hud-04-virtual-moka.js';
import {
  createHud04VirtualEnvironment,
  prepareHud04Application,
  runHud04VirtualTrial,
  waitForMokaOperation,
} from './hud-04-virtual.js';
import { MOKA_FILL_PLAN_SCHEMA_VERSION, validateMokaFillPlan } from '../browser/fill-plan.js';

const OPERATOR = { actor: 'operator' };
const NOW = '2026-11-02T00:00:00.000Z';

function normalizeNewlines(value) {
  return String(value).replace(/\r\n?/g, '\n');
}

function planFor(observed, item) {
  return {
    schemaVersion: MOKA_FILL_PLAN_SCHEMA_VERSION,
    snapshotId: observed.snapshot.id,
    pageUrl: observed.snapshot.pageUrl,
    targetId: observed.snapshot.targetId,
    items: [item],
  };
}

function textItem(control, {
  factId = 'fixture-fact',
  value = '虚构页面文本',
  fieldKey = 'basic.name',
} = {}) {
  return {
    controlRef: control.ref,
    factId,
    factVersion: 1,
    confirmed: true,
    confirmedVersion: 1,
    originalText: value,
    text: normalizeNewlines(value),
    regionType: control.region.type,
    regionEntityId: control.region.entityId,
    expectedLabel: control.label,
    fieldKey,
  };
}

async function openedObserved(scenario = 'happy') {
  const driver = createHud04VirtualDriver({ scenario });
  await driver.openCompany(HUD_04_VIRTUAL_COMPANY_URL);
  const observed = await driver.observe();
  assert.equal(observed.ok, true);
  return { driver, observed };
}

test('HUD-04 one-command closure completes with synthetic receipts and zero network calls', async () => {
  const result = await runHud04VirtualTrial({ outputPath: null });
  assert.equal(result.schemaVersion, 'application-copilot.hud-04.virtual.v1');
  assert.equal(result.status, 'completed');
  assert.equal(result.synthetic, true);
  assert.equal(result.calls.network, 0);
  assert.equal(result.calls.router.rank, 1);
  assert.equal(result.calls.router.review, 1);
  assert.equal(result.trial.material.candidate.confirmed, true);
  assert.equal(result.trial.material.events.every((event) => event.confirmedBy === 'user'), true);
  assert.ok(result.trial.prepareState.plan.profileVersion > 0, 'core profileRevision must bind the Moka plan version');
  const writesByRef = new Map(result.trial.writeLog.map((item) => [item.ref, item.text]));
  assert.equal(writesByRef.get('hud04_content'), normalizeNewlines(result.trial.material.facts[0].value));
  assert.equal(writesByRef.get('hud04_responsibility'), normalizeNewlines(result.trial.material.facts[1].value));
  assert.equal(writesByRef.has('hud04_family'), false);
  assert.equal(result.trial.syntheticReceipt.realSubmissionPerformed, false);
  assert.equal(result.trial.final.positions[0].status, 'verified');
  assert.equal(result.trial.recovery.recoveryPending, true);
  assert.match(result.report, /realSubmission: false/);
  assert.match(result.report, /expected values were not used as readback/);
});

test('unconfirmed and stale material plans fail closed before page writes', () => {
  const input = createHud04VirtualInput();
  assert.equal(input.resume.candidateDrafts[0].confirmed, false);
  const base = {
    schemaVersion: MOKA_FILL_PLAN_SCHEMA_VERSION,
    snapshotId: 'synthetic-snapshot',
    pageUrl: HUD_04_VIRTUAL_JOB_URL,
    targetId: 'synthetic-target',
    items: [{
      controlRef: 'hud04_name',
      factId: 'fixture-name',
      factVersion: 2,
      confirmed: false,
      confirmedVersion: 2,
      originalText: '虚构候选人',
      text: '虚构候选人',
      regionType: 'basic',
      regionEntityId: null,
      expectedLabel: '姓名',
      fieldKey: 'basic.name',
    }],
  };
  const unconfirmed = validateMokaFillPlan(base);
  assert.equal(unconfirmed.ok, false);
  assert.ok(unconfirmed.issues.some((issue) => issue.code === 'NOT_CONFIRMED'));

  const stale = validateMokaFillPlan({
    ...base,
    items: [{ ...base.items[0], confirmed: true, factVersion: 2, confirmedVersion: 1 }],
  });
  assert.equal(stale.ok, false);
  assert.ok(stale.issues.some((issue) => issue.code === 'STALE_CONFIRMATION'));
});

test('position-scoped confirmed materials are not reusable by another position', async () => {
  const env = await createHud04VirtualEnvironment();
  try {
    const staged = await prepareHud04Application(env, { runFill: false });
    const plan = staged.prepareState.plan;
    assert.ok(plan.items.some((item) => item.fieldKey === 'project.content'));
    assert.ok(plan.items.some((item) => item.fieldKey === 'project.responsibilities'));
    const facts = await env.core.listProfileFactsForLocalEdit(OPERATOR);
    const scoped = facts.filter((fact) => fact.scope.type === 'position');
    assert.equal(scoped.length, 2);
    assert.equal(scoped.every((fact) => fact.scope.positionId === staged.positionId), true);

    env.workflow.confirmPlan(plan.planId, true);
    await env.workflow.startRun({
      companyId: staged.companyId,
      jobId: 'other-position',
      positionId: 'other-position',
      planId: plan.planId,
      sendAuthorized: true,
    });
    const failed = await waitForMokaOperation(env.workflow, 'failed');
    assert.match(failed.operation.message, /公司或岗位|岗位/);
    assert.equal(env.driver().page.stats.writes, 0);
  } finally {
    await env.cleanup();
  }
});

test('the real synthetic page driver filters unsafe controls and blocks stale, wrong, and overlong writes', async () => {
  const blocked = await openedObserved('blocked-controls');
  try {
    const labels = blocked.observed.snapshot.controls.map((control) => control.label);
    assert.equal(labels.includes('密码'), false);
    assert.equal(labels.includes('简历附件'), false);
    assert.equal(labels.includes('提交申请'), false);
    const codes = blocked.observed.snapshot.issues.map((issue) => issue.code);
    assert.ok(codes.includes('CREDENTIAL_FIELD_BLOCKED'));
    assert.ok(codes.includes('UNSUPPORTED_UPLOAD'));
    assert.ok(codes.includes('UNSUPPORTED_INPUT_TYPE') || codes.includes('UNSUPPORTED_CHOICE_INPUT'));
  } finally {
    await blocked.driver.close();
  }

  const wrong = await openedObserved('happy');
  try {
    const plan = planFor(wrong.observed, textItem({
      ref: 'hud04_unknown',
      label: '姓名',
      region: { type: 'basic', entityId: null },
    }));
    const result = await wrong.driver.fillConfirmedPlan(plan);
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === 'UNKNOWN_CONTROL'));
    assert.equal(wrong.driver.page.stats.writes, 0);
  } finally {
    await wrong.driver.close();
  }

  const overlong = await openedObserved('truncation');
  try {
    const content = overlong.observed.snapshot.controls.find((control) => control.label === '项目内容');
    const value = '虚构项目内容超过页面上限';
    const result = await overlong.driver.fillConfirmedPlan(planFor(overlong.observed, textItem(content, {
      factId: 'fixture-content',
      value,
      fieldKey: 'project.content',
    })));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === 'TOO_LONG'));
    assert.equal(overlong.driver.page.stats.writes, 0);
  } finally {
    await overlong.driver.close();
  }
});

test('filtered page controls are visible in the persisted issue center and never enter the plan', async () => {
  const env = await createHud04VirtualEnvironment({ scenario: 'blocked-controls' });
  try {
    const staged = await prepareHud04Application(env, { runFill: false });
    const issueCodes = staged.final.issues.map((issue) => issue.fieldKey);
    assert.ok(issueCodes.some((fieldKey) => fieldKey.includes('CREDENTIAL_FIELD_BLOCKED')));
    assert.ok(issueCodes.some((fieldKey) => fieldKey.includes('UNSUPPORTED_UPLOAD')));
    assert.equal(staged.prepareState.plan.items.some((item) => item.label === '密码'), false);
    assert.equal(staged.prepareState.plan.items.some((item) => item.label === '提交申请'), false);
  } finally {
    await env.cleanup();
  }
});

test('missing readback, rerender, and actual mismatch stay blocked', async () => {
  const missing = await openedObserved('missing-readback');
  try {
    const name = missing.observed.snapshot.controls.find((control) => control.label === '姓名');
    const plan = planFor(missing.observed, textItem(name));
    const fill = await missing.driver.fillConfirmedPlan(plan);
    assert.equal(fill.ok, true);
    const readback = await missing.driver.readbackApprovedPlan(plan);
    assert.equal(readback.ok, false);
    assert.equal(readback.code, 'READBACK_MISSING');
  } finally {
    await missing.driver.close();
  }

  const rerendered = await openedObserved('happy');
  try {
    const name = rerendered.observed.snapshot.controls.find((control) => control.label === '姓名');
    const plan = planFor(rerendered.observed, textItem(name));
    rerendered.driver.page.rerender();
    const result = await rerendered.driver.fillConfirmedPlan(plan);
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === 'TARGET_CHANGED'));
    assert.equal(rerendered.driver.page.stats.writes, 0);
  } finally {
    await rerendered.driver.close();
  }

  const mismatch = await openedObserved('readback-mismatch');
  try {
    const name = mismatch.observed.snapshot.controls.find((control) => control.label === '姓名');
    const result = await mismatch.driver.fillConfirmedPlan(planFor(mismatch.observed, textItem(name)));
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === 'READBACK_MISMATCH'));
  } finally {
    await mismatch.driver.close();
  }
});

test('unknown write result is persisted as a blocking issue and cannot be replayed', async () => {
  const env = await createHud04VirtualEnvironment({ scenario: 'unknown-write-recovery' });
  try {
    const trial = await prepareHud04Application(env, { attachSyntheticReceipts: false });
    assert.equal(trial.status, 'blocked');
    assert.ok(trial.final.issues.some((issue) => issue.type === 'blocking' && issue.blocking === true));
    assert.equal(env.driver().page.stats.writes, 1);

    await env.workflow.startRun({
      companyId: trial.companyId,
      jobId: trial.positionId,
      positionId: trial.positionId,
      planId: trial.prepareState.plan.planId,
      sendAuthorized: true,
    });
    const retry = await waitForMokaOperation(env.workflow, 'failed');
    assert.match(retry.operation.message, /已经执行过|重放|plan/i);
    assert.equal(env.driver().page.stats.writes, 1);
  } finally {
    await env.cleanup();
  }
});

test('synthetic manual receipts are idempotent and conflicting reuse is rejected', async () => {
  const env = await createHud04VirtualEnvironment();
  try {
    const trial = await prepareHud04Application(env);
    const duplicateSubmission = await env.core.recordHumanSubmission({
      companyId: trial.companyId,
      positionId: trial.positionId,
      eventId: trial.syntheticReceipt.submissionEventId,
      reportedAt: NOW,
      reference: 'SYNTHETIC-NOT-ACTUAL-HUD04',
      confirmedBy: 'user',
    }, OPERATOR);
    assert.equal(duplicateSubmission.duplicate, true);
    await assert.rejects(
      env.core.recordHumanSubmission({
        companyId: trial.companyId,
        positionId: trial.positionId,
        eventId: trial.syntheticReceipt.submissionEventId,
        reportedAt: NOW,
        reference: 'SYNTHETIC-CONFLICTING-RECEIPT',
        confirmedBy: 'user',
      }, OPERATOR),
      (error) => error.code === 'EVENT_ID_PAYLOAD_MISMATCH',
    );
    const duplicateVerification = await env.core.recordOfficialVerification({
      companyId: trial.companyId,
      positionId: trial.positionId,
      eventId: trial.syntheticReceipt.verificationEventId,
      verifiedAt: NOW,
      sourceUrl: HUD_04_VIRTUAL_JOB_URL,
      evidenceText: 'SYNTHETIC-ONLY：虚构官网核验文本，不代表真实网站回执。',
      confirmedBy: 'user',
    }, OPERATOR);
    assert.equal(duplicateVerification.duplicate, true);
  } finally {
    await env.cleanup();
  }
});
