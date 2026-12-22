/**
 * 右侧面板的数据层：完整对话折叠（不截断成 64 字）、/conversation 的校验与错误码。
 *
 * 跑法：node tests/test-conversation.mjs
 *
 * @module test-conversation
 */
import { check, report } from './test-kit.mjs'
import {
	CONVERSATION_MAX_CHARS,
	allText,
	conversationOf,
	foldConversation,
	readSessionEvents,
} from '../index.js'
import { HttpError } from '../src/host/http.js'

let seq = 0
const ev = (type, data, extra = {}) => ({ type, seq: ++seq, time: new Date(0).toISOString(), data, ...extra })
const human = (text, extra = {}) => ({ type: 'text', text, ...extra })

console.log('用例 1：allText —— 只取 text 块，多块用空行连接，首尾 trim')
{
	check(allText({ content: '  原样字符串\n第二行  ' }) === '原样字符串\n第二行', '字符串 content 保留内部换行并 trim')
	check(allText({ message: { content: '  message 里  ' } }) === 'message 里', '兼容 data.message.content')
	check(allText({ content: [human('A'), { type: 'tool_use', name: 'x' }, { type: 'thinking', text: '想' }, human('B')] }) === 'A\n\nB', '只 join text 块，tool/thinking 忽略')
	check(allText({ content: [human('  A  '), human('B')] }) === 'A  \n\nB', '只 trim 整体，块内空白保留')
	check(allText({ content: [{ type: 'text', text: '   ' }] }) === '', '全空白的 text 块返回空串')
	check(allText(undefined) === '' && allText({}) === '' && allText({ content: 42 }) === '', '认不出内容时返回空串')
}

console.log('用例 2：foldConversation —— 完整原文不截断，空轮/继承/撤回排除')
{
	seq = 0
	const longPrompt = `开头-${'长'.repeat(80)}-结尾`
	const events = [
		// 第 1 轮：长文本完整返回
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human(longPrompt)], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human(`答-${'复'.repeat(90)}`)] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
		// 第 2 轮：多 text 块 + 工具/思考块
		ev('turn/start', { turn: 2 }),
		ev('user/message', { turn: 2, content: [human('问题甲'), human('问题乙')], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 2, message: { role: 'assistant', content: [{ type: 'thinking', text: '不该出现' }, human('答甲'), { type: 'tool_use', name: 'tool' }, human('答乙')] } }),
		ev('turn/end', { turn: 2, reason: { kind: 'completed' } }),
		// 第 3 轮：/compact 触发 compact；只有工具输出，没有文本
		ev('turn/start', { turn: 3 }),
		ev('user/message', { turn: 3, content: [human('/compact 总结')], source: { kind: 'user' } }),
		ev('turn/end', { turn: 3, reason: { kind: 'aborted' } }),
		// 第 4 轮：空轮（无提问无回答）不返回
		ev('turn/start', { turn: 4 }),
		ev('assistant/message', { turn: 4, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'only-tool' }] } }),
		ev('turn/end', { turn: 4, reason: { kind: 'completed' } }),
		// 第 5 轮：答完
		ev('turn/start', { turn: 5 }),
		ev('user/message', { turn: 5, content: [human('最后一问')], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 5, message: { role: 'assistant', content: [human('最终回答')] } }),
		ev('turn/end', { turn: 5, reason: { kind: 'completed' } }),
	]
	const { turns, title } = foldConversation(events)
	check(title === null, '没有标题事件时 title 为 null')
	check(turns.length === 4, `空轮应被排除，实际剩 ${turns.length} 轮：${turns.map((t) => t.turn).join(',')}`)
	const first = turns[0]
	check(first.seq === 1, `轮次应带 turn/start 的 seq=1，实际 ${first.seq}`)
	check(first.turn === 1 && first.prompt === longPrompt, '64 字以上的提问应完整返回，不再被 preview 截断')
	check(first.answer === `答-${'复'.repeat(90)}`, '64 字以上的回答应完整返回')
	check(first.time !== null && first.done === true && first.compact === false, 'time 沿用轮次、done 来自 completed、compact=false')
	const second = turns[1]
	check(second.prompt === '问题甲\n\n问题乙', `多 text 块该用空行连接并 trim，实际 ${JSON.stringify(second.prompt)}`)
	check(second.answer === '答甲\n\n答乙', `回答的多 text 块该 join、忽略 thinking/tool，实际 ${JSON.stringify(second.answer)}`)
	const third = turns[2]
	check(third.turn === 3 && third.compact === true && third.done === false, '/compact 的轮次 compact=true；aborted 的 done=false')
	check(!turns.some((t) => t.turn === 4), '只有 tool 块的空轮不返回')
	const last = turns[3]
	check(last.turn === 5 && last.prompt === '最后一问' && last.answer === '最终回答' && last.done === true, '尾部轮次字段完整')
}

