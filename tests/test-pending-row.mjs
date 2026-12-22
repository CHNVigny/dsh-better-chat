/**
 * dsh-chat-tree —— 尾部追问入口与待注入占位行。
 *
 * 覆盖：
 *   · ownsLastTurn：owner.seq 对 closingSeq 优先，owner.turn 是 TurnLocation 对象时兜底
 *   · pendingRowsFor：只对目标会话的最后已完成轮、空闲显示；已消费的 merge 不显示
 *   · pendingText：来源分支追问摘要截断 + 节点数
 *   · PendingRow / AskTail 组件：占位行文案与展开预览、追问入口在分支/子代理会话上隐藏
 *
 * 跑法：node tests/test-pending-row.mjs
 *
 * @module test-pending-row
 */

import { check, h, loadClientPure, mount, report, tick } from './test-kit.mjs'

const pure = await loadClientPure()
const { ownsLastTurn, pendingRowsFor, pendingText, PendingRow, AskTail, askErrorText, checkoutStore, paneStore } = pure

const textOf = (el) => (el && typeof el.textContent === 'string' ? el.textContent : '')
/** 真实宿主的 TurnLocation 形状（owner.turn 是对象，不是数字）。 */
const turnLoc = (turn) => ({ turn, start: 1, end: 2, status: 'completed', steps: [], data: {} })
const allText = (card) => card.all().map(textOf).join(' | ')

function outline(extra) {
	const main = Object.assign({
		id: 'main', title: '主会话', cwd: '/x', turns: [
			{ turn: 1, seq: 10, closingSeq: 10, endSeq: 12, prompt: '第一问', answer: '第一答', done: true, inherited: false, rewound: false },
		],
	}, (extra && extra.main) || {})
	const sessions = [main]
	if (extra && extra.sessions) sessions.push(...extra.sessions)
	return { cwd: '/x', sessions, branches: [], merges: [], revision: 1, ...((extra && extra.top) || {}) }
}

console.log('用例 1：ownsLastTurn —— owner.seq 对 closingSeq 优先，TurnLocation 兜底')
{
	const entry = { turn: 2, closingSeq: 55 }
	check(ownsLastTurn(entry, { turn: turnLoc(2), seq: 55 }) === true, '真实 TurnLocation + seq 对上就 true')
	check(ownsLastTurn(entry, { turn: turnLoc(2), seq: 999 }) === true, 'seq 对不上时退回 owner.turn.turn')
	check(ownsLastTurn(entry, { turn: turnLoc(3), seq: 55 }) === true, 'seq 对上即命中（设计稿按 owner.seq 找轮）')
	check(ownsLastTurn(entry, { turn: turnLoc(3), seq: 54 }) === false, 'seq 与轮次都对不上 false')
	check(ownsLastTurn(entry, { seq: 55 }) === true, '没有 turn 对象时用 seq 对 closingSeq')
	check(ownsLastTurn(entry, { seq: 54 }) === false, 'closingSeq 对不上 false')
	check(ownsLastTurn(entry, { turn: turnLoc(2) }) === true, '没有 seq 时退回 owner.turn.turn')
	check(ownsLastTurn(entry, { turn: 2 }) === true, '兼容旧的数字 turn')
	check(ownsLastTurn({ turn: 2 }, { turn: turnLoc(2) }) === true, 'entry 没有 closingSeq 时退回数字 turn')
	check(ownsLastTurn({ turn: 2 }, { seq: 55 }) === false, 'entry 没有 closingSeq 且 owner 没有 turn 时 false')
	check(ownsLastTurn(null, { turn: turnLoc(2) }) === false && ownsLastTurn(entry, null) === false, '非对象 false')
}

