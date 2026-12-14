import { describe, expect, it } from "vitest";
import {
	EmbeddingError,
	cosine,
	decodeVector,
	encodeVector,
	openAiEmbedder,
	topK,
	workersAiEmbedder,
} from "../../src/worker/lib/embeddings";

/** 記錄請求、按腳本回應的假 fetch。 */
function fakeFetch(respond: (url: string, body: { model: string; input: string[] }) => Response) {
	const calls: { url: string; headers: Record<string, string>; body: { model: string; input: string[] } }[] = [];
	const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const body = JSON.parse(String(init?.body ?? "{}")) as { model: string; input: string[] };
		calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string>, body });
		return respond(url, body);
	}) as typeof fetch;
	return { impl, calls };
}

const okEmbeddings = (_url: string, body: { input: string[] }) =>
	Response.json({
		// 故意倒序返回：用戶端必須按 index 對齊輸入
		data: body.input.map((text, index) => ({ index, embedding: [text.length, index, 1] })).reverse(),
	});

describe("openAiEmbedder（OpenAI 相容 /embeddings）", () => {
	it("POST {baseUrl}/embeddings，帶模型與 Bearer 金鑰，按 index 對齊", async () => {
		const { impl, calls } = fakeFetch(okEmbeddings);
		const embed = openAiEmbedder({ baseUrl: "https://llm.example.com/v1/", apiKey: "sk-test", model: "text-embedding-3-small", fetchImpl: impl });
		const vectors = await embed(["a", "bbb"]);

		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toBe("https://llm.example.com/v1/embeddings");
		expect(calls[0]!.headers.authorization).toBe("Bearer sk-test");
		expect(calls[0]!.body).toEqual({ model: "text-embedding-3-small", input: ["a", "bbb"] });
		expect(vectors).toEqual([
			[1, 0, 1],
			[3, 1, 1],
		]);
	});

	it("沒有金鑰時不帶 authorization（自架端點）", async () => {
		const { impl, calls } = fakeFetch(okEmbeddings);
		await openAiEmbedder({ baseUrl: "http://localhost:8080/v1", apiKey: "", model: "m", fetchImpl: impl })(["x"]);
		expect(calls[0]!.headers.authorization).toBeUndefined();
	});

	it("空輸入不發請求", async () => {
		const { impl, calls } = fakeFetch(okEmbeddings);
		expect(await openAiEmbedder({ baseUrl: "https://e.example", apiKey: "k", model: "m", fetchImpl: impl })([])).toEqual([]);
		expect(calls).toHaveLength(0);
	});

	it("HTTP 錯誤帶狀態碼與響應摘要", async () => {
		const { impl } = fakeFetch(() => new Response("invalid model", { status: 404 }));
		const embed = openAiEmbedder({ baseUrl: "https://e.example", apiKey: "k", model: "nope", fetchImpl: impl });
		await expect(embed(["x"])).rejects.toThrow(/HTTP 404.*invalid model/);
	});

	it("返回條數不符 / 維度不一致 / 非數字都拋 EmbeddingError", async () => {
		const cases = [
			() => Response.json({ data: [] }),
			() => Response.json({ data: [{ index: 0, embedding: [1, 2] }, { index: 1, embedding: [1] }] }),
			() => Response.json({ data: [{ index: 0, embedding: ["x"] }, { index: 1, embedding: [1] }] }),
			() => new Response("not json"),
		];
		for (const respond of cases) {
			const { impl } = fakeFetch(respond);
			const embed = openAiEmbedder({ baseUrl: "https://e.example", apiKey: "k", model: "m", fetchImpl: impl });
			await expect(embed(["a", "b"])).rejects.toBeInstanceOf(EmbeddingError);
		}
	});

	it("端點與模型必填（沒有任何預設值）", () => {
		expect(() => openAiEmbedder({ baseUrl: "", apiKey: "k", model: "m" })).toThrow(/http/);
		expect(() => openAiEmbedder({ baseUrl: "https://e.example", apiKey: "k", model: " " })).toThrow(/模型/);
	});
});

describe("workersAiEmbedder", () => {
	it("用使用者填的模型呼叫 env.AI.run", async () => {
		const calls: { model: string; input: unknown }[] = [];
		const ai = {
			async run(model: string, input: unknown) {
				calls.push({ model, input });
				return { data: [[0.1, 0.2]] };
			},
		};
		expect(await workersAiEmbedder(ai, "@cf/google/embeddinggemma-300m")(["hi"])).toEqual([[0.1, 0.2]]);
		expect(calls).toEqual([{ model: "@cf/google/embeddinggemma-300m", input: { text: ["hi"] } }]);
	});

	it("沒有繫結或沒有模型時拋錯", () => {
		expect(() => workersAiEmbedder(undefined, "m")).toThrow(EmbeddingError);
		expect(() => workersAiEmbedder({ run: async () => ({}) }, "")).toThrow(EmbeddingError);
	});
});

describe("向量編碼與暴力 top-k", () => {
	it("Float32 BLOB 往返（Uint8Array 與 ArrayBuffer 兩種形態）", () => {
		const blob = encodeVector([0.5, -1, 2.25]);
		expect(blob.byteLength).toBe(12);
		expect(Array.from(decodeVector(blob))).toEqual([0.5, -1, 2.25]);
		expect(Array.from(decodeVector(blob.slice().buffer))).toEqual([0.5, -1, 2.25]);
		// 非 4 位元組對齊的檢視也能解
		const padded = new Uint8Array(13);
		padded.set(blob, 1);
		expect(Array.from(decodeVector(padded.subarray(1)))).toEqual([0.5, -1, 2.25]);
		expect(decodeVector(null).length).toBe(0);
	});

	it("cosine：同向 1、正交 0、反向 -1、維度不同 NaN", () => {
		expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
		expect(cosine([1, 0], [0, 3])).toBeCloseTo(0);
		expect(cosine([1, 1], [-1, -1])).toBeCloseTo(-1);
		expect(cosine([1, 2], [1, 2, 3])).toBeNaN();
		expect(cosine([0, 0], [1, 1])).toBe(0);
	});

	it("topK 按分數降序取前 k，跳過維度不符的向量", () => {
		const rows = [
			{ id: 1, vector: [1, 0] },
			{ id: 2, vector: [0.9, 0.1] },
			{ id: 3, vector: [0, 1] },
			{ id: 4, vector: [1, 0, 0] }, // 其它模型 / 維度：不得混入
			{ id: 5, vector: [-1, 0] },
		];
		const hits = topK([1, 0], rows, 2);
		expect(hits.map((hit) => hit.id)).toEqual([1, 2]);
		expect(hits[0]!.score).toBeCloseTo(1);
		expect(topK([1, 0], rows, 10).map((hit) => hit.id)).toEqual([1, 2, 3, 5]);
		expect(topK([1, 0, 0], rows, 10).map((hit) => hit.id)).toEqual([4]);
	});
});
