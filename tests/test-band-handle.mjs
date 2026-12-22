/**
 * 分隔线手柄只在子对话面板真的显示时才画：没有分支时面板不显示、带子缩到
 * 树本身 + 两侧 gap，那条线也不该出现。
 *
 * 跑法：node tests/test-band-handle.mjs
 *
 * @module test-band-handle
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

const turn = (n) => ({ turn: n, seq: n * 10, endSeq: n * 10 + 5, time: n, prompt: `第${n}问`, compact: false, inherited: false, done: true })
// 只有一条主会话、没有任何分支：hasBranches 为 false
const sessions = [{ id: 'P', cwd: '/x', title: '父会话', createdAt: 1, turns: [turn(1)] }]
const listState = {
	current: 'P',
	ids: ['P'],
	byId: { P: { id: 'P', cwd: '/x', title: '父会话', updatedAt: 1 } },
}
const snap = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const api = {
	list: snap(listState),
	status: snap(new Map()),
	workspaces: snap({ archivedSessionIds: [] }),
	settings: snap({ values: { sidebarFold: false, railBand: 240 }, user: {} }),
	reshape: async () => undefined,
	open: () => {},
	jump: () => {},
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => {
	if (String(url).includes('/outlines')) {
		return { ok: true, status: 200, async json() { return { revision: 1, shape: {}, sessions } } }
	}
	return { ok: false, status: 404, async json() { return { error: 'unexpected ' + url } } }
}

const originalWarn = console.warn
const warnings = []
console.warn = (...args) => warnings.push(args.map(String).join(' '))

let card
try {
	card = mount(h(Rail, { api }))
	await tick(220)

	const handleOf = (root) => root.find((el) => typeof el.props.title === 'string' && /^对话树占位 \d+px，拖动调整$/.test(el.props.title))
	check(card.find((el) => el.props['data-dsh-chat-tree-rail'] === '1') !== undefined, '导轨外壳该挂出来')
	check(handleOf(card) === undefined, '没有分支时不该画分隔线手柄')
	const band = dom.document.head.children.find((node) => node.dataset && node.dataset.dshTree === 'band')
	check(band !== undefined, '带子仍该垫着（只是不画线）')
	check(/padding-right:62px/.test(band.textContent || ''), `没有分支时带子该缩到树本身 + 两侧 gap（22 + 2×20=62px），实际 ${band.textContent}`)
	check(warnings.filter((line) => /ReferenceError|is not defined/.test(line)).length === 0, '渲染过程不该有 ReferenceError')
} finally {
	if (card) card.unmount()
	globalThis.fetch = originalFetch
	dom.document.hitTest = originalHitTest
	scroller.remove()
	console.warn = originalWarn
}

report()
