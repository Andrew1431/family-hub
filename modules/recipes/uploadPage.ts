/**
 * The phone-side photo page: what a QR code in the recipe editor opens. A
 * single self-contained HTML document (no bundle, no framework) so it loads
 * instantly on any phone on the Wi-Fi. Colours come from the phone's own
 * light/dark system palette. The photo is shrunk in the browser before upload,
 * so a 12-megapixel camera shot becomes a few hundred kB.
 */

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

export function uploadPage(recipe: { id: string; name: string; image?: string } | undefined): string {
  const body = recipe
    ? `
  <p class="eyebrow">Recipe photo</p>
  <h1>${esc(recipe.name)}</h1>
  <img id="preview" alt="" ${recipe.image ? `src="../image/${esc(recipe.image)}"` : "hidden"}>
  <label class="btn primary">Take a photo
    <input type="file" accept="image/*" capture="environment" hidden>
  </label>
  <label class="btn">Choose from your photos
    <input type="file" accept="image/*" hidden>
  </label>
  <p id="status" role="status"></p>`
    : `
  <h1>Recipe not found</h1>
  <p>This recipe may have been deleted. Open it on the hub and scan its code again.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${recipe ? esc(recipe.name) : "Recipe"} — photo</title>
<style>
  :root { color-scheme: light dark; font: 17px/1.45 system-ui, sans-serif; }
  body { margin: 0; padding: 28px 20px 40px; max-width: 520px; margin-inline: auto;
         background: Canvas; color: CanvasText; display: flex; flex-direction: column; gap: 14px; }
  .eyebrow { margin: 0; font-size: 12px; letter-spacing: .12em; text-transform: uppercase; opacity: .6; }
  h1 { margin: 0 0 6px; font: 600 28px/1.2 ui-serif, Georgia, serif; }
  img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 16px; }
  .btn { display: block; padding: 16px; border-radius: 14px; text-align: center; font-weight: 600;
         border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); cursor: pointer; }
  .btn.primary { background: CanvasText; color: Canvas; border-color: transparent; }
  .btn[aria-disabled="true"] { opacity: .5; pointer-events: none; }
  #status { margin: 0; min-height: 1.5em; text-align: center; }
  #status.error { color: color-mix(in srgb, red 70%, CanvasText); }
</style>
</head>
<body>${body}
${recipe ? `<script>
  const MAX_EDGE = 1600;
  const status = document.getElementById("status");
  const preview = document.getElementById("preview");
  const buttons = document.querySelectorAll(".btn");
  const say = (text, error) => { status.textContent = text; status.className = error ? "error" : ""; };
  const busy = (on) => buttons.forEach((b) => b.setAttribute("aria-disabled", String(on)));

  async function shrink(file) {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", 0.85));
  }

  async function send(file) {
    busy(true);
    say("Sending…");
    try {
      const blob = await shrink(file);
      const res = await fetch("../recipes/${recipe.id}/image", {
        method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob,
      });
      const out = await res.json();
      if (!out.ok) throw new Error(out.message || "upload failed");
      preview.src = "../image/" + out.image;
      preview.hidden = false;
      say("Saved — it's on the hub now.");
    } catch (err) {
      say("That didn't work. Check you're on the home Wi-Fi and try again.", true);
    }
    busy(false);
  }

  document.querySelectorAll("input[type=file]").forEach((input) =>
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      input.value = "";
      if (file) send(file);
    }));
</script>` : ""}
</body>
</html>`;
}