console.log('用例 2：pendingRowsFor 的显示条件')
{
	const merge = { id: 'm1', target: 'main', branch: 'b1', nodes: [3, 4], text: '注入文本' }
	const branches = [{ id: 'b1', parent: 'main', cutTurn: 1, question: '追问摘要' }]
	const base = outline({ top: { branches, merges: [merge] } })
	const owner = { turn: turnLoc(1), seq: 10 }
	check(pendingRowsFor(base, 'main', owner).length === 1, '目标会话、空闲、最后一轮已完成、owner 命中 → 显示')
	check(pendingRowsFor(base, 'other', owner).length === 0, '别的会话不显示')
	check(pendingRowsFor(base, 'main', { turn: turnLoc(2), seq: 99 }).length === 0, 'owner 不对不显示')
	check(pendingRowsFor(outline({ main: { running: true }, top: { branches, merges: [merge] } }), 'main', owner).length === 0, '会话在跑不显示')
	check(pendingRowsFor(outline({ main: { turns: [{ turn: 1, seq: 10, done: false, inherited: false }] }, top: { branches, merges: [merge] } }), 'main', owner).length === 0, '最后一轮没完成不显示')
	check(pendingRowsFor(outline({ main: { checkout: { status: 'open', cutTurn: 1, question: 'q', nodes: {} } }, top: { branches, merges: [merge] } }), 'main', owner).length === 1, '追问分支也可以成为并回目标')
	check(pendingRowsFor(outline({ top: { branches, merges: [Object.assign({}, merge, { consumedAt: 123 })] } }), 'main', owner).length === 0, '已消费的 merge 不显示')
	check(pendingRowsFor(outline({ top: { branches, merges: [{ id: 'm2', target: 'main', branch: 'b1', nodes: [2], consumedAt: null }] } }), 'main', owner).length === 1, 'consumedAt:null 仍算 pending')
	check(pendingRowsFor(base, 'main', undefined).length === 0, '没有 owner 不显示')
	check(pendingRowsFor(undefined, 'main', owner).length === 0, '没有 outlines 不显示')
	const multi = outline({ top: { branches, merges: [merge, { id: 'm3', target: 'main', branch: 'b1', nodes: [5] }] } })
	check(pendingRowsFor(multi, 'main', owner).length === 2, '同一目标多条 pending 都返回')
}

console.log('用例 3：pendingText 文案与摘要截断')
{
	const branches = [{ id: 'b1', parent: 'main', cutTurn: 1, question: '这是一个特别特别长的追问摘要需要被截断显示不然会把一行撑爆掉' }]
	const outlines = { branches }
	const text = pendingText({ id: 'm1', target: 'main', branch: 'b1', nodes: [3, 4] }, outlines)
	check(text.startsWith('⏳ 待注入 · 来自分支「') && text.endsWith('」· 2 个节点'), `文案格式对：${text}`)
	check(text.includes('这是一个特别特别长的追问摘要需要被截断显示不然会…'), `追问摘要截到 24 字 + 省略号：${text}`)
	const short = pendingText({ id: 'm2', target: 'main', branch: 'b1', nodes: [] }, { branches: [{ id: 'b1', question: '短追问' }] })
	check(short === '⏳ 待注入 · 来自分支「短追问」· 0 个节点', `短摘要原样：${short}`)
	const missing = pendingText({ id: 'm3', target: 'main', branch: 'nope', nodes: [1] }, { branches: [] })
	check(missing.includes('（无摘要）'), `找不到分支用占位：${missing}`)
	const noNodeList = pendingText({ id: 'm4', target: 'main', branch: 'b1' }, { branches: [{ id: 'b1', question: 'q' }] })
	check(noNodeList.endsWith('· 0 个节点'), 'nodes 缺省算 0')
}

console.log('用例 4：PendingRow 组件 —— 占位行与展开预览')
{
	const branches = [{ id: 'b1', parent: 'main', cutTurn: 1, question: '追问' }]
	const outlines = { branches, merges: [] }
	const merges = [{ id: 'm1', target: 'main', branch: 'b1', nodes: [3], text: '第一条注入文本' }]
	const card = mount(h(PendingRow, { outlines, merges }))
	check(card.find((el) => el.props['data-dsh-chat-tree-pending'] === '1') !== undefined, '有占位行根节点')
	check(allText(card).includes('待注入 · 来自分支「追问」· 1 个节点'), '文案在')
	check(allText(card).includes('插件'), '带「插件」小标签')
	const row = card.find((el) => typeof el.props.onClick === 'function')
	card.fire(row, 'onClick', { stopPropagation() {} })
	check(allText(card).includes('第一条注入文本'), '点一下展开注入文本预览')
	card.fire(row, 'onClick', { stopPropagation() {} })
	check(!allText(card).includes('第一条注入文本'), '再点一下收起')
	card.unmount()
	const empty = mount(h(PendingRow, { outlines, merges: [] }))
	check(empty.find((el) => el.props['data-dsh-chat-tree-pending'] === '1') === undefined, '无 pending 什么都不画')
	empty.unmount()
}

