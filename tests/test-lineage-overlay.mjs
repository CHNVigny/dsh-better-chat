/**
 * T2：血缘 overlay（collect 第三参）+ 分叉种类。
 *  - 账本里登记过的分支，collect 用它补 parentId / lineage / checkout 元数据；
 *  - 不传账本时与旧行为完全一致；
 *  - 子代理 fork 在 adopt 里被跳过（不删继承待办、不嫁接上下文、不排补接定时器）。
 */
import { mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, report } from './test-kit.mjs'
import { createCheckout } from '../src/host/checkout.js'
import { collect } from '../src/host/collect.js'
import { adoptBranch, cancelPendingGrafts } from '../src/host/adopt.js'
import { isSubagentFork } from '../src/host/fork-kind.js'
import { lineage } from '../src/host/lineage.js'
import { sidecarPath, SIDECAR_SCHEMA_VERSION } from '../src/host/paths.js'

const lab = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-lineage-'))
process.env.DSH_HOME = lab

const human = (text) => ({
	type: 'user/message',
	data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
})

/** 造一条最小写入 events 的会话 handle。 */
function fakePersistence(sessions) {
	return {
		async list() {
			return sessions.map((item) => ({ header: item.header, revision: `rev-${item.header.id}` }))
		},
		async open(id) {
			const item = sessions.find((entry) => entry.header.id === id)
			return {
				async read() {
					return { events: item.events }
				},
				async close() {},
			}
		},
	}
}

