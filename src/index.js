
// Pixora AI backend (Cloudflare Worker).
// Same-origin only, so no CORS headers are sent.

const MODELS = {
  text: "@cf/black-forest-labs/flux-1-schnell",
  wide: "@cf/bytedance/stable-diffusion-xl-lightning",
  image: "@cf/runwayml/stable-diffusion-v1-5-img2img",
  edit: "@cf/runwayml/stable-diffusion-v1-5-inpainting",
};

const STYLES = {
  none: "",
  photo: "photorealistic, natural lighting, high detail",
  anime: "anime style, vibrant colors",
  oil: "oil painting, visible brush strokes",
  water: "watercolor painting, soft washes",
  render: "3D render, smooth lighting",
  pixel: "pixel art, 16-bit",
  cinema: "cinematic, dramatic lighting, film still",
};

const RATIOS = {
  "1:1": [1024, 1024],
  "16:9": [1344, 768],
  "9:16": [768, 1344],
  "4:3": [1152, 864],
  "3:4": [864, 1152],
};

const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 60000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

const limitOf = (env) =>
  Math.max(1, parseInt(env.DAILY_LIMIT, 10) || 5);

const today = () => new Date().toISOString().slice(0, 10);

const num = (v, d) => parseInt(v, 10) || d;

async function userId(req, env) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const data = new TextEncoder().encode(
    `${ip}|${today()}|${env.SALT || "pixora"}`
  );

  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", data)
  );

  return [...hash.slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const toB64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(
      ...bytes.subarray(i, i + 0x8000)
    );
  }
  return btoa(s);
};

function sniff(b) {
  if (
    b[0] === 0xff &&
    b[1] === 0xd8 &&
    b[2] === 0xff
  ) return "image/jpeg";

  if (
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47
  ) return "image/png";

  if (
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45
  ) return "image/webp";

  return null;
}

const pngSize = (b) => [
  (
    (b[16] << 24) |
    (b[17] << 16) |
    (b[18] << 8) |
    b[19]
  ) >>> 0,
  (
    (b[20] << 24) |
    (b[21] << 16) |
    (b[22] << 8) |
    b[23]
  ) >>> 0,
];

const withTimeout = (p) =>
  Promise.race([
    p,
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error("timeout")), TIMEOUT_MS)
    ),
  ]);

const bytesOf = async (out) =>
  new Uint8Array(await new Response(out).arrayBuffer());

