
import express from "express";
import { OAuth2Client } from "google-auth-library";

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const app = express();

app.use(express.json({ limit: "10mb" }));
app.use(express.static("public"));

app.get("/api/config", (req, res) => {
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || null });
});

app.post("/api/auth/google", async (req, res) => {
  try {
    const credential = req.body?.credential;
    if (!process.env.GOOGLE_CLIENT_ID) {
      return res.status(503).json({ error: "ورود با گوگل هنوز در تنظیمات سرور فعال نشده است." });
    }
    if (!credential || typeof credential !== "string") {
      return res.status(400).json({ error: "اطلاعات ورود گوگل دریافت نشد." });
    }
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID
    });
    const payload = ticket.getPayload();
    if (!payload?.sub) return res.status(401).json({ error: "حساب گوگل تأیید نشد." });
    res.json({
      success: true,
      user: {
        id: payload.sub,
        name: payload.name || "کاربر گوگل",
        email: payload.email || "",
        picture: payload.picture || ""
      }
    });
  } catch (error) {
    console.error("Google sign-in error:", error.message);
    res.status(401).json({ error: "ورود با گوگل ناموفق بود. دوباره تلاش کن." });
  }
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, name: "HAJI AI" });
});

// چت هوشمند
app.post("/api/chat", async (req, res) => {
  try {
    const { provider, model, message } = req.body;

    if (!message) {
      return res.status(400).json({ error: "پیام خالی است." });
    }

    let reply = "";

    if (provider === "openai") {
      const response = await fetch(
        "https://api.openai.com/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`
          },
          body: JSON.stringify({
            model: model || "gpt-4.1-mini",
            messages: [{ role: "user", content: message }]
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error?.message || "OpenAI error");
      }

      reply = data.choices?.[0]?.message?.content || "";

    } else if (provider === "gemini") {
      const key = process.env.GEMINI_API_KEY;
      const selectedModel = model || "gemini-3.5-flash-lite";

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent?key=${key}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: message }] }]
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error?.message || "Gemini error");
      }

      reply = data.candidates?.[0]?.content?.parts
        ?.map(p => p.text || "").join("") || "";

    } else if (provider === "anthropic") {
      const response = await fetch(
        "https://api.anthropic.com/v1/messages",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": process.env.ANTHROPIC_API_KEY,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: model || "claude-sonnet-4-5",
            max_tokens: 1024,
            messages: [{ role: "user", content: message }]
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error?.message || "Anthropic error");
      }

      reply = data.content?.map(p => p.text || "").join("") || "";

    } else {
      return res.status(400).json({
        error: "ارائه‌دهنده نامعتبر است."
      });
    }

    res.json({ reply });

  } catch (error) {
    console.error("Chat error:", error.message);
    res.status(500).json({ error: error.message });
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

