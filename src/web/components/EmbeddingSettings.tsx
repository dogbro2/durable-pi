import { useEffect, useState } from "react";
import type { EmbeddingSettingsPatch, EmbeddingSettingsView } from "../lib/api";
import { EMBEDDING_PLACEHOLDERS } from "../lib/provider";
import type { EmbeddingProviderOption } from "../hooks/useSettingsData";

/**
 * 知識庫 embedding 設定（v1.3.0）：供應商 / 模型 / 端點 / 向量儲存 / PDF·DOCX 轉換。
 * 純展示元件：讀寫都經 useSettingsData 傳進來的回撥，元件裡不直接打介面。
 * 程式碼裡沒有任何預設模型；輸入框裡的只是示例。
 */
type Props = {
	embedding: EmbeddingSettingsView | null;
	providers: EmbeddingProviderOption[];
	busy: boolean;
	message: { tone: "ok" | "error"; text: string } | null;
	onSave: (patch: EmbeddingSettingsPatch) => Promise<boolean>;
	onTest: () => void;
};

type Draft = {
	provider: string;
	model: string;
	providerRef: string;
	baseUrl: string;
	apiKey: string;
	store: string;
	docConvert: string;
};

function draftOf(view: EmbeddingSettingsView | null): Draft {
	return {
		provider: view?.provider ?? "",
		model: view?.model ?? "",
		providerRef: view?.providerRef ?? "",
		baseUrl: view?.baseUrl ?? "",
		apiKey: "",
		store: view?.store ?? "auto",
		docConvert: view?.docConvert ?? "",
	};
}

const inputClass =
	"w-full rounded-md border border-slate-700 bg-slate-800/70 px-2 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 disabled:opacity-40";