async function readImage(file) {
  if (!file || typeof file === "string") {
    return { error: "Upload an image first." };
  }

  if (file.size > MAX_BYTES) {
    return {
      error: "Image is too large. Maximum size is 4 MB.",
    };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  if (!sniff(bytes)) {
    return {
      error: "Unsupported file. Use JPG, PNG or WebP.",
    };
  }

  return { bytes };
}

function sameOrigin(req) {
  const o = req.headers.get("Origin");

  if (!o) return true;

  try {
    return new URL(o).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

async function generate(req, env) {
  if (!sameOrigin(req)) {
    return json({ error: "Request blocked." }, 403);
  }

  if (
    num(req.headers.get("content-length"), 0) >
    12 * 1024 * 1024
  ) {
    return json({ error: "Request is too large." }, 413);
  }

  const id = await userId(req, env);
  const usedKey = `u:${id}`;
  const lockKey = `lock:${id}`;
  const gKey = `g:${today()}`;
  const minKey = `rl:${id}:${Math.floor(Date.now() / 60000)}`;

  if (await env.USAGE.get(lockKey)) {
    return json({
      error: "Another image is still being generated. Wait for it to finish.",
    }, 409);
  }

  const perMinute = num(await env.USAGE.get(minKey), 0);

  if (perMinute >= 6) {
    return json({
      error: "Too many requests. Wait a minute and try again.",
    }, 429);
  }

  await env.USAGE.put(
    minKey,
    String(perMinute + 1),
    { expirationTtl: 120 }
  );

  const used = num(await env.USAGE.get(usedKey), 0);

  if (used >= limitOf(env)) {
    return json({
      error: "You have used today's free images. The allowance resets at 00:00 UTC.",
      remaining: 0,
    }, 429);
  }

  const global = num(await env.USAGE.get(gKey), 0);

  if (global >= num(env.GLOBAL_DAILY_CAP, 500)) {
    return json({
      error: "Pixora AI has reached its daily capacity. Try again after 00:00 UTC.",
    }, 503);
  }

  let form;

  try {
    form = await req.formData();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }

  const prompt = String(form.get("prompt") || "").trim();

  const mode = ["image", "edit"].includes(form.get("mode"))
    ? form.get("mode")
    : "text";

  const style = STYLES[form.get("style")] !== undefined
    ? form.get("style")
    : "none";

  const ratio = RATIOS[form.get("ratio")]
    ? form.get("ratio")
    : "1:1";

  if (prompt.length < 3 || prompt.length > 1000) {
    return json({
      error: "Describe your image in 3 to 1000 characters.",
    }, 400);
  }

  const full = STYLES[style]
    ? `${prompt}, ${STYLES[style]}`
    : prompt;

  let img;
  let mask;

  if (mode !== "text") {
    img = await readImage(form.get("image"));

    if (img.error) {
      return json({ error: img.error }, 400);
    }
  }

  if (mode === "edit") {
    mask = await readImage(form.get("mask"));

    if (mask.error) {
      return json({
        error: "Paint the area you want to change.",
      }, 400);
    }

    if (
      sniff(img.bytes) !== "image/png" ||
      sniff(mask.bytes) !== "image/png"
    ) {
      return json({
        error: "Editing needs the built-in editor.",
      }, 400);
    }

    const [w, h] = pngSize(img.bytes);
    const [mw, mh] = pngSize(mask.bytes);

    if (
      w !== mw ||
      h !== mh ||
      w < 64 ||
      h < 64 ||
      w > 1024 ||
      h > 1024
    ) {
      return json({
        error: "Image and paint area must match and be 64–1024 px.",
      }, 400);
    }
  }

  await env.USAGE.put(lockKey, "1", {
    expirationTtl: 60,
  });

  await env.USAGE.put(usedKey, String(used + 1), {
    expirationTtl: 172800,
  });

  await env.USAGE.put(gKey, String(global + 1), {
    expirationTtl: 172800,
  });

  try {
    let dataUrl;

    if (mode === "text" && ratio === "1:1") {
      const out = await withTimeout(
        env.AI.run(MODELS.text, {
          prompt: full,
          steps: 4,
        })
      );

      if (!out || !out.image) {
        throw new Error("empty");
      }

      dataUrl = `data:${
        out.image.startsWith("iVBOR")
          ? "image/png"
          : "image/jpeg"
      };base64,${out.image}`;
    } else {
      let model;
      let input;

      if (mode === "text") {
        model = MODELS.wide;

        input = {
          prompt: full,
          width: RATIOS[ratio][0],
          height: RATIOS[ratio][1],
          num_steps: 4,
        };
      } else if (mode === "image") {
        const strength = Math.min(
          1,
          Math.max(
            0.1,
            parseFloat(form.get("strength")) || 0.6
          )
        );

        model = MODELS.image;

        input = {
          prompt: full,
          image_b64: toB64(img.bytes),
          strength,
        };
      } else {
        model = MODELS.edit;

        input = {
          prompt: full,
          image: Array.from(img.bytes),
          mask: Array.from(mask.bytes),
          num_steps: 20,
        };
      }

      const buf = await bytesOf(
        await withTimeout(env.AI.run(model, input))
      );

      const mime = sniff(buf);

      if (!mime) {
        throw new Error("bad output");
      }

      dataUrl = `data:${mime};base64,${toB64(buf)}`;
    }

    return json({
      image: dataUrl,
      remaining: limitOf(env) - used - 1,
    });
  } catch (e) {
    await env.USAGE.put(usedKey, String(used), {
      expirationTtl: 172800,
    });

    await env.USAGE.put(gKey, String(global), {
      expirationTtl: 172800,
    });

    const msg =
      e && e.message === "timeout"
        ? "Generation timed out. Try again."
        : "The AI model failed to generate an image. Try again or change your prompt.";

    return json({ error: msg }, 502);
  } finally {
    await env.USAGE.delete(lockKey);
  }
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);

    if (
      pathname === "/api/status" &&
      req.method === "GET"
    ) {
      const used = num(
        await env.USAGE.get(
          `u:${await userId(req, env)}`
        ),
        0
      );

      return json({
        limit: limitOf(env),
        remaining: Math.max(0, limitOf(env) - used),
        features: {
          text: true,
          image: true,
          edit: true,
        },
      });
    }

    if (
      pathname === "/api/generate" &&
      req.method === "POST"
    ) {
      return generate(req, env);
    }

    return json({ error: "Not found." }, 404);
  },
};
