import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import './loader.mjs';
import { loadPlugin, PNG, startAscent, TOKEN } from './harness.mjs';

let ascent;
beforeEach(async () => { ascent = await startAscent(); });
afterEach(() => ascent.close());
const paid = () => ascent.state.submissions.length;
const jobIn = (result) => /(?:编号|任务) ([0-9a-f]{8})/.exec(result)[1];

test('清单和工具名符合要求', async () => {
  const manifest = JSON.parse(readFileSync('claw.plugin.json', 'utf8'));
  const { plugin, tools } = await loadPlugin(ascent.url);
  assert.equal(plugin.id, manifest.id);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.configSchema.scope, 'agent');
  assert.equal(manifest.configSchema.fields.find((field) => field.key === 'apiToken').type, 'secret');
  assert.deepEqual([...tools.keys()].sort(), ['aimg_generate', 'aimg_history', 'aimg_models', 'aimg_result']);
  for (const tool of tools.values()) assert.equal(tool.parameters.type, 'object');
});

test('文生图：报价、确认、保存，Key 不进存储、日志和结果', async () => {
  const p = await loadPlugin(ascent.url);
  const { result, prompts, saved } = await p.run('aimg_generate', { prompt: '一只猫' });
  assert.match(result, /图片已生成，编号 [0-9a-f]{8}，文件：files\/aigc\/aimg-[0-9a-f]{8}\.png，实际费用 0\.2 元/);
  assert.deepEqual(saved, [PNG]);
  assert.match(prompts[0].commandSummary, /预计 0\.2 元.*16:9，1080p.*一只猫/);
  assert.deepEqual(ascent.state.submissions[0].body, { model: 'qwen-image-2.1', prompt: '一只猫', ratio: '16:9', resolution: '1080p' });
  assert.ok(ascent.state.storage.every((call) => call.auth === undefined));
  assert.ok(![result, ...p.logs, JSON.stringify([...p.store])].join().includes(TOKEN));
});

test('改图：上传参考图并使用 assetId', async () => {
  const p = await loadPlugin(ascent.url);
  const { prompts } = await p.run('aimg_generate', { prompt: '换成蓝天', images: ['files/uploads/a.png'] });
  assert.match(prompts[0].riskNote, /1 个参考文件会上传/);
  assert.match(ascent.state.submissions[0].body.images[0], /^api_img_/);
  assert.ok(ascent.state.storage[0].body.includes(PNG));
});

test('一次生成多张：合计报价，每张一个任务', async () => {
  const p = await loadPlugin(ascent.url);
  const { result, prompts, registered } = await p.run('aimg_generate', { prompt: '猫', count: 3 });
  assert.match(prompts[0].commandSummary, /生成图片 ×3，预计 0\.6 元/);
  assert.equal(paid(), 3);
  assert.equal(new Set(registered).size, 3);
  assert.equal(result.split('\n').length, 3);
});

test('没有得到同意时不收费', async () => {
  const p = await loadPlugin(ascent.url);
  const args = { prompt: '猫', images: ['files/uploads/a.png'] };
  assert.match((await p.run('aimg_generate', args, { requestCheckpoint: async () => ({ decision: 'deny' }) })).result, /没有得到用户同意/);
  assert.match((await p.run('aimg_generate', args, { requestCheckpoint: async () => null })).result, /不能弹窗/);
  assert.match((await p.run('aimg_generate', args, { requestCheckpoint: undefined })).result, /不能弹窗/);
  assert.match((await p.run('aimg_generate', args, { triggeredByCron: true, requestCheckpoint: () => assert.fail('定时任务不能弹窗') })).result, /定时任务/);
  assert.equal((await p.run('aimg_generate', args, { authenticatedUserId: null })).result, '没有识别到当前用户，请登录后再试。');
  assert.match((await p.run('aimg_generate', args, { endpointIo: { resolveDefaultEndpoint: () => ({ type: 'device', id: 'd' }) } })).result, /云端工作区/);
  assert.equal(paid(), 0);
  assert.equal(ascent.state.storage.length, 0, '同意之前不能上传用户的文件');
});

test('免确认金额只放行不超过它的任务', async () => {
  const p = await loadPlugin(ascent.url, { autoApproveLimit: 0.5 });
  const cron = { triggeredByCron: true };
  assert.match((await p.run('aimg_generate', { prompt: '猫' }, cron)).result, /已生成/);
  assert.match((await p.run('aimg_generate', { prompt: '猫', count: 4 }, cron)).result, /超过了管理员设置/);
  assert.equal(paid(), 1);
});

test('参数和参考文件有问题时，收费前就说明', async () => {
  const p = await loadPlugin(ascent.url);
  assert.match((await p.run('aimg_generate', { prompt: '猫', ratio: '7:9' })).result, /画面比例只能是 1:1、16:9、9:16/);
  assert.match((await p.run('aimg_generate', { prompt: '猫', model: 'nope' })).result, /可以用的有：qwen-image-2\.1/);
  assert.match((await p.run('aimg_generate', { prompt: '猫', images: ['https://example.com/a.png'] })).result, /不能用网址/);
  assert.match((await p.run('aimg_generate', { prompt: '猫', images: ['files/uploads/fake.png'] })).result, /不是能用的格式/);
  assert.match((await p.run('aimg_generate', { prompt: '猫', images: ['files/uploads/none.png'] })).result, /没有读到文件/);
  assert.equal(paid(), 0);
});

