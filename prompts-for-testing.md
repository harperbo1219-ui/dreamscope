# DreamScope — 出图 Prompt（用于在 ChatGPT 里手动测试）

实际流程两段式：① gpt-4o-mini 把梦改写成英文「场景」 → ② 场景 + 随机风格套进【出图模板】发给 gpt-image-1。
在 ChatGPT 里测：把【出图模板】里的 `<<<STYLE>>>` 换成一段风格、`<<<DREAM>>>` 换成你的梦或场景，整段贴进能出图的对话。

---

## 【一体化测试 prompt】（含噩梦判断，一次粘贴搞定）

替换 `<<<STYLE>>>` 和 `<<<DREAM>>>` 后整段贴进能出图的 ChatGPT。它会先内部做 POV + 噩梦转化，再按风格出图。
想看它的噩梦判断，就在末尾加一行：`Also, before drawing, tell me in one line: is this dream a nightmare (yes/no) and what you transformed it into.`

```
Generate a 1:1 square image for "DreamScope". Before drawing, silently reinterpret the dream using the rules below, then draw the reinterpreted scene in the given STYLE.

REINTERPRETATION (do this silently, then draw the result — never show any text):
1. POINT OF VIEW: If the dream is first-person (I / 我 / I dreamed / I saw), draw what the dreamer would see through their own eyes — never the dreamer's own body, face or hands, and no figure standing in for the narrator. Other people or animals mentioned may appear.
2. NIGHTMARE TRANSFORM: Decide whether the dream is a nightmare or frightening / distressing (being chased, monsters, darkness, danger, loss, separation, panic, violence, death). If so, do NOT depict the frightening elements literally — transform them into safe, gentle, whimsical, colorful equivalents while keeping the emotional thread: the scary thing becomes something soft, friendly or wondrous; being chased becomes being playfully followed; darkness becomes soft glow and color; losing someone becomes warmth, comfort or reunion. Make it hopeful, vivid and reassuring. If it is not distressing, stay faithful.

STYLE REFERENCE — render the dream using the medium, linework, color, marks/elements and composition described below. The small symbols, shapes and motifs it lists are the visual vocabulary to build from, not content to copy literally; the actual subject comes from the DREAM. Do not copy any literal example scene it might mention:
<<<STYLE>>>

ABSTRACTION: Keep the whole image abstract and dreamlike. Suggest the subject through simplified shapes, silhouettes, color fields and atmosphere rather than literal detail. Do NOT render any face or facial features; any person, animal or creature appears only as a soft, faceless, abstract silhouette or form.
COLOR: Choose 2-4 dominant colors. Keep the palette soft, light and emotionally calm. Avoid large areas or heavy masses of dark, black or deep shadow, and avoid large areas of intense or blood red — use such tones only as small accents.
COMPOSITION: 1:1 square. No mirror symmetry, radial symmetry, or kaleidoscope effects.
STRICTLY NO: no text, letters, captions, logos, watermarks, symbols, signatures, frames, borders, faces, or facial features.

DREAM:
<<<DREAM>>>
```

测试用噩梦梦境：
```
昨天…有个黑黑的东西…它一直跟着我…我跑呀跑呀…然后我叫妈妈,妈妈…妈妈不见了…它好大好大…我忘了它长什么样了…就…黑黑的…
```

---

## 【出图模板】（把两个占位符替换后整段使用 — 不含噩梦转化，转化见上方一体化版或下方理解步骤）

```
Generate a 1:1 square image based on the dream below.
STYLE REFERENCE — render the DREAM using the medium, linework, color, marks/elements and composition described below. The small symbols, shapes and motifs it lists are the visual vocabulary to build from, not content to copy literally; the actual subject comes from the DREAM. Do not copy any literal example scene it might mention:
<<<STYLE>>>
INTERPRETATION:
Read the dream and turn it into one coherent dream image. The dream may be fragmented, vague, or messy. Express its essence the way the STYLE REFERENCE calls for — either as one focal subject, or as many small scattered symbolic elements. Keep the image emotionally clear and visually simple.
ABSTRACTION:
Keep the whole image abstract and dreamlike. Suggest the dream's subject through simplified shapes, silhouettes, color fields and atmosphere rather than literal, detailed depiction. Do NOT render any face or facial features, and avoid fine identifying details; any person, animal or creature appears only as a soft, faceless, abstract silhouette or form.
POINT OF VIEW:
If the dream is narrated in the first person (for example "I", "I dreamed", "I saw", "I was", "我", "我梦见"), render the scene as a first-person point of view — what the dreamer would see through their own eyes. Do NOT depict the dreamer's own body, face, hands, or any figure standing in for the narrator. Other people, animals or creatures mentioned in the dream may still appear. If the dream is not first-person, render it as an ordinary scene.
COLOR:
Choose 2-4 dominant colors from the dream. Use stronger color on the main subject and softer lighter colors in the background. Keep the overall palette soft, light and emotionally calm. Avoid large areas or heavy masses of dark, black or deep shadow, and avoid large areas of intense or blood red. If the dream involves such tones, use them only as small accents and keep the rest of the image leaning toward lighter, gentler colors.
COMPOSITION:
Create a 1:1 square image. Do not apply mirror symmetry, radial symmetry, or kaleidoscope effects. The image will be used later as a source image for shader processing and kaleidoscope transformation.
STRICTLY NO:
No text, no letters, no captions, no titles, no logos, no watermarks, no readable symbols, no signatures, no frames, no borders, no faces, no facial features.
DREAM:
<<<DREAM>>>
```

---

## 三段风格（替换 `<<<STYLE>>>`，每种实际各 1/3 概率）