console.log('用例 2b：foldConversation —— 重复轮号按 turn/start 顺序聚合，不串内容')
{
	seq = 0
	const events = [
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human('第一问')], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('第一答')] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human('第二问')], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('第二答')] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
	]
	const { turns } = foldConversation(events)
	check(turns.length === 2, `同轮号的两个 turn/start 都应返回，实际 ${turns.length}`)
	check(turns[0].prompt === '第一问' && turns[0].answer === '第一答', `第一段应保留第一问/第一答，实际 ${JSON.stringify([turns[0].prompt, turns[0].answer])}`)
	check(turns[1].prompt === '第二问' && turns[1].answer === '第二答', `第二段应保留第二问/第二答，实际 ${JSON.stringify([turns[1].prompt, turns[1].answer])}`)
}

console.log('用例 3：foldConversation —— 超长截断到 100000 并带尾标')
{
	seq = 0
	const hugePrompt = '提'.repeat(CONVERSATION_MAX_CHARS + 500)
	const hugeAnswer = '答'.repeat(CONVERSATION_MAX_CHARS + 1)
	const events = [
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human(hugePrompt)], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human(hugeAnswer)] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
	]
	const { turns } = foldConversation(events)
	const suffix = '\n…（内容过长，已截断）'
	check(CONVERSATION_MAX_CHARS === 100000, '上限常量应为 100000')
	check(turns.length === 1, '一轮')
	check(turns[0].prompt.length === CONVERSATION_MAX_CHARS + suffix.length, `超长提问截到 100000 + 尾标，实际 ${turns[0].prompt.length}`)
	check(turns[0].prompt.startsWith('提'.repeat(CONVERSATION_MAX_CHARS)) && turns[0].prompt.endsWith(suffix), '提问保留前 100000 字并带截断尾标')
	check(turns[0].answer.endsWith(suffix) && turns[0].answer.startsWith('答'.repeat(CONVERSATION_MAX_CHARS)), '超长回答同样截断并带尾标')
	// 恰好 100000 不应被截断
	seq = 0
	const exact = '恰'.repeat(CONVERSATION_MAX_CHARS)
	const exactTurns = foldConversation([
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human(exact)], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('ok')] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
	]).turns
	check(exactTurns[0].prompt === exact, '恰好 100000 字不截断')
}

console.log('用例 4：foldConversation —— 继承段与撤回轮不返回；标题沿用')
{
	// 继承段：seed 之前的两轮是父分支抄来的
	seq = 0
	const inheritedEvents = [
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human('继承问1')], source: { kind: 'user' } }, { surfaceOp: 'append' }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('继承答1')] } }, { surfaceOp: 'append' }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
		ev('turn/start', { turn: 2 }),
		ev('user/message', { turn: 2, content: [human('继承问2')], source: { kind: 'user' } }, { surfaceOp: 'append' }),
		ev('assistant/message', { turn: 2, message: { role: 'assistant', content: [human('继承答2')] } }, { surfaceOp: 'append' }),
		ev('turn/end', { turn: 2, reason: { kind: 'completed' } }),
		ev('session/end-seed', { inherited: true }),
		ev('turn/start', { turn: 3 }),
		ev('user/message', { turn: 3, content: [human('自己的问')], source: { kind: 'user' } }, { surfaceOp: 'append' }),
		ev('assistant/message', { turn: 3, message: { role: 'assistant', content: [human('自己的答')] } }, { surfaceOp: 'append' }),
		ev('turn/end', { turn: 3, reason: { kind: 'completed' } }),
		ev('session/title', { title: '分支标题' }),
	]
	const inherited = foldConversation(inheritedEvents)
	check(inherited.title === '分支标题', 'title 沿用 session/title')
	check(inherited.turns.length === 1 && inherited.turns[0].turn === 3, `继承轮不返回，实际 ${inherited.turns.map((t) => t.turn).join(',')}`)
	check(inherited.turns[0].prompt === '自己的问' && inherited.turns[0].answer === '自己的答', '保留自己的轮次原文')

	// 撤回：提问行被 surface replace 遮掉
	seq = 0
	const promptSeq = seq + 2
	const answerSeq = seq + 3
	const rewoundEvents = [
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human('被撤回的问')], source: { kind: 'user' } }, { surfaceOp: 'append' }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('被撤回的答')] } }, { surfaceOp: 'append' }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
		ev('user/message', { turn: 2, content: [human('撤回占位')], source: { kind: 'plugin' } }, { surfaceOp: { op: 'replace', startSeq: promptSeq, endSeq: answerSeq } }),
	]
	const rewound = foldConversation(rewoundEvents)
	check(rewound.turns.length === 0, `被撤回的轮次不返回，实际 ${rewound.turns.map((t) => t.turn).join(',')}`)
}

