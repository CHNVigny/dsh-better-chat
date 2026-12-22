/**
 * 缩略面板复用宿主 Markdown 渲染器时，对 `@deepseek-ai/dsh-client-ui-primitives`
 * 的导出做类型判定。
 *
 * ⚠️ 宿主的 MarkdownText 是 `React.memo(...)` 包出来的组件对象，`typeof` 是
 * `object` 不是 `function`。不能按 `typeof === 'function'` 猜组件 —— 那会让
 * 真宿主里永远拿不到 MarkdownText，缩略图全退回纯文本。
 */

/**
 * 从宿主 primitives 模块里挑出 MarkdownText。
 * @param module - `@deepseek-ai/dsh-client-ui-primitives` 的导出对象
 * @returns MarkdownText 组件（函数、memo 对象或未定义的任何非空组件），或 undefined
 */
export function markdownComponentOf(module) {
	const component = module && typeof module === 'object' ? module.MarkdownText : undefined
	return component === undefined || component === null ? undefined : component
}