export function EmbeddingSettings({ embedding, providers, busy, message, onSave, onTest }: Props) {
	const [draft, setDraft] = useState<Draft>(() => draftOf(embedding));
	useEffect(() => {
		setDraft(draftOf(embedding));
	}, [embedding]);

	if (!embedding) return <p className="text-xs text-slate-500">正在讀取 embedding 設定…</p>;

	const workersAi = Boolean(embedding.bindings?.workersAi);
	const vectorize = Boolean(embedding.bindings?.vectorize);
	const isOpenAi = draft.provider === "openai";
	const dirty = JSON.stringify({ ...draft, apiKey: "" }) !== JSON.stringify(draftOf(embedding)) || Boolean(draft.apiKey);

	const save = async () => {
		const ok = await onSave({
			provider: draft.provider,
			model: draft.model,
			providerRef: isOpenAi ? draft.providerRef : "",
			baseUrl: isOpenAi && !draft.providerRef ? draft.baseUrl : embedding.baseUrl ?? "",
			apiKey: isOpenAi && !draft.providerRef ? draft.apiKey : "",
			store: draft.store,
			docConvert: draft.docConvert,
		});
		if (ok) setDraft((prev) => ({ ...prev, apiKey: "" }));
	};

	return (
		<div className="space-y-2">
			<p className="text-xs leading-relaxed text-slate-500">
				向量 / 混合檢索需要一個 embedding 模型。未設定時只用關鍵詞檢索（SQLite FTS5，零外部呼叫）。可選 Workers AI（需
				AI 繫結）或任何 OpenAI 相容的 <code className="mx-1 rounded bg-slate-800 px-1">/embeddings</code> 端點。
			</p>

			<div className="inline-flex rounded-lg border border-slate-700 p-0.5" role="group" aria-label="embedding 供應商">
				{[
					{ value: "", label: "關閉", disabled: false, title: "只用關鍵詞檢索" },
					{ value: "workers-ai", label: "Workers AI", disabled: !workersAi, title: workersAi ? "" : "此部署沒有 Workers AI 繫結（env.AI）" },
					{ value: "openai", label: "OpenAI 相容 API", disabled: false, title: "" },
				].map((option) => (
					<button
						key={option.value || "off"}
						type="button"
						disabled={option.disabled}
						title={option.title || undefined}
						aria-pressed={draft.provider === option.value}
						onClick={() => setDraft({ ...draft, provider: option.value })}
						className={`rounded-md px-3 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
							draft.provider === option.value ? "bg-sky-600 text-white" : "text-slate-300 hover:text-white"
						}`}
					>
						{option.label}
					</button>
				))}
			</div>

			{draft.provider && (
				<div className="space-y-1.5">
					{isOpenAi && (
						<>
							<label className="block text-[11px] text-slate-400" htmlFor="embed-endpoint-source">
								端點與金鑰
							</label>
							<select
								id="embed-endpoint-source"
								value={draft.providerRef}
								onChange={(e) => setDraft({ ...draft, providerRef: e.target.value })}
								className={inputClass}
							>
								<option value="">自行填寫</option>
								{providers.map((provider) => (
									<option key={provider.id} value={provider.id}>
										沿用模型供應商：{provider.name}（{provider.baseUrl}）
									</option>
								))}
							</select>
							{!draft.providerRef && (
								<>
									<input
										value={draft.baseUrl}
										onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
										placeholder={`Base URL，${EMBEDDING_PLACEHOLDERS.baseUrl}`}
										aria-label="embedding Base URL"
										className={inputClass}
									/>
									<input
										value={draft.apiKey}
										onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
										placeholder={embedding.hasKey ? `API Key（已儲存 ${embedding.keyHint}，留空不變）` : "API Key（端點不需要時可留空）"}
										type="password"
										autoComplete="off"
										aria-label="embedding API Key"
										className={inputClass}
									/>
								</>
							)}
						</>
					)}
					<input
						value={draft.model}
						onChange={(e) => setDraft({ ...draft, model: e.target.value })}
						placeholder={`模型名稱，${isOpenAi ? EMBEDDING_PLACEHOLDERS.openaiModel : EMBEDDING_PLACEHOLDERS.workersAiModel}`}
						aria-label="embedding 模型"
						className={inputClass}
					/>
					<label className="block text-[11px] text-slate-400" htmlFor="embed-store">
						向量儲存
					</label>
					<select
						id="embed-store"
						value={draft.store}
						onChange={(e) => setDraft({ ...draft, store: e.target.value })}
						className={inputClass}
					>
						<option value="auto">自動（有 Vectorize 繫結用 Vectorize，否則用 SQLite）</option>
						<option value="vectorize" disabled={!vectorize}>
							Vectorize{vectorize ? "" : "（此部署未繫結）"}
						</option>
						<option value="sqlite">SQLite（存在自己的 Durable Object 裡）</option>
					</select>
				</div>
			)}

			<label className={`flex items-start gap-2 pt-1 text-xs ${workersAi ? "text-slate-300" : "text-slate-500"}`}>
				<input
					type="checkbox"
					checked={draft.docConvert === "workers-ai"}
					disabled={!workersAi}
					onChange={(e) => setDraft({ ...draft, docConvert: e.target.checked ? "workers-ai" : "" })}
					className="mt-0.5"
				/>
				<span>
					用 Workers AI 把上傳的 PDF / DOCX 轉成 Markdown
					{!workersAi && <span className="block text-[11px] text-slate-500">此部署沒有 Workers AI 繫結，只能匯入 Markdown / TXT。</span>}
				</span>
			</label>

			<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
				<button
					type="button"
					onClick={() => void save()}
					disabled={busy || !dirty}
					className="rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-40"
				>
					儲存
				</button>
				<button
					type="button"
					onClick={onTest}
					disabled={busy || dirty || !embedding.configured}
					title={dirty ? "請先儲存" : embedding.configured ? "嵌入一段示例文字" : embedding.reason || undefined}
					className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/20 disabled:opacity-40"
				>
					{busy ? "處理中…" : "測試"}
				</button>
				{isOpenAi && !draft.providerRef && embedding.hasKey && (
					<button
						type="button"
						onClick={() => void onSave({ clearKey: true })}
						disabled={busy}
						className="rounded-md border border-slate-600 px-2.5 py-1.5 text-xs text-slate-300 disabled:opacity-40"
					>
						清除金鑰
					</button>
				)}
			</div>

			<p className={`text-xs ${embedding.configured ? "text-slate-400" : "text-amber-300/90"}`}>
				{embedding.configured
					? `已啟用 · ${embedding.provider === "workers-ai" ? "Workers AI" : "OpenAI 相容 API"} · ${embedding.model} · ${
							embedding.dims ? `${embedding.dims} 維` : "維度待偵測"
						} · ${embedding.activeStore === "vectorize" ? "Vectorize" : "SQLite"}`
					: `未啟用：${embedding.reason || "尚未設定"}。目前只用關鍵詞檢索。`}
			</p>
			{embedding.lastError && <p className="text-xs text-rose-300">最近錯誤：{embedding.lastError}</p>}
			{message && <p className={`text-xs ${message.tone === "ok" ? "text-emerald-300" : "text-rose-300"}`}>{message.text}</p>}
		</div>
	);
}
