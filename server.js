
import express from "express";
const app = express();

app.use(express.json({ limit: "25mb" }));
app.use(express.static("public"));

app.get("/api/config", (req, res) => {
 res.json({
  providers: {
   gemini: !!process.env.GEMINI_API_KEY,
   openai: !!process.env.OPENAI_API_KEY,
   anthropic: !!process.env.ANTHROPIC_API_KEY
  }
 });
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, name: "HAJI AI" });
});

// چت هوشمند با ارسال تدریجی پاسخ (Streaming)
app.post("/api/chat", async (req, res) => {
  const { provider, model, message, attachments = [] } = req.body || {};
  if (typeof message !== "string" || (!message.trim() && !attachments.length)) return res.status(400).json({ error: "پیام یا فایل را وارد کن." });
  if (!Array.isArray(attachments) || attachments.length > 3) return res.status(400).json({ error: "حداکثر ۳ فایل را می‌توانی هم‌زمان بفرستی." });
  if (attachments.some(file => !file || typeof file.data !== "string" || !/^(image|video)\//.test(file.mimeType || ""))) return res.status(400).json({ error: "فقط فایل عکس و ویدیو پشتیبانی می‌شود." });
  if (attachments.some(file => file.data.length > 21 * 1024 * 1024)) return res.status(413).json({ error: "حجم فایل بیش از حد مجاز است." });
  if (attachments.length && provider !== "gemini") return res.status(400).json({ error: "ارسال عکس و ویدیو فعلاً فقط با مدل‌های Gemini فعال است." });
  const sendEvent = payload => { if (!res.destroyed) res.write("data: " + JSON.stringify(payload) + "\n\n"); };
  try {
    let url, headers, body;
    if (provider === "openai") {
      if (!process.env.OPENAI_API_KEY) {
        res.status(200);
        res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive" });
        res.flushHeaders?.();
        sendEvent({ error: "ChatGPT هنوز فعال نشده است؛ کلید OpenAI باید در تنظیمات امن سرور ثبت شود." });
        res.end();
        return;
      }
      url = "https://api.openai.com/v1/chat/completions";
      headers = { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` };
      body = { model: model || "gpt-4.1-mini", messages: [{ role: "user", content: message }], stream: true };
    } else if (provider === "gemini") {
      const key = process.env.GEMINI_API_KEY;
      if (!key) return res.status(500).json({ error: "کلید Gemini در سرور تنظیم نشده است." });
      url = `https://generativelanguage.googleapis.com/v1beta/models/${model || "gemini-3.5-flash-lite"}:streamGenerateContent?alt=sse&key=${key}`;
      headers = { "Content-Type": "application/json" };
      const parts = [{ text: message || "لطفاً فایل پیوست‌شده را بررسی و توضیح بده." }];
      for (const file of attachments) {
        const bytes = Buffer.from(file.data, "base64");
        if ((file.mimeType || "").startsWith("image/")) {
          parts.push({ inline_data: { mime_type: file.mimeType, data: file.data } });
        } else if ((file.mimeType || "").startsWith("video/")) {
          const startUpload = await fetch("https://generativelanguage.googleapis.com/upload/v1beta/files?key=" + key, {
            method: "POST",
            headers: {
              "X-Goog-Upload-Protocol": "resumable",
              "X-Goog-Upload-Command": "start",
              "X-Goog-Upload-Header-Content-Length": String(bytes.length),
              "X-Goog-Upload-Header-Content-Type": file.mimeType,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ file: { display_name: String(file.name || "video").slice(0, 100) } })
          });
          if (!startUpload.ok) throw new Error("آماده‌سازی ویدیو ناموفق بود: " + await startUpload.text());
          const uploadUrl = startUpload.headers.get("x-goog-upload-url");
          if (!uploadUrl) throw new Error("نشانی بارگذاری ویدیو دریافت نشد.");
          const uploaded = await fetch(uploadUrl, {
            method: "POST",
            headers: { "Content-Length": String(bytes.length), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize", "Content-Type": file.mimeType },
            body: bytes
          });
          if (!uploaded.ok) throw new Error("بارگذاری ویدیو ناموفق بود: " + await uploaded.text());
          const uploadedData = await uploaded.json();
          const fileUri = uploadedData.file?.uri;
          if (!fileUri) throw new Error("فایل ویدیو توسط سرویس پذیرفته نشد.");
          parts.push({ file_data: { mime_type: file.mimeType, file_uri: fileUri } });
        }
      }
      body = { contents: [{ parts }] };
    } else if (provider === "anthropic") {
      url = "https://api.anthropic.com/v1/messages";
      headers = { "Content-Type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" };
      body = { model: model || "claude-sonnet-4-5", max_tokens: 1024, messages: [{ role: "user", content: message }], stream: true };
    } else {
      return res.status(400).json({ error: "ارائه‌دهنده نامعتبر است." });
    }

    const requestStartedAt = Date.now();
    res.status(200);
    res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders?.();
    sendEvent({ status: "connecting" });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    // Stop the provider request if the browser disconnects.
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
      clearTimeout(timeout);
    });
    let upstream;
    try {
      upstream = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    } catch (error) {
      clearTimeout(timeout);
      console.error("Chat upstream connection failed after", Date.now() - requestStartedAt, "ms:", error.message);
      sendEvent({ error: error.name === "AbortError" ? "اتصال به سرویس هوش مصنوعی بیش از ۹۰ ثانیه طول کشید. لطفاً دوباره تلاش کن." : "سرور نتوانست به سرویس هوش مصنوعی وصل شود: " + error.message });
      res.end();
      return;
    }
    console.log("Chat upstream headers received in", Date.now() - requestStartedAt, "ms");
    // Keep the timeout active while reading the response body too. Some providers
    // send headers but then stall before sending any text.
    if (!upstream.ok) {
      clearTimeout(timeout);
      const errorText = await upstream.text();
      let errorMessage = errorText;
      try { const parsed = JSON.parse(errorText); errorMessage = parsed.error?.message || parsed.message || errorText; } catch {}
      console.error("Chat upstream returned", upstream.status, "after", Date.now() - requestStartedAt, "ms");
      sendEvent({ error: errorMessage || "خطای سرویس هوش مصنوعی" });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let receivedText = false;
    let upstreamFinishReason = null;
    let upstreamBlockReason = null;

    const handleLine = line => {
      if (!line.startsWith("data:")) return;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") return;
      try {
        const event = JSON.parse(raw);
        let delta = "";
        if (provider === "openai") delta = event.choices?.[0]?.delta?.content || "";
        else if (provider === "gemini") delta = event.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("") || "";
        else if (provider === "anthropic" && event.type === "content_block_delta" && event.delta?.type === "text_delta") delta = event.delta.text || "";
        if (delta) {
          receivedText = true;
          sendEvent({ delta });
        }
        if (provider === "gemini") {
          upstreamFinishReason = event.candidates?.[0]?.finishReason || upstreamFinishReason;
          upstreamBlockReason = event.promptFeedback?.blockReason || upstreamBlockReason;
        }
        if (event.type === "error") sendEvent({ error: event.error?.message || "خطای سرویس هوش مصنوعی" });
      } catch (error) { console.error("Invalid upstream stream event:", error.message); }
    };

    let firstChunkLogged = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          console.log("Chat first upstream chunk received in", Date.now() - requestStartedAt, "ms");
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        lines.forEach(handleLine);
      }
      buffer += decoder.decode();
      if (buffer) handleLine(buffer);
    } catch (streamError) {
      clearTimeout(timeout);
      console.error("Chat stream read failed after", Date.now() - requestStartedAt, "ms:", streamError.message);
      if (!res.destroyed) {
        sendEvent({ error: streamError.name === "AbortError"
          ? "پاسخ سرویس بیش از ۹۰ ثانیه طول کشید و اتصال متوقف شد. دوباره تلاش کن."
          : "دریافت پاسخ از سرویس قطع شد: " + streamError.message });
        res.end();
      }
      return;
    }
    clearTimeout(timeout);
    console.log("Chat stream completed in", Date.now() - requestStartedAt, "ms; text received:", receivedText, "; finish reason:", upstreamFinishReason, "; block reason:", upstreamBlockReason);
    if (!receivedText) {
      console.error("Chat provider returned no text. Provider:", provider, "Model:", model || "default", "Finish reason:", upstreamFinishReason, "Block reason:", upstreamBlockReason);
      sendEvent({ error: upstreamBlockReason
        ? "سرویس هوش مصنوعی درخواست را به دلیل محدودیت محتوا متوقف کرد."
        : "سرویس هوش مصنوعی اتصال را برقرار کرد، اما پاسخ متنی برنگرداند. لطفاً دوباره امتحان کن." });
    } else {
      sendEvent({ done: true });
    }
    res.end();
  } catch (error) {
    console.error("Streaming chat error:", error.message);
    if (!res.headersSent) res.status(500).json({ error: error.message || "خطای سرور" });
    else { sendEvent({ error: error.message || "ارتباط با سرویس هوش مصنوعی قطع شد." }); res.end(); }
  }
});