test('提交后断线：不重复收费，直接得到结果', async () => {
  let first = true;
  ascent.state.submitFault = () => (first ? ((first = false), 'accept-then-drop') : undefined);
  const p = await loadPlugin(ascent.url);
  assert.match((await p.run('aimg_generate', { prompt: '猫' })).result, /已生成/);
  assert.equal(paid(), 1);
});

test('提交一直断线但已受理：用请求号找回', async () => {
  ascent.state.submitFault = () => 'accept-then-drop';
  const p = await loadPlugin(ascent.url);
  assert.match((await p.run('aimg_generate', { prompt: '猫' })).result, /已生成/);
  assert.equal(paid(), 1);
});

test('结果未知时给出编号，之后可以取回', async () => {
  ascent.state.submitFault = () => 'accept-then-drop';
  ascent.state.hideByRequest = true;
  const p = await loadPlugin(ascent.url);
  const { result } = await p.run('aimg_generate', { prompt: '猫' });
  assert.match(result, /不能确定没有受理.*不要重新生成/);
  ascent.state.hideByRequest = false;
  assert.match((await p.run('aimg_result', { job: jobIn(result) })).result, /已生成/);
  assert.equal(paid(), 1);
});

test('明确被拒绝时报告对应的失败类别', async () => {
  const p = await loadPlugin(ascent.url);
  for (const [fault, category] of [
    [[402, 'INSUFFICIENT_BALANCE'], 'quota'],
    [[403, 'API_KEY_SPENDING_LIMIT_EXCEEDED'], 'quota'],
    [[403, 'API_KEY_DISABLED'], 'auth'],
    [[403, 'ACCOUNT_FROZEN'], 'permission'],
    [[400, 'VALIDATION_ERROR'], 'bad_request'],
    [[429, 'CONCURRENCY_LIMITED', { 'retry-after': '7' }], 'rate_limited'],
  ]) {
    ascent.state.submitFault = () => fault;
    const { result } = await p.run('aimg_generate', { prompt: '猫' });
    assert.equal(result.isError, true);
    assert.equal(result.details.failure.category, category, fault[1]);
  }
  assert.equal(paid(), 0);
  const wrongKey = await loadPlugin(ascent.url, { apiToken: 'sk-wrong' });
  assert.equal((await wrongKey.run('aimg_generate', { prompt: '猫' })).result.details.failure.category, 'auth');
});

test('多张中途被限流：已提交的照常交付', async () => {
  ascent.state.submitFault = (done) => (done >= 1 ? [429, 'CONCURRENCY_LIMITED'] : undefined);
  const p = await loadPlugin(ascent.url);
  const { result, registered } = await p.run('aimg_generate', { prompt: '猫', count: 3 });
  assert.match(result, /已生成[\s\S]*只提交了 1 个/);
  assert.equal(registered.length, 1);
});

test('确认期间涨价：不提交', async (t) => {
  const p = await loadPlugin(ascent.url);
  const now = Date.now();
  const { result } = await p.run('aimg_generate', { prompt: '猫' }, {
    requestCheckpoint: async () => {
      ascent.state.price = 0.4;
      t.mock.method(Date, 'now', () => now + 3_600_000);
      return { decision: 'allow' };
    },
  });
  assert.match(result, /从 0\.2 元 变成了 0\.4 元/);
  assert.equal(paid(), 0);
});

test('用户只能看到和取回自己的任务', async () => {
  const p = await loadPlugin(ascent.url);
  const job = jobIn((await p.run('aimg_generate', { prompt: '机密海报' })).result);
  const other = { authenticatedUserId: 'user-b' };
  assert.equal((await p.run('aimg_result', { job }, other)).result, `没有找到任务 ${job}。`);
  assert.equal((await p.run('aimg_history', {}, other)).result.total, 0);
  const mine = (await p.run('aimg_history')).result;
  assert.deepEqual([mine.total, mine.jobs[0].job, mine.jobs[0].state], [1, job, '已完成']);
});

test('下载失败时说明已提交，不留残缺文件', async () => {
  ascent.state.breakDownloads = true;
  const p = await loadPlugin(ascent.url);
  const { result, registered } = await p.run('aimg_generate', { prompt: '猫' });
  assert.match(result, /已提交，但暂时没有取到结果.*不要重新生成/);
  assert.ok(!result.includes('signature'));
  assert.equal(registered.length, 0);
  assert.deepEqual(readdirSync(p.workspace), []);
  ascent.state.breakDownloads = false;
  assert.match((await p.run('aimg_result')).result, /已生成/);
});

test('生成失败时转告原因', async () => {
  ascent.state.finalStatus = 'FAILED';
  const p = await loadPlugin(ascent.url);
  assert.match((await p.run('aimg_generate', { prompt: '猫' })).result, /生成失败：参考素材不可用/);
  assert.match((await p.run('aimg_result')).result, /已经失败/);
});