console.log('用例 4b：foldConversation —— 同一轮里的插话（多条真人消息）全部保留')
{
	seq = 0
	const events = [
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human('第一问')], source: { kind: 'user' } }),
		ev('user/message', { turn: 1, content: [human('宿主注入的上下文')], source: { kind: 'memory' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('第一版回答')] } }),
		ev('user/message', { turn: 1, content: [human('插话补充')], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('最终回答')] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
	]
	const { turns } = foldConversation(events)
	check(turns.length === 1, '仍是一轮')
	check(Array.isArray(turns[0].prompts) && turns[0].prompts.length === 2, `应收集两条真人消息，实际 ${JSON.stringify(turns[0].prompts)}`)
	check(turns[0].prompt === '第一问' && turns[0].prompts[0] === '第一问', 'prompt 兼容字段仍取第一条')
	check(turns[0].prompts[1] === '插话补充', '插话按顺序保留')
	check(turns[0].answer === '最终回答', 'answer 仍取该轮最后一条助手文本')
}

console.log('用例 5：readSessionEvents —— 只读打开、读到事件、关闭句柄')
{
	let closed = 0
	const ctx = {
		sessionPersistence: {
			open: async (id, mode) => {
				check(id === 's1' && mode === 'read', '应以只读方式打开指定会话')
				return {
					read: async () => ({ events: [{ type: 'turn/start', data: { turn: 1 } }] }),
					close: async () => { closed += 1 },
				}
			},
		},
	}
	const events = await readSessionEvents(ctx, 's1')
	check(Array.isArray(events) && events.length === 1 && events[0].type === 'turn/start', '返回 result.events')
	check(closed === 1, '读完后关闭句柄')

	// 读取失败也要关句柄
	let failedClosed = 0
	const badCtx = {
		sessionPersistence: {
			open: async () => ({
				read: async () => { throw new Error('坏了') },
				close: async () => { failedClosed += 1 },
			}),
		},
	}
	let failed = false
	try { await readSessionEvents(badCtx, 's2') } catch { failed = true }
	check(failed === true && failedClosed === 1, 'read 失败时抛错且仍关闭句柄')
}

console.log('用例 6：conversationOf —— 200 / 400 / 404 与响应形状')
{
	seq = 0
	const events = [
		ev('turn/start', { turn: 1 }),
		ev('user/message', { turn: 1, content: [human('问')], source: { kind: 'user' } }),
		ev('assistant/message', { turn: 1, message: { role: 'assistant', content: [human('答')] } }),
		ev('turn/end', { turn: 1, reason: { kind: 'completed' } }),
		ev('session/title', { title: '标题' }),
	]
	const ctx = {
		sessionPersistence: {
			open: async (id) => {
				if (id !== 'ok') throw new Error('no such session')
				return { read: async () => ({ events }), close: async () => {} }
			},
		},
	}
	const answer = await conversationOf(ctx, 'ok')
	check(answer.id === 'ok' && answer.title === '标题' && Array.isArray(answer.turns), '/conversation 响应形状 {id,title,turns}')
	check(answer.turns.length === 1 && answer.turns[0].prompt === '问' && answer.turns[0].answer === '答', 'turns 是完整对话')

	const bad = async (id, why) => {
		try {
			await conversationOf(ctx, id)
			check(false, `${why} 应抛 400`)
		} catch (error) {
			check(error instanceof HttpError && error.status === 400 && error.message === 'id 参数无效', `${why} 应抛 400 id 参数无效，实际 ${error?.status} ${error?.message}`)
		}
	}
	await bad(undefined, '缺 id')
	await bad('', '空 id')
	await bad('   ', '全空白 id')
	await bad('x'.repeat(129), '超长 id')
	await bad(42, '非字符串 id')

	try {
		await conversationOf(ctx, 'missing')
		check(false, '未知会话应抛 404')
	} catch (error) {
		check(error instanceof HttpError && error.status === 404 && error.message === '读不到这个会话', `未知会话应抛 404 读不到这个会话，实际 ${error?.status} ${error?.message}`)
	}
}

report()
