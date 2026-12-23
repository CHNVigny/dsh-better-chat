/**
 * 「删除这一轮」：surface 遮罩、删除标记、树图隐藏、分支删空归档、卡片交互。
 * 跑法：node tests/test-turn-delete.mjs
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'
import { foldOutline, __test } from '../index.js'

const { turnDeletePlanOf, turnDeletePayloadOf, turnDeleteRangeOf, deleteTurnOf, DELETE_MARK, surfaceNodeSeqs, effectiveForkTurn } = __test
const { __pure: pure } = await loadClient()
const { Detail, deleteTurnPlan, deleteTurnAsk, buildGraph, visibleTree, conversationOf } = pure

// ===== 1. 事件与 fake 会话 =====
const sys = (seq, turn, text = 'system') => ({
	seq, type: 'system/message', surfaceOp: 'append',
	data: { turn, step: 1, message: { id: `sys-${seq}`, role: 'system', content: text ? [{ type: 'text', text }] : [], source: { kind: 'system-prompt' } } },
})
const user = (seq, turn, text, kind = 'user') => ({
	seq, type: 'user/message', surfaceOp: 'append',
	data: { content: [{ type: 'text', text }], source: { kind } },
})
const assistant = (seq, turn, text) => ({
	seq, type: 'assistant/message', surfaceOp: 'append',
	data: { turn, step: 1, message: { id: `as-${seq}`, role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model', provider: 'p', model: 'm' } } },
})
const toolResult = (seq, turn) => ({
	seq, type: 'tool/result', surfaceOp: 'append',
	data: { turn, step: 1, message: { id: `tr-${seq}`, role: 'tool', content: [{ type: 'text', text: 'tool-out' }], source: { kind: 'tool', toolCallId: 'c1' } } },
})
function turnEvents(from, n, { extraUser = false, answer = true } = {}) {
	const out = [
		{ seq: from, type: 'turn/start', data: { turn: n } },
		sys(from + 1, n, ''),
		user(from + 2, n, `问题 ${n}`),
	]
	if (extraUser) out.push(user(from + 3, n, 'runtime context', 'system'))
	const base = from + (extraUser ? 4 : 3)
	if (answer) out.push(assistant(base, n, `回答 ${n}`), toolResult(base + 1, n))
	out.push({ seq: base + (answer ? 2 : 0), type: 'turn/end', data: { turn: n, reason: { kind: 'completed' } } })
	return out
}
const t1 = turnEvents(10, 1, { extraUser: true })
const t2 = turnEvents(20, 2)
const t3 = turnEvents(30, 3)
const events = [...t1, ...t2, ...t3]

// ===== 2. 折大纲与删除区间的纯逻辑 =====
console.log('用例 1：删除标记只影响目标轮，区间只到这一轮 turn/end 之前')
{
	const outline = foldOutline(events)
	const e2 = outline.turns.find((t) => t.turn === 2)
	const range = turnDeleteRangeOf(events, e2)
	check(range.startSeq === 22 && range.endSeq === 24, `第 2 轮范围该是 22..24，实际 ${range && range.startSeq}..${range && range.endSeq}`)
	check(!range.sourceEventSeqs.includes(21), '不该把这一轮开头的 system 提示带进删除区间')
	check(!range.sourceEventSeqs.includes(32), '不该把下一轮的提问带进删除区间')
	const payload = turnDeletePayloadOf(events, e2)
	check(payload.data.deletedBy === DELETE_MARK && payload.data.deletedTurn === 2 && payload.data.deletedPromptSeq === 22, '标记字段该指向第 2 轮')
	check(Array.isArray(payload.data.message.content) && payload.data.message.content.length === 0, 'carrier 必须是没有内容的 system 消息')
	check(payload.data.message.role === 'system' && payload.data.message.source.kind === 'system-prompt', 'carrier 必须是 system-prompt 角色')
	const marker = { seq: events.length, type: 'system/message', time: 1, data: payload.data, surfaceOp: payload.surfaceOp, sourceEventSeqs: payload.sourceEventSeqs }
	const after = foldOutline([...events, marker]).turns
	check(after.find((t) => t.turn === 2).deleted === true && after.find((t) => t.turn === 2).rewound === true, '第 2 轮该标 deleted + rewound')
	check(after.find((t) => t.turn === 1).deleted !== true && after.find((t) => t.turn === 3).deleted !== true, '别的轮不该被误标')
	check(effectiveForkTurn([{ turn: 1, inherited: true }, { turn: 2, inherited: true, deleted: true, rewound: true }]) === 1, '删掉的继承轮不该再当岔路点')
	check(surfaceNodeSeqs([...events, marker]).includes(events.length) && !surfaceNodeSeqs([...events, marker]).includes(22), 'surface 上提问行被换掉，换成了删除标记')
	console.log('  区间 22..24；carrier 为空 system；只删第 2 轮')
}

console.log('用例 1b：答到一半被中止、没有 turn/end 的轮，只遮到下一轮 turn/start 之前')
{
	const aborted = [
		...turnEvents(10, 1),
		{ seq: 30, type: 'turn/start', data: { turn: 2 } },
		user(31, 2, '半截问题'),
		assistant(32, 2, '半截回答'),
		...turnEvents(40, 3),
	]
	const o = foldOutline(aborted)
	const e2 = o.turns.find((t) => t.turn === 2)
	const range = turnDeleteRangeOf(aborted, e2)
	check(range && range.endSeq === 32, `应停在下一轮 turn/start 之前（实际 ${range && range.endSeq}）`)
	check(range && range.sourceEventSeqs.join(',') === '31,32', `区间应只含半截轮的提问和回答（实际 ${range && range.sourceEventSeqs.join(',')}）`)
	console.log(`  区间 31..32，下一轮 40 不受影响`)
}

console.log('用例 2：已撤回 / 已删除 / 压缩 / 继承 / 无提问行 都不能删')
{
	const e1 = foldOutline(events).turns.find((t) => t.turn === 1)
	const blocked = (entry) => { try { turnDeletePlanOf(events, entry); return false } catch (error) { return error.status === 409 } }
	check(blocked({ ...e1, inherited: true }), '继承轮该被拒')
	check(blocked({ ...e1, deleted: true }), '已删除该被拒')
	check(blocked({ ...e1, rewound: true }), '已撤回该被拒')
	check(blocked({ ...e1, compact: true }), '压缩轮该被拒')
	check(blocked({ ...e1, promptSeq: undefined }), '没有提问行该被拒')
	check(!blocked(e1), '正常轮不该被拒')
	console.log('  五种不可删情况都拒绝')
}

// ===== 3. 宿主删除：冷会话、live 会话、分支删空归档 =====
console.log('用例 3：deleteTurnOf 写标记；分支自有轮删空才归档；主线不归档')
{
	const mkCtx = ({ live, archived, isSeeded }) => {
		const calls = { appended: [], archived: [], flushed: 0 }
		const header = { id: 'S', isSeeded: isSeeded === true }
		const liveSession = live ? {
			header,
			snapshotEvents: () => [...events],
			append: (type, data, opts) => { calls.appended.push({ type, data, opts }); events.push({ seq: events.length, time: 1, type, data, ...opts }) },
		} : undefined
		const handle = {
			header,
			read: async () => ({ events: [...events] }),
			append: async (batch) => { calls.appended.push(...batch); events.push(...batch) },
			flush: async () => { calls.flushed += 1 },
			close: async () => {},
		}
		const registry = archived ? { archiveSession: async (id) => { calls.archived.push(id) } } : undefined
		const ctx = {
			agents: { get: () => undefined },
			sessionPersistence: { open: async () => handle },
			get: (name) => (name === 'sessions' ? (live ? { get: () => liveSession, flush: async () => { calls.flushed += 1 } } : undefined) : name === 'workspaceRegistry' ? registry : undefined),
			logger: { warn: () => {} },
		}
		return { ctx, calls }
	}
	const reset = (extra = {}) => {
		events.length = 0
		events.push(...t1, ...t2, ...t3, ...(extra.extra || []))
	}

	// 主线冷会话删第 2 轮
	reset()
	let { ctx, calls } = mkCtx({ live: false, archived: true, isSeeded: false })
	let result = await deleteTurnOf(ctx, { id: 'S', turn: 2 })
	check(result.deleted === true && result.archived === false && calls.appended.length === 1, '主线冷删只追加一条标记，不归档')
	const appended = calls.appended[0]
	check(appended.type === 'system/message' && appended.surfaceOp.op === 'replace' && appended.seq === Math.max(...events.map((item) => item.seq)), '冷删事件该带 replace 与正确 seq')
	check(calls.flushed === 1, '冷删后要 flush')

	// live 分支，只剩最后一轮自有轮 → 删完归档
	reset()
	// 让 branch 只有第 3 轮是自有轮：把 1、2 标成 inherited，但它们的 prompt 仍可删? 删 3 就行
	const base = [...t1, ...t2].map((event) => event)
	const branchEvents = [...base, ...t3]
	events.length = 0
	events.push(...branchEvents)
	// 把 turn 1、2 改成继承：只需在 fold 后对象上标；这里直接让 header seeded，且旧轮加 end-seed? 简化：用只有 turn 3 的分支
	events.length = 0
	const only3 = turnEvents(30, 3)
	events.push(...only3)
	const ctx2 = mkCtx({ live: true, archived: true, isSeeded: true })
	result = await deleteTurnOf(ctx2.ctx, { id: 'S', turn: 3 })
	check(result.deleted === true && result.archived === true && ctx2.calls.archived[0] === 'S', `分支最后一轮删完该归档，实际 archived=${result.archived}`)
	check(ctx2.calls.appended.length === 1 && ctx2.calls.appended[0].type === 'system/message', 'live 删除走 session.append')

	// live 分支还有别的自有轮 → 不归档
	reset()
	const ctx3 = mkCtx({ live: true, archived: true, isSeeded: true })
	result = await deleteTurnOf(ctx3.ctx, { id: 'S', turn: 2 })
	check(result.deleted === true && result.archived === false && ctx3.calls.archived.length === 0, '分支还有别的轮时不该归档')

	// 运行中主动拒绝
	reset()
	const ctx4 = mkCtx({ live: false, archived: false, isSeeded: false })
	ctx4.ctx.agents.get = () => ({ status: 'running' })
	let status = 0
	try { await deleteTurnOf(ctx4.ctx, { id: 'S', turn: 2 }) } catch (e) { status = e.status }
	check(status === 409, `运行中该 409，实际 ${status}`)
	// 未知状态（没有 agents 服务）也拒绝
	const ctx5 = { ...ctx4.ctx, agents: undefined }
	status = 0
	try { await deleteTurnOf(ctx5, { id: 'S', turn: 2 }) } catch (e) { status = e.status }
	check(status === 409, `无法确认空闲该 409，实际 ${status}`)
	console.log('  冷/热写入、最后一个自有轮归档、主线不归档、运行中拒绝')
}

// ===== 4. 树图与详情卡 =====
console.log('用例 4：树图隐藏已删除轮；deleteTurnPlan 计划与文案；卡片二次确认')
{
	const turn = (n, extra) => ({ turn: n, seq: n * 10, endSeq: n * 10 + 5, promptSeq: n * 10 + 1, time: n, prompt: `第${n}问`, answer: `第${n}答`, compact: false, inherited: false, done: true, ...extra })
	const main = { id: 'A', cwd: '/x', createdAt: 1, title: '主', turns: [turn(1), turn(2, { deleted: true, rewound: true }), turn(3)] }
	const branch = { id: 'B', cwd: '/x', parentId: 'A', forkTurn: 1, isSeeded: true, createdAt: 2, title: '分支', turns: [turn(1, { inherited: true }), turn(2)] }
	const g = buildGraph(conversationOf(visibleTree([main, branch], new Set(['A', 'B'])), 'A'), 'A')
	check(g.nodes.find((n) => n.key === 'A:2') === undefined, '已删除的 A:2 不该出现在图上')
	check(g.nodes.find((n) => n.key === 'A:3') !== undefined && g.nodes.find((n) => n.key === 'B:2') !== undefined, '其他轮和分支该还在')
	const b2 = g.nodes.find((n) => n.key === 'B:2')
	const plan = deleteTurnPlan(b2)
	check(plan.blocked === undefined && plan.willArchive === true && plan.turn === 2, `分支最后一轮该计划归档，实际 ${JSON.stringify(plan)}`)
	check(deleteTurnAsk(plan).includes('分支会一起归档') && deleteTurnAsk(plan).includes('第2问'), '确认文案该包含轮次和归档提示')
	// 主线的第 3 轮：不归档
	const a3 = g.nodes.find((n) => n.key === 'A:3')
	const planMain = deleteTurnPlan(a3)
	check(planMain.willArchive === false, '主线删轮不该说归档')
	check(deleteTurnPlan({ ...a3, entry: { ...a3.entry, inherited: true } }).blocked !== undefined, '继承轮该被卡片拒绝')

	// 挂 Detail：展开 → 删除这一轮 → 确认行 → 取消/确认
	let got = null
	const card = mount(h(Detail, {
		node: b2, y: 40, anchor: 60, railWidth: 56, labels: {}, hold: () => {}, release: () => {}, onLock: () => {},
		favorites: new Set(), favIcons: {}, favColors: {}, starInk: '#ffd43b', defaultInk: '#ffd43b',
		canDelete: true, canDeleteTurn: true,
		onDeleteTurn: async (node, p) => { got = [node.key, p.turn] },
	}))
	card.fire(card.el, 'onDoubleClick')
	const btn = card.byText('删除这一轮')
	check(btn !== undefined, '展开后该有「删除这一轮」按钮')
	card.fire(btn, 'onClick')
	await tick(5)
	check(String(card.el.textContent || '').includes('删掉这一轮「第2问」'), '第一下后该出现确认文案')
	const confirmBtns = card.findAll((el) => el.tag === 'span' && el.textContent === '删除' && typeof el.props.onClick === 'function')
	check(confirmBtns.length === 1, `该有一个确认删除按钮，实际 ${confirmBtns.length}`)
	card.fire(confirmBtns[0], 'onClick')
	await tick(10)
	check(got && got[0] === 'B:2' && got[1] === 2, `确认后该调 onDeleteTurn('B:2', 2)，实际 ${JSON.stringify(got)}`)
	card.unmount()
	console.log('  隐藏节点、计划、确认文案、卡片回调')
}

report()
