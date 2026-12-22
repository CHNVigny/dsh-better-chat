/**
 * 缩略面板里的「富回答」：用宿主主聊天同一个 MarkdownText 渲染，并把它交给
 * genui 的 sidechat adapter 接管 `dsh-ui` 围栏。纯 Markdown 渲染不依赖 genui；
 * 只有装了 genui 且回答里有 `dsh-ui` 围栏时，adapter 才会替换对应代码块。
 */
import { h, react, primitives } from './runtime.js'
import { GENUI_SURFACE, genuiHost, genuiSurface } from './genui-host.js'

/** 宿主主聊天的 MarkdownText（`@deepseek-ai/dsh-client-ui-primitives`）。 */
const MarkdownText = primitives && typeof primitives.MarkdownText === 'function' ? primitives.MarkdownText : undefined

/** 是否拿到了 MarkdownText —— 没拿到时面板仍走纯文本。 */
export const markdownAvailable = MarkdownText !== undefined

/**
 * MarkdownText 的界面标签。模块级冻结常量保持身份稳定，否则 MarkdownText 的
 * 组件表会随每次渲染重建（主聊天的 markdownLabels 也为此做了缓存）。
 */
const MARKDOWN_LABELS = Object.freeze({
	code: Object.freeze({
		copyLabel: '复制',
		copiedLabel: '已复制',
		toolbarLabels: Object.freeze({
			codeLabel: '代码',
			wrapLabel: '换行',
			unwrapLabel: '不换行',
		}),
	}),
	footnotes: '脚注',
})

const RICH_STYLE = Object.freeze({
	fontSize: '12px',
	lineHeight: '1.6',
	color: 'var(--dsw-alias-label-primary)',
	wordBreak: 'break-word',
	minWidth: 0,
})

/**
 * 渲染一轮已完成回答（Markdown + genui）。
 * @param props - `{ text, sessionId, eventSeq, send, style }`
 *   `send` 为把 genui 动作消息发回该分支会话的函数；不参与 surface 身份。
 */
export function RichAnswer(props) {
	const { text, sessionId, eventSeq, send, style } = props
	const rootRef = react.useRef(null)
	const sendRef = react.useRef(send)
	sendRef.current = send
	const [version, setVersion] = react.useState(0)
	react.useEffect(() => genuiHost.subscribe(() => setVersion((value) => value + 1)), [])
	react.useEffect(() => {
		const root = rootRef.current
		if (!root || genuiHost.size() === 0) return undefined
		const surface = genuiSurface({
			root,
			sessionId,
			eventSeq,
			text: typeof text === 'string' ? text : '',
			sendPrompt: (message) => {
				const runner = sendRef.current
				if (typeof runner !== 'function') return Promise.reject(new Error('缩略图没有可用的追问通道'))
				return Promise.resolve(runner(message))
			},
		})
		return genuiHost.mountAll(surface)
	}, [text, sessionId, eventSeq, version])

	if (MarkdownText === undefined) {
		return h('div', { style: Object.assign({}, RICH_STYLE, { whiteSpace: 'pre-wrap' }, style) }, typeof text === 'string' ? text : '')
	}
	return h('div', {
		ref: rootRef,
		'data-genui-surface': GENUI_SURFACE,
		'data-dsh-chat-tree-markdown': '1',
		style: Object.assign({}, RICH_STYLE, style),
	}, h(MarkdownText, { text: typeof text === 'string' ? text : '', labels: MARKDOWN_LABELS }))
}
