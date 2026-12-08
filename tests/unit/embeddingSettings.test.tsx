import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EmbeddingSettings } from "../../src/web/components/EmbeddingSettings";

const noop = async () => true;

describe("EmbeddingSettings（v1.3.0）", () => {
	it("預設關閉：提示只用關鍵詞；無 AI 繫結時 Workers AI 與文件轉換不可選", () => {
		const html = renderToStaticMarkup(
			<EmbeddingSettings
				embedding={{ provider: "", model: "", configured: false, reason: "尚未設定 embedding 供應商", bindings: { workersAi: false, vectorize: false } }}
				providers={[]}
				busy={false}
				message={null}
				onSave={noop}
				onTest={() => {}}
			/>,
		);
		expect(html).toContain("未啟用：尚未設定 embedding 供應商");
		expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="此部署沒有 Workers AI 繫結（env.AI）"[^>]*>Workers AI<\/button>/);
		expect(html).toMatch(/<input type="checkbox" disabled=""/);
		expect(html).not.toContain("繁體中文");
	});

	it("已設定 OpenAI 相容：顯示模型、維度與儲存，金鑰只顯示提示", () => {
		const html = renderToStaticMarkup(
			<EmbeddingSettings
				embedding={{
					provider: "openai",
					model: "text-embedding-3-small",
					baseUrl: "https://llm.example.com/v1",
					hasKey: true,
					keyHint: "••••1234",
					store: "auto",
					activeStore: "sqlite",
					dims: 1536,
					configured: true,
					bindings: { workersAi: false, vectorize: false },
				}}
				providers={[{ id: "p1", name: "My LLM", baseUrl: "https://llm.example.com/v1" }]}
				busy={false}
				message={{ tone: "ok", text: "連線成功：1536 維" }}
				onSave={noop}
				onTest={() => {}}
			/>,
		);
		expect(html).toContain("已啟用 · OpenAI 相容 API · text-embedding-3-small · 1536 維 · SQLite");
		expect(html).toContain("已儲存 ••••1234，留空不變");
		expect(html).toContain("沿用模型供應商：My LLM");
		expect(html).toContain("例如 text-embedding-3-small");
		expect(html).toContain("連線成功：1536 維");
	});
});
