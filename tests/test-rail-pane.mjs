/**
 * 右侧缩略面板：真的把 Rail 挂起来，点分支节点、点主对话节点（先定位面板）、关面板、打开会话、带子加宽。
 *
 * 跑法：node tests/test-rail-pane.mjs
 *
 * @module test-rail-pane
 */
import { check, dom, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { Rail, clearConversationCache, paneStore } = pure
clearConversationCache()

const scroller = dom.document.createElement('div')
scroller.setAttribute('data-conversation-scroll', '')
scroller.rect = { top: 0, left: 0, width: 1000, height: 900 }
dom.body.appendChild(scroller)
const originalHitTest = dom.document.hitTest
dom.document.hitTest = () => scroller

const turn = (n) => ({ turn: n, seq: n * 10, endSeq: n * 10 + 5, time: n, prompt: `第${n}问`, compact: false, inherited: false, done: true })
const branch = (id, status, question, anchorTurn) => ({ id, parent: 'P', status, question, anchorTurn, cutTurn: anchorTurn, title: question })
const sessions = [
	{ id: 'P', cwd: '/x', title: '父会话', createdAt: 1, turns: [turn(1)] },
	{ id: 'C-open', cwd: '/x', title: '追问-开', parentId: 'P', forkTurn: 1, createdAt: 2,
		checkout: { status: 'open', question: '开的问题', nodes: {} }, turns: [turn(2)] },
	{ id: 'C-merged', cwd: '/x', title: '追问-并', parentId: 'P', forkTurn: 1, createdAt: 3,
		checkout: { status: 'merged', question: '并的问题', nodes: { 'C-merged:3': 'merged' } }, turns: [turn(3)] },
	{ id: 'C-discarded', cwd: '/x', title: '追问-丢', parentId: 'P', forkTurn: 1, createdAt: 4,
		checkout: { status: 'discarded', question: '丢的问题', nodes: {} }, turns: [turn(4)] },
	// 不在 listState.ids / 图上，只在 outlines.sessions 与账本里：用于 W-5 的前景缺席回退
	{ id: 'C-hidden', cwd: '/x', title: '隐藏分支', parentId: 'P', forkTurn: 1, createdAt: 5,
		checkout: { status: 'merged', question: '隐藏问题', nodes: {} }, turns: [turn(5)] },
]
const branches = [
	branch('C-open', 'open', '开的问题', 1),
	branch('C-merged', 'merged', '并的问题', 1),
	branch('C-discarded', 'discarded', '丢的问题', 1),
	branch('C-hidden', 'merged', '隐藏问题', 1),
]
const listState = {
	current: 'P',
	ids: ['P', 'C-open', 'C-merged', 'C-discarded', 'C-listonly'],
	byId: {
		...Object.fromEntries(sessions.map((s) => [s.id, { id: s.id, cwd: s.cwd, title: s.title, updatedAt: s.createdAt }])),
		'C-listonly': { id: 'C-listonly', cwd: '/x', title: '列表标题', updatedAt: 9 },
	},
}
const snap = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const events = []
const opened = []
const jumped = []
const api = {
	list: snap(listState),
	status: snap(new Map()),
	workspaces: snap({ archivedSessionIds: [] }),
	settings: snap({ values: { sidebarFold: false, railBand: 40 }, user: {} }),
	reshape: async () => undefined,
	open: (id) => opened.push(id),
	jump: (...args) => jumped.push(args),
	conversation: async (id) => {
		events.push(id)
		return { id, title: 't', turns: [{ turn: 1, seq: 11, prompt: `完整提问-${id}`, answer: `完整回答-${id}`, done: true, compact: false }] }
	},
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => {
	if (String(url).includes('/outlines')) {
		return { ok: true, status: 200, async json() { return { revision: 1, shape: {}, sessions, branches } } }
	}
	return { ok: false, status: 404, async json() { return { error: 'unexpected ' + url } } }
}

const bandStyles = () => dom.document.head.children.filter((node) => node.dataset && node.dataset.dshTree === 'band')
const padRight = () => {
	const style = bandStyles()[0]
	if (style === undefined) return 0
	const match = /padding-right:(\d+)px/.exec(style.textContent || '')
	return match === null ? 0 : Number(match[1])
}
const hitSpans = (card) => card.findAll((el) => el.tag === 'span' && typeof el.props.onClick === 'function' && el.style.position === 'absolute' && el.style.width === '26px')
const paneOf = (card) => card.find((el) => el.props['data-dsh-chat-tree-pane'] === '1')
const handleOf = (card) => card.find((el) => typeof el.props.title === 'string' && /^对话树占位 \d+px，拖动调整$/.test(el.props.title))

let card
try {
	card = mount(h(Rail, { api }))
	await tick(220)
	await tick(20)

	// 有分支、带子够宽 → 面板自动展开并默认选中 open 追问
	const pane = paneOf(card)
	check(pane !== undefined, '有分支时该出现右侧分支面板')
	check(handleOf(card) !== undefined, '面板显示时分隔线该在')
	check(paneStore.getState().sessionId === 'C-open', `默认该选中 open 追问，实际 ${paneStore.getState().sessionId}`)

	// B-1：已有分支的会话里刚发追问（tail-ask 已 select 新分支，旧 outlines 还不认识它）时，选中不能被旧默认值覆盖
	paneStore.select('C-new', 2)
	await tick(30)
	check(paneStore.getState().sessionId === 'C-new', `tail-ask 选中的新分支不该被旧默认值覆盖，实际 ${paneStore.getState().sessionId}`)
	paneStore.select('C-open', 1)
	await tick(20)
	check(dom.document.head.children.some((node) => node.dataset && node.dataset.dshTree === 'band' && /padding-right:(\d+)px/.test(node.textContent || '')), '面板显示时该给宿主垫带子')
	const wide = padRight()
	check(wide > 40, `面板显示时应把带子从 40 自动加宽，实际 ${wide}`)
	check(card.find((el) => String(el.textContent || '').includes('完整提问-C-open')) !== undefined, '面板该显示选中分支的完整对话')
	check(card.find((el) => String(el.textContent || '').includes('共 1 轮 · 仅这条分支自己的对话')) !== undefined, '面板该显示自己的轮数说明')
	check(card.find((el) => el.props['data-dsh-chat-tree-selected'] === '1') !== undefined, '选中的分支节点该有高亮属性')
	const railEl = card.find((el) => el.props['data-dsh-chat-tree-rail'] === '1')
	check(railEl !== undefined, '应能找到树壳（data-dsh-chat-tree-rail）')
	const treeLeft = 1600 - Number.parseFloat(railEl.style.right) - Number.parseFloat(railEl.style.width)
	const paneRight = Number.parseFloat(pane.style.left) + Number.parseFloat(pane.style.width)
	check(treeLeft - paneRight === pure.Z.gap, `面板右缘到树左缘应为 gap=${pure.Z.gap}，实际 ${treeLeft - paneRight}`)
	check(Number.parseFloat(pane.style.width) >= pure.PANE_MIN, `面板宽度至少应为 PANE_MIN=${pure.PANE_MIN}，实际 ${pane.style.width}`)
	check(Number.parseFloat(pane.style.left) + Number.parseFloat(pane.style.width) === treeLeft - pure.Z.gap, `面板右缘到树左缘应恒为 gap=${pure.Z.gap}，实际 ${treeLeft - paneRight}`)

	const hits = hitSpans(card)
	check(hits.length === 5, `树上 5 个节点（空根 + 主对话 1 轮 + 3 分支）该各有一个 26px 命中区，实际 ${hits.length}`)

	// 依次点 5 个命中区：全部只在右侧面板定位（不 jump / open）。
	// 当前会话的节点也进面板；空根节点 turn 为 null，其余按各自节点的轮次。
	const pairs = []
	for (const hit of hits) {
		const beforeJump = jumped.length
		const beforeOpen = opened.length
		paneStore.select('C-open', 1)
		await tick()
		card.fire(hit, 'onClick')
		await tick(10)
		check(jumped.length === beforeJump, '点树节点本身不该直接 api.jump（应由右侧面板触发）')
		check(opened.length === beforeOpen, '点树节点本身不该直接 api.open（应由右侧面板触发）')
		const state = paneStore.getState()
		pairs.push([state.sessionId, state.turn])
	}
	const pairKeys = new Set(pairs.map((pair) => JSON.stringify(pair)))
	check(pairs.length === 5 && pairKeys.size === 5
		&& pairKeys.has(JSON.stringify(['P', null]))
		&& pairKeys.has(JSON.stringify(['P', 1]))
		&& pairKeys.has(JSON.stringify(['C-open', 2]))
		&& pairKeys.has(JSON.stringify(['C-merged', 3]))
		&& pairKeys.has(JSON.stringify(['C-discarded', 4])),
		`五个节点点击该分别选中对应会话与轮次，实际 ${JSON.stringify(pairs)}`)
	check(paneStore.getState().hidden === false, '点节点后面板应保持展开')

	// 点主对话节点：面板显示当前会话的完整对话，高亮被点的那一轮，并带「当前」徽标与说明
	const mainAt = pairs.findIndex((pair) => pair[0] === 'P' && pair[1] === 1)
	paneStore.select('C-open', 1)
	await tick()
	card.fire(hits[mainAt], 'onClick')
	await tick(30)
	check(card.find((el) => String(el.textContent || '').includes('完整提问-P')) !== undefined, '点主对话节点后右侧面板该显示当前会话的完整对话')
	check(card.find((el) => String(el.textContent || '').includes('共 1 轮 · 当前会话')) !== undefined, '当前会话面板该显示「共 N 轮 · 当前会话」')
	check(card.find((el) => String(el.textContent || '') === '当前') !== undefined, '当前会话面板徽标该是「当前」')
	check(card.findAll((el) => el.props['data-dsh-chat-tree-selected'] === '1').length === 1, '当前会话选中只该高亮被点的那一个节点')
	paneStore.select('P', null)
	await tick(20)
	check(card.findAll((el) => el.props['data-dsh-chat-tree-selected'] === '1').length === 1, '选中空根节点（turn=null）也只该高亮空根节点')
	// 再从面板触发主会话跳转：api.jump('P', 1, 11)
	paneStore.select('P', 1)
	await tick(30)
	const mainJump = card.byTitle('在对话中打开并跳到选中的这一轮')
	check(mainJump !== undefined, '当前会话面板该有「跳到对话」按钮')
	const beforeMainJump = jumped.length
	card.fire(mainJump, 'onClick')
	check(jumped.length === beforeMainJump + 1 && JSON.stringify(jumped[jumped.length - 1]) === JSON.stringify(['P', 1, 11]), `点当前会话面板的跳到对话应调 api.jump('P', 1, 11)，实际 ${JSON.stringify(jumped)}`)
	const beforeMainOpen = opened.length
	check(opened.length === beforeMainOpen, '当前会话跳转不该走 api.open')
	const mainTurnJump = card.byTitle('跳到第 1 轮')
	check(mainTurnJump !== undefined, '当前会话面板每轮该有「跳到这轮」按钮')
	const beforeMainTurnJump = jumped.length
	card.fire(mainTurnJump, 'onClick')
	check(jumped.length === beforeMainTurnJump + 1 && JSON.stringify(jumped[jumped.length - 1]) === JSON.stringify(['P', 1, 11]), `点当前会话的跳到这轮应调 api.jump('P', 1, 11)，实际 ${JSON.stringify(jumped)}`)

	// 面板切到某个分支后内容跟着变
	paneStore.select('C-merged', 1)
	await tick(10)
	check(paneStore.getState().sessionId === 'C-merged', '选 C-merged 后 paneStore 该更新')
	check(card.find((el) => String(el.textContent || '').includes('完整提问-C-merged')) !== undefined, '切分支后面板内容该换成该分支的完整对话')
	check(card.find((el) => String(el.textContent || '').includes('已并回')) !== undefined, '并回分支该显示已并回状态')

	// 关闭按钮 → dismiss，带子回到用户设定值
	const close = card.byTitle('关闭面板')
	check(close !== undefined, '面板该有关闭按钮')
	card.fire(close, 'onClick')
	await tick(20)
	check(paneStore.getState().hidden === true, '点关闭按钮后 paneStore.hidden 应为 true')
	check(paneOf(card) === undefined, '关闭面板后面板该从 DOM 消失')
	check(handleOf(card) === undefined, '关闭面板后分隔线不该还画着')
	check(padRight() === 40, `关闭面板后带子应回到 40，实际 ${padRight()}`)
	check(card.findAll((el) => el.props['data-dsh-chat-tree-selected'] === '1').length === 0, '关闭面板后分支节点不该还带选中属性')
	check(card.findAll((el) => typeof el.style.boxShadow === 'string' && el.style.boxShadow.includes('0 0 0 2px')).length === 0, '关闭面板后分支节点不该还带选中 ring')

	// 再点分支节点 → 面板恢复
	const hits2 = hitSpans(card)
	check(hits2.length === 5, '关闭面板后树节点仍该在')
	for (const hit of hits2) {
		const beforeJump = jumped.length
		const beforeOpen = opened.length
		card.fire(hit, 'onClick')
		await tick(10)
		if (jumped.length === beforeJump && opened.length === beforeOpen) {
			check(paneStore.getState().hidden === false, '再点分支节点应重新展开面板')
			check(paneOf(card) !== undefined, '再点分支节点后面板该重新出现')
			check(handleOf(card) !== undefined, '重开面板后分隔线该回来')
			check(card.find((el) => el.props['data-dsh-chat-tree-selected'] === '1') !== undefined, '重开面板后选中高亮应恢复')
			check(card.find((el) => typeof el.style.boxShadow === 'string' && el.style.boxShadow.includes('0 0 0 2px')) !== undefined, '重开面板后选中 ring 应恢复')
			break
		}
	}

	// 跳到对话：选中轮在自己的会话里 → api.jump(分支, turn, seq)，而不是只 open
	paneStore.select('C-open', 1)
	await tick(30)
	const jumpBtn = card.byTitle('在对话中打开并跳到选中的这一轮')
	check(jumpBtn !== undefined, '普通分支面板该有「跳到对话」按钮')
	const beforeJump = jumped.length
	card.fire(jumpBtn, 'onClick')
	check(jumped.length === beforeJump + 1 && JSON.stringify(jumped[jumped.length - 1]) === JSON.stringify(['C-open', 1, 11]), `点跳到对话该调 api.jump('C-open', 1, 11)，实际 ${JSON.stringify(jumped)}`)
	const beforeOpen = opened.length
	check(opened.length === beforeOpen, '有可跳目标时不该退化成只 api.open')
	// 每轮自己的「跳到这轮」
	const turnJump = card.byTitle('跳到第 1 轮')
	check(turnJump !== undefined, '每轮该有「跳到这轮」按钮')
	const beforeTurnJump = jumped.length
	card.fire(turnJump, 'onClick')
	check(jumped.length === beforeTurnJump + 1 && JSON.stringify(jumped[jumped.length - 1]) === JSON.stringify(['C-open', 1, 11]), `点跳到这轮该调 api.jump('C-open', 1, 11)，实际 ${JSON.stringify(jumped)}`)

	// W-5：选中的分支不在图上（只在账本 + outlines.sessions 里）时，标题/状态/打开会话仍保留
	paneStore.select('C-hidden', 2)
	await tick(30)
	check(paneStore.getState().sessionId === 'C-hidden', `应能选中图外的 C-hidden，实际 ${paneStore.getState().sessionId}`)
	check(card.find((el) => String(el.textContent || '').includes('完整提问-C-hidden')) !== undefined, '图外分支仍应拉取并显示完整对话')
	check(card.find((el) => String(el.textContent || '').includes('已并回')) !== undefined, '图外分支应保留账本状态「已并回」')
	check(card.find((el) => String(el.textContent || '').includes('隐藏问题')) !== undefined, '图外分支标题应回退到 record.question/session.title')
	const hiddenOpen = card.byTitle('打开这条分支的会话')
	check(hiddenOpen !== undefined, '图外分支选中轮不在自己的会话里时该保留「打开会话」回退按钮')
	const beforeHiddenOpen = opened.length
	card.fire(hiddenOpen, 'onClick')
	check(opened.length === beforeHiddenOpen + 1 && opened[opened.length - 1] === 'C-hidden', `图外分支点打开会话应调 api.open('C-hidden')，实际 ${JSON.stringify(opened)}`)

	// W-5：只有 listState 会话条目的回退：标题仍显示（没有 record 就按普通分支徽标）
	paneStore.select('C-listonly', 1)
	await tick(30)
	check(card.find((el) => String(el.textContent || '').includes('列表标题')) !== undefined, '只有 listState 条目的选中分支应显示会话标题')

	// 带子拖宽（railBand=600，聊天区 1000 → 未超 80% 上限 800）→ 面板跟着变宽，且左右留白相等（居中在分隔线与树之间）
	const narrowPaneWidth = Number.parseFloat(pane.style.width)
	card.unmount()
	card = undefined
	paneStore.reset()
	const wideApi = { ...api, settings: snap({ values: { sidebarFold: false, railBand: 600 }, user: {} }) }
	card = mount(h(Rail, { api: wideApi }))
	await tick(220)
	await tick(20)
	const widePane = paneOf(card)
	check(widePane !== undefined, '带子加宽后面板仍应显示')
	const wideRail = card.find((el) => el.props['data-dsh-chat-tree-rail'] === '1')
	const wideRailWidth = Number.parseFloat(wideRail.style.width)
	const wideTreeLeft = 1600 - Number.parseFloat(wideRail.style.right) - wideRailWidth
	const widePaneWidth = Number.parseFloat(widePane.style.width)
	const widePaneLeft = Number.parseFloat(widePane.style.left)
	const boxRight = 1600 + pure.Z.gap - Number.parseFloat(wideRail.style.right)
	const bandLeft = boxRight - 600
	check(widePaneWidth > narrowPaneWidth, `railBand 拖宽后面板宽度应跟着变大：窄 ${narrowPaneWidth} → 宽 ${widePaneWidth}`)
	check(widePaneWidth === 600 - wideRailWidth - 3 * pure.Z.gap, `面板宽度应 = 600 - 树宽 - 3×gap，实际 ${widePaneWidth} (树宽=${wideRailWidth})`)
	check(widePaneLeft - bandLeft === pure.Z.gap, `面板左缘到分隔线应留 gap=${pure.Z.gap}，实际 ${widePaneLeft - bandLeft}`)
	check(wideTreeLeft - (widePaneLeft + widePaneWidth) === pure.Z.gap, `面板右缘到树左缘应留 gap=${pure.Z.gap}，实际 ${widePaneLeft + widePaneWidth} / ${wideTreeLeft}`)

	// 面板关掉后对话区要铺满（用户 2026-12-19）：带子不再按 railBand=600 占着，缩到树本身 + 左右 gap
	const closeWide = card.byTitle('关闭面板')
	check(closeWide !== undefined, '宽带给面板该有关闭按钮')
	card.fire(closeWide, 'onClick')
	await tick(20)
	const closedPad = padRight()
	check(closedPad === wideRailWidth + 2 * pure.Z.gap, `关闭面板后带子应缩到树宽 + 2×gap=${wideRailWidth + 2 * pure.Z.gap}，实际 ${closedPad}`)
	check(closedPad < 600, `关闭面板后带子不该继续占 railBand=600，实际 ${closedPad}`)
} finally {
	if (card) card.unmount()
	globalThis.fetch = originalFetch
	dom.document.hitTest = originalHitTest
}

report()
