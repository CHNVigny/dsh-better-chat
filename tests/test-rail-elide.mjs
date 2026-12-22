/**
 * 省略窗口外的分支列不占导轨宽度：树壳只按这一屏真画出来的最大列算，
 * 面板/卡片与可见树之间不留出空列宽的空隙。
 *
 * 场景：主会话 12 轮，另外 4 条分支都只挂在第 1 轮；按层数只看锚点 ±4 层时
 * 分支节点在层 2 被省略，屏上只剩主会话的 0 列节点，但整棵树 maxColumn=4。
 *
 * 跑法：node tests/test-rail-elide.mjs
 */
import { check, dom, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { Rail, paneStore, Z, railLayout } = pure
paneStore.reset()

const scroller = dom.document.createElement('div')
scroller.setAttribute('data-conversation-scroll', '')
scroller.rect = { top: 0, left: 0, width: 1000, height: 900 }
dom.body.appendChild(scroller)
const originalHitTest = dom.document.hitTest
dom.document.hitTest = () => scroller

const turn = (n) => ({ turn: n, seq: n * 10, endSeq: n * 10 + 5, time: n, prompt: `第${n}问`, compact: false, inherited: false, done: true })
const mainTurns = Array.from({ length: 12 }, (_, i) => turn(i + 1))
const ids = ['B1', 'B2', 'B3', 'B4']
const sessions = [
	{ id: 'P', cwd: '/x', title: '父会话', createdAt: 1, turns: mainTurns },
	...ids.map((id, i) => ({
		id, cwd: '/x', title: `分支${i + 1}`, parentId: 'P', forkTurn: 1, createdAt: 2 + i,
		checkout: { status: 'open', question: `追问${i + 1}`, nodes: {} },
		turns: [turn(2)],
	})),
]
const branches = ids.map((id, i) => ({ id, parent: 'P', status: 'open', question: `追问${i + 1}`, anchorTurn: 1, cutTurn: 1, title: `追问${i + 1}` }))
const listState = {
	current: 'P',
	ids: ['P', ...ids],
	byId: Object.fromEntries(sessions.map((s) => [s.id, { id: s.id, cwd: s.cwd, title: s.title, updatedAt: s.createdAt }])),
}
const snap = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const api = {
	list: snap(listState),
	status: snap(new Map()),
	workspaces: snap({ archivedSessionIds: [] }),
	// 按层数只看锚点 ±4 层：分支节点在层 2，主会话锚点在最深一轮 → 分支列全部被省略
	settings: snap({ values: { sidebarFold: false, railBand: 40, visibleMode: 'depth', visibleDepth: 4 }, user: {} }),
	reshape: async () => undefined,
	open: () => undefined,
	jump: () => undefined,
	conversation: async (id) => ({ id, title: 't', turns: [{ turn: 1, seq: 11, prompt: '完整提问-' + id, answer: '完整回答-' + id, done: true, compact: false }] }),
}
const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => {
	if (String(url).includes('/outlines')) {
		return { ok: true, status: 200, async json() { return { revision: 1, shape: {}, sessions, branches } } }
	}
	return { ok: false, status: 404, async json() { return { error: 'unexpected ' + url } } }
}

let card
try {
	card = mount(h(Rail, { api }))
	await tick(220)
	await tick(20)
	const railEl = card.find((el) => el.props['data-dsh-chat-tree-rail'] === '1')
	check(railEl !== undefined, '应能找到树壳')
	const pane = card.find((el) => el.props['data-dsh-chat-tree-pane'] === '1')
	check(pane !== undefined, '有分支时面板应出现')
	const railWidth = Number.parseFloat(railEl.style.width)
	const diag = window.__dshTree()
	// 整棵树图宽（maxColumn=4）算出的宽度，用来证明省略后确实收窄了
	const fullWidth = railLayout({ top: 0, left: 0, width: 1000, height: 900 }, 100, 5, 4, () => 11, Infinity, 26).railWidth
	check(diag['省掉几个'] > 0, `前提：应有节点被省略，实际 ${diag['省掉几个']}`)
	check(railWidth < fullWidth, `省略掉左侧分支列后导轨应比整棵树的 ${fullWidth}px 窄，实际 ${railWidth}px`)
	// 省略后可见的只有第 0 列（5 个主会话节点），导轨宽度应为 0 列宽（只留 edge）
	check(railWidth === fullWidth - 4 * 26, `应只扣掉 4 条分支列宽，实际 ${railWidth} vs ${fullWidth - 4 * 26}`)
	const treeLeft = 1600 - Number.parseFloat(railEl.style.right) - railWidth
	const paneRight = Number.parseFloat(pane.style.left) + Number.parseFloat(pane.style.width)
	check(treeLeft - paneRight === Z.gap, `面板右缘仍应距树壳 gap=${Z.gap}，实际 ${treeLeft - paneRight}`)
	// 关键：面板右缘到可见树（第 0 列）之间不应再空出被省略的列宽
	check(railWidth <= 40, `可见只剩第 0 列时树壳不该还按隐藏列撑宽，实际 ${railWidth}px`)
} finally {
	if (card) card.unmount()
	globalThis.fetch = originalFetch
	dom.document.hitTest = originalHitTest
}

report()