// ساخت تصویر با Gemini Nano Banana
app.post("/api/images", async (req, res) => {
  try {
    const { prompt, size } = req.body;
    const key = process.env.GEMINI_API_KEY;

    if (!key) {
      return res.status(500).json({ error: "کلید Gemini در تنظیمات سرور تنظیم نشده است." });
    }
    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "توضیحات تصویر را وارد کن." });
    }
    if (prompt.length > 4000) {
      return res.status(400).json({ error: "توضیحات تصویر بیش از حد طولانی است." });
    }

    const aspectRatio = size === "1536x1024"
      ? "3:2"
      : size === "1024x1536" ? "2:3" : "1:1";

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt.trim() }] }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            imageConfig: { aspectRatio }
          }
        })
      }
    );

    const data = await response.json();
    if (!response.ok) {
      console.error("Gemini image error:", data.error?.message || data);
      return res.status(response.status).json({
        error: data.error?.message || "خطا در ساخت تصویر با Gemini"
      });
    }

    const parts = data.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find(part =>
      part.inlineData?.data || part.inline_data?.data
    );
    const imageBase64 =
      imagePart?.inlineData?.data || imagePart?.inline_data?.data;
    const mimeType =
      imagePart?.inlineData?.mimeType ||
      imagePart?.inline_data?.mime_type ||
      "image/png";

    if (!imageBase64) {
      const blockReason = data.promptFeedback?.blockReason;
      throw new Error(blockReason
        ? "درخواست تصویر توسط سامانه ایمنی متوقف شد: " + blockReason
        : "مدل تصویری برنگرداند. لطفاً دوباره تلاش کن.");
    }

    res.json({
      success: true,
      image_base64: imageBase64,
      mime_type: mimeType,
      format: mimeType.includes("jpeg") ? "jpg" : "png"
    });
  } catch (error) {
    console.error("Image generation error:", error.message);
    res.status(500).json({ error: error.message || "ساخت تصویر ناموفق بود." });
  }
});

const port = process.env.PORT || 3000;

app.listen(port, () => {
  console.log(`HAJI AI running on port ${port}`);
});

