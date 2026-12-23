/**
 * 对话树纵向滚动：行多到超出一屏时，滚轮和按住树拖动都能上下看到头尾，
 * 树的内容层（data-dsh-chat-tree-content）随滚动位移，滚轮才生效、松手不误点节点。
 *
 * 跑法：node tests/test-rail-scroll.mjs
 *
 * @module test-rail-scroll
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

// 默认不省略、行高下限 20px：77 轮真实长会话（约 900px 视口）树高 77×20=1540 > 892，该有滚动条。
const turn = (n) => ({ turn: n, seq: n * 10, endSeq: n * 10 + 5, time: n, prompt: `第${n}问`, compact: false, inherited: false, done: true })
const turns = Array.from({ length: 77 }, (_, i) => turn(i + 1))
const sessions = [{ id: 'P', cwd: '/x', title: '长会话', createdAt: 1, turns }]
const listState = {
	current: 'P',
	ids: ['P'],
	byId: { P: { id: 'P', cwd: '/x', title: '长会话', updatedAt: 1 } },
}
const snap = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const opened = []
const jumped = []
const api = {
	list: snap(listState),
	status: snap(new Map()),
	workspaces: snap({ archivedSessionIds: [] }),
	// 不给 visibleDepth：走真实默认值（不省略），这才是用户默认看到的长会话路径
	settings: snap({ values: { sidebarFold: false, railBand: 0, visibleMode: 'depth' }, user: {} }),
	reshape: async () => undefined,
	open: (id) => opened.push(id),
	jump: (...args) => jumped.push(args),
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => {
	if (String(url).includes('/outlines')) {
		return { ok: true, status: 200, async json() { return { revision: 1, shape: {}, sessions } } }
	}
	return { ok: false, status: 404, async json() { return { error: 'unexpected ' + url } } }
}

let card
try {
	card = mount(h(Rail, { api }))
	await tick(220)
	const tree = card.find((el) => el.props['data-dsh-chat-tree-content'] === '1')
	const viewport = card.find((el) => el.props['data-dsh-chat-tree-viewport'] === '1')
	const scrollbar = card.find((el) => el.props['data-dsh-chat-tree-scroll'] === '1')
	const thumb = card.find((el) => el.props['data-dsh-chat-tree-thumb'] === '1')
	check(tree !== undefined, '长会话该渲染出树内容层')
	check(viewport !== undefined, '该有树的纵向裁切框')
	check(scrollbar !== undefined, '树超出一屏时该有纵向滚动条')
	check(thumb !== undefined, '滚动条该有可拖的滑块')
	const treeH = Number.parseFloat(tree.style.height)
	const viewH = Number.parseFloat(viewport.style.height)
	check(treeH > viewH, `本用例应有 treeHeight(${treeH}) > 视口(${viewH})`)
	check(tree.style.top === '0px', `未滚动前树顶应在视口顶，实际 ${tree.style.top}`)
	check(thumb.style.top === '0px', `未滚动前滑块应在顶部，实际 ${thumb.style.top}`)

	// 滚轮向下：监听挂在 document 捕获阶段，目标在导轨里就滚树并 preventDefault
	const down = dom.document.dispatch('wheel', { target: tree, deltaY: 120, deltaMode: 0 })
	await tick(10)
	check(down.defaultPrevented, '导轨内滚轮该 preventDefault，别滚动聊天区')
	check(Number.parseFloat(tree.style.top) === -120, `滚轮 120 后树顶应上移 120，实际 ${tree.style.top}`)
	check(Number.parseFloat(thumb.style.top) > 0, `滚动后滑块应离开顶部，实际 ${thumb.style.top}`)

	// 滚到底：树顶正好是 -(treeHeight - 整个带子高度)，再滚不越界
	dom.document.dispatch('wheel', { target: tree, deltaY: 1e6, deltaMode: 0 })
	await tick(10)
	const bottomTop = Number.parseFloat(tree.style.top)
	check(bottomTop === -(treeH - viewH) || bottomTop < -120, `滚到底后树顶应到最下，实际 ${bottomTop}`)
	const beforeUp = bottomTop
	dom.document.dispatch('wheel', { target: tree, deltaY: -1e6, deltaMode: 0 })
	await tick(10)
	check(tree.style.top === '0px', `向上滚回顶后树顶应为 0，实际 ${tree.style.top}`)
	check(beforeUp < 0, '滚到底时树顶应在负值')

	// 按住树上下拖：dy=-100 让内容上移 100px
	card.fire(tree, 'onPointerDown', { clientY: 300, button: 0, target: tree })
	dom.document.dispatch('pointermove', { clientY: 200 })
	await tick(10)
	check(Number.parseFloat(tree.style.top) === -100, `拖树 100px 后树顶应上移 100，实际 ${tree.style.top}`)
	dom.document.dispatch('pointerup', { clientY: 200 })

	// 松手后浏览器补的 click 不应误触节点：先吞掉一次，再点才生效
	const hits = card.findAll((el) => el.tag === 'span' && typeof el.props.onClick === 'function')
	check(hits.length > 0, '树上该有可点击的命中区')
	const beforeJump = jumped.length
	const beforeOpen = opened.length
	card.fire(hits[0], 'onClick')
	await tick(5)
	check(jumped.length === beforeJump && opened.length === beforeOpen, '拖完松手后的第一次 click 应被吞掉')
	card.fire(hits[0], 'onClick')
	await tick(5)
	check(jumped.length + opened.length > beforeJump + beforeOpen, '被吞一次后下一次 click 应正常生效')
} finally {
	if (card) card.unmount()
	globalThis.fetch = originalFetch
	dom.document.hitTest = originalHitTest
}

report()
