// 画像1枚を gpt-5.6-terra / Gemini に送って、答え(JSON)と秒数を返す(2026-12-08)
// どちらも { ok, ms, json, raw, inTokens, outTokens, error } の形で返す
import {
  OPENAI_VISION_MODEL, OPENAI_VISION_URL, OPENAI_REASONING_EFFORT,
  geminiUrl,
} from "./visionConfig";

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    // 前後に余計な文字が付いたときは、最初の { から最後の } までを読む
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try { return JSON.parse(text.slice(a, b + 1)); } catch (_) {}
    }
    return null;
  }
}

// 本番(speech-rec navigation_fixing.py の ask_gpt_high_performance)と同じ呼び方
// model / effort を省くと今の本番(gpt-5.6-terra、none)
// userText: 画像の前に置く文(Y: 中間審査と同じく、商品リストを user 側に画像と一緒に送る)。省くと今までどおり画像だけ
export async function askOpenAI(apiKey, prompt, base64Jpeg, model = OPENAI_VISION_MODEL, effort = OPENAI_REASONING_EFFORT, userText = null) {
  const t0 = Date.now();
  try {
    const res = await fetch(OPENAI_VISION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        reasoning_effort: effort,
        max_completion_tokens: 2000,
        messages: [
          { role: "system", content: prompt },
          {
            role: "user",
            content: [
              ...(userText ? [{ type: "text", text: userText }] : []),
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64Jpeg}` } },
            ],
          },
        ],
      }),
    });
    const ms = Date.now() - t0;
    const body = await res.json();
    if (!res.ok) return { ok: false, ms, error: `${res.status} ${body?.error?.message || ""}`.slice(0, 200) };
    const raw = body?.choices?.[0]?.message?.content || "";
    const json = parseJson(raw);
    return {
      ok: !!json, ms, json, raw,
      inTokens: body?.usage?.prompt_tokens ?? null,
      outTokens: body?.usage?.completion_tokens ?? null,
      error: json ? null : "JSON が読めない",
    };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 200) };
  }
}

export async function askGemini(apiKey, model, thinkingLevel, prompt, base64Jpeg) {
  const t0 = Date.now();
  try {
    const res = await fetch(geminiUrl(model), {
      method: "POST",
      // キーは URL に入れず、ヘッダーで送る(URL はログに残りやすいため)
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: "image/jpeg", data: base64Jpeg } },
          ],
        }],
        generationConfig: {
          responseMimeType: "application/json",
          // thinkingLevel が null のときは送らない(モデルの既定に任せる。Flash-Lite は段階の一覧が公式にない)
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        },
      }),
    });
    const ms = Date.now() - t0;
    const body = await res.json();
    if (!res.ok) return { ok: false, ms, error: `${res.status} ${body?.error?.message || ""}`.slice(0, 200) };
    const parts = body?.candidates?.[0]?.content?.parts || [];
    const raw = parts.map((p) => p.text || "").join("");
    const json = parseJson(raw);
    // 使ったトークン数の名前は公式の例で確かめきれていないので、無ければ空にする
    const u = body?.usageMetadata || {};
    return {
      ok: !!json, ms, json, raw,
      inTokens: u.promptTokenCount ?? null,
      outTokens: u.candidatesTokenCount != null ? u.candidatesTokenCount + (u.thoughtsTokenCount || 0) : null,
      error: json ? null : "JSON が読めない",
    };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String(e?.message || e).slice(0, 200) };
  }
}
