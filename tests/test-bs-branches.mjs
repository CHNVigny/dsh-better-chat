/**
 * better-sidebar 的「子对话」页签（bs-branches.js）。
 *
 * 两层都测：
 *  1. 纯函数：subViewOf / subConversationsOf / openTargetOf —— 当前树的划定（归档、子代理
 *     可见性、别的树排除、同一会话去重）、徽标与状态的归类口径、点一条跳到哪。
 *  2. 组件：真的把 BranchesTab 挂起来，stub fetch 喂 /outlines，等 120ms 防抖后断言
 *     行数、徽标文字、点击分别调 api.jump（带切点）与 api.open（无轮次），以及三种提示态。
 *
 * 跑法：node tests/test-bs-branches.mjs
 *
 * @module test-bs-branches
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { BranchesTab, subViewOf, subConversationsOf, openTargetOf } = pure

const turn = (n, extra) => Object.assign({
	turn: n, seq: n * 10, endSeq: n * 10 + 5, time: n, prompt: `第${n}问`,
	compact: false, inherited: false, done: true,
}, extra || {})

// P 是当前会话；B-fork 普通分支、C-open / C-merged 追问、S-sub 子智能体（不在 listState.ids 里）。
const sessions = [
	{ id: 'P', cwd: '/x', title: '父会话', createdAt: 1, turns: [turn(1)] },
	{ id: 'B-fork', cwd: '/x', title: '普通分支', parentId: 'P', forkTurn: 1, createdAt: 2, turns: [turn(2)] },
	{ id: 'B-fork', cwd: '/x', title: '普通分支（重复条目）', parentId: 'P', forkTurn: 1, createdAt: 2, turns: [turn(2)] },
	{
		id: 'C-open', cwd: '/x', title: '追问-问', parentId: 'P', forkTurn: 1, createdAt: 3,
		checkout: { status: 'open', question: '为什么选择这个方案？', nodes: {} },
		turns: [turn(3)],
	},
	{
		id: 'C-merged', cwd: '/x', title: '追问-并', parentId: 'P', forkTurn: 1, createdAt: 4,
		checkout: { status: 'merged', question: '并回的问题', nodes: { 'C-merged:4': 'merged' } },
		turns: [turn(4)],
	},
	{
		id: 'S-sub', cwd: '/x', title: '子智能体', parentId: 'P', forkTurn: 1, origin: 'subagent', delegationDepth: 1,
		createdAt: 5, turns: [turn(5)],
	},
	{ id: 'X-other', cwd: '/x', title: '别的树', parentId: 'OTHER', forkTurn: 1, createdAt: 6, turns: [turn(6)] },
]

const listState = {
	current: 'P',
	ids: ['P', 'B-fork', 'C-open', 'C-merged'],
	byId: {
		P: { id: 'P', cwd: '/x', title: '父会话', updatedAt: 1 },
		'B-fork': { id: 'B-fork', cwd: '/x', title: '普通分支', updatedAt: 2 },
		'C-open': { id: 'C-open', cwd: '/x', title: '追问-问', updatedAt: 3 },
		'C-merged': { id: 'C-merged', cwd: '/x', title: '追问-并', updatedAt: 4 },
	},
}

const outlines = {
	revision: 1, cwd: '/x', shape: {},
	branches: [
		{ id: 'C-open', status: 'open', question: '为什么选择这个方案？' },
		{ id: 'C-merged', status: 'merged', question: '并回的问题' },
	],
	sessions,
}

// ── 纯函数 ────────────────────────────────────────────────────────────────
{
	const view = subViewOf(outlines, listState, { archivedSessionIds: [] }, 'P', '/x')
	check(view.fresh === true, 'subViewOf：cwd 对得上该判 fresh')
	const items = subConversationsOf(view.graph, outlines, listState, 'P')
	const ids = items.map((item) => item.id)
	check(ids.length === 4, `该列出 4 条子对话（去重后），实际 ${ids.length}：${ids.join(',')}`)
	check(ids.includes('B-fork') && ids.includes('C-open') && ids.includes('C-merged') && ids.includes('S-sub'), '普通分支 / 追问 / 可见父链上的子智能体都该在里面')
	check(!ids.includes('P'), '当前会话自己不算子对话')
	check(!ids.includes('X-other'), '别的树的会话不该混进来')
	check(ids.filter((id) => id === 'B-fork').length === 1, '重复条目按会话只认第一次')

	const byId = new Map(items.map((item) => [item.id, item]))
	check(byId.get('B-fork').badge === '分支' && byId.get('B-fork').kind === 'branch', '普通分支的徽标/类型')
	check(byId.get('C-merged').badge === '追问' && byId.get('C-merged').status === 'merged', '追问的徽标与并回状态')
	check(byId.get('C-open').kind === 'checkout' && byId.get('C-open').status === 'open', '追问的开放状态')
	check(byId.get('C-open').question === '为什么选择这个方案？', '追问的问题文案要带出来')
	check(byId.get('S-sub').badge === '子对话' && byId.get('S-sub').kind === 'subagent', '子智能体的徽标/类型')

	// 归档的会话不进清单（导轨同口径：列归档不画）。
	const archived = subViewOf(outlines, listState, { archivedSessionIds: ['C-merged'] }, 'P', '/x')
	const archivedIds = subConversationsOf(archived.graph, outlines, listState, 'P').map((item) => item.id)
	check(!archivedIds.includes('C-merged'), '归档的会话不该出现在子对话清单里')

	// cwd 对不上：不拿旧树骗人。
	const stale = subViewOf(outlines, listState, { archivedSessionIds: [] }, 'P', '/other')
	check(stale.fresh === false && stale.picked.length === 0, 'cwd 对不上时 fresh 为 false 且不给树')
}

{
	// 跳转目标：路径上的节点留在当前会话里滚过去；否则切到它自己的会话；没轮次只打开。
	const active = openTargetOf({ id: 'C-open', entry: { turn: 2, seq: 20 }, active: true }, 'P')
	check(active.id === 'P' && active.turn === 2 && active.seq === 20, 'active 节点跳回当前会话并带切点')
	const inactive = openTargetOf({ id: 'C-open', entry: { turn: 2, seq: 20 }, active: false }, 'P')
	check(inactive.id === 'C-open' && inactive.turn === 2 && inactive.seq === 20, '非 active 节点切到它自己的会话')
	const empty = openTargetOf({ id: 'S-sub' }, 'P')
	check(empty.id === 'S-sub' && empty.turn === undefined && empty.seq === undefined, '没有轮次的会话只打开、不滚')
	check(openTargetOf(null, 'P') === undefined, '非法条目返回 undefined')
}

// ── 组件 ──────────────────────────────────────────────────────────────────
const snap = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })

const originalFetch = globalThis.fetch
const originalWarn = console.warn
let fetchResponse = async () => ({
	ok: true, status: 200,
	async json() { return { revision: 1, cwd: '/x', shape: {}, branches: outlines.branches, sessions } },
})
globalThis.fetch = async (url) => {
	if (String(url).includes('/outlines')) return fetchResponse()
	return { ok: false, status: 404, async json() { return { error: 'unexpected ' + url } } }
}
const warnings = []
console.warn = (...args) => warnings.push(args.map(String).join(' '))

const calls = { open: [], jump: [] }
const api = {
	list: snap(listState),
	status: snap(new Map()),
	workspaces: snap({ archivedSessionIds: [] }),
	open: (id) => calls.open.push(id),
	jump: (id, turnNo, seq) => calls.jump.push([id, turnNo, seq]),
}

let card
try {
	card = mount(h(BranchesTab, { api, scope: { sessionId: 'P', cwd: '/x' } }))
	await tick(220)

	const buttons = card.all().filter((el) => el.tag === 'button' && typeof el.props['data-branch-id'] === 'string')
	check(buttons.length === 4, `该渲染 4 行子对话，实际 ${buttons.length}`)
	const byId = new Map(buttons.map((el) => [el.props['data-branch-id'], el]))
	check(byId.has('B-fork') && byId.has('C-open') && byId.has('C-merged') && byId.has('S-sub'), '四行分别是普通分支 / 两条追问 / 子智能体')
	check(byId.get('C-open').textContent.includes('追问'), '追问行该带「追问」徽标文字')
	check(byId.get('S-sub').textContent.includes('子对话'), '子智能体行该带「子对话」徽标文字')
	check(byId.get('C-open').textContent.includes('为什么选择这个方案？'), '追问行该显示追问问题')
	check(card.all().some((el) => el.textContent === '共 4 个'), '头部该显示总数')

	// 点一条追问：跳到它自己的会话并带切点（非 active 节点）。
	card.fire(byId.get('C-open'), 'onClick')
	check(calls.jump.length === 1 && calls.jump[0][0] === 'C-open' && typeof calls.jump[0][1] === 'number', `点追问该调 api.jump 带切点，实际 ${JSON.stringify(calls.jump)}`)

	// 点子智能体：切到它自己的会话、滚到它那一轮（跳自己也是带切点的 jump）。
	card.fire(byId.get('S-sub'), 'onClick')
	check(calls.jump.length === 2 && calls.jump[1][0] === 'S-sub' && calls.jump[1][1] === 5, `点子智能体该调 api.jump 带切点，实际 ${JSON.stringify(calls.jump)}`)
	check(warnings.filter((line) => /ReferenceError|is not defined/.test(line)).length === 0, '渲染过程不该有 ReferenceError')
	card.unmount()
	card = undefined

	// 空树提示
	fetchResponse = async () => ({
		ok: true, status: 200,
		async json() { return { revision: 1, cwd: '/x', shape: {}, branches: [], sessions: [sessions[0]] } },
	})
	card = mount(h(BranchesTab, { api, scope: { sessionId: 'P', cwd: '/x' } }))
	await tick(220)
	check(card.all().some((el) => typeof el.textContent === 'string' && el.textContent.includes('还没有子对话')), '没有子对话时该给提示')
	card.unmount()
	card = undefined

	// 大纲读不到（把 prev 缓存清掉再换一个 cwd）
	pure.checkoutStore.reset()
	fetchResponse = async () => ({ ok: false, status: 500, async json() { return { error: 'boom' } } })
	card = mount(h(BranchesTab, { api, scope: { sessionId: 'P', cwd: '/x' } }))
	await tick(220)
	check(card.all().some((el) => typeof el.textContent === 'string' && el.textContent.includes('读不到这条对话的子树')), '读大纲失败该给错误提示')
} finally {
	if (card) card.unmount()
	globalThis.fetch = originalFetch
	console.warn = originalWarn
}

report()