console.log('用例 5：AskTail —— 普通会话显示追问，分支自有轮次也显示，子代理隐藏')
{
	checkoutStore.reset()
	const api = { checkout: async () => ({}), open: () => {} }
	const normal = outline({
		main: { turns: [{ turn: 1, seq: 10, closingSeq: 10, done: true, inherited: false, prompt: '问' }] },
	})
	checkoutStore.publish(normal, '/x')
	const card = mount(h(AskTail, { sessionId: 'main', api, turn: turnLoc(1), seq: 10 }))
	check(card.find((el) => el.props['data-dsh-chat-tree-ask'] === '1') !== undefined, '普通会话渲染追问入口')
	check(allText(card).includes('追问'), '有「追问」按钮')
	const ask = card.find((el) => el.tag === 'span' && el.props.role === 'button' && textOf(el) === '追问')
	card.fire(ask, 'onClick', { stopPropagation() {} })
	check(card.find((el) => el.props['data-dsh-chat-tree-ask-input'] === '1') !== undefined, '点追问展开输入框')
	card.unmount()

	const branch = outline({
		main: { turns: [{ turn: 1, seq: 10, closingSeq: 10, done: true, inherited: false, prompt: '问' }] },
		sessions: [{ id: 'co', parentId: 'main', checkout: { status: 'open', cutTurn: 1, question: '追问', nodes: {} }, turns: [{ turn: 2, seq: 20, closingSeq: 20, done: true, inherited: false, prompt: '追问' }] }],
		top: { branches: [{ id: 'co', parent: 'main', cutTurn: 1, question: '追问' }] },
	})
	checkoutStore.publish(branch, '/x')
	const branchCard = mount(h(AskTail, { sessionId: 'co', api, turn: turnLoc(2), seq: 20 }))
	check(branchCard.find((el) => el.props['data-dsh-chat-tree-ask'] === '1') !== undefined, '追问分支自有轮次也显示追问入口')
	branchCard.unmount()

	const sub = outline({
		sessions: [{ id: 'sub', parentId: 'main', origin: 'subagent', delegationDepth: 1, turns: [{ turn: 2, seq: 20, closingSeq: 20, done: true, inherited: false, prompt: '子' }] }],
	})
	checkoutStore.publish(sub, '/x')
	const subCard = mount(h(AskTail, { sessionId: 'sub', api, turn: turnLoc(2), seq: 20 }))
	check(subCard.find((el) => el.props['data-dsh-chat-tree-ask'] === '1') === undefined, '子代理分叉上不显示追问入口')
	subCard.unmount()

	// 分支徽标：父会话上同一 (parent, cutTurn) 有一条追问 → 显示「分支 · 状态」，点击选中右侧面板（不再切会话）
	checkoutStore.publish(branch, '/x')
	paneStore.reset()
	const opened = []
	const parentCard = mount(h(AskTail, { sessionId: 'main', api: { checkout: api.checkout, open: (id) => opened.push(id) }, turn: turnLoc(1), seq: 10 }))
	check(allText(parentCard).includes('分支 · '), '父会话这条回答尾部有分支徽标')
	const badge = parentCard.find((el) => el.props.role === 'button' && textOf(el).startsWith('分支 · '))
	parentCard.fire(badge, 'onClick', { stopPropagation() {} })
	const picked = paneStore.getState()
	check(picked.sessionId === 'co' && picked.hidden === false && opened.length === 0, '点徽标选中右侧面板里的分支，不切走当前会话')
	parentCard.unmount()
	paneStore.reset()

	// 占位行显示：同一个 main + 一条 pending merge → AskTail 里也有占位行
	const pendingOutlines = outline({ top: { branches: [{ id: 'b1', parent: 'main', cutTurn: 1, question: '追问' }], merges: [{ id: 'm1', target: 'main', branch: 'b1', nodes: [3], text: '注入文本' }] } })
	checkoutStore.publish(pendingOutlines, '/x')
	const pendingCard = mount(h(AskTail, { sessionId: 'main', api, turn: turnLoc(1), seq: 10 }))
	check(allText(pendingCard).includes('待注入 · 来自分支「追问」· 1 个节点'), 'AskTail 里渲染待注入占位行')
	pendingCard.unmount()
	checkoutStore.reset()
}

console.log('用例 6：askErrorText 错误码 → 人话')
{
	check(askErrorText(new Error('checkout/turn-not-complete')).includes('还没正常答完'), 'turn-not-complete')
	check(askErrorText(new Error('checkout/parent-is-branch')).includes('继承'), 'parent-is-branch 文案指向继承轮次')
	check(askErrorText('checkout/parent-is-subagent').includes('不能追问'), 'parent-is-subagent')
	check(askErrorText(new Error('checkout/turn-not-complete')).includes('还没正常答完'), 'turn-not-complete')
	check(askErrorText(new Error('checkout/bad-request')).includes('不合要求'), 'bad-request')
	check(askErrorText(new Error('something-else')).includes('something-else'), '未知错误带原文')
	check(askErrorText(null) !== '', '空错误也有兜底文案')
}

