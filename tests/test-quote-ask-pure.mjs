/**
 * 引用文本追问的离线纯函数：目标判定（只认助手正文、排除 reasoning、非继承轮次）
 * 与错误码文案。
 *
 * @module test-quote-ask-pure
 */
import { check, loadClient, report } from './test-kit.mjs'

const { __pure: pure } = await loadClient()
const { quoteTargetOf, quoteAskErrorText } = pure

const base = { flowKind: 'assistant-step', turn: 3, anchorKey: '14:assistant-step1:1', sessionId: 'S', inherited: false }
check(quoteTargetOf(base) !== null && quoteTargetOf(base).sessionId === 'S' && quoteTargetOf(base).turn === 3, '助手正文选区得到目标')
check(quoteTargetOf({ ...base, flowKind: 'user' }) === null, '用户气泡不能追问')
check(quoteTargetOf({ ...base, anchorKey: '14:reasoning1:1' }) === null, 'reasoning 锚点不能追问')
check(quoteTargetOf({ ...base, inherited: true }) === null, '继承来的轮次不能追问')
check(quoteTargetOf({ ...base, inherited: false }) !== null, '分支自有轮次可以追问')
check(quoteTargetOf({ ...base, turn: 0 }) === null && quoteTargetOf({ ...base, turn: Number.NaN }) === null, '非法 turn 不能追问')
check(quoteTargetOf({ ...base, sessionId: '' }) === null, '空 sessionId 不能追问')
check(quoteTargetOf(null) === null, 'null 信息不能追问')
check(quoteAskErrorText('checkout/turn-not-complete') === '这一轮还没正常答完，不能从这儿追问', '已知错误码有中文文案')
check(String(quoteAskErrorText('checkout/whatever')).startsWith('追问失败：'), '未知错误码带前缀')
check(quoteAskErrorText('') === '追问失败', '空错误有兜底文案')

report()
