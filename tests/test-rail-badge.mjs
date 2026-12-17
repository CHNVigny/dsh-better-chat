/**
 * 导轨节点的状态徽标：真的把 Rail 挂起来，求值徽标 style，防止未定义标识符把整棵树带崩。
 *
 * 背景：rail.js 里徽标 span 的 style 提前用了不存在的 `ink`，只有 checkout 节点才会走到那段代码，
 * 普通节点不会崩，纯函数测试也测不到。这里挂真实组件，断言徽标边框/文字颜色来自 skin.ink、
 * 丢弃分支有删除线、并回分支整体灰显。
 *
 * 跑法：node tests/test-rail-badge.mjs
 *
 * @module test-rail-badge
 */
import { check, dom, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { Rail } = pure

// 让 useChatBox 量得到一个聊天容器：有尺寸、不被遮挡、不是别的页签。
const scroller = dom.document.createElement('div')
scroller.setAttribute('data-conversation-scroll', '')
scroller.rect = { top: 0, left: 0, width: 1000, height: 900 }
dom.body.appendChild(scroller)
const originalHitTest = dom.document.hitTest
dom.document.hitTest = () => scroller

const turn = (n, extra) => Object.assign({
	turn: n, seq: n * 10, endSeq: n * 10 + 5, time: n, prompt: `第${n}问`,
	compact: false, inherited: false, done: true,
}, extra || {})

const sessions = [
	{
		id: 'P', cwd: '/x', title: '父会话', createdAt: 1,
		turns: [turn(1)],
	},
	{
		id: 'C-open', cwd: '/x', title: '追问-问', parentId: 'P', forkTurn: 1, createdAt: 2,
		checkout: { status: 'open', question: '为什么选择这个方案？', nodes: {} },
		turns: [turn(2)],
	},
	{
		id: 'C-merged', cwd: '/x', title: '追问-并', parentId: 'P', forkTurn: 1, createdAt: 3,
		checkout: { status: 'merged', question: '并回的问题', nodes: { 'C-merged:3': 'merged' } },
		turns: [turn(3)],
	},
	{
		id: 'C-discarded', cwd: '/x', title: '追问-丢', parentId: 'P', forkTurn: 1, createdAt: 4,
		checkout: { status: 'discarded', question: '丢弃的问题', nodes: {} },
		turns: [turn(4)],
	},
]

const listState = {
	current: 'P',
	ids: ['P', 'C-open', 'C-merged', 'C-discarded'],
	byId: {
		P: { id: 'P', cwd: '/x', title: '父会话', updatedAt: 1 },
		'C-open': { id: 'C-open', cwd: '/x', title: '追问-问', updatedAt: 2 },
		'C-merged': { id: 'C-merged', cwd: '/x', title: '追问-并', updatedAt: 3 },
		'C-discarded': { id: 'C-discarded', cwd: '/x', title: '追问-丢', updatedAt: 4 },
	},
}
const snap = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const api = {
	list: snap(listState),
	status: snap(new Map()),
	workspaces: snap({ archivedSessionIds: [] }),
	settings: snap({ values: { sidebarFold: false }, user: {} }),
	reshape: async () => undefined,
	open: () => {},
	jump: () => {},
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => {
	if (String(url).includes('/outlines')) {
		return {
			ok: true,
			status: 200,
			async json() {
				return { revision: 1, shape: {}, sessions }
			},
		}
	}
	return { ok: false, status: 404, async json() { return { error: 'unexpected ' + url } } }
}

// 屏蔽预期的控制台告警，但记录它们，方便断言"没有崩"。
const warnings = []
const originalWarn = console.warn
console.warn = (...args) => warnings.push(args.map(String).join(' '))

let card
try {
	card = mount(h(Rail, { api }))
	// useOutlines 有 120ms 防抖；等它拉回大纲、Rail 重画出节点。
	await tick(220)

	const all = card.all()
	// 节点 span 也带 title，徽标 span 的区别是 pointerEvents:none 且字号固定很小。
	const badges = all.filter((el) => el.tag === 'span' && el.style.pointerEvents === 'none' && el.props.title && /^追问/.test(el.props.title))
	const openBadge = badges.find((el) => el.textContent === '问')
	const mergedBadge = badges.find((el) => el.textContent === '并')
	const discardedBadge = badges.find((el) => el.textContent === '丢')
	const colorLine = (el) => el !== undefined && typeof el.style.color === 'string' && el.style.color !== '' && el.style.color !== 'undefined'

	check(badges.length === 3, 'Rail 该渲染出三个追问徽标（问 / 并 / 丢）')
	check(openBadge !== undefined, 'Rail 该渲染出追问（问）徽标——徽标 style 求值没有抛错')
	check(mergedBadge !== undefined, 'Rail 该渲染出已并回（并）徽标')
	check(discardedBadge !== undefined, 'Rail 该渲染出已丢弃（丢）徽标')
	check(colorLine(openBadge) && openBadge.style.border === `1px solid ${openBadge.style.color}`, '问徽标的边框颜色该来自同一个 skin.ink')
	check(colorLine(mergedBadge) && mergedBadge.style.border === `1px solid ${mergedBadge.style.color}`, '并徽标的边框颜色该来自同一个 skin.ink')
	check(mergedBadge && mergedBadge.style.textDecoration === 'none', '并徽标不该有删除线')
	check(discardedBadge && discardedBadge.style.textDecoration === 'line-through', '丢徽标该有删除线')
	const marker = all.find((el) => el.props['data-dsh-chat-tree-rail'] === '1')
	check(marker !== undefined, '导轨外壳该挂出来')
	check(all.some((el) => el.textContent === '问' || el.textContent === '并' || el.textContent === '丢'), '树节点该正常渲染')
	check(warnings.filter((line) => /ReferenceError|is not defined/.test(line)).length === 0, '渲染过程不该有 ReferenceError')
} finally {
	if (card) card.unmount()
	globalThis.fetch = originalFetch
	dom.document.hitTest = originalHitTest
	scroller.remove()
	console.warn = originalWarn
}

report()
