/**
 * Embedding 用戶端與向量運算（純函式，ADR-0001 §5.6）。
 *
 * 程式碼裡沒有任何預設模型或預設供應商：模型名、端點、金鑰全部來自使用者在設定頁填寫的值。
 * - `workers-ai`：呼叫 Workers AI 繫結 `env.AI.run(model, { text })`；
 * - `openai`：任何 OpenAI 相容的 `POST {baseUrl}/embeddings` 端點。
 *
 * 向量在 DO SQLite 裡以 Float32 BLOB 儲存（kb_vectors），檢索時在 Worker 側暴力計算 cosine。
 */

export type EmbeddingKind = "workers-ai" | "openai";

export type EmbedFn = (texts: string[]) => Promise<number[][]>;

export class EmbeddingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EmbeddingError";
	}
}

type WorkersAiLike = { run(model: string, input: unknown): Promise<unknown> };

export function isWorkersAi(value: unknown): value is WorkersAiLike {
	return Boolean(value && typeof value === "object" && "run" in value && typeof (value as { run?: unknown }).run === "function");
}

function checkVectors(vectors: unknown, expected: number): number[][] {
	if (!Array.isArray(vectors) || vectors.length !== expected) throw new EmbeddingError("embedding 返回格式不正確");
	const out: number[][] = [];
	for (const row of vectors) {
		if (!Array.isArray(row) || !row.length || !row.every((n) => typeof n === "number" && Number.isFinite(n))) {
			throw new EmbeddingError("embedding 返回格式不正確");
		}
		out.push(row as number[]);
	}
	const dims = out[0]?.length ?? 0;
	if (out.some((row) => row.length !== dims)) throw new EmbeddingError("embedding 返回的向量維度不一致");
	return out;
}

/** Workers AI 繫結：`{ data: number[][] }`。 */
export function workersAiEmbedder(ai: unknown, model: string): EmbedFn {
	if (!isWorkersAi(ai)) throw new EmbeddingError("當前部署沒有 Workers AI 繫結（env.AI）");
	if (!model.trim()) throw new EmbeddingError("尚未填寫 embedding 模型");
	return async (texts) => {
		if (!texts.length) return [];
		const result = (await ai.run(model, { text: texts })) as { data?: unknown } | null;
		return checkVectors(result?.data, texts.length);
	};
}

/** OpenAI 相容端點：`POST {baseUrl}/embeddings`，`{ data: [{ index, embedding }] }`。 */
export function openAiEmbedder(options: { baseUrl: string; apiKey: string; model: string; fetchImpl?: typeof fetch }): EmbedFn {
	const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
	const model = options.model.trim();
	if (!/^https?:\/\//.test(baseUrl)) throw new EmbeddingError("embedding 端點需以 http(s):// 開頭");
	if (!model) throw new EmbeddingError("尚未填寫 embedding 模型");
	const doFetch = options.fetchImpl ?? fetch;
	return async (texts) => {
		if (!texts.length) return [];
		const headers: Record<string, string> = { "content-type": "application/json" };
		if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
		const res = await doFetch(`${baseUrl}/embeddings`, {
			method: "POST",
			headers,
			body: JSON.stringify({ model, input: texts }),
		});
		if (!res.ok) {
			const detail = (await res.text().catch(() => "")).slice(0, 200);
			throw new EmbeddingError(`embedding 請求失敗（HTTP ${res.status}）${detail ? `：${detail}` : ""}`);
		}
		const body = (await res.json().catch(() => null)) as { data?: { index?: number; embedding?: unknown }[] } | null;
		const data = Array.isArray(body?.data) ? [...body.data] : null;
		if (!data) throw new EmbeddingError("embedding 返回格式不正確");
		// 規範要求按 index 對齊輸入；部分相容實現不保證順序。
		data.sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0));
		return checkVectors(
			data.map((item) => item.embedding),
			texts.length,
		);
	};
}

/* ---------------- 向量編碼與暴力檢索 ---------------- */

/** number[] → Float32 小端位元組（SQLite BLOB）。 */
export function encodeVector(values: readonly number[]): Uint8Array {
	const floats = new Float32Array(values);
	return new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength);
}

/** SQLite BLOB（DO 返回 ArrayBuffer，node:sqlite 返回 Uint8Array）→ Float32Array。 */
export function decodeVector(blob: unknown): Float32Array {
	if (blob instanceof ArrayBuffer) return new Float32Array(blob.slice(0));
	if (ArrayBuffer.isView(blob)) {
		const bytes = new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength);
		// 複製一份保證 4 位元組對齊
		return new Float32Array(bytes.slice().buffer);
	}
	return new Float32Array(0);
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
	if (a.length !== b.length || !a.length) return Number.NaN;
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < a.length; i++) {
		const x = a[i]!;
		const y = b[i]!;
		dot += x * y;
		na += x * x;
		nb += y * y;
	}
	if (!na || !nb) return 0;
	return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 暴力 top-k：維度不一致的向量直接跳過（不混用不同模型/維度的向量）。 */
export function topK<T extends { vector: ArrayLike<number> }>(
	query: readonly number[],
	rows: Iterable<T>,
	k: number,
): (T & { score: number })[] {
	const limit = Math.max(1, Math.floor(k));
	const out: (T & { score: number })[] = [];
	for (const row of rows) {
		if (row.vector.length !== query.length) continue;
		const score = cosine(query, row.vector);
		if (!Number.isFinite(score)) continue;
		if (out.length < limit) {
			out.push({ ...row, score });
			out.sort((a, b) => b.score - a.score);
		} else if (score > out[out.length - 1]!.score) {
			out[out.length - 1] = { ...row, score };
			out.sort((a, b) => b.score - a.score);
		}
	}
	return out;
}
