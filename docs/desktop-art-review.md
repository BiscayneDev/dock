# Dock desktop art review

Review base `ebf07a404414f85efdc6ccb924a8034f69c5350c`. This proposal is separate from the released typography.

## What belongs together

The old sign-in paired an animated digital ocean with a small form. Work stacked a lighthouse behind a second full painting and small project cards. Home offered a third, flat illustrated sea. The Mac already had the strongest composition, a small sail in warm light with deep blue space for type. Its stillness and readable silhouette fit a company workstation.

Golden Hour is the canonical desktop direction. Passage is the original oil-style maritime scene. The low sun and steel-blue headland carry the heritage-futurist character. Keep bright colour in the artwork and use ivory, ink and a small gold highlight for the interface. Reserve Beacon for Blue Hour when someone selects it. Once someone starts working, quiet the background.

| Surface | Decision |
| --- | --- |
| Public landing | Crop Passage beside the existing headline using the shared focal point. Preserve the engraving for existing social previews and fallback. |
| Login, code entry, workspace connection | Put the sail to the right of a stable reading column. Suppress the wave download on desktop. Keep keyboard focus and errors in the form. |
| Company welcome, Mac local welcome | Share the sail, steel shadows and warm accents. Preserve the user's choice of golden or blue hour. The Mac loads local resources without needing web access. |
| Setup and local Power | A portrait crop of Passage frames setup. Mac Power lifts the horizon above its caption and follows the saved local scene. The working brief and pairing code have a solid surface. Existing local Notes and project covers retain the same two paintings. |
| Work → Projects → Weekly review | One shallow painted masthead. Flatten the project list into selectable rows. Keep the filter, selection states, source dates, refresh, review and spend boundary. Leave Studio's other tools free of scenic backgrounds. |
| Home → Weekly tracker | Use a plain paper header and quieter panels in the Dock-owned Home frame. Keep sandbox restrictions and existing rendered document source in lib/tinker/actions.ts intact. No edits to saved boards or hashes. |
| Chief, Inbox and live work | Leave reading and approval surfaces clear. Keep app icons, the sail mark, task results and user artwork independent of the seasonal scene. |

## Asset record

All files already exist in this repository. No outside art or new image synthesis. The repository carries the MIT license, copyright 2025 Halsey Huth. File history establishes prior product use. No separate artist credit or underlying rights record was found. Confirm original rights before distributing an independent asset pack.

| File under public | Source size in bytes | Record |
| --- | ---: | --- |
| desktop/passage.png | 2,399,477 | 1586 × 992, Mac artwork, 24ce0a429 |
| desktop/beacon.png | 2,961,889 | 1586 × 992, same introduction |
| harbor.webp | 415,010 | 1536 × 1024, 73bf1f28a |
| shipyard-waves.mp4 and poster | 5,265,053 and 107,381 | Supplied loop, a5c6d1dbf, 960 × 540 poster |
| onboarding-wave.mp4 and poster | 2,221,669 and 225,500 | Existing setup loop, 1280 × 720 poster |

## Review and follow-up

Run `node --test test/{specialist-craft,desktop-art,desktop-parity,weekly-review,home}.test.mjs` in Bash. The specialist tests cover written standards and templates. Review pictures manually. Check the reading column, visible focus, project selection and a usable brief on a short window. The art tests pin both source hashes, check local packaging, check contrast at the reading edge over white and guard against stacked illustrations.

### Web transfer and colour checks

Regenerate the six sRGB copies with `node scripts/desktop-paintings.mjs` using the locked Sharp version. The browser uses files under `/paintings/`. Mac local packaging still copies the original PNGs from `public/desktop`. The web CSS selects full scenes by both window dimensions and pixel density. The cover uses picture sources and the Weekly strip has its own narrow crop.

| File width | passage WebP bytes | beacon WebP bytes |
| --- | ---: | ---: |
| 960 | 173,280 | 228,886 |
| 1280 | 290,306 | 331,532 |
| 1586 | 367,880 | 396,042 |

Local Chromium, cold cache, synthetic data. Compared response bodies byte for byte with the files. At 890 × 620, 1099 × 760, 1100 × 760 and 1160 × 760 the sign-in used 1280. At 1440 × 900 it used 1586. At all five 1× sizes the cover and Weekly used the 173,280-byte 960px sail. The measured cover widths were 418, 516, 517, 545 and 677 CSS pixels. The review panel widths were 582, 767, 740, 796 and 796. Onboarding requests Beacon only on a Blue Hour selection. The web welcome choice lasts for the current component session. Mac retains its existing local setting. No new shared preference or account write was added.

The Mac local renderer was exercised in Chromium with fictional saved state and mocked bridge calls. Power opened with Passage by default and Beacon after reopening with a Blue Hour preference. The minimum-window check caught weak contrast on the brand against a bright cloud. Local shading behind the brand lifted its sampled contrast from 2.65 to 9.78 at 890 × 620. This measures the rendered background behind the text with the foreground hidden. Confirm on a real WKWebView before release.

Compared matched PNG and WebP renders at desktop sizes, particularly the stays, sunset, clouds, lighthouse and lantern. The initial small exports softened edges. Modest output sharpening only on resized copies restored line separation. Mean CIE76 differences ranged from 1.03 to 1.29 on 128 × 80 colour maps, a regional colour check that complements the full-resolution inspection. This is lossy compression. The test caps the average at 2 and each file below 400,000 bytes.

If another editorial image is needed, commission a wide oil or gouache of an American shipyard at first shift. Put the lit wheelhouse and one working figure on the right third, with a low steel-blue horizon and a quiet left half. Check a shallow Weekly crop before commissioning a full series. Avoid luminous interface graphics, lettering, polished 3D and decorative emblems.
