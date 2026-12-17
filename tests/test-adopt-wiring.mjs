/**
 * index.js 的真实接线：agent/created → adoptBranch 必须拿到 branches.json 账本。
 *
 * 重启/resume 时 checkout 分支的 header 没有 parentSession，只能靠账本兜底找父；
 * 指数传漏了账本的话，血缘和 Claude graft 都会静默丢失。
 *
 * 跑法：node tests/test-adopt-wiring.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, report } from './test-kit.mjs'

const lab = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-adopt-wiring-'))
process.env.DSH_HOME = lab
const { createCheckout } = await import('../src/host/checkout.js')
const { lineage } = await import('../src/host/lineage.js')
const { sidecarPath, SIDECAR_SCHEMA_VERSION } = await import('../src/host/paths.js')
const { apply } = await import('../index.js')

try {
	const book = createCheckout({ logger: { warn: () => {} } })
	await book.addBranch({
		id: 'wire-child',
		parent: 'wire-parent',
		cutSeq: 3,
		cutTurn: 1,
		question: '重启后还在吗',
		requestId: 'req-wire',
		questionSent: true,
		status: 'open',
		createdAt: '2026-12-17T00:00:00.000Z',
		nodes: {},
		history: [],
	})

	// 父会话有 Claude 旁车：账本传到 adopt 后 graft 才可能成功
	mkdirSync(join(lab, 'plugins', 'dsh-claude', 'sessions'), { recursive: true })
	writeFileSync(
		sidecarPath('wire-parent'),
		JSON.stringify({
			schemaVersion: SIDECAR_SCHEMA_VERSION,
			binding: { sessionId: 'wire-parent' },
			rewind: { ranges: [], anchors: [{ turn: 1, uuid: 'anchor-1' }], snapshots: [], pending: { resumeAt: 'anchor-1' } },
			activities: [],
		}),
	)

	const listeners = new Map()
	const ctx = {
		effect: (body) => {
			const done = body()
			return typeof done === 'function' ? done : () => {}
		},
		on: (event, handler) => {
			listeners.set(event, handler)
			return () => listeners.delete(event)
		},
		inject: (_names, run) => run(ctx),
		logger: { info: () => {}, warn: () => {} },
		settings: { configure: () => () => {} },
		webServer: { register: () => () => {} },
		agents: { get: () => undefined },
		sessionPersistence: { list: async () => [] },
		sessionController: {},
		connection: {},
	}
	apply(ctx)
	const onCreated = listeners.get('agent/created')
	check(typeof onCreated === 'function', 'apply 注册了 agent/created 监听')

	lineage.clear()
	const agent = {
		session: {
			id: 'wire-child',
			header: { isSeeded: true, origin: 'user' },
			inheritedEventCount: 4,
			snapshotEvents: () => [
				{ type: 'turn/start', seq: 1, data: { turn: 1 } },
				{ type: 'agent/inbox/spliced', seq: 2, data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [{ id: 'pending-1' }] } },
				{ type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
			],
		},
		inbox: { remove: () => false },
	}
	onCreated(agent)
	check(lineage.get('wire-child') === 'wire-parent', 'agent/created 接线的 adoptBranch 拿到账本并登记血缘')
	check(existsSync(sidecarPath('wire-child')) === true, 'agent/created 接线的 adoptBranch 用账本补接 Claude 上下文')

	await new Promise((resolve) => setTimeout(resolve, 10))
} finally {
	rmSync(lab, { recursive: true, force: true })
}

report()
