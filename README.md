# Pixora AI – owner guide

## What each feature uses
| Feature | Model |
|---|---|
| Text to Image (1:1) | @cf/black-forest-labs/flux-1-schnell |
| Text to Image (other ratios) | @cf/bytedance/stable-diffusion-xl-lightning |
| Image to Image | @cf/runwayml/stable-diffusion-v1-5-img2img |
| AI Photo Editing (paint a mask) | @cf/runwayml/stable-diffusion-v1-5-inpainting |

Styles are added to your prompt text. Aspect ratio is only offered for text-to-image because the other models follow the input image size.

## Settings you can change
- `DAILY_LIMIT` (wrangler.jsonc): free images per visitor per day. Default 5.
- `GLOBAL_DAILY_CAP` (wrangler.jsonc): total images for all visitors per day. Default 500. Protects your Cloudflare bill.
- `SALT` (secret): any long random text. Set it in Worker > Settings > Variables and Secrets.
- Reset time is 00:00 UTC (fixed).

## Replace these placeholders (search for them in every file)
- `YOUR-DOMAIN.com`: public/index.html, public/sitemap.xml, public/robots.txt, and the 5 pages in public/about, contact, privacy, terms, cookies.
- `YOUR-EMAIL@YOUR-DOMAIN.com`: contact, privacy, terms pages.
- `[YOUR NAME OR COMPANY]`, `[ADD YOUR REGISTERED DETAILS...]`, `[DATE]`: about, privacy, terms, cookies pages.
- Review the Privacy, Terms and Cookie pages for your country. They are templates, not legal advice.

## Deployment checklist
1. [ ] Cloudflare account created. Workers AI available on your plan.
2. [ ] Project in a GitHub repo, imported in Workers & Pages (deploy command `npx wrangler deploy`).
3. [ ] KV namespace `USAGE` exists. If deploy complains, create it in Storage & Databases > KV and paste its id in `kv_namespaces`.
4. [ ] Model names still listed in Workers AI > Models (names change over time).
5. [ ] `SALT` secret set.
6. [ ] Placeholders replaced (above) and redeployed.
7. [ ] Custom domain added: Worker > Settings > Domains & Routes.
8. [ ] WAF rate-limit rule added for `/api/generate` (Security > WAF > Rate limiting rules), for example 10 requests per minute per IP. This is stronger than the built-in KV counters.
9. [ ] Submit `https://your-domain/sitemap.xml` in Google Search Console.
10. [ ] Live tests: text image; each ratio; each style; image-to-image with a JPG; editing (upload, paint, prompt); download; set `DAILY_LIMIT` to 1 and confirm the 2nd request is refused; try on a phone.
11. [ ] AdSense, after approval: add Google's script to `<head>`, change `.ad{display:none}` in site.css to `display:grid`, paste ad code into `#ad1`, update Privacy and Cookie pages, add a consent banner if required in your region.

## Known limits
- KV is not atomic. A burst of parallel requests could exceed the limit by a small amount. A lock and the global cap reduce this; a Durable Object would make it strict.
- The limit is per IP per day. People on shared networks share it, and people who change IP can get more. Add Cloudflare Turnstile if abuse appears.
- No built-in content moderation beyond the models' own filters.
- Editing quality with SD 1.5 inpainting is modest. Output is 512 px wide at most from the in-browser editor.
