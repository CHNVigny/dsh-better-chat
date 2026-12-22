/**
 * T3：追问分支路由（/checkout、/checkout/resend、/branch/merge、/branch/discard、/branch/reopen）
 * 与补跑 graft 的时序：fork → 写 overlay → graft → prompt。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, report } from './test-kit.mjs'

const lab = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-routes-'))
process.env.DSH_HOME = lab
const { createCheckout } = await import('../src/host/checkout.js')
const { createCheckoutRoutes, outlinesMeta } = await import('../src/host/checkout-routes.js')
const { HttpError } = await import('../src/host/http.js')

/** 造一段会话事件：每轮一条提问 + 一条回答。 */
function turnsEvents(count, { seedUpTo } = {}) {
	const events = []
	let seq = 0
	const push = (type, data, extra = {}) => events.push({ type, seq: ++seq, time: new Date(0).toISOString(), data, ...extra })
	if (seedUpTo !== undefined) {
		for (let turn = 1; turn <= seedUpTo; turn++) {
			push('turn/start', { turn })
			push('user/message', { turn, content: [{ type: 'text', text: `问${turn}` }], source: { kind: 'user' } })
			push('assistant/message', { turn, message: { role: 'assistant', content: [{ type: 'text', text: `答${turn}` }] } })
			push('turn/end', { turn, reason: { kind: 'completed' } })
		}
		push('session/end-seed', { inherited: true })
	}
	for (let turn = (seedUpTo ?? 0) + 1; turn <= (seedUpTo ?? 0) + count; turn++) {
		push('turn/start', { turn })
		push('user/message', { turn, content: [{ type: 'text', text: `问${turn}` }], source: { kind: 'user' } })
		push('assistant/message', { turn, message: { role: 'assistant', content: [{ type: 'text', text: `答${turn}` }] } })
		push('turn/end', { turn, reason: { kind: 'completed' } })
	}
	return { events, seqOf: (n) => n }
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

/** 一个可控的假宿主。 */
function makeHost({ eventsFor, statusOf = () => 'idle', forkImpl, promptImpl, sessions, agentFor } = {}) {
	const calls = []
	const ctx = {
		logger: { warn: () => {}, info: () => {} },
		sessionPersistence: {
			list: async () => sessions ?? [{ header: { id: 'parent', cwd: '/work' } }],
			open: async (id) => ({
				read: async () => ({ events: typeof eventsFor === 'function' ? eventsFor(id) : eventsFor?.[id] ?? [] }),
				close: async () => {},
			}),
		},
		sessionController: {
			fork: async (args) => {
				calls.push(['fork', args])
				if (forkImpl) return forkImpl(args)
				return { sessionId: 'child-1' }
			},
			prompt: async (args, signal) => {
				if (!(signal instanceof AbortSignal)) throw new TypeError('sessionController.prompt 需要 AbortSignal')
				calls.push(['prompt', args, signal])
				if (promptImpl) return promptImpl(args, signal)
				return {}
			},
		},
		agents: {
			get: (id) => {
				const custom = agentFor?.(id)
				if (custom !== undefined) return custom
				return statusOf(id) === 'running' ? { status: 'running' } : undefined
			},
		},
	}
	return { ctx, calls }
}

const labs = []
function setup(host, opts = {}) {
	// 每个用例一个独立的 DSH_HOME，branches.json 不串用例
	const dir = mkdtempSync(join(tmpdir(), 'dsh-chat-tree-routes-case-'))
	labs.push(dir)
	process.env.DSH_HOME = dir
	const checkout = createCheckout({ logger: host.ctx.logger })
	const graftCalls = []
	const retryCalls = []
	const routes = createCheckoutRoutes(host.ctx, {
		checkout,
		logger: host.ctx.logger,
		loadLlm: opts.loadLlm ?? (async () => ({ createUserMessage: (input) => ({ id: 'msg-1', ...input, role: 'user' }) })),
		isClaudeSession: opts.isClaudeSession ?? (() => false),
		graft: (child, parent, turn, isBusy) => {
			host.calls.push(['graft', { child, parent, turn, isBusy }])
			graftCalls.push({ child, parent, turn, isBusy })
			return opts.graftImpl ? opts.graftImpl(child, parent, turn, isBusy) : { grafted: true }
		},
		scheduleGraftRetry: (...args) => retryCalls.push(args),
		now: () => '2026-12-18T00:00:00.000Z',
		newId: opts.newId ?? (() => 'merge-1'),
	})
	return { checkout, routes, graftCalls, retryCalls }
}

try {
	const parent = turnsEvents(2)
	const child = turnsEvents(1, { seedUpTo: 2 })

	// ---------- 正常路径 + 时序 ----------
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events }, statusOf: () => 'idle' })
		const { checkout, routes, graftCalls } = setup(host, { isClaudeSession: () => true })
		const result = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '追问一下', requestId: 'req-1' })
		check(result.branch?.id === 'child-1', '返回新建分支记录')
		check(result.branch?.parent === 'parent' && result.branch?.cutSeq === 8, 'cutSeq 是第 2 轮 turn/end 的 seq')
		check(result.branch?.cutTurn === 2, 'cutTurn 是切点轮次')
		check(result.branch?.questionSent === true, '追问发出后 questionSent=true')
		check(result.warning === undefined, '成功时没有 warning')
		check(result.branch?.graft?.grafted === true, '返回值里带 graft 结果')
		const order = host.calls.map(([name]) => name)
		check(order.join(',') === 'fork,graft,prompt', '时序：fork → graft → prompt，各一次')
		check(graftCalls.length === 1 && graftCalls[0].child === 'child-1' && graftCalls[0].parent === 'parent' && graftCalls[0].turn === 2, 'graft 用子会话/父会话/切点轮次补跑')
		const prompt = host.calls.find(([name]) => name === 'prompt')[1]
		check(prompt.requestId === 'req-1' && prompt.sessionId === 'child-1' && prompt.mode === 'queue', 'prompt 参数：requestId/sessionId/mode')
		check(prompt.content?.[0]?.type === 'text' && prompt.content[0].text === '追问一下', 'prompt 正文是追问文本')
		check(checkout.getBranch('child-1')?.questionSent === true, '账本里记下 questionSent')

		// 幂等：同一个 requestId 不再 fork
		const again = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '追问一下', requestId: 'req-1' })
		check(again.deduped === true && again.branch?.id === 'child-1', '同一 requestId 返回已有分支')
		check(host.calls.filter(([name]) => name === 'fork').length === 1, '幂等请求不重复 fork')
	}

	// ---------- 自定义 fork：header 直接带 parentSession（bili 继承压缩态；不再事后补写） ----------
	{
		const host = makeHost({ eventsFor: { parent: parent.events }, statusOf: () => 'idle' })
		const created = []
		const disposed = []
		const composed = []
		let attached
		host.ctx.get = (name) => {
			if (name === 'sessionQuery') {
				return {
					observeSession: async () => ({
						header: { id: 'parent', cwd: '/work' },
						events: parent.events,
						[Symbol.dispose]: () => disposed.push(true),
					}),
				}
			}
			if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek', model: 'm' }) }
			if (name === 'workspaceRegistry') {
				return {
					list: () => [
						{
							sessionIds: ['parent'],
							attachSession: async (id) => {
								attached = id
							},
						},
					],
				}
			}
			return undefined
		}
		host.ctx.sessionController.agents = {
			presetForObservation: (source) => ({ observed: source.header.id }),
			composeAgent: async (preset) => {
				composed.push(preset)
				return { agentPreset: 'default', setup: 'setup-fn' }
			},
		}
		host.ctx.agents.create = async (args) => {
			created.push(args)
		}
		const { routes } = setup(host, { isClaudeSession: () => true })
		const r = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-custom' })
		const childId = r.branch?.id
		check(typeof childId === 'string' && childId.startsWith('session-'), '自定义 fork 生成 session- 子会话 id')
		check(host.calls.filter(([name]) => name === 'fork').length === 0, '走自定义 fork 时不调原生 sessionController.fork')
		check(created.length === 1, 'agents.create 恰好一次')
		const seed = created[0]?.seed
		check(
			seed?.length === parent.events.length + 1 && seed.at(-1)?.type === 'session/end-seed' && seed.at(-1)?.data?.inherited === true,
			'seed = 原事件前缀 + session/end-seed',
		)
		check(seed?.[seed.length - 2]?.seq === 8 && seed.at(-1)?.seq === 9, 'end-seed 接在切点事件之后、seq 连续')
		check(created[0]?.inheritedEventCount === 9, 'inheritedEventCount = 边界 + 1')
		check(
			created[0]?.meta?.parentSession === 'parent' && created[0]?.meta?.isSeeded === true && created[0]?.meta?.cwd === '/work',
			'meta 带 parentSession/isSeeded/cwd',
		)
		check(
			created[0]?.meta?.agentPreset === 'default' && created[0]?.agentOptions?.provider === 'deepseek' && created[0]?.setup === 'setup-fn',
			'preset 与默认模型来自宿主',
		)
		check(composed.length === 1 && composed[0]?.observed === 'parent', 'composeAgent 用父会话的 preset')
		check(attached === childId, '子会话挂到父会话所在工作区')
		check(disposed.length === 1, '观察句柄用后关闭')
		const order = host.calls.map(([name]) => name)
		check(order.join(',') === 'graft,prompt', '自定义 fork 后时序：graft → prompt')
	}

	// ---------- 追问分支保留父会话的 Agent Teams 模式 ----------
	{
		const teamParent = turnsEvents(2)
		teamParent.events.splice(4, 0, {
			type: 'team/mode',
			seq: 0,
			time: new Date(0).toISOString(),
			data: { enabled: true },
		})
		for (const [index, event] of teamParent.events.entries()) event.seq = index + 1
		const host = makeHost({ eventsFor: { parent: teamParent.events }, statusOf: () => 'idle' })
		const teamCalls = []
		const childAgent = { id: 'child-agent' }
		const childIdRef = { value: undefined }
		host.ctx.get = (name) => {
			if (name === 'sessionQuery') {
				return {
					observeSession: async () => ({
						header: { id: 'parent', cwd: '/work' },
						events: teamParent.events,
						inheritedEventCount: 0,
						[Symbol.dispose]: () => {},
					}),
				}
			}
			if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek', model: 'm' }) }
			if (name === 'workspaceRegistry') return { list: () => [] }
			if (name === 'agentTeams') {
				return {
					setEnabled: async (agent, enabled) => {
						teamCalls.push([agent, enabled])
					},
				}
			}
			return undefined
		}
		host.ctx.sessionController.agents = {
			presetForObservation: () => ({}),
			composeAgent: async () => ({ agentPreset: 'default' }),
		}
		host.ctx.agents.create = async (args) => {
			childIdRef.value = args.sessionId
			return { agent: childAgent, dispose: () => {} }
		}
		const { routes } = setup(host, { isClaudeSession: () => true })
		await routes.checkout({ sessionId: 'parent', anchorSeq: 9, question: 'q', requestId: 'req-team' })
		check(childIdRef.value !== undefined, '父会话开着 Agent Teams 时仍能建出分支')
		check(teamCalls.length === 1 && teamCalls[0][0] === childAgent && teamCalls[0][1] === true, '把父会话的 Agent Teams 模式恢复给子会话')
	}
	{
		const teamParent = turnsEvents(2)
		teamParent.events.splice(4, 0, {
			type: 'team/mode',
			seq: 0,
			time: new Date(0).toISOString(),
			data: { enabled: false },
		})
		for (const [index, event] of teamParent.events.entries()) event.seq = index + 1
		const host = makeHost({ eventsFor: { parent: teamParent.events }, statusOf: () => 'idle' })
		const teamCalls = []
		host.ctx.get = (name) => {
			if (name === 'sessionQuery') {
				return {
					observeSession: async () => ({
						header: { id: 'parent', cwd: '/work' },
						events: teamParent.events,
						inheritedEventCount: 0,
						[Symbol.dispose]: () => {},
					}),
				}
			}
			if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek', model: 'm' }) }
			if (name === 'workspaceRegistry') return { list: () => [] }
			if (name === 'agentTeams') return { setEnabled: async (agent, enabled) => teamCalls.push(enabled) }
			return undefined
		}
		host.ctx.sessionController.agents = {
			presetForObservation: () => ({}),
			composeAgent: async () => ({ agentPreset: 'default' }),
		}
		host.ctx.agents.create = async () => ({ agent: { id: 'child-agent' }, dispose: () => {} })
		const { routes } = setup(host, { isClaudeSession: () => true })
		await routes.checkout({ sessionId: 'parent', anchorSeq: 9, question: 'q', requestId: 'req-team-off' })
		check(teamCalls.length === 1 && teamCalls[0] === false, '父会话明确关着 Agent Teams 时给子会话补上关闭状态')
	}

	// ---------- 非 claude 不补跑 graft ----------
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { routes, graftCalls } = setup(host, { isClaudeSession: () => false })
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-2' })
		check(graftCalls.length === 0, '非 claude 会话不调用 graft')
	}

	// ---------- graft 结果：ok 不警告；no-anchor 警告；parent-busy 排重试 ----------
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { routes } = setup(host, { isClaudeSession: () => true, graftImpl: () => ({ grafted: true, reason: 'native-context-is-enough' }) })
		const r = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-3' })
		check(r.warning === undefined, 'native-context-is-enough 不算失败')
	}
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { routes, retryCalls } = setup(host, { isClaudeSession: () => true, graftImpl: () => ({ grafted: false, reason: 'parent-busy' }) })
		const r = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-4' })
		check(retryCalls.length === 1 && retryCalls[0][1] === 'child-1' && retryCalls[0][2] === 'parent' && retryCalls[0][3] === 2, 'parent-busy 时排补接重试')
		check(r.warning === undefined, 'parent-busy 排队重试，不标 graft-skipped')
	}
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { routes } = setup(host, { isClaudeSession: () => true, graftImpl: () => ({ grafted: false, reason: 'no-anchor' }) })
		const r = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-5' })
		check(r.warning === 'checkout/graft-skipped', '没接上上下文时 200 + warning graft-skipped')
		check(r.branch?.id === 'child-1', 'graft 失败不影响分支创建结果')
	}

	// ---------- prompt 失败：仍 200 + warning，questionSent=false，resend 可重发 ----------
	{
		let failOnce = true
		const host = makeHost({
			eventsFor: { parent: parent.events, 'child-1': child.events },
			promptImpl: () => {
				if (failOnce) {
					failOnce = false
					throw new Error('boom')
				}
				return {}
			},
		})
		const { routes, checkout } = setup(host)
		const r = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-6' })
		check(r.warning === 'checkout/prompt-failed', 'prompt 失败时 200 + warning prompt-failed')
		check(r.branch?.questionSent === false, 'prompt 失败时 questionSent=false')
		const re = await routes.resend({ branchId: 'child-1', requestId: 'req-6' })
		check(re.warning === undefined && re.branch?.questionSent === true, 'resend 成功后 questionSent=true')
		const prompts = host.calls.filter(([name]) => name === 'prompt').length
		check(prompts === 2, 'resend 真的重发了一次 prompt')
		const re2 = await routes.resend({ branchId: 'child-1', requestId: 'req-6' })
		check(re2.branch?.questionSent === true, '已发出的分支 resend 幂等')
		check(host.calls.filter(([name]) => name === 'prompt').length === 2, '已发出的分支不再重复 prompt')
		await expectHttp(routes.resend({ branchId: 'child-1', requestId: 'other' }), 400, 'checkout/bad-request', 'resend requestId 不一致')
		await expectHttp(routes.resend({ branchId: 'nope', requestId: 'req-6' }), 404, 'checkout/branch-not-found', 'resend 未知分支')
		await routes.discardBranch({ branchId: 'child-1', revision: checkout.read().revision })
		await expectHttp(routes.resend({ branchId: 'child-1', requestId: 'req-6' }), 409, 'merge/branch-closed', '已关闭分支不能重发')
		check(host.calls.filter(([name]) => name === 'prompt').length === 2, '已关闭分支重发不触发 prompt')
	}

	// ---------- fork 失败：502、不写 overlay、不发 prompt ----------
	{
		const host = makeHost({
			eventsFor: { parent: parent.events },
			forkImpl: () => {
				throw new Error('fork 炸了')
			},
		})
		const { checkout, routes } = setup(host)
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-7' }), 502, 'checkout/fork-failed', 'fork 抛错')
		check(Object.keys(checkout.read().branches).length === 0, 'fork 失败不写分支记录')
		check(host.calls.every(([name]) => name !== 'prompt'), 'fork 失败不发 prompt')
	}

	// ---------- 参数与门禁 ----------
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { routes } = setup(host)
		await expectHttp(routes.checkout(null), 400, 'checkout/bad-request', 'body 不是对象')
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '   ', requestId: 'r' }), 400, 'checkout/bad-request', '空追问')
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'x'.repeat(65) }), 400, 'checkout/bad-request', 'requestId 超长')
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q'.repeat(8001), requestId: 'r' }), 400, 'checkout/bad-request', '追问超长')
		await expectHttp(routes.checkout({ sessionId: 'missing', anchorSeq: 7, question: 'q', requestId: 'r' }), 404, 'checkout/session-not-found', '父会话不存在')
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 30, question: 'q', requestId: 'r' }), 409, 'checkout/anchor-not-found', 'anchorSeq 超过日志末尾')
		// anchorSeq 落在轮内行（例如提问行）时，切点是该轮自己的 turn/end；见下「切点轮没答完」
	}

	// anchor 指向 aborted 轮
	{
		const aborted = turnsEvents(1)
		aborted.events[3].data.reason = { kind: 'aborted' }
		const host = makeHost({ eventsFor: { parent: aborted.events } })
		const { routes } = setup(host)
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 2, question: 'q', requestId: 'r' }), 409, 'checkout/turn-not-complete', '切点轮没答完')
		// 没有回答文本
		const noAnswer = turnsEvents(1)
		noAnswer.events[2].data.message.content = []
		const host2 = makeHost({ eventsFor: { parent: noAnswer.events } })
		const { routes: routes2 } = setup(host2)
		await expectHttp(routes2.checkout({ sessionId: 'parent', anchorSeq: 2, question: 'q', requestId: 'r' }), 409, 'checkout/no-answer', '切点轮没有回答文本')
	}

	// 撤回过的轮
	{
		const rewound = turnsEvents(1)
		rewound.events[1].surfaceOp = 'append'
		rewound.events.push({ type: 'user/message', seq: 5, time: new Date(0).toISOString(), data: { content: [] }, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 } })
		const host = makeHost({ eventsFor: { parent: rewound.events } })
		const { routes } = setup(host)
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 2, question: 'q', requestId: 'r' }), 409, 'checkout/turn-rewound', '切点轮被撤回')
	}

	// 父会话是子代理 fork / 是已有的追问分支 / 正在跑
	{
		const sub = makeHost({ eventsFor: { parent: parent.events }, sessions: [{ header: { id: 'parent', cwd: '/work', origin: 'subagent' } }] })
		const { routes } = setup(sub)
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'r' }), 409, 'checkout/parent-is-subagent', '子代理 fork 不能当父会话')
	}
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { routes } = setup(host)
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'first' })
		const parentAsChild = turnsEvents(2, { seedUpTo: 2 })
		const host2 = makeHost({ eventsFor: { 'child-1': parentAsChild.events }, sessions: [{ header: { id: 'child-1', cwd: '/work' } }] })
		const { checkout: c2, routes: r2 } = setup(host2)
		await c2.addBranch({ id: 'child-1', parent: 'x', cutSeq: 1, cutTurn: 1, question: 'q', requestId: 'old', questionSent: true, status: 'open', createdAt: 't', nodes: {}, history: [] })
		await expectHttp(r2.checkout({ sessionId: 'child-1', anchorSeq: 7, question: 'q', requestId: 'r' }), 409, 'checkout/parent-is-branch', '继承来的轮次不能再当切点')
		await expectHttp(r2.checkout({ sessionId: 'child-1', anchorSeq: 4, question: 'q', requestId: 'r2' }), 409, 'checkout/parent-is-branch', '继承来的轮次（turn 1）也不能当切点')
	}
	{
		// 追问分支里自己问出来的轮次可以继续追问，形成嵌套分支。
		const branchOwn = turnsEvents(1, { seedUpTo: 2 })
		const host = makeHost({
			eventsFor: { 'child-1': branchOwn.events },
			sessions: [{ header: { id: 'child-1', cwd: '/work' } }],
			forkImpl: async () => ({ sessionId: 'grand-1' }),
		})
		const { checkout: c3, routes: r3 } = setup(host)
		await c3.addBranch({ id: 'child-1', parent: 'parent', cutSeq: 4, cutTurn: 1, question: '旧问', requestId: 'old', questionSent: true, status: 'open', createdAt: 't', nodes: {}, history: [] })
		const nested = await r3.checkout({ sessionId: 'child-1', anchorSeq: 13, question: '子追问', requestId: 'nested-1' })
		check(nested.branch?.id === 'grand-1', '分支自有轮次上开追问：新建嵌套分支 grand-1')
		check(nested.branch?.parent === 'child-1' && nested.branch?.cutTurn === 3 && nested.branch?.cutSeq === 13, '嵌套分支挂在 child-1 的 turn 3 上')
		check(host.calls.filter(([name]) => name === 'fork').length === 1, '嵌套追问 fork 一次')
		const prompt = host.calls.find(([name]) => name === 'prompt')?.[1]
		check(prompt?.sessionId === 'grand-1' && prompt?.content?.[0]?.text === '子追问', '嵌套追问 prompt 发给 grand-1')
		check(c3.read().branches['grand-1']?.parent === 'child-1', '账本里留嵌套分支记录')
	}
	{
		// 父会话在跑新的轮次、但切点轮已经答完：允许开追问。
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events }, statusOf: () => 'running' })
		const { routes, checkout: c4 } = setup(host)
		const result = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '父会话还在跑时的追问', requestId: 'running-parent-ok' })
		check(result.branch?.id === 'child-1', '父会话在跑时照常建分支')
		check(host.calls.filter(([name]) => name === 'fork').length === 1, '父会话在跑时 fork 一次')
		check(host.calls.find(([name]) => name === 'prompt')?.[1]?.content?.[0]?.text === '父会话还在跑时的追问', '追问照常发给子会话')
		check(c4.read().branches['child-1']?.parent === 'parent', '分支账本照常记录')
	}
	{
		// 正在输出的那一轮没有 turn/end：明确拒绝为「没答完」。
		const running = turnsEvents(2)
		let seq = running.events[running.events.length - 1].seq
		const push = (type, data) => running.events.push({ type, seq: ++seq, time: new Date(0).toISOString(), data })
		push('turn/start', { turn: 3 })
		push('user/message', { turn: 3, content: [{ type: 'text', text: '问3' }], source: { kind: 'user' } })
		push('assistant/message', { turn: 3, message: { role: 'assistant', content: [{ type: 'text', text: '答到一半' }] } })
		const host = makeHost({ eventsFor: { parent: running.events }, statusOf: () => 'running' })
		const { routes } = setup(host)
		await expectHttp(routes.checkout({ sessionId: 'parent', anchorSeq: seq - 1, question: 'q', requestId: 'running-turn-no' }), 409, 'checkout/turn-not-complete', '要分叉的那一轮还没输出完时拒绝')
		check(host.calls.filter(([name]) => name === 'fork').length === 0, '未答完的轮次不 fork')
	}

	// ---------- 并发同 requestId：共享一次执行，不重复 fork/prompt ----------
	{
		let release
		const gate = new Promise((resolve) => { release = resolve })
		const host = makeHost({
			eventsFor: { parent: parent.events, 'child-1': child.events },
			forkImpl: async () => {
				await gate
				return { sessionId: 'child-1' }
			},
		})
		const { checkout, routes } = setup(host)
		const first = routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '并发追问', requestId: 'req-concurrent' })
		const second = routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '并发追问', requestId: 'req-concurrent' })
		release()
		const [a, b] = await Promise.all([first, second])
		check(a.branch?.id === 'child-1' && b.branch?.id === 'child-1', '两个并发请求拿到同一条分支')
		check(host.calls.filter(([name]) => name === 'fork').length === 1, '并发同 requestId 只 fork 一次')
		check(host.calls.filter(([name]) => name === 'prompt').length === 1, '并发同 requestId 只发一次 prompt')
		check(Object.keys(checkout.read().branches).length === 1, '账本里只留一条分支记录')
		const third = await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: '并发追问', requestId: 'req-concurrent' })
		check(third.deduped === true && third.branch?.id === 'child-1', '完成后同 requestId 继续幂等命中')
		check(host.calls.filter(([name]) => name === 'fork').length === 1, '幂等命中不再 fork')
	}

	// ---------- merge / discard / reopen ----------
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { checkout, routes } = setup(host)
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-m' })
		const rev = checkout.read().revision
		const merged = await routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: rev })
		check(merged.branch?.status === 'merged', 'merge 后分支 status=merged')
		check(merged.branch?.nodes?.['3'] === 'merged', '选中的局部轮次标 merged')
		check(merged.merge?.pending === true, '返回 pending 标记')
		const pending = checkout.pendingMergesFor('parent')
		check(pending.length === 1 && pending[0].id === 'merge-1', '主会话有一条 pending 并回')
		check(pending[0].target === 'parent' && pending[0].nodes?.[0] === 3, '并回记录指向主会话与选中轮次')
		check(pending[0].text.includes('### 分支第 3 轮') && pending[0].text.includes('答3'), '并回文本带该轮结论')
		check(outlinesMeta(checkout, [{ id: 'parent' }, { id: 'child-1' }]).merges.length === 1, '/outlines 增量带 pending 并回')
		const meta = outlinesMeta(checkout, [{ id: 'parent' }, { id: 'child-1' }])
		check(meta.branches.length === 1 && meta.branches[0].id === 'child-1', '/outlines 增量带分支记录')
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: rev + 1 }), 409, 'merge/branch-closed', '已合并分支不能再合并')
		await expectHttp(routes.discardBranch({ branchId: 'child-1', revision: checkout.read().revision }), 409, 'merge/branch-closed', '已合并分支不能丢弃')
		const reopened = await routes.reopenBranch({ branchId: 'child-1', revision: checkout.read().revision })
		check(reopened.branch?.status === 'open' && reopened.branch?.nodes?.['3'] === 'merged', '重新打开保留已合并节点')
		await expectHttp(routes.reopenBranch({ branchId: 'child-1', revision: checkout.read().revision + 1 }), 409, 'merge/stale', 'open 分支 reopen 也校验 revision')
		const again = await routes.reopenBranch({ branchId: 'child-1', revision: checkout.read().revision })
		check(again.branch?.status === 'open', 'revision 正确时 reopen 对 open 分支幂等')
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: checkout.read().revision }), 409, 'merge/no-nodes', '已合并节点不能重复并回')
	}

	// discard 与 reopen
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { checkout, routes } = setup(host)
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-d' })
		const rev = checkout.read().revision
		const discarded = await routes.discardBranch({ branchId: 'child-1', revision: rev })
		check(discarded.branch?.status === 'discarded', 'discard 后 status=discarded')
		check(discarded.branch?.nodes?.['3'] === 'discarded', '未并回的局部节点标 discarded')
		check(discarded.branch?.history?.at(-1)?.action === 'discard', 'history 记一笔 discard')
		const reopened = await routes.reopenBranch({ branchId: 'child-1', revision: checkout.read().revision })
		check(reopened.branch?.status === 'open', 'reopen 后 status=open')
		check(reopened.branch?.nodes?.['3'] === undefined, 'reopen 清掉 discarded 标记')
	}

	// merge 门禁：stale / busy / parent-gone / inject-unavailable / no-nodes
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { checkout, routes } = setup(host)
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-g' })
		const rev = checkout.read().revision
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: rev - 1 }), 409, 'merge/stale', 'revision 过期')
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [], revision: rev }), 409, 'merge/no-nodes', '没选节点')
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [99], revision: rev }), 409, 'merge/no-nodes', '选了不存在的轮次')
	}
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events }, statusOf: () => 'running' })
		const { checkout, routes } = setup(host)
		await checkout.addBranch({ id: 'child-1', parent: 'parent', cutSeq: 8, cutTurn: 2, question: 'q', requestId: 'old', questionSent: true, status: 'open', createdAt: 't', nodes: {}, history: [] })
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: checkout.read().revision }), 409, 'merge/main-busy', '主会话在跑时拒绝并回')
		check(Object.keys(checkout.read().merges).length === 0, 'main-busy 不写 pending')
	}
	{
		const host = makeHost({ eventsFor: { 'child-1': child.events }, sessions: [{ header: { id: 'child-1', cwd: '/work' } }] })
		const { checkout, routes } = setup(host)
		await checkout.addBranch({ id: 'child-1', parent: 'parent', cutSeq: 8, cutTurn: 2, question: 'q', requestId: 'old', questionSent: true, status: 'open', createdAt: 't', nodes: {}, history: [] })
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: checkout.read().revision }), 409, 'merge/parent-gone', '主会话不存在')
	}
	{
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': child.events } })
		const { checkout, routes } = setup(host, { loadLlm: async () => ({}) })
		await checkout.addBranch({ id: 'child-1', parent: 'parent', cutSeq: 8, cutTurn: 2, question: 'q', requestId: 'old', questionSent: true, status: 'open', createdAt: 't', nodes: {}, history: [] })
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3], revision: checkout.read().revision }), 503, 'merge/inject-unavailable', '注入库不可用（没有 createUserMessage）')
		check(Object.keys(checkout.read().merges).length === 0, 'inject-unavailable 不写 pending')
		check(checkout.getBranch('child-1')?.status === 'open', 'inject-unavailable 不改分支状态')
	}

	// B4：运行中/中止的局部轮次不是可并回节点，也不能被标成 discarded
	{
		const mixed = [
			...turnsEvents(1, { seedUpTo: 2 }).events,
			{ type: 'turn/start', seq: 14, data: { turn: 4 } },
			{ type: 'user/message', seq: 15, data: { turn: 4, content: [{ type: 'text', text: '问4' }] } },
			{ type: 'assistant/message', seq: 16, data: { turn: 4, message: { role: 'assistant', content: [{ type: 'text', text: '半截回答4' }] } } },
			{ type: 'turn/start', seq: 17, data: { turn: 5 } },
			{ type: 'user/message', seq: 18, data: { turn: 5, content: [{ type: 'text', text: '问5' }] } },
			{ type: 'assistant/message', seq: 19, data: { turn: 5, message: { role: 'assistant', content: [{ type: 'text', text: '中止回答5' }] } } },
			{ type: 'turn/end', seq: 20, data: { turn: 5, reason: { kind: 'aborted' } } },
		]
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': mixed } })
		const { checkout, routes } = setup(host)
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-unfinished' })
		const merged = await routes.mergeBranch({ branchId: 'child-1', nodes: [3, 4, 5], revision: checkout.read().revision })
		check(merged.branch?.nodes?.['3'] === 'merged', '已完成局部轮次正常并回')
		check(merged.branch?.nodes?.['4'] === undefined && merged.branch?.nodes?.['5'] === undefined, '运行中与中止轮次不会被标 merged/discarded')
		check(merged.merge?.pending === true, '只并回已完成节点')
	}
	{
		const onlyUnfinished = [
			...turnsEvents(2).events,
			{ type: 'session/end-seed', seq: 9, data: { inherited: true } },
			{ type: 'turn/start', seq: 10, data: { turn: 3 } },
			{ type: 'user/message', seq: 11, data: { turn: 3, content: [{ type: 'text', text: '问3' }] } },
			{ type: 'assistant/message', seq: 12, data: { turn: 3, message: { role: 'assistant', content: [{ type: 'text', text: '半截3' }] } } },
			{ type: 'turn/start', seq: 13, data: { turn: 4 } },
			{ type: 'user/message', seq: 14, data: { turn: 4, content: [{ type: 'text', text: '问4' }] } },
			{ type: 'assistant/message', seq: 15, data: { turn: 4, message: { role: 'assistant', content: [{ type: 'text', text: '中止4' }] } } },
			{ type: 'turn/end', seq: 16, data: { turn: 4, reason: { kind: 'aborted' } } },
		]
		const host = makeHost({ eventsFor: { parent: parent.events, 'child-1': onlyUnfinished } })
		const { checkout, routes } = setup(host)
		await routes.checkout({ sessionId: 'parent', anchorSeq: 7, question: 'q', requestId: 'req-none' })
		await expectHttp(routes.mergeBranch({ branchId: 'child-1', nodes: [3, 4], revision: checkout.read().revision }), 409, 'merge/no-nodes', '只有未完成轮次时没有可并回节点')
		check(checkout.getBranch('child-1')?.status === 'open' && Object.keys(checkout.getBranch('child-1')?.nodes || {}).length === 0, 'no-nodes 失败不改分支节点')
		const discarded = await routes.discardBranch({ branchId: 'child-1', revision: checkout.read().revision })
		check(discarded.branch?.status === 'discarded', 'discard 仍能关闭分支')
		check(Object.keys(discarded.branch?.nodes || {}).length === 0, '丢弃不把运行中/中止轮次标 discarded')
		check(JSON.stringify(discarded.branch?.history?.at(-1)?.nodes) === '[]', 'discard history 也不含未完成轮次')
	}

	console.log('✓ test-checkout-routes.mjs：路由门禁、graft 时序、merge/discard/reopen 均符合预期')
} finally {
	rmSync(lab, { recursive: true, force: true })
	for (const dir of labs) rmSync(dir, { recursive: true, force: true })
}

report()
