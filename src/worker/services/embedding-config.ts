import { isWorkersAi, openAiEmbedder, workersAiEmbedder, type EmbedFn, type EmbeddingKind } from "../lib/embeddings";

/**
 * Embedding / 向量儲存 / 文件轉換設定（v1.3.0）。
 *
 * 原則：程式碼裡沒有任何預設模型或預設供應商。
 * - `embed_provider` 為空 = embedding 關閉，知識庫只用關鍵詞檢索（與預設安裝一致）；
 * - `workers-ai` 與 `openai`（OpenAI 相容 API）都只是使用者可選的供應商型別，模型名只來自使用者設定；
 * - `doc_convert` 為空 = 不解析 PDF / DOCX；選 `workers-ai` 才走 Workers AI 的 toMarkdown。
 *
 * 全部存在 `app_settings`（每位使用者一個 DO，天然按使用者隔離）。
 */

export type EmbeddingEnv = { AI?: unknown; KB_VEC?: unknown; CF_DISABLE_VECTOR?: string };
export type GetSetting = (key: string, fallback: string) => string;

export type EmbeddingProviderSetting = "" | EmbeddingKind;
export type VectorStoreChoice = "auto" | "vectorize" | "sqlite";
export type VectorStoreKind = "vectorize" | "sqlite";
export type DocConvertSetting = "" | "workers-ai";

export const EMBED_KEYS = {
	provider: "embed_provider",
	model: "embed_model",
	baseUrl: "embed_base_url",
	apiKey: "embed_api_key",
	providerRef: "embed_provider_ref",
	store: "kb_vector_store",
	dims: "embed_dims",
	lastError: "embed_last_error",
	docConvert: "doc_convert",
} as const;

/** 由 kb-service 執行時寫入的鍵（偵測到的維度、最近一次錯誤）。 */
export const EMBED_RUNTIME_KEYS: ReadonlySet<string> = new Set([EMBED_KEYS.dims, EMBED_KEYS.lastError]);

/** 備份時必須摘除的金鑰類設定。 */
export const EMBED_SECRET_KEYS: readonly string[] = [EMBED_KEYS.apiKey];

export type EmbeddingSettings = {
	provider: EmbeddingProviderSetting;
	model: string;
	baseUrl: string;
	apiKey: string;
	providerRef: string;
	store: VectorStoreChoice;
	dims: number;
	lastError: string;
	docConvert: DocConvertSetting;
};

export function embeddingSettings(get: GetSetting): EmbeddingSettings {
	const provider = get(EMBED_KEYS.provider, "");
	const store = get(EMBED_KEYS.store, "auto");
	const dims = Number(get(EMBED_KEYS.dims, "0"));
	return {
		provider: provider === "workers-ai" || provider === "openai" ? provider : "",
		model: get(EMBED_KEYS.model, "").trim(),
		baseUrl: get(EMBED_KEYS.baseUrl, "").trim().replace(/\/+$/, ""),
		apiKey: get(EMBED_KEYS.apiKey, "").trim(),
		providerRef: get(EMBED_KEYS.providerRef, "").trim(),
		store: store === "vectorize" || store === "sqlite" ? store : "auto",
		dims: Number.isFinite(dims) && dims > 0 ? Math.floor(dims) : 0,
		lastError: get(EMBED_KEYS.lastError, ""),
		docConvert: get(EMBED_KEYS.docConvert, "") === "workers-ai" ? "workers-ai" : "",
	};
}

export type ProviderLookup = (id: string) => { base_url: string; api_key: string } | undefined;

export type ResolvedEmbedding = {
	kind: EmbeddingKind;
	model: string;
	baseUrl: string;
	apiKey: string;
	store: VectorStoreKind;
	dims: number;
};

export type EmbeddingResolution = { ok: true; config: ResolvedEmbedding } | { ok: false; reason: string };

export function workersAiBound(env: EmbeddingEnv): boolean {
	return isWorkersAi(env.AI);
}

export function vectorizeBound(env: EmbeddingEnv): boolean {
	return Boolean(env.KB_VEC);
}

