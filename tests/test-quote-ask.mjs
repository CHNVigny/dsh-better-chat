/**
 * 引用文本追问路由：同一条回复复用同一个子会话，不同回复各开一条分支。
 *
 * 覆盖：首次新建 + 引用块格式、同一回复二次追问复用、不同回复新分支、
 * requestId 幂等、已关闭分支报错、prompt 失败后同 requestId 重试、参数校验。
 *
 * @module test-quote-ask
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, report } from './test-kit.mjs'

const labs = []
function useLab() {
	const dir = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-quote-ask-'))
	labs.push(dir)
	process.env.DSH_HOME = dir
	return dir
}
useLab()
const { createCheckout } = await import('../src/host/checkout.js')
const { createCheckoutRoutes, quotePromptText } = await import('../src/host/checkout-routes.js')
const { HttpError } = await import('../src/host/http.js')

function turnsEvents(count) {
	const events = []
	let seq = 0
	const push = (type, data) => events.push({ type, seq: ++seq, time: new Date(0).toISOString(), data })
	for (let turn = 1; turn <= count; turn++) {
		push('turn/start', { turn })
		push('user/message', { turn, content: [{ type: 'text', text: `问${turn}` }], source: { kind: 'user' } })
		push('assistant/message', { turn, message: { role: 'assistant', content: [{ type: 'text', text: `答${turn}` }] } })
		push('turn/end', { turn, reason: { kind: 'completed' } })
	}
	return events
}

function makeHost({ eventsFor, statusOf = () => 'idle' } = {}) {
	const calls = []
	const ctx = {
		logger: { warn: () => {}, info: () => {} },
		sessionPersistence: {
			list: async () => Object.keys(eventsFor).map((id) => ({ header: { id, cwd: '/work' } })),
			open: async (id) => ({
				read: async () => ({ events: eventsFor[id] ?? [] }),
				close: async () => {},
			}),
		},
		sessionController: {
			fork: async (args) => {
				calls.push(['fork', args])
				return { sessionId: `child-${calls.filter(([name]) => name === 'fork').length}` }
			},
			prompt: async (args, signal) => {
				if (!(signal instanceof AbortSignal)) throw new TypeError('prompt 需要 AbortSignal')
				calls.push(['prompt', args])
				if (ctx.promptImpl) return await ctx.promptImpl(args)
				return {}
			},
		},
		agents: {
			get: (id) => (statusOf(id) === 'running' ? { status: 'running' } : undefined),
		},
	}
	return { ctx, calls }
}

function setup(host) {
	useLab()
	const checkout = createCheckout({ logger: host.ctx.logger })
	const routes = createCheckoutRoutes(host.ctx, {
		checkout,
		logger: host.ctx.logger,
		isClaudeSession: () => false,
	})
	return { checkout, routes }
}

async function expectHttp(promise, status, code, message) {
	try {
		await promise
		check(false, `${message}（应抛 ${status} ${code}）`)
	} catch (error) {
		check(error instanceof HttpError, `${message}：抛的是 HttpError`)
		check(error?.status === status, `${message}：status=${error?.status} 应为 ${status}`)
		check(error?.message === code, `${message}：code=${error?.message} 应为 ${code}`)
	}
}

try {
	check(quotePromptText('第一行\n第二行', '为什么？') === '> 第一行\n> 第二行\n\n为什么？', '引用文本按行写成 Markdown 引用块')

	const parent = turnsEvents(2)

	// 首次：在 turn 1 的回答上引用追问，fork 到 turn 1 的 turn/end，prompt 带引用块。
	{
		const host = makeHost({ eventsFor: { parent } })
		const { routes } = setup(host)
		const result = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: '为什么？', requestId: 'q-1' })
		check(result.branch?.id === 'child-1', '首次引用追问新建子会话 child-1')
		check(result.branch?.parent === 'parent' && result.branch?.cutTurn === 1 && result.branch?.cutSeq === 4, '切点是 turn 1 的 turn/end')
		check(result.branch?.question === '为什么？' && result.branch?.requestId === 'q-1', '账本记录原始问题与 requestId')
		check(result.branch?.questionSent === true, '引用追问发出后 questionSent=true')
		const prompt = host.calls.find(([name]) => name === 'prompt')?.[1]
		check(prompt?.content?.[0]?.text === '> 答1\n\n为什么？', 'prompt 文本先引用后追问')
		const order = host.calls.map(([name]) => name).join(',')
		check(order === 'fork,prompt', `时序：fork → prompt（实际 ${order}）`)

		// 同一回复的不同追问：复用 child-1，不再 fork。
		const again = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '另一段', question: '再问', requestId: 'q-2' })
		check(again.branch?.id === 'child-1' && again.existing === true, '同一回复第二次追问复用 child-1')
		check(host.calls.filter(([name]) => name === 'fork').length === 1, '复用时不 fork')
		const prompts = host.calls.filter(([name]) => name === 'prompt')
		check(prompts.length === 2 && prompts[1][1].content[0].text === '> 另一段\n\n再问', '复用分支收到第二次追问')
		check(again.branch?.question === '为什么？', '复用不覆盖分支的原始问题')

		// 不同回复：另开一条分支。
		const other = await routes.quoteAsk({ sessionId: 'parent', turn: 2, quote: '答2', question: '第三问', requestId: 'q-3' })
		check(other.branch?.id === 'child-2' && other.branch?.cutTurn === 2 && other.branch?.cutSeq === 8, '不同回复开新分支（child-2 / turn 2 / seq 8）')
		check(host.calls.filter(([name]) => name === 'fork').length === 2, '不同回复各 fork 一次')

		// 幂等：同一 requestId 再调不重复 prompt。
		const deduped = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: '为什么？', requestId: 'q-1' })
		check(deduped.branch?.id === 'child-1' && deduped.deduped === true, '同一 requestId 幂等返回已有分支')
		check(host.calls.filter(([name]) => name === 'prompt').length === 3, '幂等不重复 prompt')
	}

	// 已关闭分支：同一条回复再引用追问应 409 checkout/branch-closed。
	{
		const host = makeHost({ eventsFor: { parent } })
		const { checkout, routes } = setup(host)
		const first = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: 'q', requestId: 'c-1' })
		await checkout.updateBranch(first.branch.id, { status: 'merged' })
		const promptsBefore = host.calls.filter(([name]) => name === 'prompt').length
		await expectHttp(
			routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: '再问', requestId: 'c-2' }),
			409,
			'checkout/branch-closed',
			'同一回复的分支都关了再追问',
		)
		check(host.calls.filter(([name]) => name === 'prompt').length === promptsBefore, '分支关闭报错时不发 prompt')
	}

	// prompt 失败：返回 warning、questionSent 保持 false；同 requestId 重试只补 prompt，不再 fork。
	{
		const host = makeHost({ eventsFor: { parent } })
		const { checkout, routes } = setup(host)
		host.ctx.promptImpl = async () => {
			throw new Error('agent busy')
		}
		const failed = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: 'q', requestId: 'r-1' })
		check(failed.warning === 'checkout/prompt-failed', 'prompt 失败返回 checkout/prompt-failed')
		check(failed.branch?.questionSent === false, 'prompt 失败时 questionSent=false')
		host.ctx.promptImpl = undefined
		const retried = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: 'q', requestId: 'r-1' })
		check(retried.branch?.id === failed.branch.id && host.calls.filter(([name]) => name === 'fork').length === 1, '重试同 requestId 不重新 fork')
		check(retried.branch?.questionSent === true && host.calls.filter(([name]) => name === 'prompt').length === 2, '重试补发 prompt 并标记 questionSent')
	}

	// 父会话忙碌：切点轮已答完时照常新开引用追问。
	{
		const host = makeHost({ eventsFor: { parent }, statusOf: () => 'running' })
		const { routes } = setup(host)
		const result = await routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '答1', question: 'q', requestId: 'b-1' })
		check(result.branch?.id === 'child-1', '父会话在跑时照常开引用追问分支')
		check(host.calls.find(([name]) => name === 'prompt')?.[1]?.content?.[0]?.text === '> 答1\n\nq', '引用追问照常发送')
	}
	// 正在输出的轮次：拒绝为新分支，并明确是「没答完」。
	{
		const running = turnsEvents(2)
		const host = makeHost({ eventsFor: { parent: [...running, { type: 'turn/start', seq: 9, time: new Date(0).toISOString(), data: { turn: 3 } }] }, statusOf: () => 'running' })
		const { routes } = setup(host)
		await expectHttp(
			routes.quoteAsk({ sessionId: 'parent', turn: 3, quote: '还没写完', question: 'q', requestId: 'b-2' }),
			409,
			'checkout/turn-not-complete',
			'正在输出的轮次不能引用追问',
		)
	}

	// 追问分支里自己的轮次也能引用追问（嵌套）；继承来的轮次不行。
	{
		const events = []
		let seq = 0
		const push = (type, data) => events.push({ type, seq: ++seq, time: new Date(0).toISOString(), data })
		for (const turn of [1, 2]) {
			push('turn/start', { turn })
			push('user/message', { turn, content: [{ type: 'text', text: `问${turn}` }], source: { kind: 'user' } })
			push('assistant/message', { turn, message: { role: 'assistant', content: [{ type: 'text', text: `答${turn}` }] } })
			push('turn/end', { turn, reason: { kind: 'completed' } })
		}
		push('session/end-seed', { inherited: true })
		push('turn/start', { turn: 3 })
		push('user/message', { turn: 3, content: [{ type: 'text', text: '问3' }], source: { kind: 'user' } })
		push('assistant/message', { turn: 3, message: { role: 'assistant', content: [{ type: 'text', text: '答3' }] } })
		push('turn/end', { turn: 3, reason: { kind: 'completed' } })

		const host = makeHost({ eventsFor: { 'branch-a': events } })
		const { checkout, routes } = setup(host)
		await checkout.addBranch({ id: 'branch-a', parent: 'parent', cutSeq: 4, cutTurn: 1, question: '旧问', requestId: 'old', questionSent: true, status: 'open', createdAt: 't', nodes: {}, history: [] })
		const nested = await routes.quoteAsk({ sessionId: 'branch-a', turn: 3, quote: '答3', question: '为什么？', requestId: 'nested-q-1' })
		check(nested.branch?.id === 'child-1' && nested.branch?.parent === 'branch-a', '分支自有轮次上引用追问：新建嵌套分支')
		check(nested.branch?.cutTurn === 3 && nested.branch?.cutSeq === 13, '嵌套分支切在 turn 3 的 turn/end')
		const prompt = host.calls.find(([name]) => name === 'prompt')?.[1]
		check(prompt?.content?.[0]?.text === '> 答3\n\n为什么？', '嵌套引用追问 prompt 先引用后追问')
		await expectHttp(
			routes.quoteAsk({ sessionId: 'branch-a', turn: 1, quote: '答1', question: 'q', requestId: 'nested-q-2' }),
			409,
			'checkout/parent-is-branch',
			'继承来的轮次不能引用追问',
		)
	}

	// 参数校验。
	{
		const host = makeHost({ eventsFor: { parent } })
		const { routes } = setup(host)
		await expectHttp(routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: '', question: 'q', requestId: 'v-1' }), 400, 'checkout/bad-request', '空引用')
		await expectHttp(routes.quoteAsk({ sessionId: 'parent', turn: 1, quote: 'x'.repeat(8001), question: 'q', requestId: 'v-2' }), 400, 'checkout/bad-request', '引用过长')
		await expectHttp(routes.quoteAsk({ sessionId: 'parent', turn: 0, quote: 'x', question: 'q', requestId: 'v-3' }), 400, 'checkout/bad-request', '非法 turn')
		await expectHttp(routes.quoteAsk({ sessionId: 'parent', turn: 99, quote: 'x', question: 'q', requestId: 'v-4' }), 409, 'checkout/anchor-not-found', '不存在的轮次')
	}

	console.log('✓ test-quote-ask.mjs：引用追问复用/分叉/幂等/失败重试均符合预期')
} finally {
	for (const dir of labs) rmSync(dir, { recursive: true, force: true })
}
report()