const events = (id) => [
	{ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
	Object.assign(human(`原始提问 ${id}`), { seq: 2, time: 2 }),
	{ type: 'turn/end', seq: 3, time: 3, data: { reason: { kind: 'completed' } } },
]

const makeCtx = (sessions, extra) =>
	Object.assign(
		{
			sessionPersistence: fakePersistence(sessions),
			agents: { get: () => undefined },
			logger: { warn: () => {}, info: () => {} },
		},
		extra,
	)

try {
	// ---------- isSubagentFork ----------
	check(isSubagentFork({ origin: 'subagent' }) === true, 'origin=subagent 是子代理 fork')
	check(isSubagentFork({ delegationDepth: 1 }) === true, 'delegationDepth>0 是子代理 fork')
	check(isSubagentFork({ origin: 'user', delegationDepth: 0 }) === false, '普通会话不是子代理 fork')
	check(isSubagentFork({}) === false, '没有标记的 header 不是子代理 fork')
	check(isSubagentFork(undefined) === false, 'header 缺失时安全返回 false')

	// ---------- collect 不传账本：行为不变 ----------
	const plainSessions = [
		{ header: { id: 'plain-child', cwd: '/w', isSeeded: true, createdAt: 2 }, events: events('plain-child') },
		{ header: { id: 'plain-parent', cwd: '/w', createdAt: 1 }, events: events('plain-parent') },
	]
	lineage.clear()
	const before = await collect(makeCtx(plainSessions), undefined)
	const plainChild = before.sessions.find((item) => item.id === 'plain-child')
	check(plainChild.parentId === undefined, '不传账本时无 parentSession 的分支 parentId 仍为 undefined')
	check(lineage.has('plain-child') === false, 'header 没有父时不往 lineage 写 undefined')
	check(plainChild.checkout === undefined, '不传账本时不带 checkout 元数据')
	check(plainChild.origin === undefined && plainChild.delegationDepth === undefined, 'header 没有的字段不硬塞')

	// ---------- collect 传账本：overlay 兜底 ----------
	const file = join(lab, 'plugins', 'dsh-chat-tree', 'branches.json')
	mkdirSync(join(lab, 'plugins', 'dsh-chat-tree'), { recursive: true })
	rmSync(file, { force: true })
	const book = createCheckout({ logger: { warn: () => {} } })
	await book.addBranch({
		id: 'checkout-child',
		parent: 'plain-parent',
		cutSeq: 3,
		cutTurn: 1,
		question: '追问一下',
		requestId: 'req-1',
		questionSent: true,
		status: 'open',
		createdAt: '2026-12-17T00:00:00.000Z',
		nodes: { 1: 'merged' },
		history: [],
	})
	const withOverlay = [
		{ header: { id: 'plain-parent', cwd: '/w', createdAt: 1 }, events: events('plain-parent') },
		{
			header: { id: 'checkout-child', cwd: '/w', isSeeded: true, createdAt: 2, origin: 'user', delegationDepth: 0 },
			events: [
				...events('checkout-child').slice(0, 3),
				{ type: 'session/end-seed', seq: 4, time: 4, data: { inherited: true } },
				{ type: 'turn/start', seq: 5, time: 5, data: { turn: 2 } },
				Object.assign(human('追问'), { seq: 6, time: 6 }),
				{ type: 'turn/end', seq: 7, time: 7, data: { reason: { kind: 'completed' } } },
			],
		},
	]
	lineage.clear()
	const after = await collect(makeCtx(withOverlay), undefined, book)
	const child = after.sessions.find((item) => item.id === 'checkout-child')
	check(child.parentId === 'plain-parent', '账本兜底：parentId 取 overlay 里的 parent')
	check(lineage.get('checkout-child') === 'plain-parent', '账本兜底：lineage 同步写入')
	check(child.checkout !== undefined, 'checkout 分支带 checkout 元数据')
	check(
		child.checkout.status === 'open' &&
			child.checkout.cutTurn === 1 &&
			child.checkout.question === '追问一下' &&
			child.checkout.nodes['1'] === 'merged',
		'checkout 元数据字段齐全（status/cutTurn/question/nodes）',
	)
	check(JSON.stringify(child.checkout) === JSON.stringify({ status: 'open', cutTurn: 1, question: '追问一下', nodes: { 1: 'merged' } }), 'checkout 元数据只带约定的四个字段')
	check(child.origin === 'user' && child.delegationDepth === 0, 'origin / delegationDepth 原样透传')
	const parent = after.sessions.find((item) => item.id === 'plain-parent')
	check(parent.checkout === undefined, '非 checkout 分支不带 checkout 元数据')
	// header.parentSession 优先于账本
	await book.addBranch({
		id: 'both',
		parent: 'plain-parent',
		cutSeq: 1,
		cutTurn: 1,
		question: 'x',
		requestId: 'req-2',
		questionSent: true,
		status: 'open',
		createdAt: '2026-12-17T00:00:00.000Z',
		nodes: {},
		history: [],
	})
	const precedence = await collect(
		makeCtx([
			{ header: { id: 'p1', cwd: '/w', createdAt: 1 }, events: events('p1') },
			{ header: { id: 'p2', cwd: '/w', createdAt: 2 }, events: events('p2') },
			{ header: { id: 'both', cwd: '/w', isSeeded: true, parentSession: 'p2', createdAt: 3 }, events: events('both') },
		]),
		undefined,
		book,
	)
	check(precedence.sessions.find((item) => item.id === 'both').parentId === 'p2', 'header.parentSession 优先于账本 parent')

	// ---------- adopt：子代理 fork 被跳过 ----------
	const sidecar = sidecarPath('claude-parent')
	mkdirSync(join(lab, 'plugins', 'dsh-claude', 'sessions'), { recursive: true })
	writeFileSync(
		sidecar,
		JSON.stringify({
			schemaVersion: SIDECAR_SCHEMA_VERSION,
			binding: { sessionId: 'claude-parent' },
			rewind: { ranges: [], anchors: [{ turn: 1, uuid: 'anchor-1' }], snapshots: [], pending: { resumeAt: 'anchor-1' } },
			activities: [],
		}),
	)
	const fakeSession = (id, header) => ({
		id,
		header,
		inheritedEventCount: 4,
		snapshotEvents: () => [
			{ type: 'turn/start', seq: 1, data: { turn: 1 } },
			{ type: 'agent/inbox/spliced', seq: 2, data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [{ id: 'pending-1' }] } },
			{ type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
		],
	})
	const removed = []
	const ctx = makeCtx([], {
		agents: { get: () => ({ status: 'idle' }) },
	})
	// 子代理 fork：不删待办、不 graft
	const sub = fakeSession('sub-child', { isSeeded: true, origin: 'subagent', parentSession: 'claude-parent' })
	adoptBranch(ctx, {
		session: sub,
		inbox: {
			remove: (id) => {
				removed.push(id)
				return true
			},
		},
	})
	check(removed.length === 0, '子代理 fork 不删继承来的待办')
	check(existsSync(sidecarPath('sub-child')) === false, '子代理 fork 不嫁接外部引擎上下文')
	cancelPendingGrafts()
	check(lineage.get('sub-child') === 'claude-parent', '子代理 fork 仍登记血缘（若 header 带了 parentSession）')
	// delegationDepth>0 同样跳过
	const subDepth = fakeSession('sub-depth', { isSeeded: true, delegationDepth: 2 })
	adoptBranch(ctx, { session: subDepth, inbox: { remove: (id) => removed.push(id) } })
	check(removed.length === 0 && existsSync(sidecarPath('sub-depth')) === false, 'delegationDepth>0 同样被跳过')
	// 对照组：普通 fork 仍照常接管（删待办 + graft）
	const normal = fakeSession('normal-child', { isSeeded: true, origin: 'user', parentSession: 'claude-parent' })
	adoptBranch(ctx, {
		session: normal,
		inbox: {
			remove: (id) => {
				removed.push(id)
				return true
			},
		},
	})
	check(removed.length === 1 && removed[0] === 'pending-1', '对照组：普通 fork 仍按 id 删掉继承待办')
	check(existsSync(sidecarPath('normal-child')) === true, '对照组：普通 fork 仍嫁接外部引擎上下文')
	// 对照组走的是 claude 父会话，读侧车没问题（agents.get 给 idle 的假 agent）

	// 重启后：checkout 分支 header 没有 parentSession，adopt 靠账本兜底找父并补接
	await book.addBranch({
		id: 'overlay-child',
		parent: 'claude-parent',
		cutSeq: 3,
		cutTurn: 1,
		question: '重启后补接',
		requestId: 'req-overlay',
		questionSent: true,
		status: 'open',
		createdAt: '2026-12-17T00:00:00.000Z',
		nodes: {},
		history: [],
	})
	const overlaySession = fakeSession('overlay-child', { isSeeded: true, origin: 'user' })
	adoptBranch(ctx, { session: overlaySession, inbox: { remove: () => false } }, book)
	check(lineage.get('overlay-child') === 'claude-parent', 'adopt 用账本解析父会话并登记血缘')
	check(existsSync(sidecarPath('overlay-child')) === true, 'adopt 用账本解析父会话补接外部引擎上下文')
} finally {
	cancelPendingGrafts()
	rmSync(lab, { recursive: true, force: true })
}

report()