/** 解析出實際生效的向量儲存；auto = 綁了 Vectorize 用 Vectorize，否則用 DO SQLite。 */
export function resolveStore(choice: VectorStoreChoice, env: EmbeddingEnv): VectorStoreKind | null {
	if (choice === "sqlite") return "sqlite";
	if (choice === "vectorize") return vectorizeBound(env) ? "vectorize" : null;
	return vectorizeBound(env) ? "vectorize" : "sqlite";
}

/** 設定是否完整可用；不發任何網路請求（「可用」由測試按鈕與實際呼叫的錯誤回報）。 */
export function resolveEmbedding(settings: EmbeddingSettings, env: EmbeddingEnv, findProvider?: ProviderLookup): EmbeddingResolution {
	if (env.CF_DISABLE_VECTOR === "1") return { ok: false, reason: "此部署已用 CF_DISABLE_VECTOR=1 關閉向量檢索" };
	if (!settings.provider) return { ok: false, reason: "尚未設定 embedding 供應商" };
	if (!settings.model) return { ok: false, reason: "尚未填寫 embedding 模型" };
	const store = resolveStore(settings.store, env);
	if (!store) return { ok: false, reason: "選擇了 Vectorize，但此部署沒有 KB_VEC 繫結" };
	if (settings.provider === "workers-ai") {
		if (!workersAiBound(env)) return { ok: false, reason: "此部署沒有 Workers AI 繫結（env.AI）" };
		return { ok: true, config: { kind: "workers-ai", model: settings.model, baseUrl: "", apiKey: "", store, dims: settings.dims } };
	}
	let baseUrl = settings.baseUrl;
	let apiKey = settings.apiKey;
	if (settings.providerRef) {
		const row = findProvider?.(settings.providerRef);
		if (!row) return { ok: false, reason: "引用的模型供應商已不存在" };
		baseUrl = row.base_url.trim().replace(/\/+$/, "");
		apiKey = row.api_key;
	}
	if (!/^https?:\/\//.test(baseUrl)) return { ok: false, reason: "尚未填寫 embedding 端點（Base URL）" };
	return { ok: true, config: { kind: "openai", model: settings.model, baseUrl, apiKey, store, dims: settings.dims } };
}

/** 向量簽名：儲存 / 供應商型別 / 模型 / 維度任一改變，舊向量即視為過期，檢索不混用。 */
export function embeddingSignature(config: Pick<ResolvedEmbedding, "store" | "kind" | "model">, dims: number): string {
	return `${config.store}|${config.kind}|${config.model}|${dims}`;
}

export function createEmbedder(config: ResolvedEmbedding, env: EmbeddingEnv, fetchImpl?: typeof fetch): EmbedFn {
	return config.kind === "workers-ai"
		? workersAiEmbedder(env.AI, config.model)
		: openAiEmbedder({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, fetchImpl });
}

/** 設定頁展示用（金鑰只給提示，與 providers 的遮罩方式一致）。 */
export type EmbeddingView = {
	provider: EmbeddingProviderSetting;
	model: string;
	baseUrl: string;
	providerRef: string;
	hasKey: boolean;
	keyHint: string;
	store: VectorStoreChoice;
	activeStore: VectorStoreKind | null;
	dims: number;
	configured: boolean;
	reason: string;
	lastError: string;
	docConvert: DocConvertSetting;
	bindings: { workersAi: boolean; vectorize: boolean };
};

export function embeddingView(get: GetSetting, env: EmbeddingEnv, findProvider?: ProviderLookup): EmbeddingView {
	const settings = embeddingSettings(get);
	const resolved = resolveEmbedding(settings, env, findProvider);
	return {
		provider: settings.provider,
		model: settings.model,
		baseUrl: settings.baseUrl,
		providerRef: settings.providerRef,
		hasKey: Boolean(settings.apiKey),
		keyHint: settings.apiKey ? "••••" + settings.apiKey.slice(-4) : "",
		store: settings.store,
		activeStore: resolveStore(settings.store, env),
		dims: settings.dims,
		configured: resolved.ok,
		reason: resolved.ok ? "" : resolved.reason,
		lastError: settings.lastError,
		docConvert: settings.docConvert,
		bindings: { workersAi: workersAiBound(env), vectorize: vectorizeBound(env) },
	};
}