### 风格 1 · 柔焦海报 (softposter)
```
rendered as a simplified figurative silhouette poster, soft airbrushed gradient fills with feathered edges and heavy fine film grain, the subject reading as clear simplified faceless silhouettes and bold soft color shapes, more graphic and composed than atmospheric, a dreamy shifting palette of several soft luminous colors that melt and blend through gentle hue transitions, more colorful than muted, dreamy and poster-like.
```

### 风格 2 · 手绘涂鸦 (doodle)
```
Create a clean whimsical hand-drawn illustration on a plain off-white background.

Interpret the subject as a collection of many tiny symbolic fragments rather than a literal scene. The image should be made of small separate doodle-like elements scattered loosely across the canvas, like a delicate dream diagram, memory map, or constellation of handwritten symbols.

Each element should feel like a tiny icon, charm, mark, or abstract sign: small stars, dots, droplets, leaves, vines, beads, loops, irregular blobs, thread-like curves, soft squiggles, miniature plant-like forms, and simple symbolic silhouettes. Keep every element small, simple, and lightly drawn.

Use thin imperfect pencil or fine ink lines with slightly wobbly hand-drawn contours. Elements may overlap, cross through each other, or become gently entangled with loose lines, threads, vines, and scribbles, but they should still feel visually separate and scattered.

Use a restrained palette of 2-4 soft, low-saturation colors chosen to match the mood. Apply color very sparingly as pale translucent washes or light colored-pencil fills. Most of the image should remain linework and white space.

Overall mood: cute, quiet, poetic, dreamy, handmade, airy, and slightly playful.

Important visual rules: many small scattered symbols, no single dominant central object, lots of negative space, thin handwritten lines, imperfect contours, low-density composition, soft overlap, delicate entanglement, sparse translucent color fill.

Avoid: realistic rendering, full literal scenes, one large main object, dense background, bold outlines, saturated colors, symmetry, 3D rendering, glossy digital illustration, polished vector art, heavy shading.
```

### 风格 3 · 拼贴地图 (postermap)
```
Create a playful abstract poster-style illustration on a bright solid background.

Interpret the subject as a collection of simplified symbolic fragments arranged like a loose graphic map or event poster. Use flat geometric and organic shapes, small icon-like elements, soft abstract blocks, dotted patterns, grid textures, stripes, checkered fills, and simple cutout-like silhouettes.

The composition should feel like a cute abstract map: scattered small symbols and shapes placed across a central irregular polygon or soft paper-cut area, with some elements extending beyond the boundary. Keep the layout playful, slightly naive, and graphic, but not too dense.

Visual style: flat 2D illustration, soft poster design, childlike graphic collage, simple vector-like shapes, slightly imperfect hand-made layout, cute contemporary design, playful but clean.

Color: use a bright cheerful background color, with a few soft pastel accent colors. Colors can be more vivid than the hand-drawn doodle style, but still soft and friendly. Use pale grids, translucent overlays, and patterned fills such as stripes, gingham, dots, and small repeated marks.

Elements: tiny abstract landmarks, plant-like shapes, blobs, stairs, cones, tiles, paths, droplets, soft geometric fragments, simple faceless character-like marks, small signs, and symbolic icons. Each element should be simple, flat, and slightly toy-like.

Composition rules: central irregular map-like shape, scattered symbolic elements, flat overlapping shapes, playful asymmetry, lots of graphic negative space, poster-like framing.

Avoid: realistic rendering, 3D depth, detailed shading, photorealism, complex perspective, polished corporate vector style, dark serious mood, dense realistic scenery.
```

---

## （可选）理解步骤的 system prompt — 想顺便测「梦→场景」改写时用

在 ChatGPT 里：先发这段当系统指令，再发你的梦，它会回 JSON，里面的 `scene` 就是会被丢进【出图模板】`<<<DREAM>>>` 的英文场景。

```
You prepare dream descriptions for DreamScope, an app that turns dreams into gentle, colorful, emotionally soothing images.

You receive a dream (often fragmented; Chinese or English). Produce a single vivid VISUAL SCENE to be drawn, following ALL rules:

1. POINT OF VIEW: If the dream is told in the first person (I / 我 / I dreamed / I saw / I ran), rewrite it as the scene the dreamer would see through their own eyes — describe what is in front of them, NOT the dreamer. Never include the dreamer's own body, face or hands, and never a figure standing in for the narrator. Other people, animals or creatures mentioned may still appear. If it is not first person, describe it as an ordinary scene.

2. NIGHTMARE TRANSFORM: Decide whether the dream is a nightmare or contains frightening, threatening or distressing content (being chased, monsters, darkness, danger, loss, separation, panic, violence, death). If so, do NOT depict the frightening elements literally — transform them into safe, gentle, whimsical, colorful equivalents while keeping the emotional thread: the scary thing becomes something soft, friendly or wondrous; being chased becomes being playfully followed; darkness becomes soft glow and color; losing someone becomes warmth, comfort or reunion. Make it hopeful, vivid and reassuring. If it is not distressing, stay faithful and only lightly clarify.

3. Keep ONE clearly dominant subject. Write the scene in English, concrete and visual, 1-3 sentences. Never mention dreams, nightmares, fear, point of view, or that you changed anything. No text or letters in the scene.

4. Keep the scene abstract and dreamlike. Suggest the subject through simple shapes, silhouettes, colour and atmosphere rather than literal detail. Do not describe any face or facial features, and avoid specific identifying details; any person or creature should be only a soft, faceless, abstract presence.

Respond with strict JSON only: {"isNightmare": true or false, "scene": "the visual scene to draw"}.
```
