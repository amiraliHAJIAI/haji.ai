
import express from "express";
import OpenAI from "openai";

const app = express();

app.use(express.json({ limit: "10mb" }));
app.use(express.static("public"));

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
      const selectedModel = model || "gemini-2.5-flash";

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

// ساخت تصویر با GPT Image
app.post("/api/images", async (req, res) => {
  try {
    const { provider, prompt, size } = req.body;

    if (provider && provider !== "openai") {
      return res.status(400).json({
        error: "برای ساخت تصویر باید GPT Image انتخاب شود."
      });
    }

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        error: "کلید OpenAI در سرور تنظیم نشده است."
      });
    }

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({
        error: "توضیحات تصویر را وارد کن."
      });
    }

    if (prompt.length > 4000) {
      return res.status(400).json({
        error: "توضیحات تصویر بیش از حد طولانی است."
      });
    }

    const allowedSizes = [
      "1024x1024",
      "1536x1024",
      "1024x1536"
    ];

    const imageSize = allowedSizes.includes(size)
      ? size
      : "1024x1024";

    const openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY
    });

    const result = await openai.images.generate({
      model: "gpt-image-2.6-flare",
      prompt: prompt.trim(),
      size: imageSize,
      quality: "medium",
      n: 1,
      output_format: "png"
    });

    const imageBase64 = result.data?.[0]?.b64_json;

    if (!imageBase64) {
      throw new Error("تصویری از سرویس دریافت نشد.");
    }

    res.json({
      success: true,
      image_base64: imageBase64,
      format: "png"
    });

  } catch (error) {
    console.error("Image generation error:", error.message);

    res.status(500).json({
      error: error.message || "ساخت تصویر ناموفق بود."
    });
  }
});

const port = process.env.PORT || 3000;

app.listen(port, () => {
  console.log(`HAJI AI running on port ${port}`);
});

