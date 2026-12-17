/**
 * T4：并回注入（agent/pre-step）、文本组装、限额、提取、日志对账。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, report } from './test-kit.mjs'
import {
	buildMergeText,
	extractTurnConclusion,
	MERGE_MAX_CHARS,
	MERGE_MAX_NODES,
	MERGE_NODE_MAX_CHARS,
	MERGE_SOURCE_KIND,
	probeMergeInject,
	reconcileMerges,
	reconcileOutlines,
	registerMergeInject,
	sessionIdOf,
} from '../src/host/merge-inject.js'

const lab = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-merge-'))
process.env.DSH_HOME = lab
const { createCheckout } = await import('../src/host/checkout.js')

const branch = {
	id: 'child-1',
	title: '分支标题',
	cutTurn: 3,
	cutSeq: 99,
	question: '为什么？',
}

try {
	// ---------- 文本模板 ----------
	const text = buildMergeText(branch, [{ turn: 4, text: '结论B' }, { turn: 2, text: '结论A' }], { mergeId: 'mg-1' })
	const expected = [
		'【分支并回 · dsh-chat-tree】',
		'来源：会话「分支标题」（child-1）',
		'切点：主会话第 3 轮回答末尾（seq 99）',
		'分支追问：为什么？',
		'以下是该分支中由用户选中并回主线的结论（未选中的节点已丢弃，不在此列）：',
		'',
		'### 分支第 2 轮',
		'结论A',
		'',
		'### 分支第 4 轮',
		'结论B',
		'',
		'请把以上内容当作已确认的上下文，不要重复回答分支里已经回答过的问题。',
		'<!-- chat-tree:merge:mg-1 -->',
	].join('\n')
	check(text === expected, '注入文本严格按设计稿模板（轮次升序、marker 收尾）')
	check(text.endsWith('<!-- chat-tree:merge:mg-1 -->'), 'marker 在最后一行')
	check(MERGE_MAX_NODES === 20 && MERGE_MAX_CHARS === 24000 && MERGE_NODE_MAX_CHARS === 6000, '限额常量与设计稿一致')

	// ---------- 限额截断 ----------
	const longNode = buildMergeText(branch, [{ turn: 2, text: '字'.repeat(9000) }], { mergeId: 'mg-long' })
	const m = /### 分支第 2 轮\n([\s\S]*?)\n\n请把以上/.exec(longNode)
	check(m !== null, '长节点仍保留段落结构')
	check(m[1].length === MERGE_NODE_MAX_CHARS, '单节点截到 6000 字符（含截断标记）')
	check(m[1].endsWith('（已截断）'), '单节点截断带「（已截断）」')
	const huge = Array.from({ length: 20 }, (_, i) => ({ turn: i + 1, text: `第${i + 1}轮` + '啊'.repeat(5000) }))
	const capped = buildMergeText(branch, huge, { mergeId: 'mg-cap' })
	check(capped.length <= MERGE_MAX_CHARS, '总长度不超过 24000')
	check(capped.endsWith('<!-- chat-tree:merge:mg-cap -->'), '总长度截断后 marker 仍保留')
	check(capped.includes('（已截断）'), '总长度截断带标记')
	const noMergeId = buildMergeText(branch, [{ turn: 2, text: 'x' }])
	check(!noMergeId.includes('<!-- chat-tree:merge'), '没给 mergeId 时不写 marker')

	// ---------- 提取结论 ----------
	const evs = [
		{ type: 'assistant/message', seq: 1, data: { turn: 2, message: { content: [{ type: 'text', text: '旧答案' }] } } },
		{ type: 'assistant/message', seq: 2, data: { turn: 2, message: { content: [{ type: 'thinking', text: '想' }, { type: 'text', text: '最终' }, { type: 'text', text: '答案' }] } } },
		{ type: 'turn/end', seq: 3, data: { turn: 2, reason: { kind: 'completed' } } },
		{ type: 'assistant/message', seq: 4, data: { turn: 3, content: [{ type: 'text', text: '第三轮' }] } },
		{ type: 'turn/end', seq: 5, data: { turn: 3, reason: { kind: 'completed' } } },
		{ type: 'assistant/message', seq: 6, data: { turn: 4, message: { content: [{ type: 'tool_use', id: 't' }] } } },
		{ type: 'turn/end', seq: 7, data: { turn: 4, reason: { kind: 'completed' } } },
	]
	check(extractTurnConclusion(evs, 2) === '最终\n答案', '取该轮最后一条助手消息的 text 块拼接')
	check(extractTurnConclusion(evs, 3) === '第三轮', '兼容 data.content 形状')
	check(extractTurnConclusion(evs, 4) === undefined, '没有文本块返回 undefined')
	check(extractTurnConclusion(evs, 9) === undefined, '没有该轮返回 undefined')
	check(extractTurnConclusion(null, 2) === undefined, 'events 不是数组时安全返回')
	const withoutEnd = evs.filter((event) => !(event.type === 'turn/end' && event.data.turn === 3))
	check(extractTurnConclusion(withoutEnd, 3) === undefined, '没有 turn/end 时不提取（还在跑/截断）')
	const aborted = [
		{ type: 'assistant/message', seq: 1, data: { turn: 5, message: { content: [{ type: 'text', text: '半截答案' }] } } },
		{ type: 'turn/end', seq: 2, data: { turn: 5, reason: { kind: 'aborted' } } },
	]
	check(extractTurnConclusion(aborted, 5) === undefined, 'turn/end 不是 completed 时不提取（中止/出错/打断）')
	const forked = [
		{ type: 'assistant/message', seq: 1, data: { turn: 6, message: { content: [{ type: 'text', text: '抄来的' }] } } },
		{ type: 'turn/end', seq: 2, data: { turn: 6, reason: { kind: 'forked' } } },
	]
	check(extractTurnConclusion(forked, 6) === undefined, '0.2 合成的 forked turn/end 也不提取')
	const implied = [
		{ type: 'turn/start', seq: 1, data: { turn: 7 } },
		{ type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: '无 turn 字段' }] } } },
		{ type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } },
	]
	check(extractTurnConclusion(implied, 7) === '无 turn 字段', '事件缺 turn 字段时按 turn/start 上下文归属')
	check(sessionIdOf({ agent: { session: { id: 's1' } } }) === 's1', 'sessionIdOf 优先 agent.session.id')
	check(sessionIdOf({ agent: { id: 's2' } }) === 's2', 'sessionIdOf 回退 agent.id')
	check(sessionIdOf({}) === undefined, 'sessionIdOf 认不出时返回 undefined')

	// ---------- pre-step 注入器 ----------
	const decisions = []
	const makeCtx = () => {
		const listeners = new Map()
		const ctx = {
			logger: { warn: (msg) => decisions.push(['warn', msg]), info: () => {} },
			effect(fn) {
				const dispose = fn()
				ctx.disposed = dispose
				return dispose
			},
			on(event, handler) {
				listeners.set(event, handler)
				return () => listeners.delete(event)
			},
			listeners,
		}
		return ctx
	}
	const fakeCheckout = (pending) => {
		const calls = { pending: 0, consumed: [] }
		return {
			calls,
			pendingMergesFor(target) {
				calls.pending += 1
				return pending.filter((item) => item.target === target)
			},
			async markConsumed(ids) {
				calls.consumed.push(ids)
				return true
			},
		}
	}
	const merge = { id: 'mg-1', branch: 'child-1', target: 'main-1', nodes: [2], text: '并回正文', createdAt: '2026-12-17T00:00:00.000Z' }

	// 非 enter 放行
	{
		const ctx = makeCtx()
		const checkout = fakeCheckout([merge])
		let loaded = 0
		registerMergeInject(ctx, { checkout, loadLlm: async () => (loaded++, { createUserMessage: () => { throw new Error('不该调') } }) })
		const handler = ctx.listeners.get('agent/pre-step')
		const decision = { kind: 'skip', messages: [] }
		const out = await handler({ agent: { session: { id: 'main-1' } } }, async () => decision)
		check(out === decision, 'decision.kind !== enter 时原样放行')
		check(loaded === 0 && checkout.calls.consumed.length === 0, '非 enter 不加载库、不消费')
		check(ctx.disposed() === undefined || true, 'dispose 可调用')
		check(ctx.listeners.size === 0, 'dispose 后监听被摘掉')
	}
	// 无 pending 零 I/O
	{
		const ctx = makeCtx()
		const checkout = fakeCheckout([])
		let loaded = 0
		registerMergeInject(ctx, { checkout, loadLlm: async () => (loaded++, { createUserMessage: () => ({}) }) })
		const handler = ctx.listeners.get('agent/pre-step')
		const decision = { kind: 'enter', messages: [{ id: 'u1' }] }
		const out = await handler({ agent: { session: { id: 'other' } } }, async () => decision)
		check(out === decision, '无 pending 时原样放行')
		check(loaded === 0 && checkout.calls.consumed.length === 0, '无 pending 零加载、零消费')
	}
	// 有 pending：注入 + 消费
	{
		const ctx = makeCtx()
		const checkout = fakeCheckout([merge])
		const created = []
		let consumedResolved = false
		const originalMark = checkout.markConsumed
		checkout.markConsumed = async (ids) => {
			await Promise.resolve()
			consumedResolved = true
			return originalMark(ids)
		}
		registerMergeInject(ctx, {
			checkout,
			loadLlm: async () => ({
				createUserMessage(input) {
					created.push(input)
					return { role: 'user', id: 'injected-1', ...input }
				},
			}),
		})
		const handler = ctx.listeners.get('agent/pre-step')
		const decision = { kind: 'enter', messages: [{ id: 'u1', role: 'user' }] }
		const out = await handler({ agent: { session: { id: 'main-1' } } }, async () => decision)
		check(consumedResolved === true, '返回前消费已落盘（await markConsumed）')
		check(created.length === 1, '注入一条消息')
		check(JSON.stringify(created[0].content) === JSON.stringify([{ type: 'text', text: '并回正文' }]), '注入正文与 overlay text 一致')
		check(
			created[0].source.kind === MERGE_SOURCE_KIND && created[0].source.form === 'merge' && created[0].source.mergeId === 'mg-1',
			'注入 source 带 plugin:chat-tree / merge / mergeId',
		)
		check(JSON.stringify(checkout.calls.consumed) === JSON.stringify([['mg-1']]), '按 mergeId 消费')
		check(out.kind === 'enter' && out.messages.length === 2, '注入消息 prepend 到 decision.messages 前')
		check(out.messages[0].id === 'injected-1' && out.messages[1].id === 'u1', '原有消息保留在后')
	}
	// 落盘失败仍注入 + warn
	{
		const ctx = makeCtx()
		const checkout = fakeCheckout([merge])
		checkout.markConsumed = async () => false
		registerMergeInject(ctx, { checkout, loadLlm: async () => ({ createUserMessage: () => ({ id: 'inj' }) }) })
		const handler = ctx.listeners.get('agent/pre-step')
		const out = await handler({ agent: { session: { id: 'main-1' } } }, async () => ({ kind: 'enter', messages: [] }))
		check(out.messages.length === 1 && out.messages[0].id === 'inj', '落盘失败仍然注入')
		check(decisions.some(([kind, msg]) => kind === 'warn' && msg.includes('没落盘')), '落盘失败记 warn')
	}
	// 目标会话断言
	{
		const ctx = makeCtx()
		const checkout = {
			pendingMergesFor: () => [{ ...merge, target: '别的会话' }],
			markConsumed: async () => {
				throw new Error('不该消费')
			},
		}
		registerMergeInject(ctx, { checkout, loadLlm: async () => ({ createUserMessage: () => ({ id: 'x' }) }) })
		const handler = ctx.listeners.get('agent/pre-step')
		const decision = { kind: 'enter', messages: [] }
		const out = await handler({ agent: { session: { id: 'main-1' } } }, async () => decision)
		check(out === decision, 'pending 的 target 对不上本会话时不注入')
		check(decisions.some(([kind, msg]) => kind === 'warn' && msg.includes('不属于')), 'target 对不上记 warn')
	}
	// 库不可用
	{
		const ctx = makeCtx()
		const checkout = fakeCheckout([merge])
		registerMergeInject(ctx, { checkout, loadLlm: async () => { throw new Error('ERR_MODULE_NOT_FOUND') } })
		const handler = ctx.listeners.get('agent/pre-step')
		const decision = { kind: 'enter', messages: [{ id: 'u1' }] }
		const out = await handler({ agent: { session: { id: 'main-1' } } }, async () => decision)
		check(out === decision, '注入库不可用时放行不注入')
		check(checkout.calls.consumed.length === 0, '注入库不可用时不消费 pending')
	}
	check((await probeMergeInject(async () => ({ createUserMessage: () => ({}) }))) === true, 'probeMergeInject 可用返回 true')
	check((await probeMergeInject(async () => ({}))) === false, 'probeMergeInject 缺函数返回 false')
	check((await probeMergeInject(async () => { throw new Error('x') })) === false, 'probeMergeInject 加载失败返回 false')

	// ---------- 日志对账 ----------
	const book = createCheckout({ logger: { warn: () => {} } })
	const addMerge = (id, target = 'main-1') =>
		book.addMerge({ id, branch: 'child-1', target, nodes: [2], text: `正文\n<!-- chat-tree:merge:${id} -->`, createdAt: '2026-12-17T00:00:00.000Z' })
	await addMerge('mg-a')
	await addMerge('mg-b')
	await addMerge('mg-c')
	const events = [
		{ type: 'user/message', seq: 5, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '普通提问' }] } },
		{ type: 'user/message', seq: 10, data: { source: { kind: MERGE_SOURCE_KIND, form: 'merge', mergeId: 'mg-a' }, content: [{ type: 'text', text: '正文' }] } },
		{ type: 'user/message', seq: 12, data: { content: [{ type: 'text', text: '正文\n<!-- chat-tree:merge:mg-b -->' }] } },
	]
	const touched = await reconcileMerges(book, 'main-1', events)
	check(JSON.stringify(touched.sort()) === JSON.stringify(['mg-a', 'mg-b']), '对账按 source 和 marker 认出两条注入')
	check(book.getMerge('mg-a').consumedAt !== null && book.getMerge('mg-a').mainSeq === 10, 'source 命中补 consumedAt/mainSeq')
	check(book.getMerge('mg-b').consumedAt !== null && book.getMerge('mg-b').mainSeq === 12, 'marker 命中补 consumedAt/mainSeq')
	check(book.getMerge('mg-c').consumedAt === null, '未出现在日志里的 pending 保持不动')
	const again = await reconcileMerges(book, 'main-1', events)
	check(again.length === 0, '对账幂等：第二次不重复写')

	// 对账入口：只扫需要补的会话
	const calls = { open: [] }
	const fakeCtx = {
		sessionPersistence: {
			async open(id) {
				calls.open.push(id)
				return {
					async read() {
						return { events: [{ type: 'user/message', seq: 20, data: { source: { kind: MERGE_SOURCE_KIND, mergeId: 'mg-c' }, content: [{ type: 'text', text: 'x' }] } }] }
					},
					async close() {},
				}
			},
		},
	}
	const more = await reconcileOutlines(fakeCtx, book)
	check(more.includes('mg-c'), 'reconcileOutlines 补上未消费的 merge')
	check(book.getMerge('mg-c').mainSeq === 20, 'reconcileOutlines 写回 mainSeq')
	check(calls.open.includes('main-1'), '只打开有 pending/缺 mainSeq 的目标会话')
} finally {
	rmSync(lab, { recursive: true, force: true })
}

report()