console.log('用例 7：AskTail —— 追问没发出去时保留输入并给重发按钮')
{
	const normal = outline({ main: { turns: [{ turn: 1, seq: 10, closingSeq: 10, done: true, inherited: false, prompt: '问' }] } })
	const openAsk = (card) => {
		const ask = card.find((el) => el.tag === 'span' && el.props.role === 'button' && textOf(el) === '追问')
		card.fire(ask, 'onClick', { stopPropagation() {} })
	}
	const typeAsk = (card, value) => {
		const input = card.find((el) => el.props['data-dsh-chat-tree-ask-input'] === '1')
		card.fire(input, 'onChange', { target: { value } })
	}
	const click = (card, label) => {
		const el = card.find((candidate) => candidate.props.role === 'button' && textOf(candidate) === label)
		check(el !== undefined, `找到按钮「${label}」`)
		card.fire(el, 'onClick', { stopPropagation() {} })
	}
	const inputValue = (card) => {
		const input = card.find((el) => el.props['data-dsh-chat-tree-ask-input'] === '1')
		return input === undefined ? undefined : input.props.value
	}

	// 路径 1：200 + warning prompt-failed → 保留输入与 requestId，点「重发」调 resend，成功后收起
	checkoutStore.reset()
	checkoutStore.publish(normal, '/x')
	const calls = []
	const api = {
		async checkout(body) {
			calls.push(['checkout', body])
			return { branch: { id: 'co-fail', questionSent: false }, warning: 'checkout/prompt-failed' }
		},
		async resend(body) {
			calls.push(['resend', body])
			return { branch: { id: 'co-fail', questionSent: true } }
		},
		open: () => {},
	}
	const card = mount(h(AskTail, { sessionId: 'main', api, turn: turnLoc(1), seq: 10 }))
	openAsk(card)
	typeAsk(card, '追问内容')
	click(card, '发送追问')
	await tick(10)
	check(allText(card).includes('分支已建，追问未发出'), 'prompt 失败给出明确提示')
	check(inputValue(card) === '追问内容', 'prompt 失败保留输入内容')
	const rid = calls[0][1].requestId
	check(typeof rid === 'string' && rid.length > 0 && inputValue(card) === '追问内容', '保留同一个 requestId 与原输入')
	click(card, '重发')
	await tick(10)
	check(calls.length === 2 && calls[1][0] === 'resend', '点重发调用的是 resend 而不是再次 checkout')
	check(calls[1][1].branchId === 'co-fail' && calls[1][1].requestId === rid, '重发带上 branchId 与同一个 requestId')
	check(card.find((el) => el.props['data-dsh-chat-tree-ask-input'] === '1') === undefined, '重发成功后收起输入框')
	card.unmount()

	// 路径 2：deduped 且 branch.questionSent === false → 同样算失败，不能静默当成功
	checkoutStore.publish(normal, '/x')
	let resendCalls = 0
	const dedupedApi = {
		async checkout() {
			return { branch: { id: 'co-dedup', questionSent: false }, deduped: true }
		},
		async resend() {
			resendCalls += 1
			throw new Error('merge/inject-unavailable')
		},
		open: () => {},
	}
	const dedupCard = mount(h(AskTail, { sessionId: 'main', api: dedupedApi, turn: turnLoc(1), seq: 10 }))
	openAsk(dedupCard)
	typeAsk(dedupCard, '幂等重试的问题')
	click(dedupCard, '发送追问')
	await tick(10)
	check(allText(dedupCard).includes('分支已建，追问未发出'), 'deduped 且 questionSent=false 也提示未发出')
	check(inputValue(dedupCard) === '幂等重试的问题', 'deduped 失败也保留输入')
	click(dedupCard, '重发')
	await tick(10)
	check(resendCalls === 1, 'deduped 后点重发调用 resend')
	check(allText(dedupCard).includes('merge/inject-unavailable'), 'resend 失败展示错误原因')
	check(inputValue(dedupCard) === '幂等重试的问题', 'resend 失败仍保留输入')
	check(dedupCard.find((el) => el.props.role === 'button' && textOf(el) === '重发') !== undefined, 'resend 失败后仍可再次点重发')
	dedupCard.unmount()
}

report()
