/**
 * 回答尾部「追问」：徽标 / 列表点击只选中右侧面板不切会话；checkout 成功后选中新分支；失败不选。
 *
 * 跑法：node tests/test-tail-ask.mjs
 *
 * @module test-tail-ask
 */
import { check, h, loadClient, mount, report, tick } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { AskTail, checkoutStore, paneStore } = pure

const turnOf = (n) => ({ turn: n, seq: n * 10, endSeq: n * 10 + 5, closingSeq: n * 10 + 5, time: n, prompt: `第${n}问`, answer: `第${n}答`, compact: false, inherited: false, done: true })
const baseOutlines = (branches) => ({
	cwd: '/x',
	sessions: [
		{ id: 'P', cwd: '/x', title: '父', createdAt: 1, turns: [turnOf(1)] },
		{ id: 'B1', cwd: '/x', title: '分支1', parentId: 'P', forkTurn: 1, createdAt: 2, turns: [turnOf(2)] },
		{ id: 'B2', cwd: '/x', title: '分支2', parentId: 'P', forkTurn: 1, createdAt: 3, turns: [turnOf(3)] },
	],
	branches,
})
const b1 = { id: 'B1', parent: 'P', status: 'open', question: '第一个追问', anchorTurn: 1, cutTurn: 1 }
const b2 = { id: 'B2', parent: 'P', status: 'merged', question: '第二个追问', anchorTurn: 1, cutTurn: 1 }
const textOf = (card, text) => card.find((el) => el.textContent === text)
const buttonsWithText = (card, text) => card.findAll((el) => el.props.role === 'button' && String(el.textContent || '').includes(text))

let card
try {
	// 1. 两条追问：徽标点开列表，列表项点击选中对应分支
	checkoutStore.publish(baseOutlines([b1, b2]), '/x')
	paneStore.reset()
	card = mount(h(AskTail, { sessionId: 'P', seq: 15, api: { checkout: async () => ({}) } }))
	await tick(5)
	const badge2 = textOf(card, '2 条追问')
	check(badge2 !== undefined, '两条追问时该显示「2 条追问」徽标')
	card.fire(badge2, 'onClick', { stopPropagation() {} })
	await tick(5)
	check(paneStore.getState().sessionId === null, '点徽标展开列表时还不该选中分支')
	const row1 = card.find((el) => el.props.role === 'button' && String(el.textContent || '').includes('第一个追问'))
	const row2 = card.find((el) => el.props.role === 'button' && String(el.textContent || '').includes('第二个追问'))
	check(row1 !== undefined && row2 !== undefined, '列表该列出两条追问')
	card.fire(row1, 'onClick', { stopPropagation() {} })
	await tick(5)
	check(paneStore.getState().sessionId === 'B1', `点列表第一项该选中 B1，实际 ${paneStore.getState().sessionId}`)
	card.unmount()
	card = undefined

	// 2. 一条追问：徽标点击直接选中
	checkoutStore.publish(baseOutlines([b1]), '/x')
	paneStore.reset()
	card = mount(h(AskTail, { sessionId: 'P', seq: 15, api: { checkout: async () => ({}) } }))
	await tick(5)
	const badge1 = buttonsWithText(card, '分支 · 已回答')[0]
	check(badge1 !== undefined, '一条追问时徽标该显示「分支 · 已回答」')
	card.fire(badge1, 'onClick', { stopPropagation() {} })
	await tick(5)
	check(paneStore.getState().sessionId === 'B1', `点单条徽标该选中 B1，实际 ${paneStore.getState().sessionId}`)
	card.unmount()
	card = undefined

	// 3. 没有追问：新开追问成功后选中新分支
	checkoutStore.publish(baseOutlines([]), '/x')
	paneStore.reset()
	const calls = []
	card = mount(h(AskTail, { sessionId: 'P', seq: 15, api: { checkout: async (body) => { calls.push(body); return { branch: { id: 'NEW', questionSent: true } } } } }))
	await tick(5)
	const ask = buttonsWithText(card, '追问')[0]
	check(ask !== undefined, '没有追问时该显示「追问」入口')
	card.fire(ask, 'onClick', { stopPropagation() {} })
	await tick(5)
	const input = card.byProp('data-dsh-chat-tree-ask-input', '1')
	check(input !== undefined, '点追问后该出现输入框')
	card.fire(input, 'onChange', { target: { value: '新的追问' } })
	await tick(5)
	const send = buttonsWithText(card, '发送追问')[0]
	check(send !== undefined, '输入后该显示「发送追问」')
	card.fire(send, 'onClick', { stopPropagation() {} })
	await tick(10)
	check(calls.length === 1 && calls[0].question === '新的追问', '发送该用输入的追问调 api.checkout')
	check(paneStore.getState().sessionId === 'NEW', `追问成功后该选中新分支 NEW，实际 ${paneStore.getState().sessionId}`)
	check(paneStore.getState().hidden === false, '追问成功后该确保面板展开')
	card.unmount()
	card = undefined

	// 4. checkout 失败（没建出分支）不选任何分支
	checkoutStore.publish(baseOutlines([]), '/x')
	paneStore.reset()
	card = mount(h(AskTail, { sessionId: 'P', seq: 15, api: { checkout: async () => { throw new Error('checkout/turn-not-complete') } } }))
	await tick(5)
	card.fire(buttonsWithText(card, '追问')[0], 'onClick', { stopPropagation() {} })
	await tick(5)
	card.fire(card.byProp('data-dsh-chat-tree-ask-input', '1'), 'onChange', { target: { value: '会失败' } })
	await tick(5)
	card.fire(buttonsWithText(card, '发送追问')[0], 'onClick', { stopPropagation() {} })
	await tick(10)
	check(paneStore.getState().sessionId === null, `checkout 失败不该选中分支，实际 ${paneStore.getState().sessionId}`)
	check(card.find((el) => String(el.textContent || '').includes('还没正常答完')) !== undefined, '失败该在原地显示错误文案')
	card.unmount()
	card = undefined

	// 5. 分支已建但追问没发出（prompt-failed）：按设计 X2 选中已建分支
	checkoutStore.publish(baseOutlines([]), '/x')
	paneStore.reset()
	card = mount(h(AskTail, { sessionId: 'P', seq: 15, api: { checkout: async () => ({ branch: { id: 'HALF', questionSent: false }, warning: 'checkout/prompt-failed' }) } }))
	await tick(5)
	card.fire(buttonsWithText(card, '追问')[0], 'onClick', { stopPropagation() {} })
	await tick(5)
	card.fire(card.byProp('data-dsh-chat-tree-ask-input', '1'), 'onChange', { target: { value: '发不出去' } })
	await tick(5)
	card.fire(buttonsWithText(card, '发送追问')[0], 'onClick', { stopPropagation() {} })
	await tick(10)
	check(paneStore.getState().sessionId === 'HALF', `prompt-failed 时该选中已建分支 HALF，实际 ${paneStore.getState().sessionId}`)
	check(card.find((el) => String(el.textContent || '').includes('分支已建，追问未发出')) !== undefined, 'prompt-failed 该显示原地提示')

	// 6. 已有追问分支还在跑：徽标显示「运行中」，但同一轮仍能再追问一条新分支
	const runningOutlines = baseOutlines([b1])
	runningOutlines.sessions[1].running = true
	runningOutlines.sessions[1].turns = [{ ...turnOf(2), done: false, endSeq: undefined, closingSeq: undefined }]
	checkoutStore.publish(runningOutlines, '/x')
	paneStore.reset()
	const againCalls = []
	card = mount(h(AskTail, { sessionId: 'P', seq: 15, api: { checkout: async (body) => { againCalls.push(body); return { branch: { id: 'NEW2', questionSent: true } } } } }))
	await tick(5)
	check(buttonsWithText(card, '分支 · 运行中')[0] !== undefined, '分支还在跑时徽标该显示「分支 · 运行中」')
	const again = buttonsWithText(card, '再追问')[0]
	check(again !== undefined, '已有追问分支时该保留「再追问」入口')
	card.fire(again, 'onClick', { stopPropagation() {} })
	await tick(5)
	const againInput = card.byProp('data-dsh-chat-tree-ask-input', '1')
	check(againInput !== undefined, '点「再追问」后该出现输入框')
	card.fire(againInput, 'onChange', { target: { value: '第二条追问' } })
	await tick(5)
	card.fire(buttonsWithText(card, '发送追问')[0], 'onClick', { stopPropagation() {} })
	await tick(10)
	check(againCalls.length === 1 && againCalls[0].question === '第二条追问', '「再追问」该照常调 api.checkout 建新分支')
	check(paneStore.getState().sessionId === 'NEW2', `再追问成功后该选中新分支 NEW2，实际 ${paneStore.getState().sessionId}`)
	card.unmount()
	card = undefined
} finally {
	if (card) card.unmount()
}

report()
